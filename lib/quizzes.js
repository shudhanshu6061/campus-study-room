const { getPool } = require('./db');

async function getLeaderboard(quizId) {
  const { rows } = await getPool().query(
    `SELECT DISTINCT ON (qa.user_id)
       qa.user_id, u.name, u.avatar_url,
       qa.score, qa.total, qa.time_taken_sec, qa.submitted_at,
       (SELECT COUNT(*)::int FROM quiz_attempts qa2 WHERE qa2.quiz_id = qa.quiz_id AND qa2.user_id = qa.user_id) AS attempts_count
     FROM quiz_attempts qa
     JOIN users u ON u.id = qa.user_id
     WHERE qa.quiz_id = $1
     ORDER BY qa.user_id, qa.score DESC, qa.time_taken_sec ASC, qa.submitted_at ASC`,
    [quizId]
  );

  const list = rows.map(r => ({
    userId: r.user_id,
    name: r.name,
    avatarUrl: r.avatar_url || null,
    score: Number(r.score),
    total: Number(r.total),
    timeTakenSec: Number(r.time_taken_sec),
    attemptsCount: Number(r.attempts_count || 1),
    submittedAt: Number(r.submitted_at)
  }));

  list.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.timeTakenSec !== b.timeTakenSec) return a.timeTakenSec - b.timeTakenSec;
    return a.submittedAt - b.submittedAt;
  });

  return list;
}

async function listQuizzes(roomSlug, userId) {
  const { rows } = await getPool().query(
    `SELECT q.*, u.name AS creator_name,
       (SELECT COUNT(*)::int FROM quiz_questions qq WHERE qq.quiz_id = q.id) AS question_count,
       (SELECT COUNT(DISTINCT qa.user_id)::int FROM quiz_attempts qa WHERE qa.quiz_id = q.id) AS participants_count,
       (SELECT MAX(qa.score)::int FROM quiz_attempts qa WHERE qa.quiz_id = q.id AND qa.user_id = $2) AS my_best_score,
       (SELECT COUNT(*)::int FROM quiz_attempts qa WHERE qa.quiz_id = q.id AND qa.user_id = $2) AS my_attempts_count
     FROM quizzes q
     JOIN users u ON u.id = q.creator_id
     WHERE q.room_slug = $1
     ORDER BY q.created_at DESC
     LIMIT 60`,
    [roomSlug, userId]
  );

  return rows.map(r => ({
    id: Number(r.id),
    room: r.room_slug,
    creatorId: r.creator_id,
    creatorName: r.creator_name,
    title: r.title,
    description: r.description || '',
    timeLimitSec: Number(r.time_limit_sec),
    status: r.status,
    questionCount: Number(r.question_count || 0),
    participantsCount: Number(r.participants_count || 0),
    myBestScore: r.my_best_score !== null && r.my_best_score !== undefined ? Number(r.my_best_score) : null,
    myAttemptsCount: Number(r.my_attempts_count || 0),
    createdAt: Number(r.created_at)
  }));
}

