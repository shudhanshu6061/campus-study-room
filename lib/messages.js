const crypto = require('node:crypto');
const { getPool } = require('./db');
const { MESSAGE_PAGE_LIMIT, MAX_MESSAGE_LENGTH } = require('./config');
const { parseAttachmentDataUrl } = require('./security');

const BASE_MESSAGE_SELECT = `
  SELECT
    m.id, m.room, m.user_id, m.author, u.name AS current_author, u.avatar_url,
    m.body, m.image, m.attachment_url, m.attachment_name, m.attachment_mime, m.attachment_size,
    m.time, m.client_msg_id, m.reply_to_id, m.edited_at, m.deleted_at, m.pinned_at, m.pinned_by,
    m.is_doubt, m.doubt_status, m.accepted_answer_id,
    rp.id AS rp_id, rp.author AS rp_author, rpu.name AS rp_current_author,
    rp.body AS rp_body, rp.image AS rp_image, rp.attachment_url AS rp_attachment_url,
    rp.attachment_name AS rp_attachment_name, rp.attachment_mime AS rp_attachment_mime,
    rp.attachment_size AS rp_attachment_size, rp.deleted_at AS rp_deleted_at
  FROM messages m
  LEFT JOIN users u ON u.id = m.user_id
  LEFT JOIN messages rp ON rp.id = m.reply_to_id
  LEFT JOIN users rpu ON rpu.id = rp.user_id
`;

function buildAttachment(url, name, mime, size) {
  if (!url) return null;
  return {
    url,
    name: name || url.split('/').pop() || 'attachment',
    mime: mime || null,
    size: size ? Number(size) : null
  };
}

function formatMessageRow(row, reactions = [], bookmarked = false) {
  const deletedAt = row.deleted_at ? Number(row.deleted_at) : null;
  const attachmentUrl = deletedAt ? null : row.attachment_url || null;
  const replyTo = row.rp_id
    ? {
        id: Number(row.rp_id),
        author: row.rp_current_author || row.rp_author,
        body: row.rp_deleted_at ? '' : row.rp_body || '',
        image: row.rp_deleted_at ? null : row.rp_image || null,
        attachment: row.rp_deleted_at
          ? null
          : buildAttachment(
              row.rp_attachment_url,
              row.rp_attachment_name,
              row.rp_attachment_mime,
              row.rp_attachment_size
            ),
        deletedAt: row.rp_deleted_at ? Number(row.rp_deleted_at) : null
      }
    : null;

  return {
    id: Number(row.id),
    room: row.room,
    userId: row.user_id || null,
    author: row.current_author || row.author,
    avatarUrl: row.avatar_url || null,
    body: deletedAt ? '' : row.body,
    image: deletedAt ? null : row.image,
    attachment: deletedAt
      ? null
      : buildAttachment(attachmentUrl, row.attachment_name, row.attachment_mime, row.attachment_size),
    time: Number(row.time),
    clientMsgId: row.client_msg_id || null,
    replyToId: row.reply_to_id ? Number(row.reply_to_id) : null,
    replyTo,
    editedAt: row.edited_at ? Number(row.edited_at) : null,
    deletedAt,
    pinnedAt: deletedAt ? null : row.pinned_at ? Number(row.pinned_at) : null,
    pinnedBy: deletedAt ? null : row.pinned_by || null,
    isDoubt: Boolean(row.is_doubt),
    doubtStatus: row.doubt_status || 'unanswered',
    acceptedAnswerId: row.accepted_answer_id ? Number(row.accepted_answer_id) : null,
    reactions,
    bookmarked
  };
}

