const crypto = require('node:crypto');
const { getPool } = require('./db');
const { formatUser } = require('./auth');
const { hashPassword, verifyPassword, parseImageDataUrl } = require('./security');

async function updateProfile(userId, payload) {
  const db = getPool();
  const currentRes = await db.query(
    `SELECT id, email, name, avatar_url, bio, college, branch, semester, theme_pref, daily_goal_minutes
     FROM users WHERE id = $1`,
    [userId]
  );
  const current = currentRes.rows[0];
  if (!current) return { status: 404, error: 'Account not found.' };

  const name =
    payload?.name !== undefined
      ? typeof payload.name === 'string'
        ? payload.name.trim()
        : ''
      : current.name;
  if (!name || name.length > 32) {
    return { status: 400, error: 'Display name must be between 1 and 32 characters.' };
  }

  const bio =
    payload?.bio !== undefined
      ? typeof payload.bio === 'string'
        ? payload.bio.trim().slice(0, 240)
        : ''
      : current.bio;
  const college =
    payload?.college !== undefined
      ? typeof payload.college === 'string'
        ? payload.college.trim().slice(0, 100)
        : ''
      : current.college;
  const branch =
    payload?.branch !== undefined
      ? typeof payload.branch === 'string'
        ? payload.branch.trim().slice(0, 80)
        : ''
      : current.branch;
  const semester =
    payload?.semester !== undefined
      ? typeof payload.semester === 'string'
        ? payload.semester.trim().slice(0, 32)
        : ''
      : current.semester;

  let themePref = current.theme_pref || 'light';
  if (payload?.themePref !== undefined) {
    if (!['light', 'dark', 'system'].includes(payload.themePref)) {
      return { status: 400, error: 'Invalid theme preference.' };
    }
    themePref = payload.themePref;
  }

  let dailyGoalMinutes = Number(current.daily_goal_minutes || 120);
  if (payload?.dailyGoalMinutes !== undefined) {
    const goal = Number(payload.dailyGoalMinutes);
    if (!Number.isFinite(goal) || goal < 15 || goal > 600) {
      return { status: 400, error: 'Daily study goal must be between 15 and 600 minutes.' };
    }
    dailyGoalMinutes = Math.round(goal);
  }

  const now = Date.now();
  const { rows } = await db.query(
    `UPDATE users
     SET name = $2, bio = $3, college = $4, branch = $5, semester = $6,
         theme_pref = $7, daily_goal_minutes = $8, updated_at = $9
     WHERE id = $1
     RETURNING id, email, name, avatar_url, bio, college, branch, semester, theme_pref, daily_goal_minutes`,
    [userId, name, bio, college, branch, semester, themePref, dailyGoalMinutes, now]
  );

  return { user: formatUser(rows[0]) };
}

async function updateAvatar(userId, imageDataUrl) {
  const db = getPool();
  if (!imageDataUrl) {
    const { rows } = await db.query(
      `UPDATE users SET avatar_url = NULL, updated_at = $2
       WHERE id = $1
       RETURNING id, email, name, avatar_url, bio, college, branch, semester, theme_pref, daily_goal_minutes`,
      [userId, Date.now()]
    );
    return { user: formatUser(rows[0]) };
  }

  const parsed = parseImageDataUrl(imageDataUrl);
  if (!parsed || parsed.error) {
    return { status: 400, error: parsed?.error || 'Invalid avatar image.' };
  }

  const filename = `${crypto.randomUUID()}.${parsed.ext}`;
  const now = Date.now();
  await db.query(
    `INSERT INTO uploads(filename, mime, data, created_at, room_slug, uploader_id, original_name, size_bytes)
     VALUES($1, $2, $3, $4, '__avatar__', $5, $6, $7)`,
    [filename, parsed.mime, parsed.buffer, now, userId, `avatar.${parsed.ext}`, parsed.buffer.length]
  );

  const prevRes = await db.query('SELECT avatar_url FROM users WHERE id = $1', [userId]);
  const prevUrl = prevRes.rows[0]?.avatar_url;

  const avatarUrl = `/uploads/${filename}`;
  const { rows } = await db.query(
    `UPDATE users SET avatar_url = $2, updated_at = $3
     WHERE id = $1
     RETURNING id, email, name, avatar_url, bio, college, branch, semester, theme_pref, daily_goal_minutes`,
    [userId, avatarUrl, now]
  );

  if (prevUrl && prevUrl.startsWith('/uploads/')) {
    const oldFilename = prevUrl.slice('/uploads/'.length);
    await db.query(
      `DELETE FROM uploads WHERE filename = $1 AND room_slug = '__avatar__' AND uploader_id = $2`,
      [oldFilename, userId]
    );
  }

  return { user: formatUser(rows[0]) };
}

async function changePassword(userId, currentPassword, newPassword) {
  if (typeof currentPassword !== 'string' || !currentPassword) {
    return { status: 400, error: 'Enter your current password.' };
  }
  if (typeof newPassword !== 'string' || newPassword.length < 6 || newPassword.length > 128) {
    return { status: 400, error: 'New password must be between 6 and 128 characters.' };
  }

  const db = getPool();
  const { rows } = await db.query('SELECT password_hash FROM users WHERE id = $1', [userId]);
  if (!rows.length || !(await verifyPassword(currentPassword, rows[0].password_hash))) {
    return { status: 401, error: 'Current password is incorrect.' };
  }

  const nextHash = await hashPassword(newPassword);
  await db.query('UPDATE users SET password_hash = $2, updated_at = $3 WHERE id = $1', [
    userId,
    nextHash,
    Date.now()
  ]);
  return { ok: true };
}

async function getNotifications(userId) {
  const { rows } = await getPool().query(
    `SELECT n.*, r.name AS room_name
     FROM notifications n
     LEFT JOIN rooms r ON r.slug = n.room_slug
     WHERE n.user_id = $1
     ORDER BY n.created_at DESC
     LIMIT 50`,
    [userId]
  );
  const notifications = rows.map(r => ({
    id: Number(r.id),
    roomSlug: r.room_slug,
    roomName: r.room_name || r.room_slug,
    type: r.type,
    payload: r.payload || {},
    readAt: r.read_at ? Number(r.read_at) : null,
    createdAt: Number(r.created_at)
  }));
  const unreadCount = notifications.filter(n => !n.readAt).length;
  return { notifications, unreadCount };
}

async function markNotificationsRead(userId, notificationId = null) {
  const db = getPool();
  const now = Date.now();
  if (notificationId) {
    await db.query(
      'UPDATE notifications SET read_at = COALESCE(read_at, $3) WHERE id = $1 AND user_id = $2',
      [Number(notificationId), userId, now]
    );
  } else {
    await db.query('UPDATE notifications SET read_at = $2 WHERE user_id = $1 AND read_at IS NULL', [
      userId,
      now
    ]);
  }
  return { ok: true };
}

module.exports = {
  updateProfile,
  updateAvatar,
  changePassword,
  getNotifications,
  markNotificationsRead
};
