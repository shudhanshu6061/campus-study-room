const { getPool } = require('./db');
const { MAX_MESSAGE_LENGTH } = require('./config');
const { saveMessage } = require('./messages');

async function getAnswersForQuestions(questionIds) {
  const map = new Map();
  if (!questionIds.length) return map;

  const { rows: answerRows } = await getPool().query(
    `SELECT da.id, da.question_msg_id, da.user_id, da.body, da.created_at,
            u.name AS author, u.avatar_url
     FROM doubt_answers da
     JOIN users u ON u.id = da.user_id
     WHERE da.question_msg_id = ANY($1::bigint[])
     ORDER BY da.created_at ASC`,
    [questionIds]
  );

  if (!answerRows.length) return map;
  const answerIds = answerRows.map(r => Number(r.id));
  const { rows: upvoteRows } = await getPool().query(
    `SELECT answer_id, ARRAY_AGG(user_id ORDER BY created_at ASC) AS user_ids
     FROM doubt_upvotes
     WHERE answer_id = ANY($1::bigint[])
     GROUP BY answer_id`,
    [answerIds]
  );

  const upvoteMap = new Map();
  for (const r of upvoteRows) {
    upvoteMap.set(Number(r.answer_id), Array.isArray(r.user_ids) ? r.user_ids : []);
  }

  for (const r of answerRows) {
    const qId = Number(r.question_msg_id);
    const aId = Number(r.id);
    if (!map.has(qId)) map.set(qId, []);
    const upvoterIds = upvoteMap.get(aId) || [];
    map.get(qId).push({
      id: aId,
      questionId: qId,
      userId: r.user_id,
      author: r.author,
      avatarUrl: r.avatar_url || null,
      body: r.body,
      createdAt: Number(r.created_at),
      upvotesCount: upvoterIds.length,
      upvoterIds
    });
  }

  return map;
}

function formatDoubt(row, answers = []) {
  return {
    id: Number(row.id),
    room: row.room,
    userId: row.user_id || null,
    author: row.current_author || row.author,
    avatarUrl: row.avatar_url || null,
    body: row.body,
    image: row.image || null,
    attachment: row.attachment_url
      ? {
          url: row.attachment_url,
          name: row.attachment_name || 'attachment',
          mime: row.attachment_mime || null,
          size: row.attachment_size ? Number(row.attachment_size) : null
        }
      : null,
    time: Number(row.time),
    doubtStatus: row.doubt_status || 'unanswered',
    acceptedAnswerId: row.accepted_answer_id ? Number(row.accepted_answer_id) : null,
    answers
  };
}

async function getDoubts(roomSlug, { status = 'all', q = '' } = {}) {
  const db = getPool();
  const params = [roomSlug];
  const conditions = [`m.room = $1`, `m.is_doubt = TRUE`, `m.deleted_at IS NULL`];

  if (status && status !== 'all' && ['unanswered', 'discussing', 'solved'].includes(status)) {
    params.push(status);
    conditions.push(`m.doubt_status = $${params.length}`);
  }

  const cleanQ = typeof q === 'string' ? q.trim() : '';
  if (cleanQ) {
    const escaped = `%${cleanQ.replace(/[\\%_]/g, '\\$&')}%`;
    params.push(escaped);
    const idx = params.length;
    conditions.push(
      `(m.body ILIKE $${idx} ESCAPE '\\' OR EXISTS (
        SELECT 1 FROM doubt_answers da WHERE da.question_msg_id = m.id AND da.body ILIKE $${idx} ESCAPE '\\'
      ))`
    );
  }

  const { rows } = await db.query(
    `SELECT m.id, m.room, m.user_id, m.author, u.name AS current_author, u.avatar_url,
            m.body, m.image, m.attachment_url, m.attachment_name, m.attachment_mime, m.attachment_size,
            m.time, m.doubt_status, m.accepted_answer_id
     FROM messages m
     LEFT JOIN users u ON u.id = m.user_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY
       CASE m.doubt_status WHEN 'unanswered' THEN 0 WHEN 'discussing' THEN 1 ELSE 2 END ASC,
       m.id DESC
     LIMIT 100`,
    params
  );

  const ids = rows.map(r => Number(r.id));
  const answersMap = await getAnswersForQuestions(ids);
  return rows.map(r => formatDoubt(r, answersMap.get(Number(r.id)) || []));
}