async function getReactionsForMessages(messageIds) {
  const map = new Map();
  if (!messageIds.length) return map;
  const { rows } = await getPool().query(
    `SELECT message_id, emoji, ARRAY_AGG(user_id ORDER BY created_at ASC) AS user_ids
     FROM message_reactions
     WHERE message_id = ANY($1::bigint[])
     GROUP BY message_id, emoji
     ORDER BY MIN(created_at) ASC`,
    [messageIds]
  );
  for (const r of rows) {
    const msgId = Number(r.message_id);
    if (!map.has(msgId)) map.set(msgId, []);
    const userIds = Array.isArray(r.user_ids) ? r.user_ids : [];
    map.get(msgId).push({
      emoji: r.emoji,
      count: userIds.length,
      userIds
    });
  }
  return map;
}

async function hydrateMessages(rows, viewerUserId = null) {
  if (!rows.length) return [];
  const ids = rows.map(r => Number(r.id));
  const reactionsMap = await getReactionsForMessages(ids);

  const bookmarkedSet = new Set();
  if (viewerUserId) {
    const bmRes = await getPool().query(
      `SELECT message_id FROM message_bookmarks
       WHERE user_id = $1 AND message_id = ANY($2::bigint[])`,
      [viewerUserId, ids]
    );
    for (const r of bmRes.rows) {
      bookmarkedSet.add(Number(r.message_id));
    }
  }

  return rows.map(row => {
    const id = Number(row.id);
    return formatMessageRow(row, reactionsMap.get(id) || [], bookmarkedSet.has(id));
  });
}

async function saveAttachment(dataUrl, originalName, roomSlug, userId) {
  const parsed = parseAttachmentDataUrl(dataUrl, originalName);
  if (!parsed) return null;
  if (parsed.error) return { error: parsed.error };
  const filename = `${crypto.randomUUID()}.${parsed.ext}`;
  await getPool().query(
    `INSERT INTO uploads(filename, mime, data, created_at, room_slug, uploader_id, original_name, size_bytes)
     VALUES($1, $2, $3, $4, $5, $6, $7, $8)`,
    [filename, parsed.mime, parsed.buffer, Date.now(), roomSlug, userId, parsed.name, parsed.buffer.length]
  );
  return {
    url: `/uploads/${filename}`,
    isImage: parsed.isImage,
    name: parsed.name,
    mime: parsed.mime,
    size: parsed.buffer.length
  };
}

async function getMessages(roomSlug, options = {}, viewerUserId = null) {
  const db = getPool();
  const limitRaw = Number(options.limit);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 100) : MESSAGE_PAGE_LIMIT;
  const after = Number(options.after) || 0;
  const before = Number(options.before) || 0;

  if (after > 0) {
    const { rows } = await db.query(
      `${BASE_MESSAGE_SELECT}
       WHERE m.room = $1 AND m.id > $2
       ORDER BY m.id ASC
       LIMIT $3`,
      [roomSlug, after, limit]
    );
    return {
      messages: await hydrateMessages(rows, viewerUserId),
      hasMore: false
    };
  }

  if (before > 0) {
    const { rows } = await db.query(
      `${BASE_MESSAGE_SELECT}
       WHERE m.room = $1 AND m.id < $2
       ORDER BY m.id DESC
       LIMIT $3`,
      [roomSlug, before, limit + 1]
    );
    const hasMore = rows.length > limit;
    const sliced = (hasMore ? rows.slice(0, limit) : rows).reverse();
    return {
      messages: await hydrateMessages(sliced, viewerUserId),
      hasMore
    };
  }

  const { rows } = await db.query(
    `${BASE_MESSAGE_SELECT}
     WHERE m.room = $1
     ORDER BY m.id DESC
     LIMIT $2`,
    [roomSlug, limit + 1]
  );
  const hasMore = rows.length > limit;
  const sliced = (hasMore ? rows.slice(0, limit) : rows).reverse();
  return {
    messages: await hydrateMessages(sliced, viewerUserId),
    hasMore
  };
}

async function getMessageById(id, viewerUserId = null) {
  const { rows } = await getPool().query(
    `${BASE_MESSAGE_SELECT}
     WHERE m.id = $1`,
    [id]
  );
  if (!rows.length) return null;
  const hydrated = await hydrateMessages(rows, viewerUserId);
  return hydrated[0] || null;
}

