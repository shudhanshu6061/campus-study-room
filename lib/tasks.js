const { getPool } = require('./db');

const VALID_STATUSES = new Set(['pending', 'in_progress', 'completed']);
const VALID_PRIORITIES = new Set(['low', 'medium', 'high']);

function formatTask(row) {
  return {
    id: Number(row.id),
    room: row.room_slug,
    creatorId: row.creator_id,
    creatorName: row.creator_name,
    assigneeId: row.assignee_id || null,
    assigneeName: row.assignee_name || null,
    assigneeAvatarUrl: row.assignee_avatar_url || null,
    title: row.title,
    description: row.description || '',
    status: row.status,
    priority: row.priority || 'medium',
    dueAt: row.due_at ? Number(row.due_at) : null,
    completedAt: row.completed_at ? Number(row.completed_at) : null,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at)
  };
}

async function getTaskById(taskId) {
  const { rows } = await getPool().query(
    `SELECT t.*,
            cu.name AS creator_name,
            au.name AS assignee_name,
            au.avatar_url AS assignee_avatar_url
     FROM room_tasks t
     JOIN users cu ON cu.id = t.creator_id
     LEFT JOIN users au ON au.id = t.assignee_id
     WHERE t.id = $1`,
    [taskId]
  );
  return rows[0] ? formatTask(rows[0]) : null;
}

async function getRoomTasks(roomSlug, userId, { status = 'all', mine = false, q = '' } = {}) {
  const db = getPool();
  const { rows: allRows } = await db.query(
    `SELECT t.*,
            cu.name AS creator_name,
            au.name AS assignee_name,
            au.avatar_url AS assignee_avatar_url
     FROM room_tasks t
     JOIN users cu ON cu.id = t.creator_id
     LEFT JOIN users au ON au.id = t.assignee_id
     WHERE t.room_slug = $1
     ORDER BY
       CASE t.status WHEN 'in_progress' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END ASC,
       COALESCE(t.due_at, 9999999999999) ASC,
       t.created_at DESC`,
    [roomSlug]
  );

  const now = Date.now();
  const soonWindow = now + 24 * 60 * 60 * 1000;
  const allTasks = allRows.map(formatTask);

  const summary = {
    total: allTasks.length,
    pending: 0,
    inProgress: 0,
    completed: 0,
    overdue: 0,
    myDueSoon: 0
  };

  for (const t of allTasks) {
    if (t.status === 'pending') summary.pending += 1;
    else if (t.status === 'in_progress') summary.inProgress += 1;
    else if (t.status === 'completed') summary.completed += 1;

    if (t.status !== 'completed' && t.dueAt) {
      if (t.dueAt < now) summary.overdue += 1;
      if (t.assigneeId === userId && t.dueAt <= soonWindow) {
        summary.myDueSoon += 1;
      }
    }
  }

  const cleanQ = typeof q === 'string' ? q.trim().toLowerCase() : '';
  const filtered = allTasks.filter(t => {
    if (mine && t.assigneeId !== userId) return false;
    if (status === 'overdue') {
      if (t.status === 'completed' || !t.dueAt || t.dueAt >= now) return false;
    } else if (status !== 'all' && VALID_STATUSES.has(status)) {
      if (t.status !== status) return false;
    }
    if (cleanQ) {
      const hay = `${t.title} ${t.description} ${t.assigneeName || ''}`.toLowerCase();
      if (!hay.includes(cleanQ)) return false;
    }
    return true;
  });

  return { tasks: filtered, summary };
}

async function createTask({ roomSlug, user, payload }) {
  const title = typeof payload?.title === 'string' ? payload.title.trim() : '';
  const description = typeof payload?.description === 'string' ? payload.description.trim().slice(0, 1000) : '';
  const priority = VALID_PRIORITIES.has(payload?.priority) ? payload.priority : 'medium';

  if (!title || title.length > 160) {
    return { status: 400, error: 'Task title must be between 1 and 160 characters.' };
  }

  const db = getPool();
  let assigneeId = null;
  if (typeof payload?.assigneeId === 'string' && payload.assigneeId.trim()) {
    const candidate = payload.assigneeId.trim();
    const memberRes = await db.query(
      'SELECT user_id FROM room_members WHERE room_slug = $1 AND user_id = $2',
      [roomSlug, candidate]
    );
    if (!memberRes.rows.length) {
      return { status: 400, error: 'Assignee must be a member of this study room.' };
    }
    assigneeId = candidate;
  }

  let dueAt = null;
  if (payload?.dueAt !== undefined && payload?.dueAt !== null && payload?.dueAt !== '') {
    const parsedDue = Number(payload.dueAt);
    if (!Number.isFinite(parsedDue) || parsedDue <= 0) {
      return { status: 400, error: 'Invalid deadline timestamp.' };
    }
    dueAt = Math.round(parsedDue);
  }

  const now = Date.now();
  const insRes = await db.query(
    `INSERT INTO room_tasks(
       room_slug, creator_id, assignee_id, title, description,
       status, priority, due_at, created_at, updated_at
     )
     VALUES($1, $2, $3, $4, $5, 'pending', $6, $7, $8, $8)
     RETURNING id`,
    [roomSlug, user.id, assigneeId, title, description, priority, dueAt, now]
  );

  const task = await getTaskById(Number(insRes.rows[0].id));
  return { task };
}

