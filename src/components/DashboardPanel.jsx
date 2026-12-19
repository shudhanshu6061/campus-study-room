import React, { useState } from 'react';
import {
  Award,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  Clock,
  Flame,
  FolderOpen,
  HelpCircle,
  ListChecks,
  RefreshCw,
  Target,
  Timer
} from 'lucide-react';

function plural(n, singular, pluralWord) {
  return `${n} ${n === 1 ? singular : pluralWord || `${singular}s`}`;
}

function formatMinutes(mins) {
  if (!mins || mins <= 0) return '0m';
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

export default function DashboardPanel({
  user,
  data,
  loading,
  onRefresh,
  onOpenRoom,
  onUpdateDailyGoal
}) {
  const [editingGoal, setEditingGoal] = useState(false);
  const [goalInput, setGoalInput] = useState(String(user?.dailyGoalMinutes || 120));
  const [savingGoal, setSavingGoal] = useState(false);

  if (loading && !data) {
    return (
      <div className="study-panel dashboard-panel">
        <p className="panel-empty">Loading your personal study analytics…</p>
      </div>
    );
  }

  const stats = data?.stats || {};
  const weeklyChart = data?.weeklyChart || [];
  const quizTrend = data?.quizTrend || [];
  const upcomingDeadlines = data?.upcomingDeadlines || [];
  const recentActivity = data?.recentActivity || [];

  const goalMinutes = user?.dailyGoalMinutes || stats.dailyGoalMinutes || 120;
  const goalPct = Math.min(100, Math.round(((stats.todayMinutes || 0) / Math.max(1, goalMinutes)) * 100));
  const chartMax = Math.max(goalMinutes, ...weeklyChart.map(d => d.minutes), 30);

  const handleSaveGoal = async e => {
    e.preventDefault();
    const val = Number(goalInput);
    if (!Number.isFinite(val) || val < 15 || val > 600 || savingGoal) return;
    setSavingGoal(true);
    try {
      const ok = await onUpdateDailyGoal(val);
      if (ok) setEditingGoal(false);
    } finally {
      setSavingGoal(false);
    }
  };

  return (
    <div className="study-panel dashboard-panel">
      <div className="dash-header">
        <div>
          <h2>Welcome back, {user?.name}</h2>
          <p className="panel-sub">
            {user?.college ? `${user.college}` : 'Your personal collaborative learning analytics'}
            {user?.branch ? ` · ${user.branch}` : ''}
            {user?.semester
              ? ` · ${/^sem\b/i.test(user.semester.trim()) ? user.semester.trim() : `Sem ${user.semester.trim()}`}`
              : ''}
          </p>
        </div>
        <div className="dash-header-actions">
          {onRefresh && (
            <button
              type="button"
              id="dash-refresh-btn"
              className="secondary btn-sm"
              disabled={loading}
              aria-label="Refresh dashboard"
              title="Refresh analytics"
              onClick={onRefresh}
            >
              <RefreshCw className={`icon-xs ${loading ? 'spin' : ''}`} aria-hidden="true" />
              <span className="hide-xs">Refresh</span>
            </button>
          )}
          <div className="dash-goal-pill">
          <Target className="icon-xs" aria-hidden="true" />
          <span>Daily goal: {formatMinutes(goalMinutes)} ({goalPct}%)</span>
          <button
            type="button"
            className="secondary btn-sm"
            onClick={() => {
              setGoalInput(String(goalMinutes));
              setEditingGoal(v => !v);
            }}
          >
            {editingGoal ? 'Cancel' : 'Edit goal'}
          </button>
          </div>
        </div>
      </div>

      {editingGoal && (
        <form className="dash-goal-form" onSubmit={handleSaveGoal}>
          <label htmlFor="dash-goal-mins">Daily study goal (minutes)</label>
          <input
            id="dash-goal-mins"
            type="number"
            min={15}
            max={600}
            value={goalInput}
            onChange={e => setGoalInput(e.target.value)}
          />
          <button type="submit" className="btn-sm" disabled={savingGoal}>
            {savingGoal ? 'Saving…' : 'Save goal'}
          </button>
        </form>
      )}

      <div className="dash-kpi-grid">
        <div className="dash-kpi-card">
          <span className="kpi-label"><Clock className="icon-xs" aria-hidden="true" /> Today&apos;s Study</span>
          <strong className="kpi-val">{formatMinutes(stats.todayMinutes)}</strong>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${goalPct}%` }} />
          </div>
        </div>
        <div className="dash-kpi-card">
          <span className="kpi-label"><Timer className="icon-xs" aria-hidden="true" /> Weekly Study</span>
          <strong className="kpi-val">{formatMinutes(stats.weeklyMinutes)}</strong>
          <span className="kpi-sub">{plural(stats.completedPomodoros || 0, 'focus session')} total</span>
        </div>
        <div className="dash-kpi-card">
          <span className="kpi-label"><Flame className="icon-xs" aria-hidden="true" /> Study Streak</span>
          <strong className="kpi-val">{plural(stats.studyStreakDays || 0, 'day')}</strong>
          <span className="kpi-sub">{plural(stats.totalRoomsJoined || 0, 'study room')} joined</span>
        </div>
        <div className="dash-kpi-card">
          <span className="kpi-label"><HelpCircle className="icon-xs" aria-hidden="true" /> Doubts Solved</span>
          <strong className="kpi-val">{stats.questionsSolved || 0}</strong>
          <span className="kpi-sub">{plural(stats.resourcesShared || 0, 'resource')} shared</span>
        </div>
        <div className="dash-kpi-card">
          <span className="kpi-label"><Award className="icon-xs" aria-hidden="true" /> Quiz Performance</span>
          <strong className="kpi-val">{stats.averageQuizScorePct || 0}% avg</strong>
          <span className="kpi-sub">
            Best: {stats.bestQuizScorePct || 0}% ({plural(stats.quizAttemptsCount || 0, 'attempt')})
          </span>
        </div>
        <div className="dash-kpi-card">
          <span className="kpi-label"><ListChecks className="icon-xs" aria-hidden="true" /> Pending Tasks</span>
          <strong className="kpi-val">{stats.pendingTasks || 0}</strong>
          <span className="kpi-sub">{plural(upcomingDeadlines.length, 'upcoming deadline')}</span>
        </div>
      </div>

      <div className="dash-charts-grid">
        <section className="dash-card">
          <div className="dash-card-head">
            <h3>7-Day Study Duration</h3>
            <span className="panel-sub">Goal line: {formatMinutes(goalMinutes)}/day</span>
          </div>
          <div className="weekly-bar-chart" role="img" aria-label="7-day study duration bar chart">
            <div
              className="goal-threshold-line"
              style={{ bottom: `${Math.min(100, (goalMinutes / chartMax) * 100)}%` }}
            />
            {weeklyChart.map(day => {
              const heightPct = Math.max(2, Math.round((day.minutes / chartMax) * 100));
              const metGoal = day.minutes >= goalMinutes;
              return (
                <div key={day.date} className="bar-col" title={`${day.label}: ${day.minutes}m (${day.sessions} sessions)`}>
                  <span className="bar-val">{day.minutes > 0 ? `${day.minutes}m` : ''}</span>
                  <div className="bar-track">
                    <div
                      className={`bar-fill ${metGoal ? 'met-goal' : ''}`}
                      style={{ height: `${day.minutes > 0 ? heightPct : 0}%` }}
                    />
                  </div>
                  <span className="bar-label">{day.label}</span>
                </div>
              );
            })}
          </div>
        </section>

        <section className="dash-card">
          <div className="dash-card-head">
            <h3>Recent Quiz Scores</h3>
            <span className="panel-sub">Last {plural(quizTrend.length, 'attempt')}</span>
          </div>
          {quizTrend.length === 0 ? (
            <p className="panel-empty">Take a live quiz in any room to chart your score progression.</p>
          ) : (
            <div className="weekly-bar-chart">
              {quizTrend.map(item => (
                <div key={item.id} className="bar-col" title={`${item.title}: ${item.score}/${item.total} (${item.percentage}%)`}>
                  <span className="bar-val">{item.percentage}%</span>
                  <div className="bar-track">
                    <div className="bar-fill met-goal" style={{ height: `${Math.max(4, item.percentage)}%` }} />
                  </div>
                  <span className="bar-label">
                    {item.title.slice(0, quizTrend.length <= 2 ? 20 : quizTrend.length <= 4 ? 14 : 9)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <div className="dash-bottom-grid">
        <section className="dash-card">
          <h3>Upcoming Deadlines</h3>
          {upcomingDeadlines.length === 0 ? (
            <p className="panel-empty">No pending task deadlines across your rooms.</p>
          ) : (
            <ul className="dash-list">
              {upcomingDeadlines.map(dl => (
                <li key={dl.id} className="dash-list-row">
                  <CalendarClock className={`icon-xs ${dl.isOverdue ? 'text-danger' : ''}`} aria-hidden="true" />
                  <div className="dash-list-main">
                    <strong>{dl.title}</strong>
                    <span className="panel-sub">
                      #{dl.roomName} · {dl.isOverdue ? 'Overdue' : new Date(dl.dueAt).toLocaleDateString()}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="secondary btn-sm"
                    onClick={() => onOpenRoom(dl.roomSlug, 'tasks')}
                  >
                    Open
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="dash-card">
          <h3>Recent Activity</h3>
          {recentActivity.length === 0 ? (
            <p className="panel-empty">Your recent study sessions, quizzes, and resources will appear here.</p>
          ) : (
            <ul className="dash-list">
              {recentActivity.map(act => (
                <li key={act.id} className="dash-list-row">
                  {act.type === 'pomodoro' ? (
                    <CheckCircle2 className="icon-xs stat-check" aria-hidden="true" />
                  ) : act.type === 'resource' ? (
                    <FolderOpen className="icon-xs" aria-hidden="true" />
                  ) : act.type === 'quiz' ? (
                    <Award className="icon-xs" aria-hidden="true" />
                  ) : (
                    <BookOpen className="icon-xs" aria-hidden="true" />
                  )}
                  <div className="dash-list-main">
                    <span>{act.title}</span>
                    <span className="panel-sub">
                      #{act.roomName} · {new Date(act.time).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
