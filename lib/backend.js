const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Pool } = require('pg');

for (const file of ['.env.local', '.env']) {
  const envPath = path.join(process.cwd(), file);
  if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envPath);
  }
}

let pool;
let dbReady;

function getPool() {
  if (!process.env.DATABASE_URL) {
    throw new Error('Missing DATABASE_URL environment variable.');
  }
  if (!pool) {
    pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 10 });
  }
  return pool;
}

async function ensureDb() {
  if (!dbReady) {
    dbReady = (async () => {
      const db = getPool();
      await db.query(`
        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          email TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          password_hash TEXT NOT NULL,
          created_at BIGINT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sessions (
          token_hash TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          expires_at BIGINT NOT NULL,
          created_at BIGINT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);
        CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions (expires_at);
        CREATE TABLE IF NOT EXISTS rooms (
          slug TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          created_at BIGINT NOT NULL
        );
        ALTER TABLE rooms ADD COLUMN IF NOT EXISTS owner_id TEXT;
        ALTER TABLE rooms ADD COLUMN IF NOT EXISTS invite_code TEXT;
        CREATE UNIQUE INDEX IF NOT EXISTS rooms_invite_code_idx ON rooms (invite_code) WHERE invite_code IS NOT NULL;
        CREATE TABLE IF NOT EXISTS room_members (
          room_slug TEXT NOT NULL REFERENCES rooms(slug) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          joined_at BIGINT NOT NULL,
          PRIMARY KEY (room_slug, user_id)
        );
        CREATE INDEX IF NOT EXISTS room_members_user_idx ON room_members (user_id, joined_at ASC);
        CREATE TABLE IF NOT EXISTS messages (
          id BIGSERIAL PRIMARY KEY,
          room TEXT NOT NULL,
          author TEXT NOT NULL,
          body TEXT NOT NULL DEFAULT '',
          image TEXT,
          time BIGINT NOT NULL
        );
        ALTER TABLE messages ADD COLUMN IF NOT EXISTS user_id TEXT;
        CREATE INDEX IF NOT EXISTS messages_room_id_idx ON messages (room, id DESC);
        CREATE TABLE IF NOT EXISTS uploads (
          filename TEXT PRIMARY KEY,
          mime TEXT NOT NULL,
          data BYTEA NOT NULL,
          created_at BIGINT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS presence (
          room TEXT NOT NULL,
          client_id TEXT NOT NULL,
          last_seen BIGINT NOT NULL,
          PRIMARY KEY (room, client_id)
        );
      `);
    })().catch(err => {
      dbReady = null;
      throw err;
    });
  }
  return dbReady;
}

const imageTypes = new Map([
  ['image/png', ['png', 'image/png']],
  ['image/jpeg', ['jpg', 'image/jpeg']],
  ['image/gif', ['gif', 'image/gif']],
  ['image/webp', ['webp', 'image/webp']]
]);
const uploadPattern = /^\/uploads\/([0-9a-f-]{36}\.(png|jpg|gif|webp))$/;
const maxImageBytes = 3 * 1024 * 1024;
const maxJsonBytes = 8 * 1024 * 1024;
const PRESENCE_TTL_MS = 15000;
const SESSION_COOKIE = 'csr_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function formatMessage(row) {
  return {
    id: Number(row.id),
    room: row.room,
    author: row.author,
    body: row.body,
    image: row.image,
    time: Number(row.time)
  };
}

function reply(res, status, message, extraHeaders = {}) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', ...extraHeaders });
  res.end(message);
}

function replyJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(JSON.stringify(data));
}

