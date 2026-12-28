export function normalizeOrigin(origin) {
  return String(origin || '').trim().replace(/\/+$/, '');
}

export function getAllowedOrigins(env) {
  const raw = env?.CLIENT_URL || 'http://localhost:5173';
  const origins = raw
    .split(',')
    .map(normalizeOrigin)
    .filter((origin) => origin && origin !== '*');

  return origins.length > 0 ? [...new Set(origins)] : ['http://localhost:5173'];
}

export function isOriginAllowed(origin, env) {
  if (!origin) return true;
  return getAllowedOrigins(env).includes(normalizeOrigin(origin));
}

export function buildShareUrl(request, env, shareToken) {
  const allowedOrigins = getAllowedOrigins(env);
  const requestOrigin = normalizeOrigin(request?.headers?.get('Origin'));
  const baseOrigin =
    requestOrigin && allowedOrigins.includes(requestOrigin)
      ? requestOrigin
      : allowedOrigins[0];

  return `${baseOrigin}/join/${shareToken}`;
}

export function applySecurityAndCorsHeaders(headers, request, env) {
  const requestOrigin = normalizeOrigin(request?.headers?.get('Origin'));
  const allowedOrigins = getAllowedOrigins(env);

  if (requestOrigin && allowedOrigins.includes(requestOrigin)) {
    headers.set('Access-Control-Allow-Origin', requestOrigin);
    headers.set('Vary', 'Origin');
  }

  headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  headers.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'no-referrer');
  return headers;
}

export function jsonResponse(data, status, request, env) {
  const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8' });
  applySecurityAndCorsHeaders(headers, request, env);
  return new Response(JSON.stringify(data), { status, headers });
}
