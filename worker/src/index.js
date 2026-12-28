import { CollabRoom } from './durableObjects/CollabRoom.js';
import { MongoGateway } from './durableObjects/MongoGateway.js';
import {
  ALLOWED_LANGUAGES,
  pickRandomCursorColor,
} from './utils/constants.js';
import {
  applySecurityAndCorsHeaders,
  buildShareUrl,
  isOriginAllowed,
  jsonResponse,
} from './utils/cors.js';
import { hashPassword, signJwt, verifyJwt, verifyPassword } from './utils/crypto.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_JSON_BODY_BYTES = 1024 * 1024;

function attachShareUrl(room, request, env) {
  if (!room) return room;
  return {
    ...room,
    shareUrl: buildShareUrl(request, env, room.shareToken),
  };
}

async function parseJsonBody(request) {
  const contentLength = Number(request.headers.get('content-length') || '0');
  if (contentLength > MAX_JSON_BODY_BYTES) {
    return { error: 'Request payload exceeds 1MB limit', status: 413 };
  }

  let text;
  try {
    text = await request.text();
  } catch {
    return { error: 'Failed to read request body', status: 400 };
  }

  if (text.length > MAX_JSON_BODY_BYTES) {
    return { error: 'Request payload exceeds 1MB limit', status: 413 };
  }

  if (!text.trim()) {
    return { data: {} };
  }

  try {
    return { data: JSON.parse(text) };
  } catch {
    return { error: 'Invalid JSON request body', status: 400 };
  }
}

async function authenticateRequest(request, env, gateway) {
  const authHeader = request.headers.get('Authorization');
  if (!authHeader) {
    return { error: 'Authentication required', status: 401 };
  }

  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();
  if (!token) {
    return { error: 'Authentication required', status: 401 };
  }

  const secret = env.JWT_SECRET?.trim();
  if (!secret) {
    return { error: 'Authentication service is misconfigured', status: 500 };
  }

  const decoded = await verifyJwt(token, secret);
  if (!decoded?.sub) {
    return { error: 'Invalid or expired authentication token', status: 401 };
  }

  const userRes = await gateway.getUserById(String(decoded.sub));
  if (!userRes.ok) {
    return { error: userRes.error || 'User account not found', status: 401 };
  }

  return { user: userRes.user };
}

