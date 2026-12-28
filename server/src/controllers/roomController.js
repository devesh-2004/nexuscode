import mongoose from 'mongoose';
import Room, { ALLOWED_LANGUAGES, generateShareToken } from '../models/Room.js';
import { sanitizeUser } from '../models/User.js';
import AppError from '../utils/AppError.js';
import { buildShareUrl } from '../utils/cors.js';
import { createWsTicket, WS_TICKET_TTL_SECONDS } from '../utils/wsTickets.js';
import { syncRoomMetadataToYDoc } from '../ws/collabServer.js';

const ROOM_POPULATE = [
  { path: 'owner', select: 'name email cursorColor' },
  { path: 'members.user', select: 'name email cursorColor' },
];

function validateRoomId(roomId) {
  if (!mongoose.isValidObjectId(roomId)) {
    throw new AppError('Invalid room ID', 400);
  }
}

function getIdString(entity) {
  return String(entity?._id || entity);
}

function isOwner(room, userId) {
  return getIdString(room.owner) === String(userId);
}

function getMemberEntry(room, userId) {
  return room.members.find((member) => getIdString(member.user) === String(userId)) || null;
}

function isMember(room, userId) {
  return isOwner(room, userId) || Boolean(getMemberEntry(room, userId));
}

function formatUserRef(userOrId) {
  if (!userOrId) return null;
  if (typeof userOrId === 'object' && userOrId.email) {
    return sanitizeUser(userOrId);
  }
  return String(userOrId);
}

function formatRoom(room, req) {
  const shareUrl = buildShareUrl(req, room.shareToken);
  const members = (room.members || []).map((member) => ({
    user: formatUserRef(member.user),
    role: member.role,
    joinedAt: member.joinedAt,
  }));

  return {
    _id: room._id,
    id: String(room._id),
    title: room.title,
    fileName: room.fileName,
    language: room.language,
    owner: formatUserRef(room.owner),
    members,
    memberCount: members.length,
    shareToken: room.shareToken,
    shareUrl,
    content: room.content ?? '',
    createdAt: room.createdAt,
    updatedAt: room.updatedAt,
  };
}

/**
 * POST /api/rooms
 */
export async function createRoom(req, res) {
  const { title, fileName, language, initialContent } = req.body ?? {};

  if (typeof title !== 'string' || !title.trim()) {
    throw new AppError('Room title is required', 400);
  }
  const trimmedTitle = title.trim();
  if (trimmedTitle.length > 80) {
    throw new AppError('Room title cannot exceed 80 characters', 400);
  }

  let resolvedFileName = 'main.js';
  if (fileName !== undefined) {
    if (typeof fileName !== 'string' || !fileName.trim()) {
      throw new AppError('File name must be a non-empty string', 400);
    }
    resolvedFileName = fileName.trim();
    if (resolvedFileName.length > 120) {
      throw new AppError('File name cannot exceed 120 characters', 400);
    }
  }

  let resolvedLanguage = 'javascript';
  if (language !== undefined) {
    if (typeof language !== 'string' || !ALLOWED_LANGUAGES.includes(language)) {
      throw new AppError(
        `Unsupported language. Allowed values: ${ALLOWED_LANGUAGES.join(', ')}`,
        400
      );
    }
    resolvedLanguage = language;
  }

  let resolvedContent = '';
  if (initialContent !== undefined) {
    if (typeof initialContent !== 'string') {
      throw new AppError('initialContent must be a string', 400);
    }
    resolvedContent = initialContent;
  }

  const room = await Room.create({
    title: trimmedTitle,
    fileName: resolvedFileName,
    language: resolvedLanguage,
    owner: req.user._id,
    members: [
      {
        user: req.user._id,
        role: 'owner',
        joinedAt: new Date(),
      },
    ],
    shareToken: generateShareToken(),
    content: resolvedContent,
  });

  await room.populate(ROOM_POPULATE);
  const formatted = formatRoom(room, req);

  res.status(201).json({
    room: formatted,
    shareUrl: formatted.shareUrl,
  });
}

/**
 * GET /api/rooms
 */
export async function listRooms(req, res) {
  const rooms = await Room.find({ 'members.user': req.user._id })
    .select('-yjsState')
    .populate(ROOM_POPULATE)
    .sort({ updatedAt: -1 });

  res.status(200).json({
    rooms: rooms.map((room) => formatRoom(room, req)),
  });
}

/**
 * GET /api/rooms/:roomId
 */
export async function getRoom(req, res) {
  const { roomId } = req.params;
  validateRoomId(roomId);

  const room = await Room.findById(roomId)
    .select('-yjsState')
    .populate(ROOM_POPULATE);

  if (!room) {
    throw new AppError('Room not found', 404);
  }

  if (!isMember(room, req.user._id)) {
    throw new AppError('You do not have access to this room', 403);
  }

  const formatted = formatRoom(room, req);

  res.status(200).json({
    room: formatted,
    shareUrl: formatted.shareUrl,
  });
}

/**
 * PATCH /api/rooms/:roomId
 */