async function getDoubtById(questionId) {
  const { rows } = await getPool().query(
    `SELECT m.id, m.room, m.user_id, m.author, u.name AS current_author, u.avatar_url,
            m.body, m.image, m.attachment_url, m.attachment_name, m.attachment_mime, m.attachment_size,
            m.time, m.doubt_status, m.accepted_answer_id
     FROM messages m
     LEFT JOIN users u ON u.id = m.user_id
     WHERE m.id = $1 AND m.is_doubt = TRUE AND m.deleted_at IS NULL`,
    [questionId]
  );
  if (!rows.length) return null;
  const answersMap = await getAnswersForQuestions([Number(questionId)]);
  return formatDoubt(rows[0], answersMap.get(Number(questionId)) || []);
}

async function createDoubt({ room, user, body, attachmentDataUrl, attachmentName, clientMsgId }) {
  const saved = await saveMessage({
    room,
    user,
    body,
    attachmentDataUrl,
    attachmentName,
    clientMsgId
  });
  if (saved.error) return saved;

  await getPool().query(
    `UPDATE messages SET is_doubt = TRUE, doubt_status = 'unanswered' WHERE id = $1`,
    [saved.message.id]
  );
  const doubt = await getDoubtById(saved.message.id);
  return { doubt, message: { ...saved.message, isDoubt: true, doubtStatus: 'unanswered' } };
}

async function convertMessageToDoubt({ room, messageId }) {
  const id = Number(messageId);
  if (!Number.isInteger(id) || id <= 0) {
    return { status: 400, error: 'Invalid message ID.' };
  }
  const db = getPool();
  const { rows } = await db.query(
    'SELECT id, room, deleted_at, is_doubt FROM messages WHERE id = $1',
    [id]
  );
  const msg = rows[0];
  if (!msg || msg.room !== room) return { status: 404, error: 'Message not found.' };
  if (msg.deleted_at) return { status: 400, error: 'Cannot mark a deleted message as a doubt.' };

  if (!msg.is_doubt) {
    await db.query(
      `UPDATE messages SET is_doubt = TRUE, doubt_status = 'unanswered' WHERE id = $1`,
      [id]
    );
  }
  const doubt = await getDoubtById(id);
  return { doubt };
}

async function postDoubtAnswer({ room, questionId, user, body }) {
  const qId = Number(questionId);
  if (!Number.isInteger(qId) || qId <= 0) {
    return { status: 400, error: 'Invalid question ID.' };
  }
  const cleanBody = typeof body === 'string' ? body.trim() : '';
  if (!cleanBody || cleanBody.length > MAX_MESSAGE_LENGTH) {
    return { status: 400, error: `Answer must be between 1 and ${MAX_MESSAGE_LENGTH} characters.` };
  }

  const db = getPool();
  const qRes = await db.query(
    'SELECT id, room, is_doubt, doubt_status, deleted_at FROM messages WHERE id = $1',
    [qId]
  );
  const q = qRes.rows[0];
  if (!q || q.room !== room || !q.is_doubt || q.deleted_at) {
    return { status: 404, error: 'Doubt question not found.' };
  }

  const now = Date.now();
  const ansRes = await db.query(
    `INSERT INTO doubt_answers(question_msg_id, user_id, body, created_at)
     VALUES($1, $2, $3, $4)
     RETURNING id`,
    [qId, user.id, cleanBody, now]
  );

  let nextStatus = q.doubt_status;
  if (q.doubt_status === 'unanswered') {
    nextStatus = 'discussing';
    await db.query(`UPDATE messages SET doubt_status = 'discussing' WHERE id = $1`, [qId]);
  }

  const answer = {
    id: Number(ansRes.rows[0].id),
    questionId: qId,
    userId: user.id,
    author: user.name,
    avatarUrl: user.avatarUrl || null,
    body: cleanBody,
    createdAt: now,
    upvotesCount: 0,
    upvoterIds: []
  };

  return { answer, doubtStatus: nextStatus };
}

