import { WebSocket, WebSocketServer } from 'ws';
import * as Y from 'yjs';
import { docs, setPersistence, setupWSConnection } from '@y/websocket-server/utils';
import Room from '../models/Room.js';
import { getAllowedOrigins, normalizeOrigin } from '../utils/cors.js';
import { consumeWsTicket } from '../utils/wsTickets.js';

const SAVE_DEBOUNCE_MS = 1500;
const SAVE_MAX_WAIT_MS = 5000;
const HEARTBEAT_INTERVAL_MS = 25000;
const MAX_WS_PAYLOAD_BYTES = 2 * 1024 * 1024;
const DB_LOAD_ORIGIN = 'mongodb-load';
const WS_CLOSE_UNAUTHORIZED = 4401;

/**
 * Per-room persistence state tracking debounce timers and serialized DB operations.
 * @type {Map<string, { ydoc: Y.Doc, debounceTimer: ReturnType<typeof setTimeout>|null, maxWaitTimer: ReturnType<typeof setTimeout>|null, loadingPromise: Promise<void>|null, savingPromise: Promise<void>|null, dirty: boolean }>}
 */
const docStates = new Map();

/**
 * Active authenticated WebSocket connections grouped by roomId.
 * @type {Map<string, Set<import('ws').WebSocket>>}
 */
const roomConnections = new Map();

let activeWss = null;

function getOrCreateDocState(docName, ydoc) {
  let state = docStates.get(docName);
  if (!state) {
    state = {
      ydoc,
      debounceTimer: null,
      maxWaitTimer: null,
      loadingPromise: null,
      savingPromise: null,
      dirty: false,
    };
    docStates.set(docName, state);
  } else if (ydoc) {
    state.ydoc = ydoc;
  }
  return state;
}

function clearSaveTimers(state) {
  if (state.debounceTimer) {
    clearTimeout(state.debounceTimer);
    state.debounceTimer = null;
  }
  if (state.maxWaitTimer) {
    clearTimeout(state.maxWaitTimer);
    state.maxWaitTimer = null;
  }
}

/**
 * Serializes persistence of a Y.Doc snapshot and plain-text content to MongoDB.
 * @param {string} docName
 * @param {Y.Doc} ydoc
 * @returns {Promise<void>}
 */
async function flushDoc(docName, ydoc) {
  const state = getOrCreateDocState(docName, ydoc);
  clearSaveTimers(state);

  const runFlush = async () => {
    if (state.loadingPromise) {
      await state.loadingPromise.catch(() => {});
    }

    const targetDoc = ydoc || state.ydoc;
    if (!targetDoc) return;

    state.dirty = false;
    const yjsState = Buffer.from(Y.encodeStateAsUpdate(targetDoc));
    const content = targetDoc.getText('code').toString();

    try {
      await Room.findByIdAndUpdate(docName, {
        $set: {
          yjsState,
          content,
        },
      });
    } catch (err) {
      console.error(`[ws] Failed to persist room ${docName}:`, err.message);
    }
  };

  const previousSave = state.savingPromise || Promise.resolve();
  const nextSave = previousSave.catch(() => {}).then(runFlush);
  state.savingPromise = nextSave;

  try {
    await nextSave;
  } finally {
    if (state.savingPromise === nextSave) {
      state.savingPromise = null;
    }
  }
}

function scheduleSave(docName, ydoc) {
  const state = getOrCreateDocState(docName, ydoc);
  state.dirty = true;

  if (state.debounceTimer) {
    clearTimeout(state.debounceTimer);
  }
  state.debounceTimer = setTimeout(() => {
    flushDoc(docName, ydoc);
  }, SAVE_DEBOUNCE_MS);
  state.debounceTimer.unref?.();

  if (!state.maxWaitTimer) {
    state.maxWaitTimer = setTimeout(() => {
      flushDoc(docName, ydoc);
    }, SAVE_MAX_WAIT_MS);
    state.maxWaitTimer.unref?.();
  }
}

function configurePersistence() {
  setPersistence({
    bindState: async (docName, ydoc) => {
      const state = getOrCreateDocState(docName, ydoc);

      // Attach listener synchronously so edits arriving while MongoDB loads are still scheduled.
      ydoc.on('update', (_update, origin) => {
        if (origin === DB_LOAD_ORIGIN) return;
        scheduleSave(docName, ydoc);
      });

      const loadTask = (async () => {
        if (state.savingPromise) {
          await state.savingPromise.catch(() => {});
        }

        try {
          const room = await Room.findById(docName).select('yjsState content language title fileName');
          if (room) {
            if (room.yjsState && room.yjsState.length > 0) {
              Y.applyUpdate(ydoc, new Uint8Array(room.yjsState), DB_LOAD_ORIGIN);
            } else if (room.content) {
              ydoc.transact(() => {
                ydoc.getText('code').insert(0, room.content);
              }, DB_LOAD_ORIGIN);
            }

            ydoc.transact(() => {
              const metaMap = ydoc.getMap('meta');
              if (room.language && metaMap.get('language') !== room.language) {
                metaMap.set('language', room.language);
              }
              if (room.fileName && metaMap.get('fileName') !== room.fileName) {
                metaMap.set('fileName', room.fileName);
              }
              if (room.title && metaMap.get('title') !== room.title) {
                metaMap.set('title', room.title);
              }
            }, DB_LOAD_ORIGIN);
          }
        } catch (err) {
          console.error(`[ws] Failed to hydrate room ${docName}:`, err.message);
        }
      })();

      state.loadingPromise = loadTask;
      try {
        await loadTask;
      } finally {
        if (state.loadingPromise === loadTask) {
          state.loadingPromise = null;
        }
      }
    },

    writeState: async (docName, ydoc) => {
      const state = getOrCreateDocState(docName, ydoc);
      clearSaveTimers(state);
      await flushDoc(docName, ydoc);

      if (!state.dirty && !state.savingPromise && !state.loadingPromise && !docs.has(docName)) {
        docStates.delete(docName);
      }
    },
  });
}