async function detectAndStoreMentions(roomSlug, messageId, body, author) {
  if (!body || !body.includes('@')) return [];
  const db = getPool();
  const { rows: members } = await db.query(
    `SELECT u.id, u.name
     FROM room_members rm
     JOIN users u ON u.id = rm.user_id
     WHERE rm.room_slug = $1
       AND u.id <> $2
       AND COALESCE(rm.notify_pref, 'all') <> 'mute'`,
    [roomSlug, author.id]
  );
  const lowerBody = body.toLowerCase();
  const mentionedIds = [];
  const now = Date.now();
  for (const m of members) {
    const token = `@${String(m.name || '').trim().toLowerCase()}`;
    if (token.length > 1 && lowerBody.includes(token)) {
      mentionedIds.push(m.id);
      await db.query(
        `INSERT INTO notifications(user_id, room_slug, type, payload, created_at)
         VALUES($1, $2, 'mention', $3::jsonb, $4)`,
        [
          m.id,
          roomSlug,
          JSON.stringify({
            messageId,
            fromUserId: author.id,
            fromName: author.name,
            snippet: body.slice(0, 120)
          }),
          now
        ]
      );
    }
  }
  return mentionedIds;
}

async function saveMessage({
  room,
  user,
  body,
  imageDataUrl,
  attachmentDataUrl,
  attachmentName,
  clientMsgId,
  replyToId
}) {
  const cleanBody = typeof body === 'string' ? body.trim() : '';
  const rawUploadUrl =
    typeof attachmentDataUrl === 'string' && attachmentDataUrl.length > 0
      ? attachmentDataUrl
      : typeof imageDataUrl === 'string' && imageDataUrl.length > 0
        ? imageDataUrl
        : '';
  const hasAttachment = rawUploadUrl.length > 0;

  if (cleanBody.length > MAX_MESSAGE_LENGTH || (!cleanBody && !hasAttachment)) {
    return { status: 400, error: `Enter a message (1–${MAX_MESSAGE_LENGTH} characters) or attach a file.` };
  }

  const cleanClientId =
    typeof clientMsgId === 'string' && clientMsgId.trim().length > 0 && clientMsgId.trim().length <= 64
      ? clientMsgId.trim()
      : null;

  const db = getPool();

  if (cleanClientId) {
    const existing = await db.query(
      `${BASE_MESSAGE_SELECT}
       WHERE m.room = $1 AND m.user_id = $2 AND m.client_msg_id = $3`,
      [room, user.id, cleanClientId]
    );
    if (existing.rows.length) {
      const [msg] = await hydrateMessages(existing.rows, user.id);
      return { message: msg, duplicate: true, mentionedUserIds: [] };
    }
  }

  let validatedReplyId = null;
  if (replyToId !== undefined && replyToId !== null && replyToId !== '') {
    const parsedReplyId = Number(replyToId);
    if (!Number.isInteger(parsedReplyId) || parsedReplyId <= 0) {
      return { status: 400, error: 'Invalid reply target.' };
    }
    const rpCheck = await db.query('SELECT id FROM messages WHERE id = $1 AND room = $2', [parsedReplyId, room]);
    if (!rpCheck.rows.length) {
      return { status: 400, error: 'Replied message not found in this room.' };
    }
    validatedReplyId = parsedReplyId;
  }

  let imageUrl = null;
  let attMeta = null;
  if (hasAttachment) {
    const saved = await saveAttachment(rawUploadUrl, attachmentName, room, user.id);
    if (!saved) {
      return { status: 400, error: 'Invalid file attachment.' };
    }
    if (saved.error) {
      return { status: 400, error: saved.error };
    }
    attMeta = saved;
    if (saved.isImage) {
      imageUrl = saved.url;
    }
  }

  const time = Date.now();
  const insertRes = await db.query(
    `INSERT INTO messages(
       room, user_id, author, body, image,
       attachment_url, attachment_name, attachment_mime, attachment_size,
       time, client_msg_id, reply_to_id
     )
     VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     ON CONFLICT (room, user_id, client_msg_id)
     WHERE client_msg_id IS NOT NULL AND user_id IS NOT NULL
     DO NOTHING
     RETURNING id`,
    [
      room,
      user.id,
      user.name,
      cleanBody,
      imageUrl,
      attMeta ? attMeta.url : null,
      attMeta ? attMeta.name : null,
      attMeta ? attMeta.mime : null,
      attMeta ? attMeta.size : null,
      time,
      cleanClientId,
      validatedReplyId
    ]
  );

  if (!insertRes.rows.length && cleanClientId) {
    const existing = await db.query(
      `${BASE_MESSAGE_SELECT}
       WHERE m.room = $1 AND m.user_id = $2 AND m.client_msg_id = $3`,
      [room, user.id, cleanClientId]
    );
    if (existing.rows.length) {
      const [msg] = await hydrateMessages(existing.rows, user.id);
      return { message: msg, duplicate: true, mentionedUserIds: [] };
    }
  }

  const newId = Number(insertRes.rows[0].id);
  await db.query(
    `UPDATE room_members
     SET last_read_message_id = GREATEST(last_read_message_id, $3)
     WHERE room_slug = $1 AND user_id = $2`,
    [room, user.id, newId]
  );

  const mentionedUserIds = await detectAndStoreMentions(room, newId, cleanBody, user);
  const message = await getMessageById(newId, user.id);
  return { message, duplicate: false, mentionedUserIds };
}

