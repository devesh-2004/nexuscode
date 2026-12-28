import { DurableObject } from 'cloudflare:workers';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import {
  fromBase64Url,
  generateWsTicket,
  toBase64Url,
  WS_TICKET_TTL_SECONDS,
} from '../utils/constants.js';

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
const MESSAGE_QUERY_AWARENESS = 3;
const MAX_WS_PAYLOAD_BYTES = 2 * 1024 * 1024;
const PERSIST_DEBOUNCE_MS = 2000;
const WS_CLOSE_UNAUTHORIZED = 4401;

const INTERNAL_SQLITE_LOAD = 'sqlite-load';
const INTERNAL_MONGO_LOAD = 'mongo-load';

export class CollabRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    this.sql = ctx.storage.sql;
    this.roomId = null;
    this.hydrated = false;
    this.hydratingPromise = null;
    this.ydoc = new Y.Doc();
    this.awareness = new awarenessProtocol.Awareness(this.ydoc);
    this.awareness.setLocalState(null);

    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS doc_state (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          room_id TEXT NOT NULL,
          yjs_state BLOB,
          dirty INTEGER NOT NULL DEFAULT 0,
          hydrated INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS tickets (
          token TEXT PRIMARY KEY,
          payload TEXT NOT NULL,
          expires_at INTEGER NOT NULL
        );
      `);

      const rows = this.sql
        .exec('SELECT room_id, yjs_state, hydrated FROM doc_state WHERE id = 1')
        .toArray();

      if (rows.length > 0) {
        const row = rows[0];
        this.roomId = row.room_id;
        this.hydrated = Boolean(row.hydrated);
        if (row.yjs_state) {
          const bytes = new Uint8Array(row.yjs_state);
          if (bytes.length > 0) {
            Y.applyUpdate(this.ydoc, bytes, INTERNAL_SQLITE_LOAD);
          }
        }
      }

      // Restore per-socket awareness states when waking up from Durable Object hibernation.
      for (const ws of this.ctx.getWebSockets()) {
        const attachment = this.safeDeserializeAttachment(ws);
        if (attachment?.roomId && !this.roomId) {
          this.roomId = attachment.roomId;
        }
        if (attachment?.awarenessUpdateB64) {
          try {
            const updateBytes = fromBase64Url(attachment.awarenessUpdateB64);
            awarenessProtocol.applyAwarenessUpdate(this.awareness, updateBytes, ws);
          } catch {
            // Ignore malformed attachment snapshot
          }
        }
      }
    });

    this.ydoc.on('update', (update, origin) => {
      if (origin === INTERNAL_SQLITE_LOAD || origin === INTERNAL_MONGO_LOAD) {
        return;
      }

      this.saveSnapshotToSqlite(1);
      this.ctx.waitUntil(this.ensureAlarmScheduled());

      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      const frame = encoding.toUint8Array(encoder);

      for (const ws of this.ctx.getWebSockets()) {
        if (ws !== origin) {
          this.safeSend(ws, frame);
        }
      }
    });

    this.awareness.on('update', ({ added, updated, removed }, origin) => {
      const changedClients = added.concat(updated, removed);
      if (changedClients.length === 0) return;

      if (origin && typeof origin.serializeAttachment === 'function') {
        const attachment = this.safeDeserializeAttachment(origin) || {};
        const clientIdSet = new Set(attachment.clientIds || []);
        for (const id of added) clientIdSet.add(id);
        for (const id of removed) clientIdSet.delete(id);

        const activeClientIds = [...clientIdSet];
        const snapshotB64 =
          activeClientIds.length > 0
            ? toBase64Url(
                awarenessProtocol.encodeAwarenessUpdate(this.awareness, activeClientIds)
              )
            : null;

        origin.serializeAttachment({
          ...attachment,
          clientIds: activeClientIds,
          awarenessUpdateB64: snapshotB64,
        });
      }

      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
      encoding.writeVarUint8Array(
        encoder,
        awarenessProtocol.encodeAwarenessUpdate(this.awareness, changedClients)
      );
      const frame = encoding.toUint8Array(encoder);

      for (const ws of this.ctx.getWebSockets()) {
        if (ws !== origin) {
          this.safeSend(ws, frame);
        }
      }
    });
  }

  safeDeserializeAttachment(ws) {
    try {
      return ws.deserializeAttachment();
    } catch {
      return null;
    }
  }

  safeSend(ws, data) {
    try {
      ws.send(data);
    } catch {
      // Closed socket cleanup occurs in webSocketClose / webSocketError
    }
  }

  saveSnapshotToSqlite(dirtyFlag) {
    if (!this.roomId) return;
    const stateBytes = Y.encodeStateAsUpdate(this.ydoc);
    this.sql.exec(
      `INSERT OR REPLACE INTO doc_state (id, room_id, yjs_state, dirty, hydrated)
       VALUES (1, ?, ?, ?, ?)`,
      this.roomId,
      stateBytes,
      dirtyFlag ? 1 : 0,
      this.hydrated ? 1 : 0
    );
  }

  async ensureAlarmScheduled() {
    const existing = await this.ctx.storage.getAlarm();
    if (!existing) {
      await this.ctx.storage.setAlarm(Date.now() + PERSIST_DEBOUNCE_MS);
    }
  }

  async ensureHydrated(roomId) {
    this.roomId = String(roomId);
    if (this.hydrated) return;

    if (!this.hydratingPromise) {
      this.hydratingPromise = (async () => {
        const gateway = this.env.MONGO_GATEWAY.getByName('primary');
        const res = await gateway.loadRoomDocState(this.roomId);
        if (res?.ok) {
          if (res.yjsStateBytes && res.yjsStateBytes.length > 0) {
            Y.applyUpdate(this.ydoc, new Uint8Array(res.yjsStateBytes), INTERNAL_MONGO_LOAD);
          } else if (res.content) {
            this.ydoc.transact(() => {
              this.ydoc.getText('code').insert(0, res.content);
            }, INTERNAL_MONGO_LOAD);
          }

          this.ydoc.transact(() => {
            const metaMap = this.ydoc.getMap('meta');
            if (res.language && metaMap.get('language') !== res.language) {
              metaMap.set('language', res.language);
            }
            if (res.fileName && metaMap.get('fileName') !== res.fileName) {
              metaMap.set('fileName', res.fileName);
            }
            if (res.title && metaMap.get('title') !== res.title) {
              metaMap.set('title', res.title);
            }
          }, INTERNAL_MONGO_LOAD);
        }

        this.hydrated = true;
        this.saveSnapshotToSqlite(0);
      })().finally(() => {
        this.hydratingPromise = null;
      });
    }

    await this.hydratingPromise;
  }

  async issueTicket(payload) {
    const now = Date.now();
    this.sql.exec('DELETE FROM tickets WHERE expires_at <= ?', now);

    const token = generateWsTicket();
    this.sql.exec(
      'INSERT INTO tickets (token, payload, expires_at) VALUES (?, ?, ?)',
      token,
      JSON.stringify(payload),
      now + WS_TICKET_TTL_SECONDS * 1000
    );

    return {
      ticket: token,
      expiresInSeconds: WS_TICKET_TTL_SECONDS,
    };
  }

  consumeTicket(ticket, expectedRoomId) {
    if (!ticket || typeof ticket !== 'string') return null;

    const rows = this.sql
      .exec('SELECT payload, expires_at FROM tickets WHERE token = ?', ticket)
      .toArray();

    // Burn ticket immediately on first read.
    this.sql.exec('DELETE FROM tickets WHERE token = ?', ticket);

    if (rows.length === 0) return null;
    const row = rows[0];
    if (row.expires_at <= Date.now()) return null;

    try {
      const parsed = JSON.parse(row.payload);
      if (!expectedRoomId || String(parsed.roomId) !== String(expectedRoomId)) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  async syncMetadata(roomId, metadata) {
    await this.ensureHydrated(roomId);
    this.ydoc.transact(() => {
      const metaMap = this.ydoc.getMap('meta');
      if (metadata.language !== undefined) metaMap.set('language', metadata.language);
      if (metadata.fileName !== undefined) metaMap.set('fileName', metadata.fileName);
      if (metadata.title !== undefined) metaMap.set('title', metadata.title);
    }, 'rest-metadata-sync');
  }

  async fetch(request) {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const url = new URL(request.url);
    const roomId = url.pathname.startsWith('/ws/')
      ? url.pathname.slice('/ws/'.length).replace(/\/+$/, '')
      : '';
    const ticket = url.searchParams.get('ticket') || '';

    const ticketData = roomId ? this.consumeTicket(ticket, roomId) : null;
    if (!ticketData) {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      server.accept();
      server.close(WS_CLOSE_UNAUTHORIZED, 'Unauthorized');
      return new Response(null, { status: 101, webSocket: client });
    }

    await this.ensureHydrated(roomId);

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({
      roomId,
      user: ticketData,
      clientIds: [],
      awarenessUpdateB64: null,
    });

    // Send Yjs SyncStep1 + existing awareness states to the newly joined client.
    const syncEncoder = encoding.createEncoder();
    encoding.writeVarUint(syncEncoder, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(syncEncoder, this.ydoc);
    this.safeSend(server, encoding.toUint8Array(syncEncoder));

    const awarenessStates = this.awareness.getStates();
    if (awarenessStates.size > 0) {
      const awarenessEncoder = encoding.createEncoder();
      encoding.writeVarUint(awarenessEncoder, MESSAGE_AWARENESS);
      encoding.writeVarUint8Array(
        awarenessEncoder,
        awarenessProtocol.encodeAwarenessUpdate(
          this.awareness,
          Array.from(awarenessStates.keys())
        )
      );
      this.safeSend(server, encoding.toUint8Array(awarenessEncoder));
    }

    const gateway = this.env.MONGO_GATEWAY.getByName('primary');
    const activeCount = this.ctx.getWebSockets().length;
    this.ctx.waitUntil(gateway.reportRoomConnections(roomId, activeCount));

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    let bytes;
    if (message instanceof ArrayBuffer) {
      bytes = new Uint8Array(message);
    } else if (ArrayBuffer.isView(message)) {
      bytes = new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
    } else {
      return;
    }

    if (bytes.byteLength > MAX_WS_PAYLOAD_BYTES) {
      ws.close(1009, 'Message too large');
      return;
    }

    const attachment = this.safeDeserializeAttachment(ws);
    if (attachment?.roomId && !this.hydrated) {
      await this.ensureHydrated(attachment.roomId);
    }

    try {
      const encoder = encoding.createEncoder();
      const decoder = decoding.createDecoder(bytes);
      const messageType = decoding.readVarUint(decoder);

      switch (messageType) {
        case MESSAGE_SYNC: {
          encoding.writeVarUint(encoder, MESSAGE_SYNC);
          syncProtocol.readSyncMessage(decoder, encoder, this.ydoc, ws);
          if (encoding.length(encoder) > 1) {
            this.safeSend(ws, encoding.toUint8Array(encoder));
          }
          break;
        }
        case MESSAGE_AWARENESS: {
          awarenessProtocol.applyAwarenessUpdate(
            this.awareness,
            decoding.readVarUint8Array(decoder),
            ws
          );
          break;
        }
        case MESSAGE_QUERY_AWARENESS: {
          const states = this.awareness.getStates();
          if (states.size > 0) {
            encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
            encoding.writeVarUint8Array(
              encoder,
              awarenessProtocol.encodeAwarenessUpdate(
                this.awareness,
                Array.from(states.keys())
              )
            );
            this.safeSend(ws, encoding.toUint8Array(encoder));
          }
          break;
        }
      }
    } catch (err) {
      console.error(
        JSON.stringify({
          message: 'ws message processing failed',
          roomId: this.roomId,
          error: err instanceof Error ? err.message : String(err),
        })
      );
    }
  }

  handleDisconnect(ws) {
    const attachment = this.safeDeserializeAttachment(ws);
    if (attachment?.clientIds?.length > 0) {
      awarenessProtocol.removeAwarenessStates(this.awareness, attachment.clientIds, null);
    }

    const roomId = attachment?.roomId || this.roomId;
    const remaining = this.ctx.getWebSockets().filter((socket) => socket !== ws);

    if (roomId) {
      const gateway = this.env.MONGO_GATEWAY.getByName('primary');
      this.ctx.waitUntil(gateway.reportRoomConnections(roomId, remaining.length));
    }

    if (remaining.length === 0) {
      this.ctx.waitUntil(this.flushToMongo());
    }
  }

  async webSocketClose(ws) {
    this.handleDisconnect(ws);
  }

  async webSocketError(ws) {
    this.handleDisconnect(ws);
  }

  async alarm() {
    await this.flushToMongo();
  }

  async flushToMongo() {
    if (!this.roomId || !this.hydrated) return;
    const rows = this.sql
      .exec('SELECT dirty FROM doc_state WHERE id = 1')
      .toArray();

    if (rows.length === 0 || !rows[0].dirty) return;

    const stateBytes = Y.encodeStateAsUpdate(this.ydoc);
    const content = this.ydoc.getText('code').toString();

    try {
      const gateway = this.env.MONGO_GATEWAY.getByName('primary');
      await gateway.saveRoomDocState(this.roomId, Array.from(stateBytes), content);
      this.sql.exec('UPDATE doc_state SET dirty = 0 WHERE id = 1');
    } catch (err) {
      console.error(
        JSON.stringify({
          message: 'failed to flush room state to MongoDB',
          roomId: this.roomId,
          error: err instanceof Error ? err.message : String(err),
        })
      );
    }
  }
}
