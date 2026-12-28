import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import api, {
  AUTH_EXPIRED_EVENT,
  clearStoredToken,
  getStoredToken,
  setStoredToken,
} from '../api/client.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [token, setToken] = useState(() => getStoredToken());
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(() => Boolean(getStoredToken()));

  useEffect(() => {
    const handleAuthExpired = () => {
      setToken(null);
      setUser(null);
      setLoading(false);
    };

    window.addEventListener(AUTH_EXPIRED_EVENT, handleAuthExpired);
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, handleAuthExpired);
  }, []);

  useEffect(() => {
    let cancelled = false;

    if (!token) {
      setUser(null);
      setLoading(false);
      return undefined;
    }

    if (user) {
      setLoading(false);
      return undefined;
    }

    setLoading(true);
    api
      .get('/api/auth/me')
      .then((res) => {
        if (cancelled) return;
        setUser(res.data.user);
      })
      .catch(() => {
        if (cancelled) return;
        clearStoredToken();
        setToken(null);
        setUser(null);
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [token, user]);

  const login = useCallback(async ({ email, password }) => {
    const res = await api.post('/api/auth/login', { email, password });
    setStoredToken(res.data.token);
    setUser(res.data.user);
    setToken(res.data.token);
    setLoading(false);
    return res.data.user;
  }, []);

  const register = useCallback(async ({ name, email, password }) => {
    const res = await api.post('/api/auth/register', { name, email, password });
    setStoredToken(res.data.token);
    setUser(res.data.user);
    setToken(res.data.token);
    setLoading(false);
    return res.data.user;
  }, []);

  const logout = useCallback(async () => {
    try {
      if (getStoredToken()) {
        await api.post('/api/auth/logout');
      }
    } catch {
      // Clear local session even if server token already expired
    } finally {
      clearStoredToken();
      setToken(null);
      setUser(null);
      setLoading(false);
    }
  }, []);

  const value = useMemo(
    () => ({
      user,
      token,
      loading,
      login,
      register,
      logout,
    }),
    [user, token, loading, login, register, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside an AuthProvider');
  }
  return ctx;
}
