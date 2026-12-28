export const SUPPORTED_LANGUAGES = [
  { value: 'javascript', label: 'JavaScript', extension: 'js', badgeClass: 'text-amber-300 bg-amber-500/10 border-amber-500/25' },
  { value: 'python', label: 'Python', extension: 'py', badgeClass: 'text-cyan-300 bg-cyan-500/10 border-cyan-500/25' },
  { value: 'cpp', label: 'C++', extension: 'cpp', badgeClass: 'text-indigo-300 bg-indigo-500/10 border-indigo-500/25' },
  { value: 'java', label: 'Java', extension: 'java', badgeClass: 'text-orange-300 bg-orange-500/10 border-orange-500/25' },
  { value: 'html', label: 'HTML', extension: 'html', badgeClass: 'text-rose-300 bg-rose-500/10 border-rose-500/25' },
  { value: 'css', label: 'CSS', extension: 'css', badgeClass: 'text-sky-300 bg-sky-500/10 border-sky-500/25' },
  { value: 'json', label: 'JSON', extension: 'json', badgeClass: 'text-emerald-300 bg-emerald-500/10 border-emerald-500/25' },
  { value: 'markdown', label: 'Markdown', extension: 'md', badgeClass: 'text-zinc-300 bg-zinc-500/15 border-zinc-500/30' },
];

export function getLanguageMeta(language) {
  return (
    SUPPORTED_LANGUAGES.find((lang) => lang.value === language) || {
      value: language || 'javascript',
      label: language || 'JavaScript',
      extension: 'txt',
      badgeClass: 'text-zinc-300 bg-zinc-500/15 border-zinc-500/30',
    }
  );
}

/**
 * Validates and extracts a relative in-app redirect path from query params.
 * Prevents open redirects by rejecting protocol-relative or external URLs.
 * @param {string} search
 * @returns {string}
 */
export function getSafeRedirectPath(search) {
  const params = new URLSearchParams(search || '');
  const rawRedirect = params.get('redirect');
  if (!rawRedirect) return '/';

  if (rawRedirect.startsWith('/') && !rawRedirect.startsWith('//') && !rawRedirect.startsWith('/\\')) {
    return rawRedirect;
  }

  return '/';
}

/**
 * Extracts a share token from either a pasted join URL or a raw token string.
 * @param {string} input
 * @returns {string}
 */
export function extractShareToken(input) {
  const trimmed = String(input || '').trim();
  if (!trimmed) return '';

  const joinMatch = trimmed.match(/\/join\/([^/?#]+)/i);
  if (joinMatch?.[1]) {
    return joinMatch[1].trim();
  }

  return trimmed.replace(/^\/+|\/+$/g, '');
}

/**
 * Formats an ISO timestamp into a concise relative string.
 * @param {string} isoDate
 * @returns {string}
 */
export function formatRelativeTime(isoDate) {
  if (!isoDate) return '';
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return '';

  const diffSeconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSeconds < 60) return 'Just now';
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) return `${diffMinutes}m ago`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) return `${diffDays}d ago`;

  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