export async function updateRoom(req, res) {
  const { roomId } = req.params;
  validateRoomId(roomId);

  const room = await Room.findById(roomId).select('-yjsState');
  if (!room) {
    throw new AppError('Room not found', 404);
  }

  if (!isMember(room, req.user._id)) {
    throw new AppError('You do not have access to this room', 403);
  }

  const { title, fileName, language } = req.body ?? {};
  if (title === undefined && fileName === undefined && language === undefined) {
    throw new AppError('Provide at least one field to update: title, fileName, or language', 400);
  }

  if (title !== undefined) {
    if (typeof title !== 'string' || !title.trim()) {
      throw new AppError('Room title must be a non-empty string', 400);
    }
    const trimmedTitle = title.trim();
    if (trimmedTitle.length > 80) {
      throw new AppError('Room title cannot exceed 80 characters', 400);
    }
    room.title = trimmedTitle;
  }

  if (fileName !== undefined) {
    if (typeof fileName !== 'string' || !fileName.trim()) {
      throw new AppError('File name must be a non-empty string', 400);
    }
    const trimmedFileName = fileName.trim();
    if (trimmedFileName.length > 120) {
      throw new AppError('File name cannot exceed 120 characters', 400);
    }
    room.fileName = trimmedFileName;
  }

  if (language !== undefined) {
    if (typeof language !== 'string' || !ALLOWED_LANGUAGES.includes(language)) {
      throw new AppError(
        `Unsupported language. Allowed values: ${ALLOWED_LANGUAGES.join(', ')}`,
        400
      );
    }
    room.language = language;
  }

  await room.save();
  await room.populate(ROOM_POPULATE);

  syncRoomMetadataToYDoc(room._id, {
    title: room.title,
    fileName: room.fileName,
    language: room.language,
  });

  const formatted = formatRoom(room, req);

  res.status(200).json({
    room: formatted,
    shareUrl: formatted.shareUrl,
  });
}

/**
 * DELETE /api/rooms/:roomId
 */
export async function deleteRoom(req, res) {
  const { roomId } = req.params;
  validateRoomId(roomId);

  const room = await Room.findById(roomId).select('_id owner');
  if (!room) {
    throw new AppError('Room not found', 404);
  }

  if (!isOwner(room, req.user._id)) {
    throw new AppError('Only the room owner can delete this room', 403);
  }

  await room.deleteOne();

  res.status(200).json({
    ok: true,
    roomId: String(room._id),
  });
}

/**
 * POST /api/rooms/:roomId/regenerate-link
 */
export async function regenerateLink(req, res) {
  const { roomId } = req.params;
  validateRoomId(roomId);

  const room = await Room.findById(roomId).select('-yjsState');
  if (!room) {
    throw new AppError('Room not found', 404);
  }

  if (!isOwner(room, req.user._id)) {
    throw new AppError('Only the room owner can regenerate the invite link', 403);
  }

  room.shareToken = generateShareToken();
  await room.save();
  await room.populate(ROOM_POPULATE);

  syncRoomMetadataToYDoc(room._id, {
    title: room.title,
    fileName: room.fileName,
    language: room.language,
  });

  const formatted = formatRoom(room, req);

  res.status(200).json({
    shareToken: room.shareToken,
    shareUrl: formatted.shareUrl,
    room: formatted,
  });
}

/**
 * GET /api/rooms/join/:shareToken
 */
export async function previewJoinRoom(req, res) {
  const { shareToken } = req.params;
  if (!shareToken || typeof shareToken !== 'string') {
    throw new AppError('Invalid invite token', 400);
  }

  const room = await Room.findOne({ shareToken }).select('title fileName language owner members');
  if (!room) {
    throw new AppError('Invalid or expired invite link', 404);
  }

  res.status(200).json({
    roomId: room._id,
    title: room.title,
    fileName: room.fileName,
    language: room.language,
    memberCount: room.members.length,
    alreadyMember: isMember(room, req.user._id),
  });
}

/**
 * POST /api/rooms/join/:shareToken
 */
export async function joinRoom(req, res) {
  const { shareToken } = req.params;
  if (!shareToken || typeof shareToken !== 'string') {
    throw new AppError('Invalid invite token', 400);
  }

  let room = await Room.findOneAndUpdate(
    {
      shareToken,
      'members.user': { $ne: req.user._id },
    },
    {
      $push: {
        members: {
          user: req.user._id,
          role: 'editor',
          joinedAt: new Date(),
        },
      },
    },
    { returnDocument: 'after' }
  )
    .select('-yjsState')
    .populate(ROOM_POPULATE);

  if (!room) {
    room = await Room.findOne({ shareToken })
      .select('-yjsState')
      .populate(ROOM_POPULATE);
  }

  if (!room) {
    throw new AppError('Invalid or expired invite link', 404);
  }

  res.status(200).json({
    roomId: room._id,
    room: formatRoom(room, req),
  });
}

/**
 * POST /api/rooms/:roomId/ws-ticket
 */
export async function issueWsTicket(req, res) {
  const { roomId } = req.params;
  validateRoomId(roomId);

  const room = await Room.findById(roomId).select('_id owner members');
  if (!room) {
    throw new AppError('Room not found', 404);
  }

  if (!isMember(room, req.user._id)) {
    throw new AppError('You do not have access to this room', 403);
  }

  const memberEntry = getMemberEntry(room, req.user._id);
  const role = isOwner(room, req.user._id) ? 'owner' : memberEntry?.role || 'editor';

  const ticket = createWsTicket({
    userId: req.user._id,
    name: req.user.name,
    email: req.user.email,
    cursorColor: req.user.cursorColor,
    roomId: room._id,
    role,
  });

  res.status(200).json({
    ticket,
    expiresInSeconds: WS_TICKET_TTL_SECONDS,
  });
}
