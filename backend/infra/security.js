function validateProductionConfig({ env = process.env, masterSecret, sessionSecret, adminApiKey, corsOrigins = [], logger }) {
  if (env.NODE_ENV !== 'production') return;
  const defaultSecret = 'SilkRoad_V42_Master_Secret_2026_!@#';
  if (!masterSecret || masterSecret === defaultSecret || String(masterSecret).length < 32) {
    throw new Error('生产环境 (NODE_ENV=production) 必须配置至少 32 位的独立 MASTER_SECRET');
  }
  if (!sessionSecret || sessionSecret === defaultSecret || String(sessionSecret).length < 32) {
    throw new Error('生产环境 (NODE_ENV=production) 必须配置至少 32 位的独立 SESSION_SECRET 或 MASTER_SECRET');
  }
  if (!adminApiKey || String(adminApiKey).length < 16) {
    throw new Error('生产环境 (NODE_ENV=production) 必须配置至少 16 位的 ADMIN_API_KEY');
  }
  if (!corsOrigins.length) {
    if (env.STRICT_CORS === '1') {
      throw new Error('已启用 STRICT_CORS=1，必须配置明确的 CORS_ORIGIN 允许域名列表');
    }
    logger?.warn('cors_origin_unrestricted', {
      msg: 'NODE_ENV=production 下未设置 CORS_ORIGIN，建议显式限制允许的前端域名'
    });
  }
}

function parseTrustProxy(raw) {
  if (raw === undefined || raw === null || raw === '' || raw === 'false') return false;
  if (raw === 'true') return true;
  if (/^\d+$/.test(String(raw).trim())) return Number(raw);
  return String(raw).trim();
}

function securityHeadersMiddleware(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (req.secure || req.get('x-forwarded-proto') === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
}

function extractWsProtocolToken(req) {
  const raw = req.headers['sec-websocket-protocol'];
  if (!raw || typeof raw !== 'string') return '';
  for (const part of raw.split(',').map((item) => item.trim())) {
    if (part.startsWith('bearer.')) return part.slice('bearer.'.length);
    if (part.startsWith('silkroad.auth.')) return part.slice('silkroad.auth.'.length);
  }
  return '';
}

function createRateLimiter({
  name,
  windowMs = 60_000,
  max = 60,
  keyGenerator = (req) => req.ip || req.socket?.remoteAddress || 'unknown',
  getRedis,
  onLimit,
}) {
  const buckets = new Map();
  const cleanupMs = Math.max(15_000, Math.min(windowMs, 60_000));
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of buckets) {
      if (entry.resetAt <= now) buckets.delete(key);
    }
  }, cleanupMs);
  timer.unref();

  function consumeLocal(bucketKey) {
    const now = Date.now();
    let entry = buckets.get(bucketKey);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(bucketKey, entry);
    }
    entry.count += 1;
    return { count: entry.count, ttlMs: Math.max(1, entry.resetAt - now) };
  }

  async function middleware(req, res, next) {
    if (process.env.RATE_LIMIT_DISABLED === '1' || max <= 0) return next();
    const rawKey = String(keyGenerator(req) || 'unknown');
    const bucketKey = `${name}:${rawKey}`;
    let hit;
    const redis = getRedis?.();
    if (redis && typeof redis.consumeRateLimit === 'function') {
      try {
        hit = await redis.consumeRateLimit(bucketKey, windowMs);
      } catch {
        hit = consumeLocal(bucketKey);
      }
    } else {
      hit = consumeLocal(bucketKey);
    }

    const ttlMs = hit.ttlMs > 0 ? hit.ttlMs : windowMs;
    const remaining = Math.max(0, max - hit.count);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil((Date.now() + ttlMs) / 1000)));

    if (hit.count > max) {
      const retryAfter = Math.max(1, Math.ceil(ttlMs / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      Promise.resolve(onLimit?.(req, rawKey, hit.count)).catch(() => {});
      return res.status(429).json({ code: 429, msg: '请求过于频繁，请稍后重试' });
    }
    next();
  }

  middleware.stop = () => {
    clearInterval(timer);
    buckets.clear();
  };

  return middleware;
}

module.exports = {
  validateProductionConfig,
  parseTrustProxy,
  securityHeadersMiddleware,
  extractWsProtocolToken,
  createRateLimiter,
};
