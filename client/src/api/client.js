import axios from 'axios';

export const TOKEN_STORAGE_KEY = 'codesync_token';
export const AUTH_EXPIRED_EVENT = 'codesync:auth-expired';

const rawApiUrl = (import.meta.env.VITE_API_URL || 'http://localhost:5000').trim();
export const API_BASE_URL = rawApiUrl.replace(/\/+$/, '');

/**
 * Derives the WebSocket base URL from VITE_WS_URL or falls back to converting VITE_API_URL + /ws.
 * @returns {string}
 */
export function getWsBaseUrl() {
  const configuredWs = import.meta.env.VITE_WS_URL?.trim();
  if (configuredWs) {
    return configuredWs.replace(/\/+$/, '');
  }

  const wsOrigin = API_BASE_URL.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
  return `${wsOrigin}/ws`;
}

export const WS_BASE_URL = getWsBaseUrl();

export function getStoredToken() {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token) {
  try {
    if (token) {
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
    }
  } catch {
    // Ignore storage quota / private-mode restrictions
  }
}

export function clearStoredToken() {
  try {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

api.interceptors.request.use((config) => {
  const token = getStoredToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error?.response?.status;
    const requestUrl = String(error?.config?.url || '');
    const isAuthCredentialRequest =
      requestUrl.includes('/api/auth/login') || requestUrl.includes('/api/auth/register');

    if (status === 401 && !isAuthCredentialRequest) {
      clearStoredToken();
      window.dispatchEvent(new CustomEvent(AUTH_EXPIRED_EVENT));

      const isAuthMe = requestUrl.includes('/api/auth/me');
      const currentPath = window.location.pathname;
      if (!isAuthMe && currentPath !== '/login' && currentPath !== '/register') {
        const target = `${window.location.pathname}${window.location.search}`;
        window.location.assign(`/login?redirect=${encodeURIComponent(target)}`);
      }
    }

    return Promise.reject(error);
  }
);

export function getApiErrorMessage(error, fallback = 'Something went wrong. Please try again.') {
  return error?.response?.data?.error || error?.message || fallback;
}

export default api;
