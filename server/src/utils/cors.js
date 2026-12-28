/**
 * Normalizes an origin URL by trimming whitespace and removing trailing slashes.
 * @param {string} origin
 * @returns {string}
 */
export function normalizeOrigin(origin) {
  return String(origin || '').trim().replace(/\/+$/, '');
}

/**
 * Parses comma-separated CLIENT_URL origins into a unique, normalized list.
 * @returns {string[]}
 */
export function getAllowedOrigins() {
  const raw = process.env.CLIENT_URL || 'http://localhost:5173';
  const origins = raw
    .split(',')
    .map(normalizeOrigin)
    .filter((origin) => origin && origin !== '*');

  return origins.length > 0 ? [...new Set(origins)] : ['http://localhost:5173'];
}

/**
 * Builds the frontend join URL using a matched request origin or the primary configured client origin.
 * @param {import('express').Request} req
 * @param {string} shareToken
 * @returns {string}
 */
export function buildShareUrl(req, shareToken) {
  const allowedOrigins = getAllowedOrigins();
  const requestOrigin = normalizeOrigin(req?.headers?.origin);
  const baseOrigin =
    requestOrigin && allowedOrigins.includes(requestOrigin)
      ? requestOrigin
      : allowedOrigins[0];

  return `${baseOrigin}/join/${shareToken}`;
}
