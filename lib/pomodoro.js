const { getPool } = require('./db');

const MODE_PRESETS_SEC = new Map([
  ['focus', 25 * 60],
  ['short_break', 5 * 60],
  ['long_break', 15 * 60]
]);

function computeRemainingSec(row, now = Date.now()) {
  if (!row) return 1500;
  if (row.status === 'running' && row.started_at) {
    const elapsed = Math.floor((now - Number(row.started_at)) / 1000);
    return Math.max(0, Number(row.paused_remaining_sec) - elapsed);
  }
  return Math.max(0, Number(row.paused_remaining_sec));
}

function formatPomodoroState(row, now = Date.now()) {
  return {
    room: row.room_slug,
    mode: row.mode,
    durationSec: Number(row.duration_sec),
    status: row.status,
    startedAt: row.started_at ? Number(row.started_at) : null,
    pausedRemainingSec: Number(row.paused_remaining_sec),
    remainingSec: computeRemainingSec(row, now),
    completedCycles: Number(row.completed_cycles || 0),
    updatedBy: row.updated_by || null,
    updatedAt: Number(row.updated_at),
    serverTime: now
  };
}

async function getOrInitPomodoro(roomSlug) {
  const db = getPool();
  const now = Date.now();
  await db.query(
    `INSERT INTO pomodoro_rooms(room_slug, mode, duration_sec, status, paused_remaining_sec, updated_at)
     VALUES($1, 'focus', 1500, 'idle', 1500, $2)
     ON CONFLICT (room_slug) DO NOTHING`,
    [roomSlug, now]
  );
  const { rows } = await db.query('SELECT * FROM pomodoro_rooms WHERE room_slug = $1', [roomSlug]);
  return rows[0];
}

async function completeIfExpired(roomSlug, participantUserIds = []) {
  const db = getPool();
  const row = await getOrInitPomodoro(roomSlug);
  const now = Date.now();
  if (row.status !== 'running' || !row.started_at) {
    return { completed: false, state: formatPomodoroState(row, now) };
  }
  if (computeRemainingSec(row, now) > 0) {
    return { completed: false, state: formatPomodoroState(row, now) };
  }

  const cycleDelta = row.mode === 'focus' ? 1 : 0;
  const updRes = await db.query(
    `UPDATE pomodoro_rooms
     SET status = 'idle',
         paused_remaining_sec = duration_sec,
         started_at = NULL,
         last_logged_started_at = $2,
         completed_cycles = completed_cycles + $3,
         updated_at = $4
     WHERE room_slug = $1
       AND status = 'running'
       AND started_at = $2
       AND (last_logged_started_at IS NULL OR last_logged_started_at <> $2)
     RETURNING *`,
    [roomSlug, Number(row.started_at), cycleDelta, now]
  );

  if (!updRes.rows.length) {
    const fresh = await getOrInitPomodoro(roomSlug);
    return { completed: false, state: formatPomodoroState(fresh, now) };
  }

  const updatedRow = updRes.rows[0];
  if (row.mode === 'focus') {
    const userIdSet = new Set(participantUserIds.filter(Boolean));
    if (row.updated_by) userIdSet.add(row.updated_by);
    for (const uid of userIdSet) {
      await db.query(
        `INSERT INTO study_sessions(user_id, room_slug, mode, duration_sec, completed_at)
         VALUES($1, $2, $3, $4, $5)`,
        [uid, roomSlug, row.mode, Number(row.duration_sec), now]
      );
    }
  }

  return {
    completed: true,
    completedMode: row.mode,
    durationSec: Number(row.duration_sec),
    state: formatPomodoroState(updatedRow, now)
  };
}

