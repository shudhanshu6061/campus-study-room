const { ensureDb, getPool } = require('./db');
const { UPLOAD_PATTERN } = require('./config');
const {
  verifyCsrf,
  RateLimiter,
  getClientIp,
  reply,
  replyJson,
  readJson
} = require('./security');
const {
  requireAuth,
  handleSignup,
  handleLogin,
  handleLogout,
  handleMe
} = require('./auth');
const {
  getUserRooms,
  requireRoomMember,
  getRoomMembers,
  markRoomRead,
  createRoom,
  joinRoom,
  deleteRoom
} = require('./rooms');
const { getMessages, saveMessage } = require('./messages');

const defaultRateLimiter = new RateLimiter();

function createApiHandler(options = {}) {
  const rateLimiter = options.rateLimiter || defaultRateLimiter;
  const getRealtime = typeof options.getRealtime === 'function' ? options.getRealtime : () => null;

  return async function handleApi(req, res) {
    try {
      await ensureDb();
      const url = new URL(req.url, 'http://localhost');
      const db = getPool();
      const realtime = getRealtime();

      if (url.pathname === '/health' && req.method === 'GET') {
        await db.query('SELECT 1');
        return replyJson(res, 200, { ok: true });
      }

      if (url.pathname === '/auth/me' && req.method === 'GET') {
        return await handleMe(req, res);
      }

      const csrf = verifyCsrf(req);
      if (!csrf.ok) {
        return reply(res, 403, csrf.reason);
      }

      if (url.pathname === '/auth/signup' && req.method === 'POST') {
        return await handleSignup(req, res, rateLimiter);
      }
      if (url.pathname === '/auth/login' && req.method === 'POST') {
        return await handleLogin(req, res, rateLimiter);
      }
      if (url.pathname === '/auth/logout' && req.method === 'POST') {
        return await handleLogout(req, res);
      }

      const user = await requireAuth(req, res);
      if (!user) return;

      const uploadMatch = req.method === 'GET' && url.pathname.match(UPLOAD_PATTERN);
      if (uploadMatch) {
        const filename = uploadMatch[1];
        const { rows } = await db.query(
          'SELECT mime, data, room_slug, uploader_id FROM uploads WHERE filename = $1',
          [filename]
        );
        if (!rows.length) return reply(res, 404, 'Image not found.');

        const upload = rows[0];
        if (upload.room_slug) {
          const member = await requireRoomMember(upload.room_slug, user.id);
          if (!member) return reply(res, 403, 'You do not have access to this attachment.');
        } else if (upload.uploader_id !== user.id) {
          const legacyAccess = await db.query(
            `SELECT 1
             FROM messages m
             JOIN room_members rm ON rm.room_slug = m.room
             WHERE m.image = $1 AND rm.user_id = $2
             LIMIT 1`,
            [`/uploads/${filename}`, user.id]
          );
          if (!legacyAccess.rows.length) {
            return reply(res, 403, 'You do not have access to this attachment.');
          }
        }

        res.writeHead(200, {
          'Content-Type': upload.mime,
          'Content-Length': upload.data.length,
          'Cache-Control': 'private, max-age=31536000, immutable',
          'X-Content-Type-Options': 'nosniff'
        });
        return res.end(upload.data);
      }

      if (url.pathname === '/rooms' && req.method === 'GET') {
        return replyJson(res, 200, await getUserRooms(user.id));
      }
      if (url.pathname === '/rooms' && req.method === 'POST') {
        const rl = rateLimiter.check(`rooms:create:${user.id}`, 20, 60_000);
        if (!rl.allowed) return reply(res, 429, `Too many rooms created. Try again in ${rl.retryAfterSec}s.`);
        return await createRoom(req, res, user, realtime);
      }
      if (url.pathname === '/rooms' && req.method === 'DELETE') {
        return await deleteRoom(url.searchParams.get('room'), res, user, realtime);
      }
      if (url.pathname === '/rooms/join' && req.method === 'POST') {
        const rl = rateLimiter.check(`rooms:join:${getClientIp(req)}`, 30, 60_000);
        if (!rl.allowed) return reply(res, 429, `Too many join attempts. Try again in ${rl.retryAfterSec}s.`);
        return await joinRoom(req, res, user, realtime);
      }

      const roomSlug = url.searchParams.get('room');
      if (!roomSlug) return reply(res, 404, 'Unknown room.');
      const membership = await requireRoomMember(roomSlug, user.id);
      if (!membership) return reply(res, 403, 'You do not have access to this room.');

      if (url.pathname === '/rooms/members' && req.method === 'GET') {
        const onlineIds = realtime ? realtime.getOnlineUserIdsForRoom(roomSlug) : new Set();
        const members = await getRoomMembers(roomSlug, onlineIds);
        return replyJson(res, 200, { members, activeCount: onlineIds.size });
      }

      if (url.pathname === '/rooms/read' && req.method === 'POST') {
        const data = await readJson(req, res);
        if (data === null) return;
        const lastReadMessageId = await markRoomRead(roomSlug, user.id, data?.messageId);
        return replyJson(res, 200, { ok: true, lastReadMessageId });
      }

      if (url.pathname === '/messages' && req.method === 'GET') {
        const before = Number(url.searchParams.get('before')) || 0;
        const after = Number(url.searchParams.get('after')) || 0;
        const limit = Number(url.searchParams.get('limit')) || undefined;
        const page = await getMessages(roomSlug, { before, after, limit });
        return replyJson(res, 200, page);
      }

      if (url.pathname === '/messages' && req.method === 'POST') {
        const rl = rateLimiter.check(`http:msg:${user.id}`, 60, 60_000);
        if (!rl.allowed) {
          return reply(res, 429, `Too many messages. Try again in ${rl.retryAfterSec}s.`);
        }
        const data = await readJson(req, res);
        if (data === null) return;
        const result = await saveMessage({
          room: roomSlug,
          user,
          body: data?.body,
          imageDataUrl: data?.image,
          clientMsgId: data?.clientMsgId
        });
        if (result.error) {
          return reply(res, result.status || 400, result.error);
        }
        if (realtime && !result.duplicate) {
          realtime.emitToRoom(roomSlug, 'message:new', result.message);
        }
        return replyJson(res, result.duplicate ? 200 : 201, result.message);
      }

      return reply(res, 404, 'Unknown route.');
    } catch (error) {
      console.error(error);
      if (!res.headersSent) reply(res, 500, 'Server error.');
      else res.end();
    }
  };
}

const handleApi = createApiHandler();

module.exports = {
  handleApi,
  createApiHandler,
  ensureDb,
  rateLimiter: defaultRateLimiter
};
