const crypto = require('node:crypto');
const { getPool } = require('./db');
const { MESSAGE_PAGE_LIMIT, MAX_MESSAGE_LENGTH } = require('./config');
const { parseImageDataUrl } = require('./security');

function formatMessage(row) {
  return {
    id: Number(row.id),
    room: row.room,
    userId: row.user_id || null,
    author: row.current_author || row.author,
    avatarUrl: row.avatar_url || null,
    body: row.deleted_at ? '' : row.body,
    image: row.deleted_at ? null : row.image,
    time: Number(row.time),
    clientMsgId: row.client_msg_id || null,
    replyToId: row.reply_to_id ? Number(row.reply_to_id) : null,
    editedAt: row.edited_at ? Number(row.edited_at) : null,
    deletedAt: row.deleted_at ? Number(row.deleted_at) : null,
    pinnedAt: row.pinned_at ? Number(row.pinned_at) : null
  };
}

async function saveImage(dataUrl, roomSlug, userId) {
  const parsed = parseImageDataUrl(dataUrl);
  if (!parsed) return { url: null };
  if (parsed.error) return { error: parsed.error };
  const filename = `${crypto.randomUUID()}.${parsed.ext}`;
  await getPool().query(
    `INSERT INTO uploads(filename, mime, data, created_at, room_slug, uploader_id, size_bytes)
     VALUES($1, $2, $3, $4, $5, $6, $7)`,
    [filename, parsed.mime, parsed.buffer, Date.now(), roomSlug, userId, parsed.buffer.length]
  );
  return { url: `/uploads/${filename}` };
}

async function getMessages(roomSlug, options = {}) {
  const db = getPool();
  const limitRaw = Number(options.limit);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 100) : MESSAGE_PAGE_LIMIT;
  const after = Number(options.after) || 0;
  const before = Number(options.before) || 0;

  const baseSelect = `
    SELECT m.id, m.room, m.user_id, m.author, u.name AS current_author, u.avatar_url,
           m.body, m.image, m.time, m.client_msg_id, m.reply_to_id, m.edited_at, m.deleted_at, m.pinned_at
    FROM messages m
    LEFT JOIN users u ON u.id = m.user_id
  `;

  if (after > 0) {
    const { rows } = await db.query(
      `${baseSelect}
       WHERE m.room = $1 AND m.id > $2
       ORDER BY m.id ASC
       LIMIT $3`,
      [roomSlug, after, limit]
    );
    return {
      messages: rows.map(formatMessage),
      hasMore: false
    };
  }

  if (before > 0) {
    const { rows } = await db.query(
      `${baseSelect}
       WHERE m.room = $1 AND m.id < $2
       ORDER BY m.id DESC
       LIMIT $3`,
      [roomSlug, before, limit + 1]
    );
    const hasMore = rows.length > limit;
    const sliced = (hasMore ? rows.slice(0, limit) : rows).reverse();
    return {
      messages: sliced.map(formatMessage),
      hasMore
    };
  }

  const { rows } = await db.query(
    `${baseSelect}
     WHERE m.room = $1
     ORDER BY m.id DESC
     LIMIT $2`,
    [roomSlug, limit + 1]
  );
  const hasMore = rows.length > limit;
  const sliced = (hasMore ? rows.slice(0, limit) : rows).reverse();
  return {
    messages: sliced.map(formatMessage),
    hasMore
  };
}

async function getMessageById(id) {
  const { rows } = await getPool().query(
    `SELECT m.id, m.room, m.user_id, m.author, u.name AS current_author, u.avatar_url,
            m.body, m.image, m.time, m.client_msg_id, m.reply_to_id, m.edited_at, m.deleted_at, m.pinned_at
     FROM messages m
     LEFT JOIN users u ON u.id = m.user_id
     WHERE m.id = $1`,
    [id]
  );
  return rows[0] ? formatMessage(rows[0]) : null;
}

async function saveMessage({ room, user, body, imageDataUrl, clientMsgId }) {
  const cleanBody = typeof body === 'string' ? body.trim() : '';
  const hasImage = typeof imageDataUrl === 'string' && imageDataUrl.length > 0;

  if (cleanBody.length > MAX_MESSAGE_LENGTH || (!cleanBody && !hasImage)) {
    return { status: 400, error: `Enter a message (1–${MAX_MESSAGE_LENGTH} characters) or attach an image.` };
  }

  const cleanClientId =
    typeof clientMsgId === 'string' && clientMsgId.trim().length > 0 && clientMsgId.trim().length <= 64
      ? clientMsgId.trim()
      : null;

  const db = getPool();

  if (cleanClientId) {
    const existing = await db.query(
      `SELECT m.id, m.room, m.user_id, m.author, u.name AS current_author, u.avatar_url,
              m.body, m.image, m.time, m.client_msg_id, m.reply_to_id, m.edited_at, m.deleted_at, m.pinned_at
       FROM messages m
       LEFT JOIN users u ON u.id = m.user_id
       WHERE m.room = $1 AND m.user_id = $2 AND m.client_msg_id = $3`,
      [room, user.id, cleanClientId]
    );
    if (existing.rows.length) {
      return { message: formatMessage(existing.rows[0]), duplicate: true };
    }
  }

  let imageUrl = null;
  if (hasImage) {
    const savedImg = await saveImage(imageDataUrl, room, user.id);
    if (savedImg.error) {
      return { status: 400, error: savedImg.error };
    }
    imageUrl = savedImg.url;
  }

  const time = Date.now();
  const insertRes = await db.query(
    `INSERT INTO messages(room, user_id, author, body, image, time, client_msg_id)
     VALUES($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (room, user_id, client_msg_id)
     WHERE client_msg_id IS NOT NULL AND user_id IS NOT NULL
     DO NOTHING
     RETURNING id`,
    [room, user.id, user.name, cleanBody, imageUrl, time, cleanClientId]
  );

  if (!insertRes.rows.length && cleanClientId) {
    const existing = await db.query(
      `SELECT m.id, m.room, m.user_id, m.author, u.name AS current_author, u.avatar_url,
              m.body, m.image, m.time, m.client_msg_id, m.reply_to_id, m.edited_at, m.deleted_at, m.pinned_at
       FROM messages m
       LEFT JOIN users u ON u.id = m.user_id
       WHERE m.room = $1 AND m.user_id = $2 AND m.client_msg_id = $3`,
      [room, user.id, cleanClientId]
    );
    if (existing.rows.length) {
      return { message: formatMessage(existing.rows[0]), duplicate: true };
    }
  }

  const newId = Number(insertRes.rows[0].id);
  await db.query(
    `UPDATE room_members
     SET last_read_message_id = GREATEST(last_read_message_id, $3)
     WHERE room_slug = $1 AND user_id = $2`,
    [room, user.id, newId]
  );

  const message = await getMessageById(newId);
  return { message, duplicate: false };
}

module.exports = {
  formatMessage,
  getMessages,
  getMessageById,
  saveMessage
};