async function getPomodoroWithStats(roomSlug, userId, onlineUserIds = []) {
  const { state } = await completeIfExpired(roomSlug, onlineUserIds);
  const db = getPool();

  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const todayMs = startOfToday.getTime();

  const [historyRes, todayRes] = await Promise.all([
    db.query(
      `SELECT ss.id, ss.user_id, u.name, ss.mode, ss.duration_sec, ss.completed_at
       FROM study_sessions ss
       JOIN users u ON u.id = ss.user_id
       WHERE ss.room_slug = $1
       ORDER BY ss.completed_at DESC
       LIMIT 15`,
      [roomSlug]
    ),
    db.query(
      `SELECT COALESCE(SUM(duration_sec), 0)::int AS total_sec, COUNT(*)::int AS sessions_count
       FROM study_sessions
       WHERE user_id = $1 AND mode = 'focus' AND completed_at >= $2`,
      [userId, todayMs]
    )
  ]);

  return {
    state,
    history: historyRes.rows.map(r => ({
      id: Number(r.id),
      userId: r.user_id,
      userName: r.name,
      mode: r.mode,
      durationSec: Number(r.duration_sec),
      completedAt: Number(r.completed_at)
    })),
    todayStats: {
      focusSeconds: Number(todayRes.rows[0]?.total_sec || 0),
      sessionsCount: Number(todayRes.rows[0]?.sessions_count || 0)
    }
  };
}

async function updatePomodoro({ roomSlug, user, action, mode, customMinutes, onlineUserIds = [] }) {
  const db = getPool();
  const checked = await completeIfExpired(roomSlug, onlineUserIds);
  const current = await getOrInitPomodoro(roomSlug);
  const now = Date.now();

  if (action === 'set_mode') {
    let nextMode = typeof mode === 'string' ? mode : 'focus';
    let nextDuration;
    if (nextMode === 'custom') {
      const mins = Number(customMinutes);
      if (!Number.isFinite(mins) || mins < 1 || mins > 180) {
        return { status: 400, error: 'Custom duration must be between 1 and 180 minutes.' };
      }
      nextDuration = Math.round(mins) * 60;
    } else if (MODE_PRESETS_SEC.has(nextMode)) {
      nextDuration = MODE_PRESETS_SEC.get(nextMode);
    } else {
      return { status: 400, error: 'Invalid timer mode.' };
    }

    const { rows } = await db.query(
      `UPDATE pomodoro_rooms
       SET mode = $2, duration_sec = $3, status = 'idle',
           started_at = NULL, paused_remaining_sec = $3,
           updated_by = $4, updated_at = $5
       WHERE room_slug = $1
       RETURNING *`,
      [roomSlug, nextMode, nextDuration, user.id, now]
    );
    return { state: formatPomodoroState(rows[0], now), wasCompleted: checked.completed };
  }

  if (action === 'start' || action === 'resume') {
    if (current.status === 'running') {
      return { state: formatPomodoroState(current, now), wasCompleted: checked.completed };
    }
    const rem = Number(current.paused_remaining_sec) > 0
      ? Number(current.paused_remaining_sec)
      : Number(current.duration_sec);
    const { rows } = await db.query(
      `UPDATE pomodoro_rooms
       SET status = 'running', started_at = $2, paused_remaining_sec = $3,
           updated_by = $4, updated_at = $2
       WHERE room_slug = $1
       RETURNING *`,
      [roomSlug, now, rem, user.id]
    );
    return { state: formatPomodoroState(rows[0], now), wasCompleted: checked.completed };
  }

  if (action === 'pause') {
    if (current.status !== 'running') {
      return { state: formatPomodoroState(current, now), wasCompleted: checked.completed };
    }
    const remaining = computeRemainingSec(current, now);
    const { rows } = await db.query(
      `UPDATE pomodoro_rooms
       SET status = 'paused', started_at = NULL, paused_remaining_sec = $2,
           updated_by = $3, updated_at = $4
       WHERE room_slug = $1
       RETURNING *`,
      [roomSlug, remaining, user.id, now]
    );
    return { state: formatPomodoroState(rows[0], now), wasCompleted: checked.completed };
  }

  if (action === 'reset') {
    const { rows } = await db.query(
      `UPDATE pomodoro_rooms
       SET status = 'idle', started_at = NULL, paused_remaining_sec = duration_sec,
           updated_by = $2, updated_at = $3
       WHERE room_slug = $1
       RETURNING *`,
      [roomSlug, user.id, now]
    );
    return { state: formatPomodoroState(rows[0], now), wasCompleted: checked.completed };
  }

  if (action === 'complete') {
    if (current.status === 'running' && computeRemainingSec(current, now) === 0) {
      return { state: checked.state, wasCompleted: checked.completed };
    }
    return { state: formatPomodoroState(current, now), wasCompleted: false };
  }

  return { status: 400, error: 'Unsupported timer action.' };
}

module.exports = {
  computeRemainingSec,
  getPomodoroWithStats,
  completeIfExpired,
  updatePomodoro
};