async function editMessage({ room, messageId, user, body }) {
  const id = Number(messageId);
  if (!Number.isInteger(id) || id <= 0) {
    return { status: 400, error: 'Invalid message ID.' };
  }
  const cleanBody = typeof body === 'string' ? body.trim() : '';
  if (cleanBody.length > MAX_MESSAGE_LENGTH) {
    return { status: 400, error: `Message must be ${MAX_MESSAGE_LENGTH} characters or fewer.` };
  }

  const db = getPool();
  const { rows } = await db.query(
    'SELECT id, room, user_id, attachment_url, image, deleted_at FROM messages WHERE id = $1',
    [id]
  );
  const existing = rows[0];
  if (!existing || existing.room !== room) {
    return { status: 404, error: 'Message not found.' };
  }
  if (existing.deleted_at) {
    return { status: 400, error: 'Cannot edit a deleted message.' };
  }
  if (existing.user_id !== user.id) {
    return { status: 403, error: 'You can only edit your own messages.' };
  }
  if (!cleanBody && !existing.attachment_url && !existing.image) {
    return { status: 400, error: 'Message cannot be empty.' };
  }

  const editedAt = Date.now();
  await db.query('UPDATE messages SET body = $1, edited_at = $2 WHERE id = $3', [cleanBody, editedAt, id]);
  const message = await getMessageById(id, user.id);
  return { message };
}