async function toggleAnswerUpvote({ room, answerId, user }) {
  const aId = Number(answerId);
  if (!Number.isInteger(aId) || aId <= 0) {
    return { status: 400, error: 'Invalid answer ID.' };
  }
  const db = getPool();
  const ansCheck = await db.query(
    `SELECT da.id, da.question_msg_id, m.room
     FROM doubt_answers da
     JOIN messages m ON m.id = da.question_msg_id
     WHERE da.id = $1 AND m.deleted_at IS NULL`,
    [aId]
  );
  const record = ansCheck.rows[0];
  if (!record || record.room !== room) {
    return { status: 404, error: 'Answer not found.' };
  }

  const delRes = await db.query(
    'DELETE FROM doubt_upvotes WHERE answer_id = $1 AND user_id = $2',
    [aId, user.id]
  );
  if (delRes.rowCount === 0) {
    await db.query(
      'INSERT INTO doubt_upvotes(answer_id, user_id, created_at) VALUES($1, $2, $3) ON CONFLICT DO NOTHING',
      [aId, user.id, Date.now()]
    );
  }

  const { rows } = await db.query(
    'SELECT user_id FROM doubt_upvotes WHERE answer_id = $1 ORDER BY created_at ASC',
    [aId]
  );
  const upvoterIds = rows.map(r => r.user_id);

  return {
    questionId: Number(record.question_msg_id),
    answerId: aId,
    upvotesCount: upvoterIds.length,
    upvoterIds
  };
}

async function selectAcceptedAnswer({ room, questionId, answerId, user, role }) {
  const qId = Number(questionId);
  if (!Number.isInteger(qId) || qId <= 0) {
    return { status: 400, error: 'Invalid question ID.' };
  }

  const db = getPool();
  const qRes = await db.query(
    'SELECT id, room, user_id, is_doubt, accepted_answer_id, deleted_at FROM messages WHERE id = $1',
    [qId]
  );
  const q = qRes.rows[0];
  if (!q || q.room !== room || !q.is_doubt || q.deleted_at) {
    return { status: 404, error: 'Doubt question not found.' };
  }

  const isAuthorized = q.user_id === user.id || role === 'owner' || role === 'moderator';
  if (!isAuthorized) {
    return {
      status: 403,
      error: 'Only the original question author or an authorized moderator can select an accepted answer.'
    };
  }

  const targetAnswerId = answerId ? Number(answerId) : null;
  if (!targetAnswerId || (q.accepted_answer_id && Number(q.accepted_answer_id) === targetAnswerId)) {
    const countRes = await db.query(
      'SELECT COUNT(*)::int AS cnt FROM doubt_answers WHERE question_msg_id = $1',
      [qId]
    );
    const nextStatus = countRes.rows[0].cnt > 0 ? 'discussing' : 'unanswered';
    await db.query(
      'UPDATE messages SET accepted_answer_id = NULL, doubt_status = $2 WHERE id = $1',
      [qId, nextStatus]
    );
    return { questionId: qId, acceptedAnswerId: null, doubtStatus: nextStatus };
  }

  const ansRes = await db.query(
    'SELECT id FROM doubt_answers WHERE id = $1 AND question_msg_id = $2',
    [targetAnswerId, qId]
  );
  if (!ansRes.rows.length) {
    return { status: 404, error: 'Selected answer does not belong to this question.' };
  }

  await db.query(
    `UPDATE messages SET accepted_answer_id = $2, doubt_status = 'solved' WHERE id = $1`,
    [qId, targetAnswerId]
  );
  return { questionId: qId, acceptedAnswerId: targetAnswerId, doubtStatus: 'solved' };
}

module.exports = {
  getDoubts,
  getDoubtById,
  createDoubt,
  convertMessageToDoubt,
  postDoubtAnswer,
  toggleAnswerUpvote,
  selectAcceptedAnswer
};