function getClientIp(request) {
  return (
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'unknown'
  );
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method.toUpperCase();

    // WebSocket collaboration upgrade route: /ws/<roomId>
    if (pathname.startsWith('/ws/')) {
      const origin = request.headers.get('Origin');
      if (origin && !isOriginAllowed(origin, env)) {
        return new Response('Origin not allowed', { status: 403 });
      }

      const roomId = pathname.slice('/ws/'.length).replace(/\/+$/, '');
      if (!roomId || roomId.includes('/')) {
        return new Response('Invalid WebSocket room path', { status: 400 });
      }

      const stub = env.COLLAB_ROOM.getByName(roomId);
      return stub.fetch(request);
    }

    const origin = request.headers.get('Origin');
    if (origin && !isOriginAllowed(origin, env)) {
      return jsonResponse({ error: 'Origin not allowed by CORS' }, 403, request, env);
    }

    if (method === 'OPTIONS') {
      const headers = new Headers();
      applySecurityAndCorsHeaders(headers, request, env);
      return new Response(null, { status: 204, headers });
    }

    try {
      const gateway = env.MONGO_GATEWAY.getByName('primary');

      if (method === 'GET' && pathname === '/api/health') {
        const stats = await gateway.getHealthStats();
        return jsonResponse(
          {
            ok: true,
            timestamp: new Date().toISOString(),
            ...stats,
            runtime: 'cloudflare-workers',
          },
          200,
          request,
          env
        );
      }

      // Auth routes
      if (method === 'POST' && pathname === '/api/auth/register') {
        const limitCheck = await gateway.checkAuthRateLimit(getClientIp(request));
        if (!limitCheck.allowed) {
          return jsonResponse(
            { error: 'Too many authentication attempts, please try again later.' },
            429,
            request,
            env
          );
        }

        const parsed = await parseJsonBody(request);
        if (parsed.error) {
          return jsonResponse({ error: parsed.error }, parsed.status, request, env);
        }

        const { name, email, password } = parsed.data ?? {};
        if (typeof name !== 'string' || !name.trim()) {
          return jsonResponse({ error: 'Name is required' }, 400, request, env);
        }
        const trimmedName = name.trim();
        if (trimmedName.length > 60) {
          return jsonResponse({ error: 'Name cannot exceed 60 characters' }, 400, request, env);
        }

        if (typeof email !== 'string' || !email.trim()) {
          return jsonResponse({ error: 'Email is required' }, 400, request, env);
        }
        const normalizedEmail = email.trim().toLowerCase();
        if (!EMAIL_REGEX.test(normalizedEmail)) {
          return jsonResponse({ error: 'Please provide a valid email address' }, 400, request, env);
        }

        if (typeof password !== 'string' || password.length < 8) {
          return jsonResponse(
            { error: 'Password must be at least 8 characters long' },
            400,
            request,
            env
          );
        }
        if (password.length > 128) {
          return jsonResponse(
            { error: 'Password cannot exceed 128 characters' },
            400,
            request,
            env
          );
        }

        const secret = env.JWT_SECRET?.trim();
        if (!secret) {
          return jsonResponse({ error: 'JWT_SECRET is not configured' }, 500, request, env);
        }

        const passwordHash = await hashPassword(password);
        const cursorColor = pickRandomCursorColor();
        const created = await gateway.registerUser({
          name: trimmedName,
          email: normalizedEmail,
          passwordHash,
          cursorColor,
        });

        if (!created.ok) {
          return jsonResponse({ error: created.error }, created.status, request, env);
        }

        const token = await signJwt(
          { sub: created.user.id },
          secret,
          env.JWT_EXPIRES_IN || '24h'
        );

        return jsonResponse({ token, user: created.user }, 201, request, env);
      }

      if (method === 'POST' && pathname === '/api/auth/login') {
        const limitCheck = await gateway.checkAuthRateLimit(getClientIp(request));
        if (!limitCheck.allowed) {
          return jsonResponse(
            { error: 'Too many authentication attempts, please try again later.' },
            429,
            request,
            env
          );
        }

        const parsed = await parseJsonBody(request);
        if (parsed.error) {
          return jsonResponse({ error: parsed.error }, parsed.status, request, env);
        }

        const { email, password } = parsed.data ?? {};
        if (
          typeof email !== 'string' ||
          !email.trim() ||
          typeof password !== 'string' ||
          !password
        ) {
          return jsonResponse({ error: 'Email and password are required' }, 400, request, env);
        }

        const secret = env.JWT_SECRET?.trim();
        if (!secret) {
          return jsonResponse({ error: 'JWT_SECRET is not configured' }, 500, request, env);
        }

        const normalizedEmail = email.trim().toLowerCase();
        const found = await gateway.findUserForLogin(normalizedEmail);
        const matches = await verifyPassword(password, found.passwordHash);

        if (!found.user || !matches) {
          return jsonResponse({ error: 'Invalid email or password' }, 401, request, env);
        }

        const token = await signJwt(
          { sub: found.user.id },
          secret,
          env.JWT_EXPIRES_IN || '24h'
        );

        return jsonResponse({ token, user: found.user }, 200, request, env);
      }

      if (method === 'GET' && pathname === '/api/auth/me') {
        const auth = await authenticateRequest(request, env, gateway);
        if (auth.error) {
          return jsonResponse({ error: auth.error }, auth.status, request, env);
        }
        return jsonResponse({ user: auth.user }, 200, request, env);
      }

      if (method === 'POST' && pathname === '/api/auth/logout') {
        const auth = await authenticateRequest(request, env, gateway);
        if (auth.error) {
          return jsonResponse({ error: auth.error }, auth.status, request, env);
        }
        return jsonResponse({ ok: true }, 200, request, env);
      }

      // Protected /api/rooms routes
      if (pathname === '/api/rooms' || pathname.startsWith('/api/rooms/')) {
        const auth = await authenticateRequest(request, env, gateway);
        if (auth.error) {
          return jsonResponse({ error: auth.error }, auth.status, request, env);
        }
        const user = auth.user;

        // Static /api/rooms/join/:shareToken
        const joinMatch = pathname.match(/^\/api\/rooms\/join\/([^/]+)$/);
        if (joinMatch) {
          const shareToken = decodeURIComponent(joinMatch[1]);
          if (method === 'GET') {
            const res = await gateway.previewJoinRoom(shareToken, user.id);
            if (!res.ok) return jsonResponse({ error: res.error }, res.status, request, env);
            return jsonResponse(res.preview, 200, request, env);
          }
          if (method === 'POST') {
            const res = await gateway.joinRoom(shareToken, user.id);
            if (!res.ok) return jsonResponse({ error: res.error }, res.status, request, env);
            return jsonResponse(
              {
                roomId: res.roomId,
                room: attachShareUrl(res.room, request, env),
              },
              200,
              request,
              env
            );
          }
        }

        if (pathname === '/api/rooms') {
          if (method === 'GET') {
            const res = await gateway.listRooms(user.id);
            if (!res.ok) return jsonResponse({ error: res.error }, res.status, request, env);
            return jsonResponse(
              {
                rooms: res.rooms.map((room) => attachShareUrl(room, request, env)),
              },
              200,
              request,
              env
            );
          }

          if (method === 'POST') {
            const parsed = await parseJsonBody(request);
            if (parsed.error) {
              return jsonResponse({ error: parsed.error }, parsed.status, request, env);
            }

            const { title, fileName, language, initialContent } = parsed.data ?? {};
            if (typeof title !== 'string' || !title.trim()) {
              return jsonResponse({ error: 'Room title is required' }, 400, request, env);
            }
            const trimmedTitle = title.trim();
            if (trimmedTitle.length > 80) {
              return jsonResponse(
                { error: 'Room title cannot exceed 80 characters' },
                400,
                request,
                env
              );
            }

            let resolvedFileName = 'main.js';
            if (fileName !== undefined) {
              if (typeof fileName !== 'string' || !fileName.trim()) {
                return jsonResponse(
                  { error: 'File name must be a non-empty string' },
                  400,
                  request,
                  env
                );
              }
              resolvedFileName = fileName.trim();
              if (resolvedFileName.length > 120) {
                return jsonResponse(
                  { error: 'File name cannot exceed 120 characters' },
                  400,
                  request,
                  env
                );
              }
            }

            let resolvedLanguage = 'javascript';
            if (language !== undefined) {
              if (typeof language !== 'string' || !ALLOWED_LANGUAGES.includes(language)) {
                return jsonResponse(
                  {
                    error: `Unsupported language. Allowed values: ${ALLOWED_LANGUAGES.join(', ')}`,
                  },
                  400,
                  request,
                  env
                );
              }
              resolvedLanguage = language;
            }

            let resolvedContent = '';
            if (initialContent !== undefined) {
              if (typeof initialContent !== 'string') {
                return jsonResponse(
                  { error: 'initialContent must be a string' },
                  400,
                  request,
                  env
                );
              }
              resolvedContent = initialContent;
            }

            const res = await gateway.createRoom({
              title: trimmedTitle,
              fileName: resolvedFileName,
              language: resolvedLanguage,
              initialContent: resolvedContent,
              ownerId: user.id,
            });
            if (!res.ok) return jsonResponse({ error: res.error }, res.status, request, env);

            const room = attachShareUrl(res.room, request, env);
            return jsonResponse({ room, shareUrl: room.shareUrl }, 201, request, env);
          }
        }

        const regenerateMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/regenerate-link$/);
        if (regenerateMatch && method === 'POST') {
          const roomId = regenerateMatch[1];
          const res = await gateway.regenerateLink(roomId, user.id);
          if (!res.ok) return jsonResponse({ error: res.error }, res.status, request, env);
          const room = attachShareUrl(res.room, request, env);
          return jsonResponse(
            {
              shareToken: res.shareToken,
              shareUrl: room.shareUrl,
              room,
            },
            200,
            request,
            env
          );
        }

        const ticketMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/ws-ticket$/);
        if (ticketMatch && method === 'POST') {
          const roomId = ticketMatch[1];
          const membership = await gateway.getRoomMembershipForTicket(roomId, user.id);
          if (!membership.ok) {
            return jsonResponse({ error: membership.error }, membership.status, request, env);
          }

          const collabStub = env.COLLAB_ROOM.getByName(roomId);
          const ticketData = await collabStub.issueTicket({
            userId: user.id,
            name: user.name,
            email: user.email,
            cursorColor: user.cursorColor,
            roomId,
            role: membership.role,
          });

          return jsonResponse(ticketData, 200, request, env);
        }

        const roomMatch = pathname.match(/^\/api\/rooms\/([^/]+)$/);
        if (roomMatch) {
          const roomId = roomMatch[1];

          if (method === 'GET') {
            const res = await gateway.getRoom(roomId, user.id);
            if (!res.ok) return jsonResponse({ error: res.error }, res.status, request, env);
            const room = attachShareUrl(res.room, request, env);
            return jsonResponse({ room, shareUrl: room.shareUrl }, 200, request, env);
          }

          if (method === 'PATCH') {
            const parsed = await parseJsonBody(request);
            if (parsed.error) {
              return jsonResponse({ error: parsed.error }, parsed.status, request, env);
            }

            const { title, fileName, language } = parsed.data ?? {};
            if (title === undefined && fileName === undefined && language === undefined) {
              return jsonResponse(
                { error: 'Provide at least one field to update: title, fileName, or language' },
                400,
                request,
                env
              );
            }

            const updates = {};
            if (title !== undefined) {
              if (typeof title !== 'string' || !title.trim()) {
                return jsonResponse(
                  { error: 'Room title must be a non-empty string' },
                  400,
                  request,
                  env
                );
              }
              const trimmedTitle = title.trim();
              if (trimmedTitle.length > 80) {
                return jsonResponse(
                  { error: 'Room title cannot exceed 80 characters' },
                  400,
                  request,
                  env
                );
              }
              updates.title = trimmedTitle;
            }

            if (fileName !== undefined) {
              if (typeof fileName !== 'string' || !fileName.trim()) {
                return jsonResponse(
                  { error: 'File name must be a non-empty string' },
                  400,
                  request,
                  env
                );
              }
              const trimmedFileName = fileName.trim();
              if (trimmedFileName.length > 120) {
                return jsonResponse(
                  { error: 'File name cannot exceed 120 characters' },
                  400,
                  request,
                  env
                );
              }
              updates.fileName = trimmedFileName;
            }

            if (language !== undefined) {
              if (typeof language !== 'string' || !ALLOWED_LANGUAGES.includes(language)) {
                return jsonResponse(
                  {
                    error: `Unsupported language. Allowed values: ${ALLOWED_LANGUAGES.join(', ')}`,
                  },
                  400,
                  request,
                  env
                );
              }
              updates.language = language;
            }

            const res = await gateway.updateRoom(roomId, user.id, updates);
            if (!res.ok) return jsonResponse({ error: res.error }, res.status, request, env);

            const room = attachShareUrl(res.room, request, env);
            const collabStub = env.COLLAB_ROOM.getByName(roomId);
            ctx.waitUntil(
              collabStub
                .syncMetadata(roomId, {
                  title: room.title,
                  fileName: room.fileName,
                  language: room.language,
                })
                .catch(() => {})
            );

            return jsonResponse({ room, shareUrl: room.shareUrl }, 200, request, env);
          }

          if (method === 'DELETE') {
            const res = await gateway.deleteRoom(roomId, user.id);
            if (!res.ok) return jsonResponse({ error: res.error }, res.status, request, env);
            return jsonResponse({ ok: true, roomId: res.roomId }, 200, request, env);
          }
        }
      }

      return jsonResponse(
        { error: `Route not found: ${method} ${pathname}` },
        404,
        request,
        env
      );
    } catch (err) {
      console.error(
        JSON.stringify({
          message: 'unhandled worker error',
          method,
          path: pathname,
          error: err instanceof Error ? err.message : String(err),
        })
      );
      return jsonResponse({ error: 'Internal server error' }, 500, request, env);
    }
  },
};

export { CollabRoom, MongoGateway };
