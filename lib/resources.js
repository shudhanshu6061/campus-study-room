const crypto = require('node:crypto');
const { getPool } = require('./db');
const { parseAttachmentDataUrl } = require('./security');

const VALID_CATEGORIES = new Set([
  'notes',
  'pyq',
  'assignment',
  'code_snippet',
  'video',
  'link',
  'document',
  'image'
]);

function validateHttpUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1000) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function extractYoutubeId(urlStr) {
  try {
    const u = new URL(urlStr);
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'youtu.be') {
      const id = u.pathname.slice(1).split('/')[0];
      return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host === 'youtube.com' || host === 'm.youtube.com') {
      if (u.pathname === '/watch') {
        const id = u.searchParams.get('v');
        return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
      }
      const match = u.pathname.match(/^\/(?:embed|shorts)\/([A-Za-z0-9_-]{11})/);
      return match ? match[1] : null;
    }
  } catch {}
  return null;
}

function formatResource(row) {
  const youtubeId = row.kind === 'youtube' && row.url ? extractYoutubeId(row.url) : null;
  return {
    id: Number(row.id),
    room: row.room_slug,
    uploaderId: row.uploader_id,
    uploaderName: row.uploader_name,
    uploaderAvatarUrl: row.uploader_avatar_url || null,
    title: row.title,
    description: row.description || '',
    category: row.category,
    kind: row.kind,
    url: row.url || null,
    youtubeId,
    uploadId: row.upload_id || null,
    mime: row.mime || null,
    sizeBytes: row.size_bytes ? Number(row.size_bytes) : null,
    codeLanguage: row.code_language || null,
    codeContent: row.code_content || null,
    bookmarked: Boolean(row.bookmarked),
    createdAt: Number(row.created_at)
  };
}

async function getResources(roomSlug, viewerUserId, { category = 'all', q = '', bookmarkedOnly = false } = {}) {
  const params = [roomSlug, viewerUserId];
  const conditions = ['rr.room_slug = $1'];

  if (category && category !== 'all' && VALID_CATEGORIES.has(category)) {
    params.push(category);
    conditions.push(`rr.category = $${params.length}`);
  }
  if (bookmarkedOnly) {
    conditions.push('rb.user_id IS NOT NULL');
  }
  const cleanQ = typeof q === 'string' ? q.trim() : '';
  if (cleanQ) {
    const escaped = `%${cleanQ.replace(/[\\%_]/g, '\\$&')}%`;
    params.push(escaped);
    const idx = params.length;
    conditions.push(
      `(rr.title ILIKE $${idx} ESCAPE '\\' OR rr.description ILIKE $${idx} ESCAPE '\\' OR COALESCE(rr.code_content, '') ILIKE $${idx} ESCAPE '\\')`
    );
  }

  const { rows } = await getPool().query(
    `SELECT rr.*, u.name AS uploader_name, u.avatar_url AS uploader_avatar_url,
            (rb.user_id IS NOT NULL) AS bookmarked
     FROM room_resources rr
     JOIN users u ON u.id = rr.uploader_id
     LEFT JOIN resource_bookmarks rb ON rb.resource_id = rr.id AND rb.user_id = $2
     WHERE ${conditions.join(' AND ')}
     ORDER BY rr.created_at DESC
     LIMIT 120`,
    params
  );

  return rows.map(formatResource);
}

