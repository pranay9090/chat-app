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
