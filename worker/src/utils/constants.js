export const ALLOWED_LANGUAGES = [
  'javascript',
  'python',
  'cpp',
  'java',
  'html',
  'css',
  'json',
  'markdown',
];

export const CURSOR_COLORS = [
  '#2563EB',
  '#DC2626',
  '#059669',
  '#D97706',
  '#7C3AED',
  '#DB2777',
  '#0891B2',
  '#EA580C',
  '#4F46E5',
  '#0D9488',
  '#E11D48',
  '#65A30D',
];

export const WS_TICKET_TTL_SECONDS = 60;

export function toBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function fromBase64Url(str) {
  const normalized = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const padding = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  const binary = atob(normalized + padding);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function randomToken(byteLength) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return toBase64Url(bytes);
}

export function pickRandomCursorColor() {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return CURSOR_COLORS[buf[0] % CURSOR_COLORS.length];
}

export function generateShareToken() {
  return randomToken(16);
}

export function generateWsTicket() {
  return randomToken(24);
}
