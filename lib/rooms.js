const crypto = require('node:crypto');
const { getPool } = require('./db');
const { reply, replyJson, readJson } = require('./security');

const VALID_ROOM_ICONS = new Set([
  'hash',
  'book',
  'code',
  'cpu',
  'atom',
  'flask',
  'calculator',
  'graduation'
]);

const VALID_NOTIFY_PREFS = new Set(['all', 'mentions', 'mute']);

async function getUserRooms(userId) {
  const { rows } = await getPool().query(
    `SELECT
       r.slug,
       r.name,
       r.description,
       r.icon,
       r.invite_code AS "inviteCode",
       (r.owner_id = $1) AS "isOwner",
       rm.role,
       rm.last_read_message_id AS "lastReadMessageId",
       rm.notify_pref AS "notifyPref",
       (
         SELECT COUNT(*)::int
         FROM messages m
         WHERE m.room = r.slug
           AND m.id > rm.last_read_message_id
           AND m.deleted_at IS NULL
           AND (m.user_id IS NULL OR m.user_id <> $1)
       ) AS "unreadCount",
       (
         SELECT COUNT(*)::int
         FROM room_members rm2
         WHERE rm2.room_slug = r.slug
       ) AS "memberCount"
     FROM room_members rm
     JOIN rooms r ON r.slug = rm.room_slug
     WHERE rm.user_id = $1
     ORDER BY rm.joined_at ASC, r.slug ASC`,
    [userId]
  );
  return rows.map(row => ({
    slug: row.slug,
    name: row.name,
    description: row.description || '',
    icon: row.icon || 'hash',
    inviteCode: row.inviteCode,
    isOwner: Boolean(row.isOwner),
    role: row.isOwner ? 'owner' : row.role || 'member',
    lastReadMessageId: Number(row.lastReadMessageId || 0),
    notifyPref: row.notifyPref || 'all',
    unreadCount: Number(row.unreadCount || 0),
    memberCount: Number(row.memberCount || 1)
  }));
}

async function requireRoomMember(roomSlug, userId) {
  const { rows } = await getPool().query(
    `SELECT r.slug, r.name, r.description, r.icon, r.owner_id, r.invite_code,
            rm.role, rm.last_read_message_id, rm.notify_pref
     FROM room_members rm
     JOIN rooms r ON r.slug = rm.room_slug
     WHERE rm.room_slug = $1 AND rm.user_id = $2`,
    [roomSlug, userId]
  );
  return rows[0] || null;
}

async function getRoomMembers(roomSlug, onlineUserIds = new Set()) {
  const { rows } = await getPool().query(
    `SELECT u.id, u.name, u.avatar_url, u.bio, u.college, u.branch, u.semester,
            rm.role, rm.joined_at, r.owner_id
     FROM room_members rm
     JOIN users u ON u.id = rm.user_id
     JOIN rooms r ON r.slug = rm.room_slug
     WHERE rm.room_slug = $1`,
    [roomSlug]
  );
  const members = rows.map(row => ({
    id: row.id,
    name: row.name,
    avatarUrl: row.avatar_url || null,
    bio: row.bio || '',
    college: row.college || '',
    branch: row.branch || '',
    semester: row.semester || '',
    role: row.owner_id === row.id ? 'owner' : row.role || 'member',
    online: onlineUserIds.has(row.id)
  }));

  const roleRank = { owner: 0, moderator: 1, member: 2 };
  members.sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    const ra = roleRank[a.role] ?? 2;
    const rb = roleRank[b.role] ?? 2;
    if (ra !== rb) return ra - rb;
    return a.name.localeCompare(b.name);
  });
  return members;
}

async function markRoomRead(roomSlug, userId, messageId = null) {
  const db = getPool();
  let targetId = Number(messageId);
  if (!Number.isFinite(targetId) || targetId <= 0) {
    const { rows } = await db.query(
      'SELECT COALESCE(MAX(id), 0)::bigint AS max_id FROM messages WHERE room = $1',
      [roomSlug]
    );
    targetId = Number(rows[0]?.max_id || 0);
  }
  const { rows } = await db.query(
    `UPDATE room_members
     SET last_read_message_id = GREATEST(last_read_message_id, $3)
     WHERE room_slug = $1 AND user_id = $2
     RETURNING last_read_message_id`,
    [roomSlug, userId, targetId]
  );
  return Number(rows[0]?.last_read_message_id || targetId);
}

