const crypto = require('node:crypto');
const { promisify } = require('node:util');
const {
  SESSION_COOKIE,
  CSRF_COOKIE,
  MAX_IMAGE_BYTES,
  MAX_JSON_BYTES,
  IMAGE_TYPES
} = require('./config');

const scryptAsync = promisify(crypto.scrypt);

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scryptAsync(password, salt, 64);
  return `${salt}:${derived.toString('hex')}`;
}

async function verifyPassword(password, storedHash) {
  const parts = typeof storedHash === 'string' ? storedHash.split(':') : [];
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const expected = Buffer.from(expectedHex, 'hex');
  const derived = await scryptAsync(password, salt, 64);
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function parseCookies(header) {
  const cookies = new Map();
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try { cookies.set(key, decodeURIComponent(val)); }
    catch { cookies.set(key, val); }
  }
  return cookies;
}

function isHttpsRequest(req) {
  return req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket?.encrypted);
}

function buildSessionCookie(req, token, maxAgeSeconds) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`
  ];
  if (isHttpsRequest(req)) parts.push('Secure');
  return parts.join('; ');
}

function buildCsrfCookie(req, token, maxAgeSeconds = 30 * 24 * 60 * 60) {
  const parts = [
    `${CSRF_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`
  ];
  if (isHttpsRequest(req)) parts.push('Secure');
  return parts.join('; ');
}

function ensureCsrfCookieHeader(req) {
  const cookies = parseCookies(req.headers.cookie);
  const existing = cookies.get(CSRF_COOKIE);
  if (existing && existing.length >= 32) {
    return { token: existing, setCookie: null };
  }
  const token = crypto.randomBytes(24).toString('hex');
  return { token, setCookie: buildCsrfCookie(req, token) };
}

function getSecurityHeaders(isHtml = false) {
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
  };
  if (isHtml) {
    headers['Content-Security-Policy'] = [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      "img-src 'self' data: blob:",
      "connect-src 'self' ws: wss:",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'"
    ].join('; ');
  }
  return headers;
}

function isSameOriginHeader(headerValue, expectedHost) {
  if (!headerValue || !expectedHost) return true;
  try {
    const parsed = new URL(headerValue);
    return parsed.host === expectedHost;
  } catch {
    return false;
  }
}

function verifyCsrf(req) {
  const method = req.method || 'GET';
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return { ok: true };
  }

  const host = req.headers.host;
  if (req.headers.origin && !isSameOriginHeader(req.headers.origin, host)) {
    return { ok: false, reason: 'Cross-origin request rejected.' };
  }
  if (!req.headers.origin && req.headers.referer && !isSameOriginHeader(req.headers.referer, host)) {
    return { ok: false, reason: 'Invalid referer origin.' };
  }

  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies.get(CSRF_COOKIE) || '';
  const headerToken = typeof req.headers['x-csrf-token'] === 'string' ? req.headers['x-csrf-token'] : '';

  if (!cookieToken || !headerToken) {
    return { ok: false, reason: 'Missing CSRF token. Refresh the page and try again.' };
  }

  const a = Buffer.from(cookieToken);
  const b = Buffer.from(headerToken);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: 'Invalid CSRF token. Refresh the page and try again.' };
  }

  return { ok: true };
}

class RateLimiter {
  constructor() {
    this.buckets = new Map();
    this.timer = setInterval(() => this.prune(), 60_000);
    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  check(key, limit, windowMs) {
    const now = Date.now();
    const entry = this.buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + windowMs });
      return { allowed: true, remaining: limit - 1, retryAfterSec: Math.ceil(windowMs / 1000) };
    }
    entry.count += 1;
    if (entry.count > limit) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
      };
    }
    return {
      allowed: true,
      remaining: Math.max(0, limit - entry.count),
      retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
    };
  }

  prune() {
    const now = Date.now();
    for (const [key, entry] of this.buckets) {
      if (entry.resetAt <= now) {
        this.buckets.delete(key);
      }
    }
  }

  destroy() {
    clearInterval(this.timer);
    this.buckets.clear();
  }
}

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function hasValidImageMagicBytes(mime, buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return false;
  switch (mime) {
    case 'image/png':
      return (
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47 &&
        buffer[4] === 0x0d &&
        buffer[5] === 0x0a &&
        buffer[6] === 0x1a &&
        buffer[7] === 0x0a
      );
    case 'image/jpeg':
      return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    case 'image/gif':
      return (
        buffer[0] === 0x47 &&
        buffer[1] === 0x49 &&
        buffer[2] === 0x46 &&
        buffer[3] === 0x38
      );
    case 'image/webp':
      return (
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WEBP'
      );
    default:
      return false;
  }
}

function parseImageDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const match = dataUrl.match(/^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return { error: 'Unsupported image format.' };
  const typeInfo = IMAGE_TYPES.get(match[1]);
  if (!typeInfo) return { error: 'Unsupported image MIME type.' };
  const buffer = Buffer.from(match[2], 'base64');
  if (!buffer.length || buffer.length > MAX_IMAGE_BYTES) {
    return { error: 'Image must be 3 MB or smaller.' };
  }
  if (!hasValidImageMagicBytes(typeInfo[1], buffer)) {
    return { error: 'File contents do not match the declared image format.' };
  }
  return { ext: typeInfo[0], mime: typeInfo[1], buffer };
}

function reply(res, status, message, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    ...getSecurityHeaders(false),
    ...extraHeaders
  });
  res.end(message);
}

function replyJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...getSecurityHeaders(false),
    ...extraHeaders
  });
  res.end(JSON.stringify(data));
}

async function readJson(req, res) {
  if (req.body && typeof req.body === 'object') return req.body;
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buf.length;
    if (bytes > MAX_JSON_BYTES) {
      reply(res, 413, 'Payload too large.');
      return null;
    }
    chunks.push(buf);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    reply(res, 400, 'Expected JSON.');
    return null;
  }
}

module.exports = {
  hashPassword,
  verifyPassword,
  hashToken,
  parseCookies,
  buildSessionCookie,
  buildCsrfCookie,
  ensureCsrfCookieHeader,
  getSecurityHeaders,
  verifyCsrf,
  RateLimiter,
  getClientIp,
  parseImageDataUrl,
  reply,
  replyJson,
  readJson
};
