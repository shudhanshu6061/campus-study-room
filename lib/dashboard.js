const { getPool } = require('./db');

function dayKeyLocal(ts) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function computeStudyStreak(sessionTimestamps) {
  if (!sessionTimestamps.length) return 0;
  const activeDays = new Set(sessionTimestamps.map(ts => dayKeyLocal(Number(ts))));
  const cursor = new Date();
  cursor.setHours(0, 0, 0, 0);

  if (!activeDays.has(dayKeyLocal(cursor.getTime()))) {
    cursor.setDate(cursor.getDate() - 1);
    if (!activeDays.has(dayKeyLocal(cursor.getTime()))) {
      return 0;
    }
  }

  let streak = 0;
  while (activeDays.has(dayKeyLocal(cursor.getTime()))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

async function getPersonalDashboard(userId) {
  const db = getPool();
  const now = Date.now();

  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const todayStartMs = startOfToday.getTime();

  const sevenDaysAgo = new Date(startOfToday);
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);
  const weekStartMs = sevenDaysAgo.getTime();

  const [
    userRes,
    roomsCountRes,
    sessionsRes,
    doubtsSolvedRes,
    quizAttemptsRes,
    resourcesRes,
    pendingTasksRes,
    deadlinesRes,
    recentMsgsRes
  ] = await Promise.all([
    db.query('SELECT daily_goal_minutes FROM users WHERE id = $1', [userId]),
    db.query('SELECT COUNT(*)::int AS cnt FROM room_members WHERE user_id = $1', [userId]),
    db.query(
      `SELECT ss.id, ss.room_slug, r.name AS room_name, ss.duration_sec, ss.completed_at
       FROM study_sessions ss
       LEFT JOIN rooms r ON r.slug = ss.room_slug
       WHERE ss.user_id = $1 AND ss.mode = 'focus'
       ORDER BY ss.completed_at DESC`,
      [userId]
    ),
    db.query(
      `SELECT COUNT(DISTINCT m.id)::int AS cnt
       FROM messages m
       LEFT JOIN doubt_answers da ON da.id = m.accepted_answer_id
       WHERE m.is_doubt = TRUE
         AND m.doubt_status = 'solved'
         AND m.deleted_at IS NULL
         AND (m.user_id = $1 OR da.user_id = $1)`,
      [userId]
    ),
    db.query(
      `SELECT qa.id, qa.quiz_id, q.title, q.room_slug, r.name AS room_name,
              qa.score, qa.total, qa.time_taken_sec, qa.submitted_at
       FROM quiz_attempts qa
       JOIN quizzes q ON q.id = qa.quiz_id
       LEFT JOIN rooms r ON r.slug = q.room_slug
       WHERE qa.user_id = $1
       ORDER BY qa.submitted_at DESC
       LIMIT 50`,
      [userId]
    ),
    db.query(
      `SELECT rr.id, rr.title, rr.category, rr.room_slug, r.name AS room_name, rr.created_at
       FROM room_resources rr
       LEFT JOIN rooms r ON r.slug = rr.room_slug
       WHERE rr.uploader_id = $1
       ORDER BY rr.created_at DESC
       LIMIT 20`,
      [userId]
    ),
    db.query(
      `SELECT COUNT(*)::int AS cnt
       FROM room_tasks t
       JOIN room_members rm ON rm.room_slug = t.room_slug AND rm.user_id = $1
       WHERE t.status <> 'completed' AND (t.assignee_id = $1 OR t.creator_id = $1)`,
      [userId]
    ),
    db.query(
      `SELECT t.id, t.title, t.status, t.priority, t.due_at, t.room_slug, r.name AS room_name, t.assignee_id
       FROM room_tasks t
       JOIN room_members rm ON rm.room_slug = t.room_slug AND rm.user_id = $1
       JOIN rooms r ON r.slug = t.room_slug
       WHERE t.status <> 'completed' AND t.due_at IS NOT NULL
       ORDER BY t.due_at ASC
       LIMIT 8`,
      [userId]
    ),
    db.query(
      `SELECT m.id, m.room, r.name AS room_name, m.body, m.is_doubt, m.time
       FROM messages m
       JOIN rooms r ON r.slug = m.room
       WHERE m.user_id = $1 AND m.deleted_at IS NULL
       ORDER BY m.time DESC
       LIMIT 10`,
      [userId]
    )
  ]);

  const dailyGoalMinutes = Number(userRes.rows[0]?.daily_goal_minutes || 120);
  const sessions = sessionsRes.rows;

  let todayFocusSec = 0;
  let weeklyFocusSec = 0;
  const dailyMap = new Map();

  for (let i = 0; i < 7; i += 1) {
    const d = new Date(sevenDaysAgo);
    d.setDate(sevenDaysAgo.getDate() + i);
    dailyMap.set(dayKeyLocal(d.getTime()), {
      date: dayKeyLocal(d.getTime()),
      label: d.toLocaleDateString([], { weekday: 'short' }),
      minutes: 0,
      sessions: 0
    });
  }

  for (const s of sessions) {
    const ts = Number(s.completed_at);
    const sec = Number(s.duration_sec);
    if (ts >= todayStartMs) todayFocusSec += sec;
    if (ts >= weekStartMs) {
      weeklyFocusSec += sec;
      const bucket = dailyMap.get(dayKeyLocal(ts));
      if (bucket) {
        bucket.minutes += Math.round(sec / 60);
        bucket.sessions += 1;
      }
    }
  }

  const streak = computeStudyStreak(sessions.map(s => s.completed_at));

  const quizRows = quizAttemptsRes.rows;
  let totalPct = 0;
  let bestPct = 0;
  const quizPerformanceHistory = quizRows
    .slice(0, 10)
    .reverse()
    .map(q => {
      const pct = q.total > 0 ? Math.round((Number(q.score) / Number(q.total)) * 100) : 0;
      return {
        id: Number(q.id),
        title: q.title,
        score: Number(q.score),
        total: Number(q.total),
        percentage: pct,
        submittedAt: Number(q.submitted_at)
      };
    });

  for (const q of quizRows) {
    const pct = q.total > 0 ? (Number(q.score) / Number(q.total)) * 100 : 0;
    totalPct += pct;
    if (pct > bestPct) bestPct = pct;
  }
  const avgQuizPct = quizRows.length ? Math.round(totalPct / quizRows.length) : 0;

  // Merge recent activity timeline across sessions, quizzes, resources, and messages/doubts
  const activity = [];
  for (const s of sessions.slice(0, 6)) {
    activity.push({
      id: `pom-${s.id}`,
      type: 'pomodoro',
      title: `Completed ${Math.round(Number(s.duration_sec) / 60)}m focus session`,
      roomSlug: s.room_slug,
      roomName: s.room_name || s.room_slug || 'Study Room',
      time: Number(s.completed_at)
    });
  }
  for (const q of quizRows.slice(0, 6)) {
    activity.push({
      id: `quiz-${q.id}`,
      type: 'quiz',
      title: `Scored ${q.score}/${q.total} on "${q.title}"`,
      roomSlug: q.room_slug,
      roomName: q.room_name || q.room_slug,
      time: Number(q.submitted_at)
    });
  }
  for (const r of resourcesRes.rows.slice(0, 6)) {
    activity.push({
      id: `res-${r.id}`,
      type: 'resource',
      title: `Shared ${r.category.replace('_', ' ')}: "${r.title}"`,
      roomSlug: r.room_slug,
      roomName: r.room_name || r.room_slug,
      time: Number(r.created_at)
    });
  }
  for (const m of recentMsgsRes.rows.slice(0, 6)) {
    activity.push({
      id: `msg-${m.id}`,
      type: m.is_doubt ? 'doubt' : 'message',
      title: m.is_doubt ? `Asked doubt: "${m.body.slice(0, 60)}"` : `Posted in #${m.room_name}`,
      roomSlug: m.room,
      roomName: m.room_name,
      time: Number(m.time)
    });
  }
  activity.sort((a, b) => b.time - a.time);

  return {
    stats: {
      todayMinutes: Math.round(todayFocusSec / 60),
      weeklyMinutes: Math.round(weeklyFocusSec / 60),
      dailyGoalMinutes,
      studyStreakDays: streak,
      totalRoomsJoined: Number(roomsCountRes.rows[0]?.cnt || 0),
      completedPomodoros: sessions.length,
      questionsSolved: Number(doubtsSolvedRes.rows[0]?.cnt || 0),
      quizAttemptsCount: quizRows.length,
      averageQuizScorePct: avgQuizPct,
      bestQuizScorePct: Math.round(bestPct),
      resourcesShared: resourcesRes.rows.length,
      pendingTasks: Number(pendingTasksRes.rows[0]?.cnt || 0)
    },
    weeklyChart: [...dailyMap.values()],
    quizTrend: quizPerformanceHistory,
    upcomingDeadlines: deadlinesRes.rows.map(d => ({
      id: Number(d.id),
      title: d.title,
      status: d.status,
      priority: d.priority,
      dueAt: Number(d.due_at),
      isOverdue: Number(d.due_at) < now,
      roomSlug: d.room_slug,
      roomName: d.room_name,
      assignedToMe: d.assignee_id === userId
    })),
    recentActivity: activity.slice(0, 15)
  };
}

module.exports = { getPersonalDashboard };
