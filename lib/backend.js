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
        CREATE TABLE IF NOT EXISTS rooms (
          slug TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          created_at BIGINT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS messages (
          id BIGSERIAL PRIMARY KEY,
          room TEXT NOT NULL,
          author TEXT NOT NULL,
          body TEXT NOT NULL DEFAULT '',
          image TEXT,
          time BIGINT NOT NULL
        );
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
      await db.query(
        'INSERT INTO rooms(slug, name, created_at) VALUES($1, $2, $3) ON CONFLICT (slug) DO NOTHING',
        ['daa', 'DAA', 1]
      );
      await db.query(
        'INSERT INTO rooms(slug, name, created_at) VALUES($1, $2, $3) ON CONFLICT (slug) DO NOTHING',
        ['placement', 'Placement Prep', 2]
      );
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

function reply(res, status, message) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(message);
}

function replyJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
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

async function createRoom(req, res) {
  const data = await readJson(req, res);
  if (data === null) return;
  const name = typeof data?.name === 'string' && data.name.trim();
  if (!name || name.length > 40)
    return reply(res, 400, 'Enter a room name (1–40 characters).');
  const db = getPool();
  const existingByName = await db.query('SELECT slug, name FROM rooms WHERE lower(name) = lower($1)', [name]);
  if (existingByName.rows.length)
    return reply(res, 409, 'A room with that name already exists.');
  const baseSlug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!baseSlug)
    return reply(res, 400, 'Room name must include letters or numbers.');
  let slug = baseSlug;
  let suffix = 2;
  while ((await db.query('SELECT slug FROM rooms WHERE slug = $1', [slug])).rows.length) {
    slug = `${baseSlug}-${suffix++}`;
  }
  await db.query(
    'INSERT INTO rooms(slug, name, created_at) VALUES($1, $2, $3)',
    [slug, name, Date.now()]
  );
  replyJson(res, 201, { slug, name });
}

async function postMessage(room, req, res) {
  const data = await readJson(req, res);
  if (data === null) return;
  const author = typeof data?.author === 'string' ? data.author.trim() : '';
  const body = typeof data?.body === 'string' ? data.body.trim() : '';
  const hasImage = data?.image !== undefined && data?.image !== null && data?.image !== '';
  if (!author || author.length > 32 || body.length > 1000 || (!body && !hasImage))
    return reply(res, 400, 'Enter a name and a message or image within the limits.');
  let image = null;
  if (hasImage) {
    image = await saveImage(data.image);
    if (!image) return reply(res, 400, 'Invalid image (PNG, JPEG, GIF, or WebP up to 3 MB).');
  }
  const time = Date.now();
  const { rows } = await getPool().query(
    'INSERT INTO messages(room, author, body, image, time) VALUES($1, $2, $3, $4, $5) RETURNING id',
    [room, author, body, image, time]
  );
  replyJson(res, 201, { id: Number(rows[0].id), room, author, body, image, time });
}

async function syncRoom(room, url, res) {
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
  const roomsRes = await db.query('SELECT slug, name FROM rooms ORDER BY created_at ASC, slug ASC');
  const messages = (after > 0 ? msgRes.rows : msgRes.rows.reverse()).map(formatMessage);
  replyJson(res, 200, {
    rooms: roomsRes.rows,
    messages,
    count: countRes.rows[0]?.count || 0
  });
}

async function handleApi(req, res) {
  try {
    await ensureDb();
    const url = new URL(req.url, 'http://localhost');
    const db = getPool();

    const uploadMatch = req.method === 'GET' && url.pathname.match(uploadPattern);
    if (uploadMatch) {
      const { rows } = await db.query('SELECT mime, data FROM uploads WHERE filename = $1', [uploadMatch[1]]);
      if (!rows.length) return reply(res, 404, 'Image not found.');
      res.writeHead(200, { 'Content-Type': rows[0].mime, 'Cache-Control': 'public, max-age=31536000, immutable' });
      return res.end(rows[0].data);
    }

    if (url.pathname === '/rooms' && req.method === 'GET') {
      const { rows } = await db.query('SELECT slug, name FROM rooms ORDER BY created_at ASC, slug ASC');
      return replyJson(res, 200, rows);
    }
    if (url.pathname === '/rooms' && req.method === 'POST') return await createRoom(req, res);

    const room = url.searchParams.get('room');
    if (!room) return reply(res, 404, 'Unknown room.');
    const roomCheck = await db.query('SELECT slug FROM rooms WHERE slug = $1', [room]);
    if (!roomCheck.rows.length) return reply(res, 404, 'Unknown room.');

    if (url.pathname === '/sync' && req.method === 'GET') return await syncRoom(room, url, res);
    if (url.pathname === '/messages' && req.method === 'POST') return await postMessage(room, req, res);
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

module.exports = { handleApi, ensureDb, getPool };
