import React, { useState } from 'react';
import Avatar from './Avatar';
import {
  AlertTriangle,
  CalendarClock,
  CheckSquare,
  Plus,
  Search,
  Trash2,
  X
} from 'lucide-react';

const STATUS_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'pending', label: 'Pending' },
  { id: 'in_progress', label: 'In Progress' },
  { id: 'completed', label: 'Completed' },
  { id: 'overdue', label: 'Overdue' }
];

function formatDeadline(dueAt, status) {
  if (!dueAt) return null;
  const now = Date.now();
  const diffMs = dueAt - now;
  const isOverdue = status !== 'completed' && diffMs < 0;
  const isSoon = status !== 'completed' && diffMs >= 0 && diffMs <= 24 * 60 * 60 * 1000;
  const label = new Date(dueAt).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
  return { label, isOverdue, isSoon };
}

export default function TasksPanel({
  currentUser,
  canModerate,
  members,
  tasks,
  summary,
  loading,
  statusFilter,
  mineOnly,
  searchQuery,
  onChangeFilter,
  onToggleMineOnly,
  onChangeSearch,
  onCreateTask,
  onUpdateTask,
  onDeleteTask
}) {
  const [addOpen, setAddOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [assigneeId, setAssigneeId] = useState('');
  const [priority, setPriority] = useState('medium');
  const [dueLocal, setDueLocal] = useState('');
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const completionPct =
    summary?.total > 0 ? Math.round((summary.completed / summary.total) * 100) : 0;

  const handleSubmit = async e => {
    e.preventDefault();
    if (submitting) return;
    setFormError('');
    setSubmitting(true);
    try {
      const dueAt = dueLocal ? new Date(dueLocal).getTime() : null;
      const res = await onCreateTask({
        title,
        description,
        assigneeId: assigneeId || null,
        priority,
        dueAt
      });
      if (res?.error) {
        setFormError(res.error);
        return;
      }
      setTitle('');
      setDescription('');
      setAssigneeId('');
      setPriority('medium');
      setDueLocal('');
      setAddOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="study-panel tasks-panel">
      <div className="tasks-progress-card">
        <div className="tasks-progress-head">
          <div>
            <h3>Collaborative Tasks</h3>
            <p className="panel-sub">
              {summary?.completed || 0} of {summary?.total || 0} completed ({completionPct}%)
            </p>
          </div>
          <button
            type="button"
            id="add-task-btn"
            className="btn-sm"
            onClick={() => setAddOpen(v => !v)}
          >
            {addOpen ? <X className="icon-xs" aria-hidden="true" /> : <Plus className="icon-xs" aria-hidden="true" />}
            <span>{addOpen ? 'Cancel' : 'New Task'}</span>
          </button>
        </div>
        <div className="progress-track" aria-label={`Task completion ${completionPct}%`}>
          <div className="progress-fill" style={{ width: `${completionPct}%` }} />
        </div>
        {summary?.myDueSoon > 0 && (
          <div className="deadline-reminder-banner" role="alert">
            <AlertTriangle className="icon-xs" aria-hidden="true" />
            <span>
              Reminder: You have {summary.myDueSoon} assigned{' '}
              {summary.myDueSoon === 1 ? 'task' : 'tasks'} due within 24 hours or overdue.
            </span>
          </div>
        )}
      </div>

      {addOpen && (
        <form className="resource-add-form" onSubmit={handleSubmit}>
          <div className="field">
            <label htmlFor="task-title">Task Title</label>
            <input
              id="task-title"
              maxLength={160}
              required
              placeholder="e.g., Complete OS Assignment 3 report"
              value={title}
              onChange={e => setTitle(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="task-desc">Details (optional)</label>
            <input
              id="task-desc"
              maxLength={1000}
              placeholder="Acceptance criteria or notes…"
              value={description}
              onChange={e => setDescription(e.target.value)}
            />
          </div>
          <div className="task-form-grid">
            <div>
              <label htmlFor="task-assignee">Assign To</label>
              <select id="task-assignee" value={assigneeId} onChange={e => setAssigneeId(e.target.value)}>
                <option value="">Unassigned</option>
                {members.map(m => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="task-priority">Priority</label>
              <select id="task-priority" value={priority} onChange={e => setPriority(e.target.value)}>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </select>
            </div>
            <div>
              <label htmlFor="task-due">Deadline (optional)</label>
              <input
                id="task-due"
                type="datetime-local"
                value={dueLocal}
                onChange={e => setDueLocal(e.target.value)}
              />
            </div>
          </div>
          {formError && <small className="form-error-text">{formError}</small>}
          <div className="actions">
            <button type="submit" id="task-submit-btn" disabled={submitting}>
              {submitting ? 'Creating…' : 'Create Task'}
            </button>
          </div>
        </form>
      )}

      <div className="panel-toolbar">
        <div className="filter-pills" role="tablist" aria-label="Filter tasks">
          {STATUS_FILTERS.map(f => (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={String(statusFilter === f.id)}
              className={`mode-pill ${statusFilter === f.id ? 'is-active' : ''}`}
              onClick={() => onChangeFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
          <button
            type="button"
            className={`mode-pill ${mineOnly ? 'is-active' : ''}`}
            onClick={() => onToggleMineOnly(!mineOnly)}
          >
            Assigned to me
          </button>
        </div>
        <div className="panel-search-box">
          <Search className="icon-xs" aria-hidden="true" />
          <input
            type="search"
            id="task-search-input"
            placeholder="Search tasks…"
            value={searchQuery}
            onChange={e => onChangeSearch(e.target.value)}
          />
        </div>
      </div>

      {loading ? (
        <p className="panel-empty">Loading tasks…</p>
      ) : tasks.length === 0 ? (
        <div className="panel-empty-box">
          <CheckSquare className="empty-icon" aria-hidden="true" />
          <p className="empty-title">No tasks match this filter</p>
          <p className="empty-hint">
            Break down group assignments, assign owners, and set deadlines to stay on track.
          </p>
        </div>
      ) : (
        <div className="tasks-list">
          {tasks.map(t => {
            const dl = formatDeadline(t.dueAt, t.status);
            const canEdit =
              t.creatorId === currentUser.id || t.assigneeId === currentUser.id || canModerate;
            const canDelete = t.creatorId === currentUser.id || canModerate;
            return (
              <article key={t.id} className={`task-card status-${t.status}`}>
                <div className="task-card-main">
                  <div className="task-card-head">
                    <span className={`priority-pill priority-${t.priority}`}>{t.priority}</span>
                    <h4 className={t.status === 'completed' ? 'is-done' : ''}>{t.title}</h4>
                  </div>
                  {t.description && <p className="resource-desc">{t.description}</p>}
                  <div className="task-meta-row">
                    {t.assigneeName ? (
                      <span className="task-assignee-chip">
                        <Avatar name={t.assigneeName} avatarUrl={t.assigneeAvatarUrl} size="sm" />
                        <span>{t.assigneeName}</span>
                      </span>
                    ) : (
                      <span className="panel-sub">Unassigned</span>
                    )}
                    {dl && (
                      <span
                        className={`task-deadline-chip ${
                          dl.isOverdue ? 'is-overdue' : dl.isSoon ? 'is-soon' : ''
                        }`}
                      >
                        <CalendarClock className="icon-xs" aria-hidden="true" />
                        <span>{dl.isOverdue ? `Overdue · ${dl.label}` : dl.label}</span>
                      </span>
                    )}
                  </div>
                </div>

                <div className="task-card-controls">
                  <select
                    id={`task-status-${t.id}`}
                    name={`taskStatus-${t.id}`}
                    aria-label={`Status for ${t.title}`}
                    value={t.status}
                    disabled={!canEdit}
                    onChange={e => onUpdateTask(t.id, { status: e.target.value })}
                  >
                    <option value="pending">Pending</option>
                    <option value="in_progress">In Progress</option>
                    <option value="completed">Completed</option>
                  </select>
                  {canDelete && (
                    <button
                      type="button"
                      className="msg-action-btn"
                      title="Delete task"
                      onClick={() => onDeleteTask(t.id)}
                    >
                      <Trash2 className="icon-xs" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
