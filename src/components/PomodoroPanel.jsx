import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Pause,
  Play,
  RotateCcw,
  Volume2,
  VolumeX
} from 'lucide-react';

export function computeLiveRemaining(state, clockOffsetMs = 0) {
  if (!state) return 1500;
  if (state.status === 'running' && state.startedAt) {
    const serverNow = Date.now() + clockOffsetMs;
    const elapsed = Math.floor((serverNow - state.startedAt) / 1000);
    return Math.max(0, state.pausedRemainingSec - elapsed);
  }
  return Math.max(0, state.pausedRemainingSec ?? state.remainingSec ?? 0);
}

export function formatMmSs(totalSec) {
  const s = Math.max(0, Math.floor(totalSec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function playCompletionChime() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const notes = [523.25, 659.25, 783.99];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = ctx.currentTime + idx * 0.14;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.14, start + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.4);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.42);
    });
  } catch {}
}

function formatDurationMinutes(sec) {
  const mins = Math.round(sec / 60);
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

const MODE_LABELS = {
  focus: 'Focus Session',
  short_break: 'Short Break',
  long_break: 'Long Break',
  custom: 'Custom Timer'
};

export default function PomodoroPanel({
  pomodoroState,
  clockOffsetMs,
  history,
  todayStats,
  soundEnabled,
  onToggleSound,
  onAction,
  onRefreshStats
}) {
  const [remainingSec, setRemainingSec] = useState(() =>
    computeLiveRemaining(pomodoroState, clockOffsetMs)
  );
  const [customMinutes, setCustomMinutes] = useState('45');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setRemainingSec(computeLiveRemaining(pomodoroState, clockOffsetMs));
    if (pomodoroState?.status !== 'running') return undefined;
    const id = setInterval(() => {
      const next = computeLiveRemaining(pomodoroState, clockOffsetMs);
      setRemainingSec(next);
    }, 250);
    return () => clearInterval(id);
  }, [pomodoroState, clockOffsetMs]);

  useEffect(() => {
    onRefreshStats?.();
  }, [onRefreshStats]);

  const durationSec = pomodoroState?.durationSec || 1500;
  const progress = durationSec > 0 ? Math.min(1, Math.max(0, remainingSec / durationSec)) : 0;
  const radius = 84;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - progress);
  const status = pomodoroState?.status || 'idle';
  const mode = pomodoroState?.mode || 'focus';

  const trigger = async payload => {
    if (busy) return;
    setBusy(true);
    try {
      await onAction(payload);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="study-panel pomodoro-panel">
      <div className="pomodoro-main-card">
        <div className="pomodoro-head">
          <div>
            <h3>{MODE_LABELS[mode] || 'Focus Session'}</h3>
            <p className="panel-sub">Synchronized across everyone in this room</p>
          </div>
          <button
            type="button"
            className="secondary btn-sm pomo-sound-btn"
            aria-label={soundEnabled ? 'Mute completion chime' : 'Enable completion chime'}
            onClick={onToggleSound}
          >
            {soundEnabled ? <Volume2 className="icon-xs" aria-hidden="true" /> : <VolumeX className="icon-xs" aria-hidden="true" />}
            <span>{soundEnabled ? 'Sound on' : 'Muted'}</span>
          </button>
        </div>

        <div className="pomodoro-modes" role="group" aria-label="Timer presets">
          <button
            type="button"
            className={`mode-pill ${mode === 'focus' ? 'is-active' : ''}`}
            disabled={busy}
            onClick={() => trigger({ action: 'set_mode', mode: 'focus' })}
          >
            Focus · 25m
          </button>
          <button
            type="button"
            className={`mode-pill ${mode === 'short_break' ? 'is-active' : ''}`}
            disabled={busy}
            onClick={() => trigger({ action: 'set_mode', mode: 'short_break' })}
          >
            Short · 5m
          </button>
          <button
            type="button"
            className={`mode-pill ${mode === 'long_break' ? 'is-active' : ''}`}
            disabled={busy}
            onClick={() => trigger({ action: 'set_mode', mode: 'long_break' })}
          >
            Long · 15m
          </button>
        </div>

        <div className="pomodoro-ring-wrap">
          <svg className="pomodoro-ring" viewBox="0 0 200 200" aria-hidden="true">
            <circle className="pomodoro-ring-track" cx="100" cy="100" r={radius} />
            <circle
              className="pomodoro-ring-fill"
              cx="100"
              cy="100"
              r={radius}
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
            />
          </svg>
          <div className="pomodoro-time-center">
            <span className="pomodoro-digits" aria-live="off">
              {formatMmSs(remainingSec)}
            </span>
            <span className="pomodoro-state-label">{status}</span>
          </div>
        </div>

        <div className="pomodoro-controls">
          {status === 'running' ? (
            <button
              type="button"
              id="pomo-pause-btn"
              className="btn-icon"
              disabled={busy}
              onClick={() => trigger({ action: 'pause' })}
            >
              <Pause className="icon" aria-hidden="true" />
              <span>Pause</span>
            </button>
          ) : (
            <button
              type="button"
              id="pomo-start-btn"
              className="btn-icon"
              disabled={busy}
              onClick={() => trigger({ action: status === 'paused' ? 'resume' : 'start' })}
            >
              <Play className="icon" aria-hidden="true" />
              <span>{status === 'paused' ? 'Resume' : 'Start'}</span>
            </button>
          )}
          <button
            type="button"
            id="pomo-reset-btn"
            className="secondary btn-icon"
            disabled={busy}
            onClick={() => trigger({ action: 'reset' })}
          >
            <RotateCcw className="icon" aria-hidden="true" />
            <span>Reset</span>
          </button>
        </div>

        <form
          className="pomodoro-custom-form"
          onSubmit={e => {
            e.preventDefault();
            trigger({ action: 'set_mode', mode: 'custom', customMinutes: Number(customMinutes) });
          }}
        >
          <label htmlFor="pomo-custom-mins">Custom (min)</label>
          <input
            id="pomo-custom-mins"
            type="number"
            min={1}
            max={180}
            value={customMinutes}
            onChange={e => setCustomMinutes(e.target.value)}
          />
          <button type="submit" className="secondary btn-sm" disabled={busy}>
            Set
          </button>
        </form>
      </div>

      <div className="pomodoro-side">
        <div className="study-stat-grid">
          <div className="study-stat-card">
            <span className="stat-label">Today&apos;s Focus</span>
            <strong className="stat-value">
              {formatDurationMinutes(todayStats?.focusSeconds || 0)}
            </strong>
          </div>
          <div className="study-stat-card">
            <span className="stat-label">Your Sessions Today</span>
            <strong className="stat-value">{todayStats?.sessionsCount || 0}</strong>
          </div>
          <div className="study-stat-card">
            <span className="stat-label">Room Cycles</span>
            <strong className="stat-value">{pomodoroState?.completedCycles || 0}</strong>
          </div>
        </div>

        <div className="pomodoro-history-card">
          <h4>Room Session History</h4>
          {!history?.length ? (
            <p className="panel-empty">
              Complete a focus session together to log your study history here.
            </p>
          ) : (
            <ul className="session-history-list">
              {history.map(item => (
                <li key={item.id} className="session-history-row">
                  <CheckCircle2 className="icon-xs stat-check" aria-hidden="true" />
                  <span className="session-user">{item.userName}</span>
                  <span className="session-meta">
                    <Clock className="icon-xs" aria-hidden="true" />
                    {formatDurationMinutes(item.durationSec)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