async function deleteMessage({ room, messageId, user, role }) {
  const id = Number(messageId);
  if (!Number.isInteger(id) || id <= 0) {
    return { status: 400, error: 'Invalid message ID.' };
  }

  const db = getPool();
  const { rows } = await db.query(
    'SELECT id, room, user_id, image, attachment_url, deleted_at FROM messages WHERE id = $1',
    [id]
  );
  const existing = rows[0];
  if (!existing || existing.room !== room) {
    return { status: 404, error: 'Message not found.' };
  }
  const canModerate = role === 'owner' || role === 'moderator';
  if (existing.user_id !== user.id && !canModerate) {
    return { status: 403, error: 'You can only delete your own messages.' };
  }
  if (existing.deleted_at) {
    return { id, room, deletedAt: Number(existing.deleted_at) };
  }

  const deletedAt = Date.now();
  await db.query(
    `UPDATE messages
     SET deleted_at = $1,
         body = '',
         image = NULL,
         attachment_url = NULL,
         attachment_name = NULL,
         attachment_mime = NULL,
         attachment_size = NULL,
         pinned_at = NULL,
         pinned_by = NULL
     WHERE id = $2`,
    [deletedAt, id]
  );

  const fileUrl = existing.attachment_url || existing.image;
  if (fileUrl && fileUrl.startsWith('/uploads/')) {
    const filename = fileUrl.slice('/uploads/'.length);
    await db.query('DELETE FROM uploads WHERE filename = $1 AND room_slug = $2', [filename, room]);
  }

  return { id, room, deletedAt };
}

async function togglePinMessage({ room, messageId, user, role }) {
  if (role !== 'owner' && role !== 'moderator') {
    return { status: 403, error: 'Only room owners and moderators can pin or unpin messages.' };
  }
  const id = Number(messageId);
  if (!Number.isInteger(id) || id <= 0) {
    return { status: 400, error: 'Invalid message ID.' };
  }

  const db = getPool();
  const { rows } = await db.query(
    'SELECT id, room, pinned_at, deleted_at FROM messages WHERE id = $1',
    [id]
  );
  const existing = rows[0];
  if (!existing || existing.room !== room) {
    return { status: 404, error: 'Message not found.' };
  }
  if (existing.deleted_at) {
    return { status: 400, error: 'Cannot pin a deleted message.' };
  }

  const nextPinnedAt = existing.pinned_at ? null : Date.now();
  const nextPinnedBy = nextPinnedAt ? user.id : null;
  await db.query('UPDATE messages SET pinned_at = $1, pinned_by = $2 WHERE id = $3', [
    nextPinnedAt,
    nextPinnedBy,
    id
  ]);

  return { id, room, pinnedAt: nextPinnedAt, pinnedBy: nextPinnedBy };
}

async function getPinnedMessages(roomSlug, viewerUserId) {
  const { rows } = await getPool().query(
    `${BASE_MESSAGE_SELECT}
     WHERE m.room = $1 AND m.pinned_at IS NOT NULL AND m.deleted_at IS NULL
     ORDER BY m.pinned_at DESC
     LIMIT 50`,
    [roomSlug]
  );
  return hydrateMessages(rows, viewerUserId);
}

async function toggleReaction({ room, messageId, user, emoji }) {
  const id = Number(messageId);
  if (!Number.isInteger(id) || id <= 0) {
    return { status: 400, error: 'Invalid message ID.' };
  }
  const cleanEmoji = typeof emoji === 'string' ? emoji.trim() : '';
  if (!cleanEmoji || cleanEmoji.length > 16 || /\s/.test(cleanEmoji)) {
    return { status: 400, error: 'Invalid reaction emoji.' };
  }

  const db = getPool();
  const { rows } = await db.query('SELECT id, room, deleted_at FROM messages WHERE id = $1', [id]);
  const existing = rows[0];
  if (!existing || existing.room !== room) {
    return { status: 404, error: 'Message not found.' };
  }
  if (existing.deleted_at) {
    return { status: 400, error: 'Cannot react to a deleted message.' };
  }

  const delRes = await db.query(
    'DELETE FROM message_reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3',
    [id, user.id, cleanEmoji]
  );
  if (delRes.rowCount === 0) {
    await db.query(
      'INSERT INTO message_reactions(message_id, user_id, emoji, created_at) VALUES($1, $2, $3, $4) ON CONFLICT DO NOTHING',
      [id, user.id, cleanEmoji, Date.now()]
    );
  }

  const reactionsMap = await getReactionsForMessages([id]);
  return { id, room, reactions: reactionsMap.get(id) || [] };
}