function trackConnection(roomId, ws) {
  let conns = roomConnections.get(roomId);
  if (!conns) {
    conns = new Set();
    roomConnections.set(roomId, conns);
  }
  conns.add(ws);

  ws.once('close', () => {
    const current = roomConnections.get(roomId);
    if (!current) return;
    current.delete(ws);
    if (current.size === 0) {
      roomConnections.delete(roomId);
    }
  });
}

function parseUpgradeTarget(rawUrl) {
  try {
    const parsed = new URL(rawUrl || '', 'http://localhost');
    if (!parsed.pathname.startsWith('/ws/')) {
      return null;
    }

    const roomId = parsed.pathname.slice('/ws/'.length).replace(/\/+$/, '');
    if (!roomId || roomId.includes('/')) {
      return { roomId: '', ticket: '' };
    }

    const ticket = parsed.searchParams.get('ticket') || '';
    return { roomId, ticket };
  } catch {
    return null;
  }
}

/**
 * Broadcasts updated room metadata (e.g., language, fileName, title) to active collaborators.
 * @param {string|object} roomId
 * @param {{ language?: string, fileName?: string, title?: string }} metadata
 */
export function syncRoomMetadataToYDoc(roomId, metadata) {
  const doc = docs.get(String(roomId));
  if (!doc) return;

  doc.transact(() => {
    const metaMap = doc.getMap('meta');
    if (metadata.language !== undefined) {
      metaMap.set('language', metadata.language);
    }
    if (metadata.fileName !== undefined) {
      metaMap.set('fileName', metadata.fileName);
    }
    if (metadata.title !== undefined) {
      metaMap.set('title', metadata.title);
    }
  }, 'rest-metadata-sync');
}

/**
 * Returns active WebSocket room and connection counts for /api/health.
 * @returns {{ activeRooms: number, totalConnections: number, rooms: Record<string, number> }}
 */
export function getActiveRoomStats() {
  const rooms = {};
  let totalConnections = 0;

  for (const [roomId, conns] of roomConnections.entries()) {
    if (conns.size > 0) {
      rooms[roomId] = conns.size;
      totalConnections += conns.size;
    }
  }

  return {
    activeRooms: Object.keys(rooms).length,
    totalConnections,
    rooms,
  };
}

/**
 * Immediately flushes all active or dirty Yjs documents to MongoDB (used during graceful shutdown).
 * @returns {Promise<void>}
 */
export async function flushAllDocs() {
  const pending = [];
  const seen = new Set();

  for (const [docName, ydoc] of docs.entries()) {
    seen.add(docName);
    pending.push(flushDoc(docName, ydoc));
  }

  for (const [docName, state] of docStates.entries()) {
    if (seen.has(docName)) continue;
    if (state.dirty || state.debounceTimer || state.maxWaitTimer || state.savingPromise) {
      pending.push(flushDoc(docName, state.ydoc));
    }
  }

  if (pending.length > 0) {
    await Promise.allSettled(pending);
  }
}

/**
 * Closes all connected WebSocket clients cleanly during server shutdown.
 */
export function closeAllWsConnections() {
  if (!activeWss) return;
  for (const client of activeWss.clients) {
    if (client.readyState === WebSocket.OPEN || client.readyState === WebSocket.CONNECTING) {
      client.close(1001, 'Server shutting down');
    }
  }
}

/**
 * Attaches the authenticated Yjs WebSocket collaboration server to an HTTP server.
 * @param {import('node:http').Server} server
 * @returns {WebSocketServer}
 */
export function attachCollabServer(server) {
  configurePersistence();

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD_BYTES,
  });
  activeWss = wss;

  // 25s ping/pong heartbeat keeps Cloudflare Tunnel connections alive and clears dead cursors.
  const heartbeatInterval = setInterval(() => {
    for (const client of wss.clients) {
      if (client.readyState !== WebSocket.OPEN) continue;
      if (client.isAlive === false) {
        client.terminate();
        continue;
      }
      client.isAlive = false;
      try {
        client.ping();
      } catch {
        client.terminate();
      }
    }
  }, HEARTBEAT_INTERVAL_MS);
  heartbeatInterval.unref();

  wss.on('close', () => {
    clearInterval(heartbeatInterval);
  });

  server.on('upgrade', (req, socket, head) => {
    const target = parseUpgradeTarget(req.url);
    if (!target) {
      socket.destroy();
      return;
    }

    const originHeader = req.headers.origin;
    if (originHeader) {
      const allowedOrigins = getAllowedOrigins();
      if (!allowedOrigins.includes(normalizeOrigin(originHeader))) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    const { roomId, ticket } = target;
    const ticketData = roomId ? consumeWsTicket(ticket, roomId) : null;

    if (!ticketData) {
      // Complete WS upgrade and immediately close with RFC 6455 4401 so y-websocket stops reconnecting.
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.close(WS_CLOSE_UNAUTHORIZED, 'Unauthorized');
      });
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      req.wsUser = ticketData;
      ws.user = ticketData;
      ws.roomId = roomId;
      ws.isAlive = true;

      ws.on('pong', () => {
        ws.isAlive = true;
      });

      trackConnection(roomId, ws);
      setupWSConnection(ws, req, { docName: roomId, gc: true });
    });
  });

  return wss;
}