async function createResource({ roomSlug, user, payload }) {
  const title = typeof payload?.title === 'string' ? payload.title.trim() : '';
  const description = typeof payload?.description === 'string' ? payload.description.trim().slice(0, 500) : '';
  const category = VALID_CATEGORIES.has(payload?.category) ? payload.category : 'notes';
  const kind = ['file', 'link', 'youtube', 'snippet'].includes(payload?.kind) ? payload.kind : 'link';

  if (!title || title.length > 120) {
    return { status: 400, error: 'Enter a resource title (1–120 characters).' };
  }

  const db = getPool();
  let url = null;
  let uploadId = null;
  let mime = null;
  let sizeBytes = null;
  let codeLanguage = null;
  let codeContent = null;

  if (kind === 'file') {
    const parsed = parseAttachmentDataUrl(payload?.fileDataUrl, payload?.fileName);
    if (!parsed) return { status: 400, error: 'Please select a file to upload.' };
    if (parsed.error) return { status: 400, error: parsed.error };
    const filename = `${crypto.randomUUID()}.${parsed.ext}`;
    await db.query(
      `INSERT INTO uploads(filename, mime, data, created_at, room_slug, uploader_id, original_name, size_bytes)
       VALUES($1, $2, $3, $4, $5, $6, $7, $8)`,
      [filename, parsed.mime, parsed.buffer, Date.now(), roomSlug, user.id, parsed.name, parsed.buffer.length]
    );
    uploadId = filename;
    url = `/uploads/${filename}`;
    mime = parsed.mime;
    sizeBytes = parsed.buffer.length;
  } else if (kind === 'link' || kind === 'youtube') {
    const safeUrl = validateHttpUrl(payload?.url);
    if (!safeUrl) {
      return { status: 400, error: 'Enter a valid http:// or https:// URL.' };
    }
    if (kind === 'youtube' && !extractYoutubeId(safeUrl)) {
      return { status: 400, error: 'Enter a valid YouTube video URL.' };
    }
    url = safeUrl;
  } else if (kind === 'snippet') {
    const code = typeof payload?.codeContent === 'string' ? payload.codeContent : '';
    if (!code.trim() || code.length > 20_000) {
      return { status: 400, error: 'Code snippet must be between 1 and 20,000 characters.' };
    }
    codeContent = code;
    codeLanguage =
      typeof payload?.codeLanguage === 'string' && payload.codeLanguage.trim()
        ? payload.codeLanguage.trim().toLowerCase().slice(0, 24)
        : 'text';
  }

  const now = Date.now();
  const insertRes = await db.query(
    `INSERT INTO room_resources(
       room_slug, uploader_id, title, description, category, kind,
       url, upload_id, mime, size_bytes, code_language, code_content, created_at
     )
     VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     RETURNING id`,
    [
      roomSlug,
      user.id,
      title,
      description,
      category,
      kind,
      url,
      uploadId,
      mime,
      sizeBytes,
      codeLanguage,
      codeContent,
      now
    ]
  );

  const { rows } = await db.query(
    `SELECT rr.*, u.name AS uploader_name, u.avatar_url AS uploader_avatar_url, FALSE AS bookmarked
     FROM room_resources rr
     JOIN users u ON u.id = rr.uploader_id
     WHERE rr.id = $1`,
    [insertRes.rows[0].id]
  );

  return { resource: formatResource(rows[0]) };
}

async function toggleResourceBookmark({ roomSlug, resourceId, user }) {
  const id = Number(resourceId);
  if (!Number.isInteger(id) || id <= 0) {
    return { status: 400, error: 'Invalid resource ID.' };
  }
  const db = getPool();
  const check = await db.query('SELECT id, room_slug FROM room_resources WHERE id = $1', [id]);
  if (!check.rows.length || check.rows[0].room_slug !== roomSlug) {
    return { status: 404, error: 'Resource not found.' };
  }

  const delRes = await db.query(
    'DELETE FROM resource_bookmarks WHERE user_id = $1 AND resource_id = $2',
    [user.id, id]
  );
  let bookmarked = false;
  if (delRes.rowCount === 0) {
    await db.query(
      'INSERT INTO resource_bookmarks(user_id, resource_id, created_at) VALUES($1, $2, $3) ON CONFLICT DO NOTHING',
      [user.id, id, Date.now()]
    );
    bookmarked = true;
  }
  return { id, bookmarked };
}

async function deleteResource({ roomSlug, resourceId, user, role }) {
  const id = Number(resourceId);
  if (!Number.isInteger(id) || id <= 0) {
    return { status: 400, error: 'Invalid resource ID.' };
  }
  const db = getPool();
  const { rows } = await db.query(
    'SELECT id, room_slug, uploader_id, upload_id FROM room_resources WHERE id = $1',
    [id]
  );
  const existing = rows[0];
  if (!existing || existing.room_slug !== roomSlug) {
    return { status: 404, error: 'Resource not found.' };
  }
  const canDelete = existing.uploader_id === user.id || role === 'owner' || role === 'moderator';
  if (!canDelete) {
    return { status: 403, error: 'Only the uploader or a room moderator can delete this resource.' };
  }

  await db.query('DELETE FROM room_resources WHERE id = $1', [id]);
  if (existing.upload_id) {
    await db.query('DELETE FROM uploads WHERE filename = $1 AND room_slug = $2', [
      existing.upload_id,
      roomSlug
    ]);
  }
  return { id, room: roomSlug };
}

module.exports = {
  getResources,
  createResource,
  toggleResourceBookmark,
  deleteResource
};