async function readJson(req, res) {
  if (req.body && typeof req.body === 'object') return req.body;
  let raw = '';
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > maxJsonBytes) { reply(res, 413, 'Payload too large.'); return null; }
    raw += chunk.toString('latin1');
  }
  try { return JSON.parse(Buffer.from(raw, 'latin1').toString('utf8')); }
  catch { reply(res, 400, 'Expected JSON.'); return null; }
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  const parts = typeof storedHash === 'string' ? storedHash.split(':') : [];
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function parseCookies(req) {
  const header = req.headers.cookie;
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

function buildSessionCookie(req, token, maxAgeSeconds) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`
  ];
  const isHttps = req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket?.encrypted);
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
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

async function getAuthenticatedUser(req) {
  const token = parseCookies(req).get(SESSION_COOKIE);
  if (!token) return null;
  const now = Date.now();
  const { rows } = await getPool().query(
    `SELECT u.id, u.email, u.name
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > $2`,
    [hashToken(token), now]
  );
  return rows[0] || null;
}

async function requireAuth(req, res) {
  const user = await getAuthenticatedUser(req);
  if (!user) {
    reply(res, 401, 'Please sign in to continue.');
    return null;
  }
  return user;
}

async function handleSignup(req, res) {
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

  const user = { id: crypto.randomUUID(), email, name };
  const passwordHash = hashPassword(password);
  await db.query(
    'INSERT INTO users(id, email, name, password_hash, created_at) VALUES($1, $2, $3, $4, $5)',
    [user.id, user.email, user.name, passwordHash, Date.now()]
  );

  const token = await createSession(user.id);
  replyJson(res, 201, { user }, { 'Set-Cookie': buildSessionCookie(req, token, Math.floor(SESSION_TTL_MS / 1000)) });
}

async function handleLogin(req, res) {
  const data = await readJson(req, res);
  if (data === null) return;
  const email = typeof data?.email === 'string' ? data.email.trim().toLowerCase() : '';
  const password = typeof data?.password === 'string' ? data.password : '';

  if (!email || !password) {
    return reply(res, 400, 'Enter your email and password.');
  }

  const { rows } = await getPool().query(
    'SELECT id, email, name, password_hash FROM users WHERE email = $1',
    [email]
  );
  const record = rows[0];
  if (!record || !verifyPassword(password, record.password_hash)) {
    return reply(res, 401, 'Invalid email or password.');
  }

  const token = await createSession(record.id);
  const user = { id: record.id, email: record.email, name: record.name };
  replyJson(res, 200, { user }, { 'Set-Cookie': buildSessionCookie(req, token, Math.floor(SESSION_TTL_MS / 1000)) });
}

async function handleLogout(req, res) {
  const token = parseCookies(req).get(SESSION_COOKIE);
  if (token) {
    await getPool().query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
  }
  res.writeHead(204, { 'Set-Cookie': buildSessionCookie(req, '', 0) });
  res.end();
}

async function handleMe(req, res) {
  const user = await getAuthenticatedUser(req);
  if (!user) return reply(res, 401, 'Not signed in.');
  return replyJson(res, 200, { user });
}

async function saveImage(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const match = dataUrl.match(/^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return false;
  const typeInfo = imageTypes.get(match[1]);
  if (!typeInfo) return false;
  const buffer = Buffer.from(match[2], 'base64');
  if (!buffer.length || buffer.length > maxImageBytes) return false;
  const filename = `${crypto.randomUUID()}.${typeInfo[0]}`;
  await getPool().query(
    'INSERT INTO uploads(filename, mime, data, created_at) VALUES($1, $2, $3, $4)',
    [filename, typeInfo[1], buffer, Date.now()]
  );
  return `/uploads/${filename}`;
}

async function getUserRooms(userId) {
  const { rows } = await getPool().query(
    `SELECT r.slug, r.name, r.invite_code AS "inviteCode", (r.owner_id = $1) AS "isOwner"
     FROM room_members rm
     JOIN rooms r ON r.slug = rm.room_slug
     WHERE rm.user_id = $1
     ORDER BY rm.joined_at ASC, r.slug ASC`,
    [userId]
  );
  return rows;
}

async function createRoom(req, res, user) {
  const data = await readJson(req, res);
  if (data === null) return;
  const name = typeof data?.name === 'string' && data.name.trim();
  if (!name || name.length > 40)
    return reply(res, 400, 'Enter a room name (1–40 characters).');
  const db = getPool();
  const existingByName = await db.query(
    `SELECT r.slug
     FROM room_members rm
     JOIN rooms r ON r.slug = rm.room_slug
     WHERE rm.user_id = $1 AND lower(r.name) = lower($2)`,
    [user.id, name]
  );
  if (existingByName.rows.length)
    return reply(res, 409, 'You already have a room with that name.');
  const baseSlug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!baseSlug)
    return reply(res, 400, 'Room name must include letters or numbers.');
  let slug = baseSlug;
  let suffix = 2;
  while ((await db.query('SELECT slug FROM rooms WHERE slug = $1', [slug])).rows.length) {
    slug = `${baseSlug}-${suffix++}`;
  }
  const inviteCode = crypto.randomBytes(8).toString('hex');
  const now = Date.now();
  await db.query(
    'INSERT INTO rooms(slug, name, created_at, owner_id, invite_code) VALUES($1, $2, $3, $4, $5)',
    [slug, name, now, user.id, inviteCode]
  );
  await db.query(
    'INSERT INTO room_members(room_slug, user_id, joined_at) VALUES($1, $2, $3)',
    [slug, user.id, now]
  );
  replyJson(res, 201, { slug, name, inviteCode, isOwner: true });
}

async function joinRoom(req, res, user) {
  const data = await readJson(req, res);
  if (data === null) return;
  const inviteCode = typeof data?.inviteCode === 'string' ? data.inviteCode.trim() : '';
  if (!inviteCode) {
    return reply(res, 400, 'Missing room invite code.');
  }
  const db = getPool();
  const { rows } = await db.query(
    'SELECT slug, name, owner_id, invite_code FROM rooms WHERE invite_code = $1',
    [inviteCode]
  );
  const room = rows[0];
  if (!room) {
    return reply(res, 404, 'This room link is invalid or no longer exists.');
  }
  await db.query(
    'INSERT INTO room_members(room_slug, user_id, joined_at) VALUES($1, $2, $3) ON CONFLICT (room_slug, user_id) DO NOTHING',
    [room.slug, user.id, Date.now()]
  );
  replyJson(res, 200, {
    slug: room.slug,
    name: room.name,
    inviteCode: room.invite_code,
    isOwner: room.owner_id === user.id
  });
}

async function deleteRoom(roomSlug, res, user) {
  if (!roomSlug) return reply(res, 400, 'Missing room.');
  const db = getPool();
  const { rows } = await db.query(
    `SELECT r.slug, r.owner_id, (rm.user_id IS NOT NULL) AS is_member
     FROM rooms r
     LEFT JOIN room_members rm ON rm.room_slug = r.slug AND rm.user_id = $2
     WHERE r.slug = $1`,
    [roomSlug, user.id]
  );
  const record = rows[0];
  if (!record) return reply(res, 404, 'Room not found.');
  if (!record.is_member && record.owner_id !== user.id) {
    return reply(res, 403, 'You do not have access to this room.');
  }
  if (record.owner_id === user.id) {
    await db.query('DELETE FROM messages WHERE room = $1', [roomSlug]);
    await db.query('DELETE FROM presence WHERE room = $1', [roomSlug]);
    await db.query('DELETE FROM rooms WHERE slug = $1', [roomSlug]);
    return replyJson(res, 200, { deleted: true, slug: roomSlug });
  }
  await db.query('DELETE FROM room_members WHERE room_slug = $1 AND user_id = $2', [roomSlug, user.id]);
  return replyJson(res, 200, { left: true, slug: roomSlug });
}

async function postMessage(room, req, res, user) {
  const data = await readJson(req, res);
  if (data === null) return;
  const body = typeof data?.body === 'string' ? data.body.trim() : '';
  const hasImage = data?.image !== undefined && data?.image !== null && data?.image !== '';
  if (body.length > 1000 || (!body && !hasImage))
    return reply(res, 400, 'Enter a message or image within the limits.');
  let image = null;
  if (hasImage) {
    image = await saveImage(data.image);
    if (!image) return reply(res, 400, 'Invalid image (PNG, JPEG, GIF, or WebP up to 3 MB).');
  }
  const time = Date.now();
  const { rows } = await getPool().query(
    'INSERT INTO messages(room, user_id, author, body, image, time) VALUES($1, $2, $3, $4, $5, $6) RETURNING id',
    [room, user.id, user.name, body, image, time]
  );
  replyJson(res, 201, { id: Number(rows[0].id), room, author: user.name, body, image, time });
}

async function syncRoom(room, url, res, user) {
  const db = getPool();
  const now = Date.now();
  const clientId = url.searchParams.get('clientId');
  const after = Number(url.searchParams.get('after')) || 0;

  if (clientId && clientId.length <= 64) {
    await db.query(
      'INSERT INTO presence(room, client_id, last_seen) VALUES($1, $2, $3) ON CONFLICT (room, client_id) DO UPDATE SET last_seen = EXCLUDED.last_seen',
      [room, clientId, now]
    );
  }
  await db.query('DELETE FROM presence WHERE last_seen < $1', [now - PRESENCE_TTL_MS]);
  const countRes = await db.query('SELECT COUNT(*)::int AS count FROM presence WHERE room = $1', [room]);
  const msgRes = after > 0
    ? await db.query(
        'SELECT id, room, author, body, image, time FROM messages WHERE room = $1 AND id > $2 ORDER BY id ASC LIMIT 100',
        [room, after]
      )
    : await db.query(
        'SELECT id, room, author, body, image, time FROM messages WHERE room = $1 ORDER BY id DESC LIMIT 100',
        [room]
      );
  const rooms = await getUserRooms(user.id);
  const messages = (after > 0 ? msgRes.rows : msgRes.rows.reverse()).map(formatMessage);
  replyJson(res, 200, {
    rooms,
    messages,
    count: countRes.rows[0]?.count || 0
  });
}

async function handleApi(req, res) {
  try {
    await ensureDb();
    const url = new URL(req.url, 'http://localhost');
    const db = getPool();

    if (url.pathname === '/auth/me' && req.method === 'GET') return await handleMe(req, res);
    if (url.pathname === '/auth/signup' && req.method === 'POST') return await handleSignup(req, res);
    if (url.pathname === '/auth/login' && req.method === 'POST') return await handleLogin(req, res);
    if (url.pathname === '/auth/logout' && req.method === 'POST') return await handleLogout(req, res);

    const user = await requireAuth(req, res);
    if (!user) return;

    const uploadMatch = req.method === 'GET' && url.pathname.match(uploadPattern);
    if (uploadMatch) {
      const { rows } = await db.query('SELECT mime, data FROM uploads WHERE filename = $1', [uploadMatch[1]]);
      if (!rows.length) return reply(res, 404, 'Image not found.');
      res.writeHead(200, { 'Content-Type': rows[0].mime, 'Cache-Control': 'private, max-age=31536000, immutable' });
      return res.end(rows[0].data);
    }

    if (url.pathname === '/rooms' && req.method === 'GET') {
      return replyJson(res, 200, await getUserRooms(user.id));
    }
    if (url.pathname === '/rooms' && req.method === 'POST') return await createRoom(req, res, user);
    if (url.pathname === '/rooms' && req.method === 'DELETE') return await deleteRoom(url.searchParams.get('room'), res, user);
    if (url.pathname === '/rooms/join' && req.method === 'POST') return await joinRoom(req, res, user);

    const room = url.searchParams.get('room');
    if (!room) return reply(res, 404, 'Unknown room.');
    const memberCheck = await db.query(
      'SELECT room_slug FROM room_members WHERE room_slug = $1 AND user_id = $2',
      [room, user.id]
    );
    if (!memberCheck.rows.length) return reply(res, 403, 'You do not have access to this room.');

    if (url.pathname === '/sync' && req.method === 'GET') return await syncRoom(room, url, res, user);
    if (url.pathname === '/messages' && req.method === 'POST') return await postMessage(room, req, res, user);
    if (url.pathname === '/presence' && (req.method === 'DELETE' || req.method === 'POST')) {
      const clientId = url.searchParams.get('clientId');
      if (clientId) await db.query('DELETE FROM presence WHERE room = $1 AND client_id = $2', [room, clientId]);
      return reply(res, 204, '');
    }

    return reply(res, 404, 'Unknown route.');
  } catch (error) {
    console.error(error);
    if (!res.headersSent) reply(res, 500, 'Server error.'); else res.end();
  }
}

module.exports = { handleApi, ensureDb };
