// Decode JWT payload and verify token has not expired; clear invalid tokens
export const hasValidToken = () => {
  const token = localStorage.getItem('token');
  if (!token || typeof token !== 'string') return false;

  try {
    const parts = token.split('.');
    if (parts.length !== 3) {
      localStorage.removeItem('token');
      localStorage.removeItem('user');
      return false;
    }

    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(base64));
    if (typeof payload.exp === 'number' && payload.exp * 1000 <= Date.now()) {
      localStorage.removeItem('token');
      localStorage.removeItem('user');
      return false;
    }

    return Boolean(payload.id);
  } catch {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    return false;
  }
};

// Safely parse stored user profile from localStorage
export const readStoredUser = () => {
  try {
    const raw = localStorage.getItem('user');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && parsed._id ? parsed : null;
  } catch {
    return null;
  }
};

// Hydrate session user from localStorage or GET /api/auth/me; clear session if invalid
export const hydrateSessionUser = async (options = {}) => {
  if (!hasValidToken()) {
    return { status: 'unauthenticated', user: null };
  }

  const stored = readStoredUser();
  if (stored) {
    return { status: 'ok', user: stored };
  }

  try {
    let user;
    if (typeof options.fetchMe === 'function') {
      user = await options.fetchMe();
    } else {
      const { default: api } = await import('../api/api.js');
      const res = await api.get('/auth/me');
      user = res.data?.user || null;
    }

    if (user && typeof user === 'object' && user._id) {
      localStorage.setItem('user', JSON.stringify(user));
      return { status: 'ok', user };
    }
  } catch {
    // Fall through to unauthenticated cleanup
  }

  localStorage.removeItem('token');
  localStorage.removeItem('user');
  return { status: 'unauthenticated', user: null };
};