async function createRoom(req, res, user, realtime) {
  const data = await readJson(req, res);
  if (data === null) return;
  const name = typeof data?.name === 'string' ? data.name.trim() : '';
  const description = typeof data?.description === 'string' ? data.description.trim().slice(0, 200) : '';
  const icon = VALID_ROOM_ICONS.has(data?.icon) ? data.icon : 'hash';
  if (!name || name.length > 40) {
    return reply(res, 400, 'Enter a room name (1–40 characters).');
  }

  const db = getPool();
  const existingByName = await db.query(
    `SELECT r.slug
     FROM room_members rm
     JOIN rooms r ON r.slug = rm.room_slug
     WHERE rm.user_id = $1 AND lower(r.name) = lower($2)`,
    [user.id, name]
  );
  if (existingByName.rows.length) {
    return reply(res, 409, 'You already have a room with that name.');
  }

  const baseSlug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!baseSlug) {
    return reply(res, 400, 'Room name must include letters or numbers.');
  }

  let slug = baseSlug;
  let suffix = 2;
  while ((await db.query('SELECT slug FROM rooms WHERE slug = $1', [slug])).rows.length) {
    slug = `${baseSlug}-${suffix++}`;
  }

  const inviteCode = crypto.randomBytes(8).toString('hex');
  const now = Date.now();
  await db.query(
    'INSERT INTO rooms(slug, name, description, icon, created_at, updated_at, owner_id, invite_code) VALUES($1, $2, $3, $4, $5, $6, $7, $8)',
    [slug, name, description, icon, now, now, user.id, inviteCode]
  );
  await db.query(
    'INSERT INTO room_members(room_slug, user_id, role, joined_at) VALUES($1, $2, $3, $4)',
    [slug, user.id, 'owner', now]
  );

  if (realtime) {
    realtime.joinUserSocketsToRoom(user.id, slug);
  }

  replyJson(res, 201, {
    slug,
    name,
    description,
    icon,
    inviteCode,
    isOwner: true,
    role: 'owner',
    notifyPref: 'all',
    lastReadMessageId: 0,
    unreadCount: 0,
    memberCount: 1
  });
}

async function joinRoom(req, res, user, realtime) {
  const data = await readJson(req, res);
  if (data === null) return;
  const inviteCode = typeof data?.inviteCode === 'string' ? data.inviteCode.trim() : '';
  if (!inviteCode) {
    return reply(res, 400, 'Missing room invite code.');
  }

  const db = getPool();
  const { rows } = await db.query(
    'SELECT slug, name, description, icon, owner_id, invite_code FROM rooms WHERE invite_code = $1',
    [inviteCode]
  );
  const room = rows[0];
  if (!room) {
    return reply(res, 404, 'This room link is invalid or no longer exists.');
  }

  const isOwner = room.owner_id === user.id;
  await db.query(
    `INSERT INTO room_members(room_slug, user_id, role, joined_at)
     VALUES($1, $2, $3, $4)
     ON CONFLICT (room_slug, user_id) DO NOTHING`,
    [room.slug, user.id, isOwner ? 'owner' : 'member', Date.now()]
  );

  if (realtime) {
    realtime.joinUserSocketsToRoom(user.id, room.slug);
    await realtime.broadcastRoomPresence(room.slug);
  }

  replyJson(res, 200, {
    slug: room.slug,
    name: room.name,
    description: room.description || '',
    icon: room.icon || 'hash',
    inviteCode: room.invite_code,
    isOwner,
    role: isOwner ? 'owner' : 'member'
  });
}

async function deleteRoom(roomSlug, res, user, realtime) {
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
    await db.query('DELETE FROM uploads WHERE room_slug = $1', [roomSlug]);
    await db.query('DELETE FROM messages WHERE room = $1', [roomSlug]);
    await db.query('DELETE FROM presence WHERE room = $1', [roomSlug]);
    await db.query('DELETE FROM rooms WHERE slug = $1', [roomSlug]);
    if (realtime) {
      realtime.emitRoomDeleted(roomSlug);
    }
    return replyJson(res, 200, { deleted: true, slug: roomSlug });
  }

  await db.query('DELETE FROM room_members WHERE room_slug = $1 AND user_id = $2', [roomSlug, user.id]);
  if (realtime) {
    realtime.leaveUserSocketsFromRoom(user.id, roomSlug);
    await realtime.broadcastRoomPresence(roomSlug);
  }
  return replyJson(res, 200, { left: true, slug: roomSlug });
}