async function updateTask({ roomSlug, taskId, user, role, payload }) {
  const id = Number(taskId);
  if (!Number.isInteger(id) || id <= 0) return { status: 400, error: 'Invalid task ID.' };

  const db = getPool();
  const { rows } = await db.query('SELECT * FROM room_tasks WHERE id = $1', [id]);
  const existing = rows[0];
  if (!existing || existing.room_slug !== roomSlug) {
    return { status: 404, error: 'Task not found.' };
  }

  const canModify =
    existing.creator_id === user.id ||
    existing.assignee_id === user.id ||
    role === 'owner' ||
    role === 'moderator';
  if (!canModify) {
    return { status: 403, error: 'You do not have permission to update this task.' };
  }

  const nextTitle =
    typeof payload?.title === 'string' ? payload.title.trim() : existing.title;
  if (!nextTitle || nextTitle.length > 160) {
    return { status: 400, error: 'Task title must be between 1 and 160 characters.' };
  }

  const nextDescription =
    typeof payload?.description === 'string'
      ? payload.description.trim().slice(0, 1000)
      : existing.description;

  const nextStatus =
    payload?.status !== undefined
      ? VALID_STATUSES.has(payload.status)
        ? payload.status
        : null
      : existing.status;
  if (!nextStatus) return { status: 400, error: 'Invalid task status.' };

  const nextPriority =
    payload?.priority !== undefined
      ? VALID_PRIORITIES.has(payload.priority)
        ? payload.priority
        : null
      : existing.priority;
  if (!nextPriority) return { status: 400, error: 'Invalid task priority.' };

  let nextAssigneeId = existing.assignee_id;
  if (payload?.assigneeId !== undefined) {
    if (!payload.assigneeId) {
      nextAssigneeId = null;
    } else if (typeof payload.assigneeId === 'string') {
      const candidate = payload.assigneeId.trim();
      const memberRes = await db.query(
        'SELECT user_id FROM room_members WHERE room_slug = $1 AND user_id = $2',
        [roomSlug, candidate]
      );
      if (!memberRes.rows.length) {
        return { status: 400, error: 'Assignee must be a member of this study room.' };
      }
      nextAssigneeId = candidate;
    }
  }

  let nextDueAt = existing.due_at ? Number(existing.due_at) : null;
  if (payload?.dueAt !== undefined) {
    if (payload.dueAt === null || payload.dueAt === '') {
      nextDueAt = null;
    } else {
      const parsed = Number(payload.dueAt);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        return { status: 400, error: 'Invalid deadline timestamp.' };
      }
      nextDueAt = Math.round(parsed);
    }
  }

  const now = Date.now();
  const nextCompletedAt =
    nextStatus === 'completed'
      ? existing.completed_at
        ? Number(existing.completed_at)
        : now
      : null;

  await db.query(
    `UPDATE room_tasks
     SET title = $2, description = $3, status = $4, priority = $5,
         assignee_id = $6, due_at = $7, completed_at = $8, updated_at = $9
     WHERE id = $1`,
    [id, nextTitle, nextDescription, nextStatus, nextPriority, nextAssigneeId, nextDueAt, nextCompletedAt, now]
  );

  const task = await getTaskById(id);
  return { task };
}

async function deleteTask({ roomSlug, taskId, user, role }) {
  const id = Number(taskId);
  if (!Number.isInteger(id) || id <= 0) return { status: 400, error: 'Invalid task ID.' };

  const db = getPool();
  const { rows } = await db.query('SELECT id, room_slug, creator_id FROM room_tasks WHERE id = $1', [id]);
  const existing = rows[0];
  if (!existing || existing.room_slug !== roomSlug) {
    return { status: 404, error: 'Task not found.' };
  }
  if (existing.creator_id !== user.id && role !== 'owner' && role !== 'moderator') {
    return { status: 403, error: 'Only the task creator or a room moderator can delete this task.' };
  }

  await db.query('DELETE FROM room_tasks WHERE id = $1', [id]);
  return { id, room: roomSlug };
}

module.exports = {
  getRoomTasks,
  createTask,
  updateTask,
  deleteTask
};
