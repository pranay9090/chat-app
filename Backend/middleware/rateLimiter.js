// Lightweight in-memory rate limiter for auth endpoints
const attempts = new Map();

export const createRateLimiter = ({ windowMs = 15 * 60 * 1000, max = 20 } = {}) => {
  // Periodically prune expired IP buckets
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of attempts.entries()) {
      if (now >= entry.resetAt) {
        attempts.delete(key);
      }
    }
  }, windowMs);
  cleanupTimer.unref?.();

  return (req, res, next) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `${req.baseUrl}${req.path}:${ip}`;
    const now = Date.now();
    const entry = attempts.get(key);

    if (!entry || now >= entry.resetAt) {
      attempts.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }

    if (entry.count >= max) {
      return res.status(429).json({
        message: 'Too many attempts, please try again later',
      });
    }

    entry.count += 1;
    return next();
  };
};