async function updateRoomSettings({ roomSlug, role, payload }) {
  if (role !== 'owner' && role !== 'moderator') {
    return { status: 403, error: 'Only room owners and moderators can update room settings.' };
  }
  const db = getPool();
  const { rows } = await db.query('SELECT * FROM rooms WHERE slug = $1', [roomSlug]);
  const current = rows[0];
  if (!current) return { status: 404, error: 'Room not found.' };

  const name =
    payload?.name !== undefined
      ? typeof payload.name === 'string'
        ? payload.name.trim()
        : ''
      : current.name;
  if (!name || name.length > 40) {
    return { status: 400, error: 'Room name must be between 1 and 40 characters.' };
  }

  const description =
    payload?.description !== undefined
      ? typeof payload.description === 'string'
        ? payload.description.trim().slice(0, 200)
        : ''
      : current.description || '';

  const icon =
    payload?.icon !== undefined
      ? VALID_ROOM_ICONS.has(payload.icon)
        ? payload.icon
        : null
      : current.icon || 'hash';
  if (!icon) return { status: 400, error: 'Invalid room icon.' };

  await db.query(
    'UPDATE rooms SET name = $2, description = $3, icon = $4, updated_at = $5 WHERE slug = $1',
    [roomSlug, name, description, icon, Date.now()]
  );

  return { room: { slug: roomSlug, name, description, icon } };
}

async function updateMemberRole({ roomSlug, actorRole, targetUserId, nextRole }) {
  if (actorRole !== 'owner') {
    return { status: 403, error: 'Only the room owner can promote or demote moderators.' };
  }
  if (!['moderator', 'member'].includes(nextRole)) {
    return { status: 400, error: 'Role must be moderator or member.' };
  }
  const db = getPool();
  const rRes = await db.query('SELECT owner_id FROM rooms WHERE slug = $1', [roomSlug]);
  if (!rRes.rows.length) return { status: 404, error: 'Room not found.' };
  if (rRes.rows[0].owner_id === targetUserId) {
    return { status: 400, error: 'Cannot change the room owner role.' };
  }

  const upd = await db.query(
    'UPDATE room_members SET role = $3 WHERE room_slug = $1 AND user_id = $2 RETURNING user_id',
    [roomSlug, targetUserId, nextRole]
  );
  if (!upd.rows.length) return { status: 404, error: 'Member not found in this room.' };
  return { userId: targetUserId, role: nextRole };
}

async function removeRoomMember({ roomSlug, actorUserId, actorRole, targetUserId }) {
  if (actorRole !== 'owner' && actorRole !== 'moderator') {
    return { status: 403, error: 'Only room owners and moderators can remove members.' };
  }
  if (!targetUserId || targetUserId === actorUserId) {
    return { status: 400, error: 'Invalid target member.' };
  }

  const db = getPool();
  const { rows } = await db.query(
    `SELECT r.owner_id, rm.role
     FROM rooms r
     JOIN room_members rm ON rm.room_slug = r.slug AND rm.user_id = $2
     WHERE r.slug = $1`,
    [roomSlug, targetUserId]
  );
  const target = rows[0];
  if (!target) return { status: 404, error: 'Member not found in this room.' };
  if (target.owner_id === targetUserId) {
    return { status: 403, error: 'Cannot remove the room owner.' };
  }
  if (actorRole === 'moderator' && target.role === 'moderator') {
    return { status: 403, error: 'Moderators cannot remove other moderators.' };
  }

  await db.query('DELETE FROM room_members WHERE room_slug = $1 AND user_id = $2', [
    roomSlug,
    targetUserId
  ]);
  return { removedUserId: targetUserId, slug: roomSlug };
}

async function regenerateInviteCode({ roomSlug, role }) {
  if (role !== 'owner' && role !== 'moderator') {
    return { status: 403, error: 'Only room owners and moderators can regenerate invite links.' };
  }
  const nextCode = crypto.randomBytes(8).toString('hex');
  await getPool().query('UPDATE rooms SET invite_code = $2, updated_at = $3 WHERE slug = $1', [
    roomSlug,
    nextCode,
    Date.now()
  ]);
  return { slug: roomSlug, inviteCode: nextCode };
}

async function updateNotificationPreference({ roomSlug, userId, notifyPref }) {
  if (!VALID_NOTIFY_PREFS.has(notifyPref)) {
    return { status: 400, error: 'Notification preference must be all, mentions, or mute.' };
  }
  await getPool().query(
    'UPDATE room_members SET notify_pref = $3 WHERE room_slug = $1 AND user_id = $2',
    [roomSlug, userId, notifyPref]
  );
  return { slug: roomSlug, notifyPref };
}

module.exports = {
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
};
