import { DurableObject } from 'cloudflare:workers';
import { Binary, MongoClient, ObjectId } from 'mongodb';
import { ALLOWED_LANGUAGES, generateShareToken } from '../utils/constants.js';

const OBJECT_ID_RE = /^[0-9a-fA-F]{24}$/;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX_ATTEMPTS = 30;

function isValidObjectId(id) {
  return typeof id === 'string' && OBJECT_ID_RE.test(id) && ObjectId.isValid(id);
}

function formatUser(doc) {
  if (!doc) return null;
  const id = String(doc._id);
  return {
    _id: id,
    id,
    name: doc.name,
    email: doc.email,
    cursorColor: doc.cursorColor,
    createdAt: doc.createdAt instanceof Date ? doc.createdAt.toISOString() : doc.createdAt,
    updatedAt: doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : doc.updatedAt,
  };
}

function formatUserSummary(doc) {
  if (!doc) return null;
  const id = String(doc._id);
  return {
    _id: id,
    id,
    name: doc.name,
    email: doc.email,
    cursorColor: doc.cursorColor,
  };
}

export class MongoGateway extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    this.sql = ctx.storage.sql;
    this.client = null;
    this.indexesReady = false;

    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS auth_rate_limits (
          ip TEXT PRIMARY KEY,
          count INTEGER NOT NULL,
          reset_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS active_rooms (
          room_id TEXT PRIMARY KEY,
          count INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `);
    });
  }

  async getDb() {
    const uri = this.env.MONGODB_URI?.trim();
    if (!uri) {
      throw new Error('MONGODB_URI secret is not configured.');
    }

    if (!this.client) {
      this.client = new MongoClient(uri, {
        maxPoolSize: 1,
        minPoolSize: 0,
        serverSelectionTimeoutMS: 5000,
        maxIdleTimeMS: 20000,
      });
    }

    await this.client.connect();

    const configuredDb = this.client.options?.dbName;
    const dbName = configuredDb && configuredDb !== 'test' ? configuredDb : 'codesync-live';
    const db = this.client.db(dbName);

    if (!this.indexesReady) {
      await Promise.all([
        db.collection('users').createIndex({ email: 1 }, { unique: true }),
        db.collection('rooms').createIndex({ shareToken: 1 }, { unique: true }),
        db.collection('rooms').createIndex({ 'members.user': 1, updatedAt: -1 }),
      ]);
      this.indexesReady = true;
    }

    return db;
  }

  checkAuthRateLimit(ip) {
    const key = String(ip || 'unknown');
    const now = Date.now();
    const rows = this.sql
      .exec('SELECT count, reset_at FROM auth_rate_limits WHERE ip = ?', key)
      .toArray();

    if (rows.length === 0 || rows[0].reset_at <= now) {
      this.sql.exec(
        'INSERT OR REPLACE INTO auth_rate_limits (ip, count, reset_at) VALUES (?, ?, ?)',
        key,
        1,
        now + RATE_LIMIT_WINDOW_MS
      );
      return { allowed: true };
    }

    const current = rows[0];
    if (current.count >= RATE_LIMIT_MAX_ATTEMPTS) {
      return { allowed: false, retryAfterSeconds: Math.ceil((current.reset_at - now) / 1000) };
    }

    this.sql.exec(
      'UPDATE auth_rate_limits SET count = count + 1 WHERE ip = ?',
      key
    );
    return { allowed: true };
  }

  reportRoomConnections(roomId, count) {
    const id = String(roomId || '');
    if (!id) return;
    if (count <= 0) {
      this.sql.exec('DELETE FROM active_rooms WHERE room_id = ?', id);
    } else {
      this.sql.exec(
        'INSERT OR REPLACE INTO active_rooms (room_id, count, updated_at) VALUES (?, ?, ?)',
        id,
        count,
        Date.now()
      );
    }
  }

  getHealthStats() {
    const staleCutoff = Date.now() - 24 * 60 * 60 * 1000;
    this.sql.exec('DELETE FROM active_rooms WHERE updated_at < ?', staleCutoff);
    const rows = this.sql.exec('SELECT room_id, count FROM active_rooms').toArray();
    const rooms = {};
    let totalConnections = 0;
    for (const row of rows) {
      if (row.count > 0) {
        rooms[row.room_id] = row.count;
        totalConnections += row.count;
      }
    }
    return {
      activeRooms: Object.keys(rooms).length,
      totalConnections,
      rooms,
    };
  }

  async registerUser({ name, email, passwordHash, cursorColor }) {
    const db = await this.getDb();
    const users = db.collection('users');
    const existing = await users.findOne({ email }, { projection: { _id: 1 } });
    if (existing) {
      return { ok: false, status: 409, error: 'An account with this email already exists' };
    }

    const now = new Date();
    const doc = {
      name,
      email,
      passwordHash,
      cursorColor,
      createdAt: now,
      updatedAt: now,
    };

    try {
      const result = await users.insertOne(doc);
      doc._id = result.insertedId;
      return { ok: true, user: formatUser(doc) };
    } catch (err) {
      if (err?.code === 11000) {
        return { ok: false, status: 409, error: 'An account with this email already exists' };
      }
      throw err;
    }
  }

  async findUserForLogin(email) {
    const db = await this.getDb();
    const user = await db.collection('users').findOne({ email });
    if (!user) return { ok: true, user: null, passwordHash: null };
    return {
      ok: true,
      user: formatUser(user),
      passwordHash: user.passwordHash || null,
    };
  }

  async getUserById(userId) {
    if (!isValidObjectId(userId)) {
      return { ok: false, status: 401, error: 'Invalid user ID' };
    }
    const db = await this.getDb();
    const user = await db
      .collection('users')
      .findOne({ _id: new ObjectId(userId) }, { projection: { passwordHash: 0 } });
    if (!user) {
      return { ok: false, status: 401, error: 'User account not found' };
    }
    return { ok: true, user: formatUser(user) };
  }

  async hydrateRooms(db, rawRooms) {
    if (!rawRooms || rawRooms.length === 0) return [];
    const userIds = new Set();
    for (const room of rawRooms) {
      if (room.owner) userIds.add(String(room.owner));
      for (const member of room.members || []) {
        if (member.user) userIds.add(String(member.user));
      }
    }

    const objectIds = [...userIds]
      .filter(isValidObjectId)
      .map((id) => new ObjectId(id));

    const userDocs = objectIds.length
      ? await db
          .collection('users')
          .find({ _id: { $in: objectIds } }, { projection: { passwordHash: 0 } })
          .toArray()
      : [];

    const userMap = new Map(userDocs.map((u) => [String(u._id), formatUserSummary(u)]));

    return rawRooms.map((room) => {
      const id = String(room._id);
      const ownerId = String(room.owner);
      const members = (room.members || []).map((member) => {
        const uid = String(member.user);
        return {
          user: userMap.get(uid) || uid,
          role: member.role,
          joinedAt:
            member.joinedAt instanceof Date ? member.joinedAt.toISOString() : member.joinedAt,
        };
      });

      return {
        _id: id,
        id,
        title: room.title,
        fileName: room.fileName,
        language: room.language,
        owner: userMap.get(ownerId) || ownerId,
        members,
        memberCount: members.length,
        shareToken: room.shareToken,
        content: room.content ?? '',
        createdAt: room.createdAt instanceof Date ? room.createdAt.toISOString() : room.createdAt,
        updatedAt: room.updatedAt instanceof Date ? room.updatedAt.toISOString() : room.updatedAt,
      };
    });
  }

  isRoomMember(room, userId) {
    const uid = String(userId);
    if (String(room.owner) === uid) return true;
    return (room.members || []).some((m) => String(m.user) === uid);
  }

  async createRoom({ title, fileName, language, initialContent, ownerId }) {
    if (!isValidObjectId(ownerId)) {
      return { ok: false, status: 401, error: 'Invalid user ID' };
    }
    const db = await this.getDb();
    const now = new Date();
    const ownerOid = new ObjectId(ownerId);
    const doc = {
      title,
      fileName,
      language,
      owner: ownerOid,
      members: [
        {
          user: ownerOid,
          role: 'owner',
          joinedAt: now,
        },
      ],
      shareToken: generateShareToken(),
      content: initialContent ?? '',
      yjsState: null,
      createdAt: now,
      updatedAt: now,
    };

    const result = await db.collection('rooms').insertOne(doc);
    doc._id = result.insertedId;
    const [hydrated] = await this.hydrateRooms(db, [doc]);
    return { ok: true, room: hydrated };
  }

  async listRooms(userId) {
    if (!isValidObjectId(userId)) {
      return { ok: false, status: 401, error: 'Invalid user ID' };
    }
    const db = await this.getDb();
    const rooms = await db
      .collection('rooms')
      .find({ 'members.user': new ObjectId(userId) }, { projection: { yjsState: 0 } })
      .sort({ updatedAt: -1 })
      .toArray();

    return { ok: true, rooms: await this.hydrateRooms(db, rooms) };
  }

  async getRoom(roomId, userId) {
    if (!isValidObjectId(roomId)) {
      return { ok: false, status: 400, error: 'Invalid room ID' };
    }
    const db = await this.getDb();
    const room = await db
      .collection('rooms')
      .findOne({ _id: new ObjectId(roomId) }, { projection: { yjsState: 0 } });

    if (!room) {
      return { ok: false, status: 404, error: 'Room not found' };
    }
    if (!this.isRoomMember(room, userId)) {
      return { ok: false, status: 403, error: 'You do not have access to this room' };
    }

    const [hydrated] = await this.hydrateRooms(db, [room]);
    return { ok: true, room: hydrated };
  }

  async updateRoom(roomId, userId, updates) {
    if (!isValidObjectId(roomId)) {
      return { ok: false, status: 400, error: 'Invalid room ID' };
    }
    const db = await this.getDb();
    const rooms = db.collection('rooms');
    const room = await rooms.findOne(
      { _id: new ObjectId(roomId) },
      { projection: { yjsState: 0 } }
    );

    if (!room) {
      return { ok: false, status: 404, error: 'Room not found' };
    }
    if (!this.isRoomMember(room, userId)) {
      return { ok: false, status: 403, error: 'You do not have access to this room' };
    }

    const setFields = { updatedAt: new Date() };
    if (updates.title !== undefined) setFields.title = updates.title;
    if (updates.fileName !== undefined) setFields.fileName = updates.fileName;
    if (updates.language !== undefined) {
      if (!ALLOWED_LANGUAGES.includes(updates.language)) {
        return {
          ok: false,
          status: 400,
          error: `Unsupported language. Allowed values: ${ALLOWED_LANGUAGES.join(', ')}`,
        };
      }
      setFields.language = updates.language;
    }

    const updated = await rooms.findOneAndUpdate(
      { _id: new ObjectId(roomId) },
      { $set: setFields },
      { returnDocument: 'after', projection: { yjsState: 0 } }
    );

    const [hydrated] = await this.hydrateRooms(db, [updated]);
    return { ok: true, room: hydrated };
  }

  async deleteRoom(roomId, userId) {
    if (!isValidObjectId(roomId)) {
      return { ok: false, status: 400, error: 'Invalid room ID' };
    }
    const db = await this.getDb();
    const rooms = db.collection('rooms');
    const room = await rooms.findOne(
      { _id: new ObjectId(roomId) },
      { projection: { _id: 1, owner: 1 } }
    );

    if (!room) {
      return { ok: false, status: 404, error: 'Room not found' };
    }
    if (String(room.owner) !== String(userId)) {
      return { ok: false, status: 403, error: 'Only the room owner can delete this room' };
    }

    await rooms.deleteOne({ _id: new ObjectId(roomId) });
    return { ok: true, roomId: String(room._id) };
  }

  async regenerateLink(roomId, userId) {
    if (!isValidObjectId(roomId)) {
      return { ok: false, status: 400, error: 'Invalid room ID' };
    }
    const db = await this.getDb();
    const rooms = db.collection('rooms');
    const room = await rooms.findOne(
      { _id: new ObjectId(roomId) },
      { projection: { _id: 1, owner: 1 } }
    );

    if (!room) {
      return { ok: false, status: 404, error: 'Room not found' };
    }
    if (String(room.owner) !== String(userId)) {
      return { ok: false, status: 403, error: 'Only the room owner can regenerate the invite link' };
    }

    const newShareToken = generateShareToken();
    const updated = await rooms.findOneAndUpdate(
      { _id: new ObjectId(roomId) },
      { $set: { shareToken: newShareToken, updatedAt: new Date() } },
      { returnDocument: 'after', projection: { yjsState: 0 } }
    );

    const [hydrated] = await this.hydrateRooms(db, [updated]);
    return { ok: true, shareToken: newShareToken, room: hydrated };
  }

  async previewJoinRoom(shareToken, userId) {
    const db = await this.getDb();
    const room = await db
      .collection('rooms')
      .findOne({ shareToken }, { projection: { title: 1, fileName: 1, language: 1, owner: 1, members: 1 } });

    if (!room) {
      return { ok: false, status: 404, error: 'Invalid or expired invite link' };
    }

    return {
      ok: true,
      preview: {
        roomId: String(room._id),
        title: room.title,
        fileName: room.fileName,
        language: room.language,
        memberCount: (room.members || []).length,
        alreadyMember: this.isRoomMember(room, userId),
      },
    };
  }

  async joinRoom(shareToken, userId) {
    if (!isValidObjectId(userId)) {
      return { ok: false, status: 401, error: 'Invalid user ID' };
    }
    const db = await this.getDb();
    const rooms = db.collection('rooms');
    const userOid = new ObjectId(userId);
    const now = new Date();

    let room = await rooms.findOneAndUpdate(
      {
        shareToken,
        'members.user': { $ne: userOid },
      },
      {
        $push: {
          members: {
            user: userOid,
            role: 'editor',
            joinedAt: now,
          },
        },
        $set: { updatedAt: now },
      },
      { returnDocument: 'after', projection: { yjsState: 0 } }
    );

    if (!room) {
      room = await rooms.findOne({ shareToken }, { projection: { yjsState: 0 } });
    }

    if (!room) {
      return { ok: false, status: 404, error: 'Invalid or expired invite link' };
    }

    const [hydrated] = await this.hydrateRooms(db, [room]);
    return { ok: true, roomId: String(room._id), room: hydrated };
  }

  async getRoomMembershipForTicket(roomId, userId) {
    if (!isValidObjectId(roomId)) {
      return { ok: false, status: 400, error: 'Invalid room ID' };
    }
    const db = await this.getDb();
    const room = await db
      .collection('rooms')
      .findOne({ _id: new ObjectId(roomId) }, { projection: { _id: 1, owner: 1, members: 1 } });

    if (!room) {
      return { ok: false, status: 404, error: 'Room not found' };
    }
    if (!this.isRoomMember(room, userId)) {
      return { ok: false, status: 403, error: 'You do not have access to this room' };
    }

    const uid = String(userId);
    const member = (room.members || []).find((m) => String(m.user) === uid);
    const role = String(room.owner) === uid ? 'owner' : member?.role || 'editor';
    return { ok: true, role };
  }

  async loadRoomDocState(roomId) {
    if (!isValidObjectId(roomId)) {
      return { ok: false };
    }
    const db = await this.getDb();
    const room = await db
      .collection('rooms')
      .findOne(
        { _id: new ObjectId(roomId) },
        { projection: { yjsState: 1, content: 1, language: 1, fileName: 1, title: 1 } }
      );

    if (!room) return { ok: false };

    let yjsStateBytes = null;
    if (room.yjsState) {
      if (room.yjsState instanceof Binary) {
        yjsStateBytes = new Uint8Array(room.yjsState.buffer);
      } else if (room.yjsState.buffer) {
        yjsStateBytes = new Uint8Array(
          room.yjsState.buffer,
          room.yjsState.byteOffset || 0,
          room.yjsState.byteLength || room.yjsState.length || 0
        );
      }
    }

    return {
      ok: true,
      yjsStateBytes: yjsStateBytes ? Array.from(yjsStateBytes) : null,
      content: room.content ?? '',
      language: room.language || 'javascript',
      fileName: room.fileName || 'main.js',
      title: room.title || 'Untitled',
    };
  }

  async saveRoomDocState(roomId, yjsStateByteArray, content) {
    if (!isValidObjectId(roomId)) return { ok: false };
    const db = await this.getDb();
    const bytes = new Uint8Array(yjsStateByteArray);
    await db.collection('rooms').updateOne(
      { _id: new ObjectId(roomId) },
      {
        $set: {
          yjsState: new Binary(bytes),
          content: String(content ?? ''),
          updatedAt: new Date(),
        },
      }
    );
    return { ok: true };
  }
}
