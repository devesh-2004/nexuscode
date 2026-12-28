import { fromBase64Url, toBase64Url } from './constants.js';

const PBKDF2_ITERATIONS = 100000;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

// Precomputed dummy hash matching our PBKDF2 format so login spends constant time on unknown emails.
const DUMMY_PBKDF2_HASH =
  '$pbkdf2-sha256$100000$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

async function derivePbkdf2Bits(password, saltBytes, iterations) {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );

  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );

  return new Uint8Array(bits);
}

/**
 * Hashes a user password with WebCrypto PBKDF2-SHA256 (<3ms native BoringSSL CPU on Workers).
 * @param {string} password
 * @returns {Promise<string>}
 */
export async function hashPassword(password) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const derived = await derivePbkdf2Bits(password, salt, PBKDF2_ITERATIONS);
  return `$pbkdf2-sha256$${PBKDF2_ITERATIONS}$${toBase64Url(salt)}$${toBase64Url(derived)}`;
}

/**
 * Verifies a password in constant time using crypto.subtle.timingSafeEqual.
 * @param {string} password
 * @param {string|null|undefined} storedHash
 * @returns {Promise<boolean>}
 */
export async function verifyPassword(password, storedHash) {
  const target = typeof storedHash === 'string' && storedHash.startsWith('$pbkdf2-sha256$')
    ? storedHash
    : DUMMY_PBKDF2_HASH;

  const parts = target.split('$');
  if (parts.length !== 5) return false;

  const iterations = Number.parseInt(parts[2], 10);
  if (!Number.isFinite(iterations) || iterations < 1000 || iterations > 200000) {
    return false;
  }

  let saltBytes;
  let expectedBytes;
  try {
    saltBytes = fromBase64Url(parts[3]);
    expectedBytes = fromBase64Url(parts[4]);
  } catch {
    return false;
  }

  const derivedBytes = await derivePbkdf2Bits(password, saltBytes, iterations);
  if (derivedBytes.byteLength !== expectedBytes.byteLength) {
    return false;
  }

  const isMatch = crypto.subtle.timingSafeEqual(derivedBytes, expectedBytes);
  return Boolean(storedHash) && target === storedHash && isMatch;
}

function parseExpiresInSeconds(expiresIn) {
  const raw = String(expiresIn || '24h').trim();
  if (/^\d+$/.test(raw)) {
    return Number.parseInt(raw, 10);
  }
  const match = raw.match(/^(\d+)([smhd])$/i);
  if (!match) return 86400;

  const amount = Number.parseInt(match[1], 10);
  const unit = match[2].toLowerCase();
  const multipliers = { s: 1, m: 60, h: 3600, d: 86400 };
  return amount * multipliers[unit];
}

async function importHmacKey(secret, usages) {
  return crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    usages
  );
}

/**
 * Signs a compact HS256 JWT using WebCrypto.
 * @param {object} payload
 * @param {string} secret
 * @param {string|number} [expiresIn]
 * @returns {Promise<string>}
 */
export async function signJwt(payload, secret, expiresIn = '24h') {
  const nowSec = Math.floor(Date.now() / 1000);
  const ttlSec = parseExpiresInSeconds(expiresIn);

  const headerPart = toBase64Url(textEncoder.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const bodyPart = toBase64Url(
    textEncoder.encode(
      JSON.stringify({
        ...payload,
        iat: nowSec,
        exp: nowSec + ttlSec,
      })
    )
  );

  const signingInput = `${headerPart}.${bodyPart}`;
  const key = await importHmacKey(secret, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, textEncoder.encode(signingInput));
  return `${signingInput}.${toBase64Url(new Uint8Array(sig))}`;
}

/**
 * Verifies an HS256 JWT signature and expiration.
 * @param {string} token
 * @param {string} secret
 * @returns {Promise<object|null>}
 */
export async function verifyJwt(token, secret) {
  if (!token || typeof token !== 'string' || !secret) {
    return null;
  }

  const parts = token.split('.');
  if (parts.length !== 3) return null;

  let header;
  let payload;
  let sigBytes;
  try {
    header = JSON.parse(textDecoder.decode(fromBase64Url(parts[0])));
    if (header?.alg !== 'HS256') return null;
    payload = JSON.parse(textDecoder.decode(fromBase64Url(parts[1])));
    sigBytes = fromBase64Url(parts[2]);
  } catch {
    return null;
  }

  const key = await importHmacKey(secret, ['verify']);
  const signingInput = `${parts[0]}.${parts[1]}`;
  const validSig = await crypto.subtle.verify(
    'HMAC',
    key,
    sigBytes,
    textEncoder.encode(signingInput)
  );

  if (!validSig) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload?.exp !== 'number' || payload.exp <= nowSec) {
    return null;
  }

  return payload;
}
