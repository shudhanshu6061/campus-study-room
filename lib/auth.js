const crypto = require('node:crypto');
const { getPool } = require('./db');
const { getUserRooms } = require('./rooms');
const {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  EMAIL_PATTERN
} = require('./config');
const {
  hashPassword,
  verifyPassword,
  hashToken,
  parseCookies,
  buildSessionCookie,
  buildCsrfCookie,
  ensureCsrfCookieHeader,
  reply,
  replyJson,
  readJson,
  getClientIp
} = require('./security');

function formatUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    avatarUrl: row.avatar_url || null,
    bio: row.bio || '',
    college: row.college || '',
    branch: row.branch || '',
    semester: row.semester || '',
    themePref: row.theme_pref || 'light',
    dailyGoalMinutes: Number(row.daily_goal_minutes || 120)
  };
}

async function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  await getPool().query(
    'INSERT INTO sessions(token_hash, user_id, expires_at, created_at) VALUES($1, $2, $3, $4)',
    [hashToken(token), userId, expiresAt, now]
  );
  return token;
}

async function getAuthenticatedUserByCookieHeader(cookieHeader) {
  const token = parseCookies(cookieHeader).get(SESSION_COOKIE);
  if (!token) return null;
  const now = Date.now();
  const { rows } = await getPool().query(
    `SELECT u.id, u.email, u.name, u.avatar_url, u.bio, u.college, u.branch, u.semester, u.theme_pref, u.daily_goal_minutes
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > $2`,
    [hashToken(token), now]
  );
  return formatUser(rows[0]);
}

async function getAuthenticatedUser(req) {
  return getAuthenticatedUserByCookieHeader(req.headers.cookie);
}

async function requireAuth(req, res) {
  const user = await getAuthenticatedUser(req);
  if (!user) {
    reply(res, 401, 'Please sign in to continue.');
    return null;
  }
  return user;
}

async function handleSignup(req, res, rateLimiter) {
  const ip = getClientIp(req);
  const limit = rateLimiter.check(`auth:signup:${ip}`, 10, 15 * 60 * 1000);
  if (!limit.allowed) {
    return reply(res, 429, `Too many signup attempts. Try again in ${limit.retryAfterSec}s.`, {
      'Retry-After': String(limit.retryAfterSec)
    });
  }

  const data = await readJson(req, res);
  if (data === null) return;
  const email = typeof data?.email === 'string' ? data.email.trim().toLowerCase() : '';
  const name = typeof data?.name === 'string' ? data.name.trim() : '';
  const password = typeof data?.password === 'string' ? data.password : '';

  if (!EMAIL_PATTERN.test(email) || email.length > 120) {
    return reply(res, 400, 'Enter a valid email address.');
  }
  if (!name || name.length > 32) {
    return reply(res, 400, 'Enter a display name (1–32 characters).');
  }
  if (password.length < 6 || password.length > 128) {
    return reply(res, 400, 'Password must be between 6 and 128 characters.');
  }

  const db = getPool();
  const existing = await db.query('SELECT id FROM users WHERE email = $1', [email]);
  if (existing.rows.length) {
    return reply(res, 409, 'An account with that email already exists.');
  }

  const userId = crypto.randomUUID();
  const now = Date.now();
  const passwordHash = await hashPassword(password);
  await db.query(
    'INSERT INTO users(id, email, name, password_hash, created_at, updated_at) VALUES($1, $2, $3, $4, $5, $6)',
    [userId, email, name, passwordHash, now, now]
  );

  const token = await createSession(userId);
  const csrfToken = crypto.randomBytes(24).toString('hex');
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  const user = formatUser({ id: userId, email, name });

  replyJson(
    res,
    201,
    { user },
    {
      'Set-Cookie': [
        buildSessionCookie(req, token, maxAgeSec),
        buildCsrfCookie(req, csrfToken, maxAgeSec)
      ]
    }
  );
}

async function handleLogin(req, res, rateLimiter) {
  const ip = getClientIp(req);
  const limit = rateLimiter.check(`auth:login:${ip}`, 15, 15 * 60 * 1000);
  if (!limit.allowed) {
    return reply(res, 429, `Too many login attempts. Try again in ${limit.retryAfterSec}s.`, {
      'Retry-After': String(limit.retryAfterSec)
    });
  }

  const data = await readJson(req, res);
  if (data === null) return;
  const email = typeof data?.email === 'string' ? data.email.trim().toLowerCase() : '';
  const password = typeof data?.password === 'string' ? data.password : '';

  if (!email || !password) {
    return reply(res, 400, 'Enter your email and password.');
  }

  const { rows } = await getPool().query(
    `SELECT id, email, name, password_hash, avatar_url, bio, college, branch, semester, theme_pref, daily_goal_minutes
     FROM users WHERE email = $1`,
    [email]
  );
  const record = rows[0];
  if (!record || !(await verifyPassword(password, record.password_hash))) {
    return reply(res, 401, 'Invalid email or password.');
  }

  const token = await createSession(record.id);
  const csrfToken = crypto.randomBytes(24).toString('hex');
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  const user = formatUser(record);

  replyJson(
    res,
    200,
    { user },
    {
      'Set-Cookie': [
        buildSessionCookie(req, token, maxAgeSec),
        buildCsrfCookie(req, csrfToken, maxAgeSec)
      ]
    }
  );
}

async function handleLogout(req, res) {
  const token = parseCookies(req.headers.cookie).get(SESSION_COOKIE);
  if (token) {
    await getPool().query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
  }
  res.writeHead(204, { 'Set-Cookie': buildSessionCookie(req, '', 0) });
  res.end();
}

async function handleMe(req, res, url) {
  const csrf = ensureCsrfCookieHeader(req);
  const extraHeaders = csrf.setCookie ? { 'Set-Cookie': csrf.setCookie } : {};
  const user = await getAuthenticatedUser(req);
  if (!user) return reply(res, 401, 'Not signed in.', extraHeaders);
  const includeRooms = url?.searchParams?.get('include') === 'rooms';
  if (includeRooms) {
    const rooms = await getUserRooms(user.id);
    return replyJson(res, 200, { user, rooms }, extraHeaders);
  }
  return replyJson(res, 200, { user }, extraHeaders);
}

module.exports = {
  formatUser,
  getAuthenticatedUserByCookieHeader,
  getAuthenticatedUser,
  requireAuth,
  handleSignup,
  handleLogin,
  handleLogout,
  handleMe
};