async function toggleBookmark({ room, messageId, user }) {
  const id = Number(messageId);
  if (!Number.isInteger(id) || id <= 0) {
    return { status: 400, error: 'Invalid message ID.' };
  }

  const db = getPool();
  const { rows } = await db.query('SELECT id, room, deleted_at FROM messages WHERE id = $1', [id]);
  const existing = rows[0];
  if (!existing || existing.room !== room) {
    return { status: 404, error: 'Message not found.' };
  }
  if (existing.deleted_at) {
    return { status: 400, error: 'Cannot bookmark a deleted message.' };
  }

  const delRes = await db.query(
    'DELETE FROM message_bookmarks WHERE user_id = $1 AND message_id = $2',
    [user.id, id]
  );
  let bookmarked = false;
  if (delRes.rowCount === 0) {
    await db.query(
      'INSERT INTO message_bookmarks(user_id, message_id, created_at) VALUES($1, $2, $3) ON CONFLICT DO NOTHING',
      [user.id, id, Date.now()]
    );
    bookmarked = true;
  }

  return { id, room, bookmarked };
}

async function getBookmarkedMessages(userId) {
  const { rows } = await getPool().query(
    `SELECT
       m.id, m.room, m.user_id, m.author, u.name AS current_author, u.avatar_url,
       m.body, m.image, m.attachment_url, m.attachment_name, m.attachment_mime, m.attachment_size,
       m.time, m.client_msg_id, m.reply_to_id, m.edited_at, m.deleted_at, m.pinned_at, m.pinned_by,
       rp.id AS rp_id, rp.author AS rp_author, rpu.name AS rp_current_author,
       rp.body AS rp_body, rp.image AS rp_image, rp.attachment_url AS rp_attachment_url,
       rp.attachment_name AS rp_attachment_name, rp.attachment_mime AS rp_attachment_mime,
       rp.attachment_size AS rp_attachment_size, rp.deleted_at AS rp_deleted_at,
       r.name AS room_name
     FROM message_bookmarks mb
     JOIN messages m ON m.id = mb.message_id
     JOIN room_members rm ON rm.room_slug = m.room AND rm.user_id = mb.user_id
     JOIN rooms r ON r.slug = m.room
     LEFT JOIN users u ON u.id = m.user_id
     LEFT JOIN messages rp ON rp.id = m.reply_to_id
     LEFT JOIN users rpu ON rpu.id = rp.user_id
     WHERE mb.user_id = $1 AND m.deleted_at IS NULL
     ORDER BY mb.created_at DESC
     LIMIT 100`,
    [userId]
  );
  const hydrated = await hydrateMessages(rows, userId);
  return hydrated.map((msg, idx) => ({
    ...msg,
    roomName: rows[idx].room_name
  }));
}

async function searchMessages(roomSlug, userId, query) {
  const cleanQuery = typeof query === 'string' ? query.trim() : '';
  if (!cleanQuery || cleanQuery.length > 100) {
    return [];
  }
  const escapedLike = `%${cleanQuery.replace(/[\\%_]/g, '\\$&')}%`;
  const { rows } = await getPool().query(
    `${BASE_MESSAGE_SELECT}
     WHERE m.room = $1
       AND m.deleted_at IS NULL
       AND (
         to_tsvector('english', m.body) @@ plainto_tsquery('english', $2)
         OR m.body ILIKE $3 ESCAPE '\\'
         OR COALESCE(m.attachment_name, '') ILIKE $3 ESCAPE '\\'
       )
     ORDER BY m.id DESC
     LIMIT 50`,
    [roomSlug, cleanQuery, escapedLike]
  );
  return hydrateMessages(rows, userId);
}

module.exports = {
  getMessages,
  getMessageById,
  saveMessage,
  editMessage,
  deleteMessage,
  togglePinMessage,
  getPinnedMessages,
  toggleReaction,
  toggleBookmark,
  getBookmarkedMessages,
  searchMessages
};
