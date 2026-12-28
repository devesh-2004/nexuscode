import crypto from 'node:crypto';

export const WS_TICKET_TTL_SECONDS = 60;
const TICKET_TTL_MS = WS_TICKET_TTL_SECONDS * 1000;
const CLEANUP_INTERVAL_MS = 30 * 1000;

const tickets = new Map();

// Periodically purge expired tickets without keeping the Node.js event loop alive.
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [token, record] of tickets.entries()) {
    if (record.expiresAt <= now) {
      tickets.delete(token);
    }
  }
}, CLEANUP_INTERVAL_MS);

cleanupTimer.unref();

/**
 * Issues a cryptographically random, single-use 60-second WebSocket auth ticket.
 * @param {{ userId: string|object, name: string, email: string, cursorColor: string, roomId: string|object, role: string }} payload
 * @returns {string}
 */
export function createWsTicket(payload) {
  if (!payload?.userId || !payload?.roomId) {
    throw new Error('createWsTicket requires userId and roomId');
  }

  const ticket = crypto.randomBytes(24).toString('base64url');
  tickets.set(ticket, {
    userId: String(payload.userId),
    name: payload.name,
    email: payload.email,
    cursorColor: payload.cursorColor,
    roomId: String(payload.roomId),
    role: payload.role || 'editor',
    expiresAt: Date.now() + TICKET_TTL_MS,
  });

  return ticket;
}

/**
 * Consumes a single-use WebSocket ticket, validating expiration and room ownership.
 * Deletes the ticket immediately on first read regardless of validation outcome.
 * @param {string} ticket
 * @param {string|object} expectedRoomId
 * @returns {{ userId: string, name: string, email: string, cursorColor: string, roomId: string, role: string, expiresAt: number } | null}
 */
export function consumeWsTicket(ticket, expectedRoomId) {
  if (!ticket || typeof ticket !== 'string') {
    return null;
  }

  const record = tickets.get(ticket);
  if (!record) {
    return null;
  }

  // Enforce single-use semantics before checking expiry or room match.
  tickets.delete(ticket);

  if (record.expiresAt <= Date.now()) {
    return null;
  }

  if (!expectedRoomId || String(record.roomId) !== String(expectedRoomId)) {
    return null;
  }

  return record;
}
