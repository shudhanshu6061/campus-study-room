const { ensureDb, getPool } = require('./db');
const { UPLOAD_PATTERN } = require('./config');
const {
  verifyCsrf,
  RateLimiter,
  getClientIp,
  sanitizeFilename,
  getSecurityHeaders,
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
  deleteRoom,
  updateRoomSettings,
  updateMemberRole,
  removeRoomMember,
  regenerateInviteCode,
  updateNotificationPreference
} = require('./rooms');
const {
  getMessages,
  saveMessage,
  editMessage,
  deleteMessage,
  togglePinMessage,
  getPinnedMessages,
  toggleReaction,
  toggleBookmark,
  getBookmarkedMessages,
  searchMessages
} = require('./messages');
const { getPomodoroWithStats, updatePomodoro } = require('./pomodoro');
const {
  getDoubts,
  createDoubt,
  convertMessageToDoubt,
  postDoubtAnswer,
  toggleAnswerUpvote,
  selectAcceptedAnswer
} = require('./doubts');
const {
  getResources,
  createResource,
  toggleResourceBookmark,
  deleteResource
} = require('./resources');
const {
  listQuizzes,
  createQuiz,
  getQuizForPlay,
  submitQuizAttempt,
  getQuizResults,
  updateQuizStatus,
  deleteQuiz
} = require('./quizzes');
const {
  getRoomTasks,
  createTask,
  updateTask,
  deleteTask
} = require('./tasks');
const {
  updateProfile,
  updateAvatar,
  changePassword,
  getNotifications,
  markNotificationsRead
} = require('./profile');
const { getPersonalDashboard: loadDashboard } = require('./dashboard');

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
        return await handleMe(req, res, url);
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
          'SELECT mime, data, room_slug, uploader_id, original_name FROM uploads WHERE filename = $1',
          [filename]
        );
        if (!rows.length) return reply(res, 404, 'Attachment not found.');

        const upload = rows[0];
        if (upload.room_slug === '__avatar__') {
          // Profile avatars are accessible to authenticated users
        } else if (upload.room_slug) {
          const member = await requireRoomMember(upload.room_slug, user.id);
          if (!member) return reply(res, 403, 'You do not have access to this attachment.');
        } else if (upload.uploader_id !== user.id) {
          const legacyAccess = await db.query(
            `SELECT 1
             FROM messages m
             JOIN room_members rm ON rm.room_slug = m.room
             WHERE (m.image = $1 OR m.attachment_url = $1) AND rm.user_id = $2
             LIMIT 1`,
            [`/uploads/${filename}`, user.id]
          );
          if (!legacyAccess.rows.length) {
            return reply(res, 403, 'You do not have access to this attachment.');
          }
        }

        const safeName = sanitizeFilename(upload.original_name || filename);
        const isInlineSafe = upload.mime.startsWith('image/') || upload.mime === 'application/pdf';
        const forceDownload = url.searchParams.get('download') === '1';
        const disposition = !forceDownload && isInlineSafe ? 'inline' : 'attachment';

        res.writeHead(200, {
          'Content-Type': upload.mime,
          'Content-Length': upload.data.length,
          'Content-Disposition': `${disposition}; filename="${safeName}"`,
          'Cache-Control': 'private, max-age=31536000, immutable',
          ...getSecurityHeaders(false)
        });
        return res.end(upload.data);
      }

      if (url.pathname === '/bookmarks' && req.method === 'GET') {
        const items = await getBookmarkedMessages(user.id);
        return replyJson(res, 200, { bookmarks: items });
      }

      if (url.pathname === '/dashboard' && req.method === 'GET') {
        const data = await loadDashboard(user.id);
        return replyJson(res, 200, data);
      }

      if (url.pathname === '/profile' && req.method === 'PATCH') {
        const data = await readJson(req, res);
        if (data === null) return;
        const result = await updateProfile(user.id, data);
        if (result.error) return reply(res, result.status || 400, result.error);
        return replyJson(res, 200, result);
      }

      if (url.pathname === '/profile/avatar' && req.method === 'POST') {
        const data = await readJson(req, res);
        if (data === null) return;
        const result = await updateAvatar(user.id, data?.image || null);
        if (result.error) return reply(res, result.status || 400, result.error);
        return replyJson(res, 200, result);
      }

      if (url.pathname === '/profile/password' && req.method === 'POST') {
        const data = await readJson(req, res);
        if (data === null) return;
        const result = await changePassword(user.id, data?.currentPassword, data?.newPassword);
        if (result.error) return reply(res, result.status || 400, result.error);
        return replyJson(res, 200, result);
      }

      if (url.pathname === '/notifications' && req.method === 'GET') {
        const data = await getNotifications(user.id);
        return replyJson(res, 200, data);
      }

      if (url.pathname === '/notifications/read' && req.method === 'POST') {
        const data = await readJson(req, res);
        if (data === null) return;
        const result = await markNotificationsRead(user.id, data?.id || null);
        return replyJson(res, 200, result);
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
      const effectiveRole = membership.owner_id === user.id ? 'owner' : membership.role || 'member';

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

      if (url.pathname === '/rooms/settings' && req.method === 'PATCH') {
        const data = await readJson(req, res);
        if (data === null) return;
        const result = await updateRoomSettings({ roomSlug, role: effectiveRole, payload: data });
        if (result.error) return reply(res, result.status || 400, result.error);
        if (realtime) realtime.emitToRoom(roomSlug, 'room:updated', result.room);
        return replyJson(res, 200, result);
      }

      if (url.pathname === '/rooms/members/role' && req.method === 'PATCH') {
        const data = await readJson(req, res);
        if (data === null) return;
        const result = await updateMemberRole({
          roomSlug,
          actorRole: effectiveRole,
          targetUserId: data?.userId,
          nextRole: data?.role
        });
        if (result.error) return reply(res, result.status || 400, result.error);
        if (realtime) await realtime.broadcastRoomPresence(roomSlug);
        return replyJson(res, 200, result);
      }

      if (url.pathname === '/rooms/members/remove' && req.method === 'POST') {
        const data = await readJson(req, res);
        if (data === null) return;
        const result = await removeRoomMember({
          roomSlug,
          actorUserId: user.id,
          actorRole: effectiveRole,
          targetUserId: data?.userId
        });
        if (result.error) return reply(res, result.status || 400, result.error);
        if (realtime) {
          realtime.emitToUser(result.removedUserId, 'room:removed', { slug: roomSlug });
          realtime.leaveUserSocketsFromRoom(result.removedUserId, roomSlug);
          await realtime.broadcastRoomPresence(roomSlug);
        }
        return replyJson(res, 200, result);
      }

      if (url.pathname === '/rooms/invite/regenerate' && req.method === 'POST') {
        const result = await regenerateInviteCode({ roomSlug, role: effectiveRole });
        if (result.error) return reply(res, result.status || 400, result.error);
        if (realtime) realtime.emitToRoom(roomSlug, 'room:updated', result);
        return replyJson(res, 200, result);
      }

      if (url.pathname === '/rooms/preferences' && req.method === 'PATCH') {
        const data = await readJson(req, res);
        if (data === null) return;
        const result = await updateNotificationPreference({
          roomSlug,
          userId: user.id,
          notifyPref: data?.notifyPref
        });
        if (result.error) return reply(res, result.status || 400, result.error);
        return replyJson(res, 200, result);
      }

      if (url.pathname === '/messages' && req.method === 'GET') {
        const before = Number(url.searchParams.get('before')) || 0;
        const after = Number(url.searchParams.get('after')) || 0;
        const limit = Number(url.searchParams.get('limit')) || undefined;
        const page = await getMessages(roomSlug, { before, after, limit }, user.id);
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
          attachmentDataUrl: data?.attachment,
          attachmentName: data?.attachmentName,
          clientMsgId: data?.clientMsgId,
          replyToId: data?.replyToId
        });
        if (result.error) {
          return reply(res, result.status || 400, result.error);
        }
        if (realtime && !result.duplicate) {
          realtime.emitToRoom(roomSlug, 'message:new', result.message);
          for (const targetUserId of result.mentionedUserIds || []) {
            realtime.emitToUser(targetUserId, 'notification:mention', {
              room: roomSlug,
              messageId: result.message.id,
              fromName: user.name,
              snippet: result.message.body.slice(0, 120)
            });
          }
        }
        return replyJson(res, result.duplicate ? 200 : 201, result.message);
      }

      if (url.pathname === '/messages' && req.method === 'PATCH') {
        const data = await readJson(req, res);
        if (data === null) return;
        const messageId = url.searchParams.get('id') || data?.messageId;
        const result = await editMessage({
          room: roomSlug,
          messageId,
          user,
          body: data?.body
        });
        if (result.error) return reply(res, result.status || 400, result.error);
        if (realtime) realtime.emitToRoom(roomSlug, 'message:updated', result.message);
        return replyJson(res, 200, result.message);
      }

      if (url.pathname === '/messages' && req.method === 'DELETE') {
        const messageId = url.searchParams.get('id');
        const result = await deleteMessage({
          room: roomSlug,
          messageId,
          user,
          role: effectiveRole
        });
        if (result.error) return reply(res, result.status || 400, result.error);
        if (realtime) realtime.emitToRoom(roomSlug, 'message:deleted', result);
        return replyJson(res, 200, result);
      }

      if (url.pathname === '/messages/pinned' && req.method === 'GET') {
        const pinned = await getPinnedMessages(roomSlug, user.id);
        return replyJson(res, 200, { pinned });
      }

      if (url.pathname === '/messages/pin' && req.method === 'POST') {
        const data = await readJson(req, res);
        if (data === null) return;
        const messageId = url.searchParams.get('id') || data?.messageId;
        const result = await togglePinMessage({
          room: roomSlug,
          messageId,
          user,
          role: effectiveRole
        });
        if (result.error) return reply(res, result.status || 400, result.error);
        if (realtime) realtime.emitToRoom(roomSlug, 'message:pinned', result);
        return replyJson(res, 200, result);
      }

      if (url.pathname === '/messages/react' && req.method === 'POST') {
        const data = await readJson(req, res);
        if (data === null) return;
        const messageId = url.searchParams.get('id') || data?.messageId;
        const result = await toggleReaction({
          room: roomSlug,
          messageId,
          user,
          emoji: data?.emoji
        });
        if (result.error) return reply(res, result.status || 400, result.error);
        if (realtime) realtime.emitToRoom(roomSlug, 'message:reactions', result);
        return replyJson(res, 200, result);
      }

      if (url.pathname === '/messages/bookmark' && req.method === 'POST') {
        const data = await readJson(req, res);
        if (data === null) return;
        const messageId = url.searchParams.get('id') || data?.messageId;
        const result = await toggleBookmark({
          room: roomSlug,
          messageId,
          user
        });
        if (result.error) return reply(res, result.status || 400, result.error);
        return replyJson(res, 200, result);
      }

      if (url.pathname === '/messages/search' && req.method === 'GET') {
        const query = url.searchParams.get('q') || '';
        const results = await searchMessages(roomSlug, user.id, query);
        return replyJson(res, 200, { results });
      }

      // Phase 3: Pomodoro Timer
      if (url.pathname === '/pomodoro' && req.method === 'GET') {
        const onlineIds = realtime ? [...realtime.getOnlineUserIdsForRoom(roomSlug)] : [];
        const data = await getPomodoroWithStats(roomSlug, user.id, onlineIds);
        if (realtime && data?.state?.status === 'running') {
          realtime.schedulePomodoroTimer(roomSlug, data.state);
        }
        return replyJson(res, 200, data);
      }

      if (url.pathname === '/pomodoro' && req.method === 'POST') {
        const data = await readJson(req, res);
        if (data === null) return;
        const onlineIds = realtime ? [...realtime.getOnlineUserIdsForRoom(roomSlug)] : [];
        const result = await updatePomodoro({
          roomSlug,
          user,
          action: data?.action,
          mode: data?.mode,
          customMinutes: data?.customMinutes,
          onlineUserIds: onlineIds
        });
        if (result.error) return reply(res, result.status || 400, result.error);
        if (realtime) {
          realtime.schedulePomodoroTimer(roomSlug, result.state);
          if (result.wasCompleted) {
            realtime.emitToRoom(roomSlug, 'pomodoro:completed', { room: roomSlug, state: result.state });
          }
          realtime.emitToRoom(roomSlug, 'pomodoro:state', result.state);
        }
        return replyJson(res, 200, result);
      }

      // Phase 3: Doubt Resolution System
      if (url.pathname === '/doubts' && req.method === 'GET') {
        const status = url.searchParams.get('status') || 'all';
        const q = url.searchParams.get('q') || '';
        const doubts = await getDoubts(roomSlug, { status, q });
        return replyJson(res, 200, { doubts });
      }

      if (url.pathname === '/doubts' && req.method === 'POST') {
        const data = await readJson(req, res);
        if (data === null) return;
        const result = await createDoubt({
          room: roomSlug,
          user,
          body: data?.body,
          attachmentDataUrl: data?.attachment,
          attachmentName: data?.attachmentName,
          clientMsgId: data?.clientMsgId
        });
        if (result.error) return reply(res, result.status || 400, result.error);
        if (realtime) {
          realtime.emitToRoom(roomSlug, 'message:new', result.message);
          realtime.emitToRoom(roomSlug, 'doubt:new', result.doubt);
        }
        return replyJson(res, 201, result.doubt);
      }

      if (url.pathname === '/doubts/convert' && req.method === 'POST') {
        const data = await readJson(req, res);
        if (data === null) return;
        const messageId = url.searchParams.get('id') || data?.messageId;
        const result = await convertMessageToDoubt({ room: roomSlug, messageId });
        if (result.error) return reply(res, result.status || 400, result.error);
        if (realtime) realtime.emitToRoom(roomSlug, 'doubt:new', result.doubt);
        return replyJson(res, 200, result.doubt);
      }

      if (url.pathname === '/doubts/answer' && req.method === 'POST') {
        const data = await readJson(req, res);
        if (data === null) return;
        const questionId = url.searchParams.get('id') || data?.questionId;
        const result = await postDoubtAnswer({
          room: roomSlug,
          questionId,
          user,
          body: data?.body
        });
        if (result.error) return reply(res, result.status || 400, result.error);
        if (realtime) realtime.emitToRoom(roomSlug, 'doubt:answer', result);
        return replyJson(res, 201, result);
      }

      if (url.pathname === '/doubts/upvote' && req.method === 'POST') {
        const data = await readJson(req, res);
        if (data === null) return;
        const answerId = url.searchParams.get('answerId') || data?.answerId;
        const result = await toggleAnswerUpvote({ room: roomSlug, answerId, user });
        if (result.error) return reply(res, result.status || 400, result.error);
        if (realtime) realtime.emitToRoom(roomSlug, 'doubt:upvote', result);
        return replyJson(res, 200, result);
      }

      if (url.pathname === '/doubts/accept' && req.method === 'POST') {
        const data = await readJson(req, res);
        if (data === null) return;
        const questionId = url.searchParams.get('id') || data?.questionId;
        const result = await selectAcceptedAnswer({
          room: roomSlug,
          questionId,
          answerId: data?.answerId,
          user,
          role: effectiveRole
        });
        if (result.error) return reply(res, result.status || 400, result.error);
        if (realtime) realtime.emitToRoom(roomSlug, 'doubt:accepted', result);
        return replyJson(res, 200, result);
      }

      // Phase 3: Study Resource Library
      if (url.pathname === '/resources' && req.method === 'GET') {
        const category = url.searchParams.get('category') || 'all';
        const q = url.searchParams.get('q') || '';
        const bookmarkedOnly = url.searchParams.get('bookmarked') === '1';
        const resources = await getResources(roomSlug, user.id, { category, q, bookmarkedOnly });
        return replyJson(res, 200, { resources });
      }

      if (url.pathname === '/resources' && req.method === 'POST') {
        const data = await readJson(req, res);
        if (data === null) return;
        const result = await createResource({ roomSlug, user, payload: data });
        if (result.error) return reply(res, result.status || 400, result.error);
        if (realtime) realtime.emitToRoom(roomSlug, 'resource:new', result.resource);
        return replyJson(res, 201, result.resource);
      }

      if (url.pathname === '/resources/bookmark' && req.method === 'POST') {
        const data = await readJson(req, res);
        if (data === null) return;
        const resourceId = url.searchParams.get('id') || data?.resourceId;
        const result = await toggleResourceBookmark({ roomSlug, resourceId, user });
        if (result.error) return reply(res, result.status || 400, result.error);
        return replyJson(res, 200, result);
      }

      if (url.pathname === '/resources' && req.method === 'DELETE') {
        const resourceId = url.searchParams.get('id');
        const result = await deleteResource({
          roomSlug,
          resourceId,
          user,
          role: effectiveRole
        });
        if (result.error) return reply(res, result.status || 400, result.error);
        if (realtime) realtime.emitToRoom(roomSlug, 'resource:deleted', result);
        return replyJson(res, 200, result);
      }

      // Phase 4: Live Quizzes
      if (url.pathname === '/quizzes' && req.method === 'GET') {
        const quizzes = await listQuizzes(roomSlug, user.id);
        return replyJson(res, 200, { quizzes });
      }

      if (url.pathname === '/quizzes' && req.method === 'POST') {
        const data = await readJson(req, res);
        if (data === null) return;
        const result = await createQuiz({ roomSlug, user, payload: data });
        if (result.error) return reply(res, result.status || 400, result.error);
        if (realtime) realtime.emitToRoom(roomSlug, 'quiz:new', result.quiz);
        return replyJson(res, 201, result.quiz);
      }

      if (url.pathname === '/quizzes/play' && req.method === 'GET') {
        const quizId = url.searchParams.get('id');
        const startAttempt = url.searchParams.get('start') === '1';
        const result = await getQuizForPlay({ roomSlug, quizId, userId: user.id, startAttempt });
        if (result.error) return reply(res, result.status || 400, result.error);
        return replyJson(res, 200, result);
      }

      if (url.pathname === '/quizzes/submit' && req.method === 'POST') {
        const data = await readJson(req, res);
        if (data === null) return;
        const quizId = url.searchParams.get('id') || data?.quizId;
        const result = await submitQuizAttempt({
          roomSlug,
          quizId,
          userId: user.id,
          answers: data?.answers
        });
        if (result.error) return reply(res, result.status || 400, result.error);
        if (realtime) {
          realtime.emitToRoom(roomSlug, 'quiz:leaderboard', {
            room: roomSlug,
            quizId: Number(quizId),
            leaderboard: result.leaderboard
          });
        }
        return replyJson(res, 200, result);
      }

      if (url.pathname === '/quizzes/results' && req.method === 'GET') {
        const quizId = url.searchParams.get('id');
        const result = await getQuizResults({ roomSlug, quizId, userId: user.id });
        if (result.error) return reply(res, result.status || 400, result.error);
        return replyJson(res, 200, result);
      }

      if (url.pathname === '/quizzes/status' && req.method === 'PATCH') {
        const data = await readJson(req, res);
        if (data === null) return;
        const quizId = url.searchParams.get('id') || data?.quizId;
        const result = await updateQuizStatus({
          roomSlug,
          quizId,
          user,
          role: effectiveRole,
          status: data?.status
        });
        if (result.error) return reply(res, result.status || 400, result.error);
        if (realtime) realtime.emitToRoom(roomSlug, 'quiz:status', result);
        return replyJson(res, 200, result);
      }

      if (url.pathname === '/quizzes' && req.method === 'DELETE') {
        const quizId = url.searchParams.get('id');
        const result = await deleteQuiz({
          roomSlug,
          quizId,
          user,
          role: effectiveRole
        });
        if (result.error) return reply(res, result.status || 400, result.error);
        if (realtime) realtime.emitToRoom(roomSlug, 'quiz:deleted', result);
        return replyJson(res, 200, result);
      }

      // Phase 4: Collaborative Task Management
      if (url.pathname === '/tasks' && req.method === 'GET') {
        const status = url.searchParams.get('status') || 'all';
        const mine = url.searchParams.get('mine') === '1';
        const q = url.searchParams.get('q') || '';
        const data = await getRoomTasks(roomSlug, user.id, { status, mine, q });
        return replyJson(res, 200, data);
      }

      if (url.pathname === '/tasks' && req.method === 'POST') {
        const data = await readJson(req, res);
        if (data === null) return;
        const result = await createTask({ roomSlug, user, payload: data });
        if (result.error) return reply(res, result.status || 400, result.error);
        if (realtime) realtime.emitToRoom(roomSlug, 'task:new', result.task);
        return replyJson(res, 201, result.task);
      }

      if (url.pathname === '/tasks' && req.method === 'PATCH') {
        const data = await readJson(req, res);
        if (data === null) return;
        const taskId = url.searchParams.get('id') || data?.taskId;
        const result = await updateTask({
          roomSlug,
          taskId,
          user,
          role: effectiveRole,
          payload: data
        });
        if (result.error) return reply(res, result.status || 400, result.error);
        if (realtime) realtime.emitToRoom(roomSlug, 'task:updated', result.task);
        return replyJson(res, 200, result.task);
      }

      if (url.pathname === '/tasks' && req.method === 'DELETE') {
        const taskId = url.searchParams.get('id');
        const result = await deleteTask({
          roomSlug,
          taskId,
          user,
          role: effectiveRole
        });
        if (result.error) return reply(res, result.status || 400, result.error);
        if (realtime) realtime.emitToRoom(roomSlug, 'task:deleted', result);
        return replyJson(res, 200, result);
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