async function createQuiz({ roomSlug, user, payload }) {
  const title = typeof payload?.title === 'string' ? payload.title.trim() : '';
  const description = typeof payload?.description === 'string' ? payload.description.trim().slice(0, 500) : '';
  const timeLimitRaw = Number(payload?.timeLimitSec ?? 300);
  const timeLimitSec = Number.isFinite(timeLimitRaw) ? Math.round(timeLimitRaw) : 300;
  const rawQuestions = Array.isArray(payload?.questions) ? payload.questions : [];

  if (!title || title.length > 120) {
    return { status: 400, error: 'Quiz title must be between 1 and 120 characters.' };
  }
  if (timeLimitSec < 30 || timeLimitSec > 3600) {
    return { status: 400, error: 'Time limit must be between 30 seconds and 60 minutes.' };
  }
  if (rawQuestions.length < 1 || rawQuestions.length > 30) {
    return { status: 400, error: 'Quiz must have between 1 and 30 questions.' };
  }

  const cleanQuestions = [];
  for (let i = 0; i < rawQuestions.length; i += 1) {
    const q = rawQuestions[i];
    const prompt = typeof q?.prompt === 'string' ? q.prompt.trim() : '';
    const options = Array.isArray(q?.options)
      ? q.options.map(o => (typeof o === 'string' ? o.trim() : '')).filter(Boolean)
      : [];
    const correctIndex = Number(q?.correctIndex);
    const explanation = typeof q?.explanation === 'string' ? q.explanation.trim().slice(0, 600) : '';

    if (!prompt || prompt.length > 500) {
      return { status: 400, error: `Question ${i + 1}: enter a prompt (1–500 characters).` };
    }
    if (options.length < 2 || options.length > 6 || options.some(o => o.length > 200)) {
      return { status: 400, error: `Question ${i + 1}: provide 2–6 valid options.` };
    }
    if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex >= options.length) {
      return { status: 400, error: `Question ${i + 1}: select a valid correct option.` };
    }
    cleanQuestions.push({ prompt, options, correctIndex, explanation, position: i });
  }

  const client = await getPool().connect();
  const now = Date.now();
  try {
    await client.query('BEGIN');
    const qRes = await client.query(
      `INSERT INTO quizzes(room_slug, creator_id, title, description, time_limit_sec, status, created_at)
       VALUES($1, $2, $3, $4, $5, 'live', $6)
       RETURNING id`,
      [roomSlug, user.id, title, description, timeLimitSec, now]
    );
    const quizId = Number(qRes.rows[0].id);

    for (const item of cleanQuestions) {
      await client.query(
        `INSERT INTO quiz_questions(quiz_id, prompt, options, correct_index, explanation, position)
         VALUES($1, $2, $3::jsonb, $4, $5, $6)`,
        [quizId, item.prompt, JSON.stringify(item.options), item.correctIndex, item.explanation, item.position]
      );
    }
    await client.query('COMMIT');

    return {
      quiz: {
        id: quizId,
        room: roomSlug,
        creatorId: user.id,
        creatorName: user.name,
        title,
        description,
        timeLimitSec,
        status: 'live',
        questionCount: cleanQuestions.length,
        participantsCount: 0,
        myBestScore: null,
        myAttemptsCount: 0,
        createdAt: now
      }
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function getQuizForPlay({ roomSlug, quizId, userId, startAttempt = false }) {
  const id = Number(quizId);
  if (!Number.isInteger(id) || id <= 0) return { status: 400, error: 'Invalid quiz ID.' };

  const db = getPool();
  const qRes = await db.query(
    `SELECT q.*, u.name AS creator_name
     FROM quizzes q
     JOIN users u ON u.id = q.creator_id
     WHERE q.id = $1`,
    [id]
  );
  const quiz = qRes.rows[0];
  if (!quiz || quiz.room_slug !== roomSlug) return { status: 404, error: 'Quiz not found.' };

  let startedAt = null;
  if (startAttempt && quiz.status === 'live') {
    const now = Date.now();
    await db.query(
      `INSERT INTO quiz_starts(quiz_id, user_id, started_at)
       VALUES($1, $2, $3)
       ON CONFLICT (quiz_id, user_id) DO NOTHING`,
      [id, userId, now]
    );
  }
  const startRes = await db.query(
    'SELECT started_at FROM quiz_starts WHERE quiz_id = $1 AND user_id = $2',
    [id, userId]
  );
  if (startRes.rows.length) startedAt = Number(startRes.rows[0].started_at);

  const [questionsRes, attemptsRes, leaderboard] = await Promise.all([
    db.query(
      `SELECT id, prompt, options, position
       FROM quiz_questions
       WHERE quiz_id = $1
       ORDER BY position ASC`,
      [id]
    ),
    db.query(
      `SELECT id, score, total, time_taken_sec, submitted_at
       FROM quiz_attempts
       WHERE quiz_id = $1 AND user_id = $2
       ORDER BY submitted_at DESC
       LIMIT 20`,
      [id, userId]
    ),
    getLeaderboard(id)
  ]);

  // Never include correct_index or explanation before submission!
  const questions = questionsRes.rows.map(r => ({
    id: Number(r.id),
    prompt: r.prompt,
    options: Array.isArray(r.options) ? r.options : [],
    position: Number(r.position)
  }));

  const myAttempts = attemptsRes.rows.map(r => ({
    id: Number(r.id),
    score: Number(r.score),
    total: Number(r.total),
    timeTakenSec: Number(r.time_taken_sec),
    submittedAt: Number(r.submitted_at)
  }));

  return {
    quiz: {
      id: Number(quiz.id),
      room: quiz.room_slug,
      creatorId: quiz.creator_id,
      creatorName: quiz.creator_name,
      title: quiz.title,
      description: quiz.description || '',
      timeLimitSec: Number(quiz.time_limit_sec),
      status: quiz.status,
      startedAt,
      serverTime: Date.now(),
      createdAt: Number(quiz.created_at)
    },
    questions,
    myAttempts,
    leaderboard
  };
}

async function submitQuizAttempt({ roomSlug, quizId, userId, answers }) {
  const id = Number(quizId);
  if (!Number.isInteger(id) || id <= 0) return { status: 400, error: 'Invalid quiz ID.' };

  const db = getPool();
  const qRes = await db.query('SELECT * FROM quizzes WHERE id = $1', [id]);
  const quiz = qRes.rows[0];
  if (!quiz || quiz.room_slug !== roomSlug) return { status: 404, error: 'Quiz not found.' };
  if (quiz.status !== 'live') {
    return { status: 400, error: 'This quiz is closed and no longer accepts submissions.' };
  }

  const { rows: questionRows } = await db.query(
    'SELECT * FROM quiz_questions WHERE quiz_id = $1 ORDER BY position ASC',
    [id]
  );
  if (!questionRows.length) return { status: 400, error: 'Quiz has no questions.' };

  // Normalize submitted answers: accept object { [questionId]: selectedIndex } or array
  const answerMap = new Map();
  if (Array.isArray(answers)) {
    for (const entry of answers) {
      if (entry && entry.questionId !== undefined) {
        answerMap.set(Number(entry.questionId), Number(entry.selectedIndex));
      }
    }
  } else if (answers && typeof answers === 'object') {
    for (const [k, v] of Object.entries(answers)) {
      answerMap.set(Number(k), Number(v));
    }
  }

  let score = 0;
  const breakdown = [];
  const storedAnswers = [];
  for (const q of questionRows) {
    const qId = Number(q.id);
    const correctIndex = Number(q.correct_index);
    const selectedRaw = answerMap.get(qId);
    const selectedIndex = Number.isInteger(selectedRaw) && selectedRaw >= 0 ? selectedRaw : null;
    const isCorrect = selectedIndex === correctIndex;
    if (isCorrect) score += 1;

    storedAnswers.push({ questionId: qId, selectedIndex });
    breakdown.push({
      questionId: qId,
      prompt: q.prompt,
      options: Array.isArray(q.options) ? q.options : [],
      selectedIndex,
      correctIndex,
      isCorrect,
      explanation: q.explanation || ''
    });
  }

  const now = Date.now();
  const startRes = await db.query(
    'SELECT started_at FROM quiz_starts WHERE quiz_id = $1 AND user_id = $2',
    [id, userId]
  );
  let timeTakenSec = 1;
  if (startRes.rows.length) {
    const elapsedSec = Math.round((now - Number(startRes.rows[0].started_at)) / 1000);
    timeTakenSec = Math.max(1, Math.min(Number(quiz.time_limit_sec), elapsedSec));
    await db.query('DELETE FROM quiz_starts WHERE quiz_id = $1 AND user_id = $2', [id, userId]);
  }

  const total = questionRows.length;
  const insRes = await db.query(
    `INSERT INTO quiz_attempts(quiz_id, user_id, answers, score, total, time_taken_sec, submitted_at)
     VALUES($1, $2, $3::jsonb, $4, $5, $6, $7)
     RETURNING id`,
    [id, userId, JSON.stringify(storedAnswers), score, total, timeTakenSec, now]
  );

  const leaderboard = await getLeaderboard(id);
  return {
    attempt: {
      id: Number(insRes.rows[0].id),
      quizId: id,
      score,
      total,
      percentage: Math.round((score / total) * 100),
      timeTakenSec,
      submittedAt: now
    },
    breakdown,
    leaderboard
  };
}

async function getQuizResults({ roomSlug, quizId, userId }) {
  const id = Number(quizId);
  if (!Number.isInteger(id) || id <= 0) return { status: 400, error: 'Invalid quiz ID.' };

  const db = getPool();
  const qRes = await db.query('SELECT * FROM quizzes WHERE id = $1', [id]);
  const quiz = qRes.rows[0];
  if (!quiz || quiz.room_slug !== roomSlug) return { status: 404, error: 'Quiz not found.' };

  const [attemptsRes, leaderboard] = await Promise.all([
    db.query(
      `SELECT id, answers, score, total, time_taken_sec, submitted_at
       FROM quiz_attempts
       WHERE quiz_id = $1 AND user_id = $2
       ORDER BY submitted_at DESC
       LIMIT 20`,
      [id, userId]
    ),
    getLeaderboard(id)
  ]);

  const myAttempts = attemptsRes.rows.map(r => ({
    id: Number(r.id),
    score: Number(r.score),
    total: Number(r.total),
    timeTakenSec: Number(r.time_taken_sec),
    submittedAt: Number(r.submitted_at),
    answers: Array.isArray(r.answers) ? r.answers : []
  }));

  let reviewQuestions = null;
  if (myAttempts.length > 0 || quiz.creator_id === userId || quiz.status === 'closed') {
    const { rows: qRows } = await db.query(
      'SELECT id, prompt, options, correct_index, explanation, position FROM quiz_questions WHERE quiz_id = $1 ORDER BY position ASC',
      [id]
    );
    reviewQuestions = qRows.map(q => ({
      questionId: Number(q.id),
      prompt: q.prompt,
      options: Array.isArray(q.options) ? q.options : [],
      correctIndex: Number(q.correct_index),
      explanation: q.explanation || ''
    }));
  }

  return {
    quizId: id,
    status: quiz.status,
    myAttempts,
    leaderboard,
    reviewQuestions
  };
}

async function updateQuizStatus({ roomSlug, quizId, user, role, status }) {
  const id = Number(quizId);
  if (!Number.isInteger(id) || id <= 0) return { status: 400, error: 'Invalid quiz ID.' };
  if (!['live', 'closed'].includes(status)) return { status: 400, error: 'Invalid status.' };

  const db = getPool();
  const { rows } = await db.query('SELECT id, room_slug, creator_id FROM quizzes WHERE id = $1', [id]);
  const quiz = rows[0];
  if (!quiz || quiz.room_slug !== roomSlug) return { status: 404, error: 'Quiz not found.' };
  if (quiz.creator_id !== user.id && role !== 'owner' && role !== 'moderator') {
    return { status: 403, error: 'Only the quiz creator or a room moderator can update quiz status.' };
  }

  await db.query('UPDATE quizzes SET status = $2 WHERE id = $1', [id, status]);
  return { id, room: roomSlug, status };
}

async function deleteQuiz({ roomSlug, quizId, user, role }) {
  const id = Number(quizId);
  if (!Number.isInteger(id) || id <= 0) return { status: 400, error: 'Invalid quiz ID.' };

  const db = getPool();
  const { rows } = await db.query('SELECT id, room_slug, creator_id FROM quizzes WHERE id = $1', [id]);
  const quiz = rows[0];
  if (!quiz || quiz.room_slug !== roomSlug) return { status: 404, error: 'Quiz not found.' };
  if (quiz.creator_id !== user.id && role !== 'owner' && role !== 'moderator') {
    return { status: 403, error: 'Only the quiz creator or a room moderator can delete this quiz.' };
  }

  await db.query('DELETE FROM quizzes WHERE id = $1', [id]);
  return { id, room: roomSlug };
}

module.exports = {
  listQuizzes,
  createQuiz,
  getQuizForPlay,
  submitQuizAttempt,
  getQuizResults,
  updateQuizStatus,
  deleteQuiz
};
