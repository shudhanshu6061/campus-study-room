import React, { useEffect, useState } from 'react';
import Avatar from './Avatar';
import {
  ArrowLeft,
  Award,
  CheckCircle2,
  Clock,
  HelpCircle,
  Lock,
  Play,
  Plus,
  Trash2,
  Trophy,
  X,
  XCircle
} from 'lucide-react';
import { formatMmSs } from './PomodoroPanel';

function emptyQuestion() {
  return {
    prompt: '',
    options: ['', '', '', ''],
    correctIndex: 0,
    explanation: ''
  };
}

export default function QuizzesPanel({
  room,
  currentUser,
  canModerate,
  quizzes,
  loading,
  liveLeaderboardEvent,
  onCreateQuiz,
  onStartQuiz,
  onSubmitQuiz,
  onViewResults,
  onToggleStatus,
  onDeleteQuiz
}) {
  const [view, setView] = useState('list'); // 'list' | 'create' | 'play' | 'results'
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [timeLimitMin, setTimeLimitMin] = useState('5');
  const [questions, setQuestions] = useState([emptyQuestion()]);
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Active play / results state
  const [activeQuiz, setActiveQuiz] = useState(null);
  const [playQuestions, setPlayQuestions] = useState([]);
  const [selectedAnswers, setSelectedAnswers] = useState({});
  const [timeLeftSec, setTimeLeftSec] = useState(0);
  const [resultData, setResultData] = useState(null);
  const [leaderboard, setLeaderboard] = useState([]);
  const [myAttempts, setMyAttempts] = useState([]);

  useEffect(() => {
    setView('list');
    setActiveQuiz(null);
    setResultData(null);
  }, [room]);

  // Live leaderboard socket sync when viewing results/play
  useEffect(() => {
    if (
      liveLeaderboardEvent &&
      activeQuiz &&
      liveLeaderboardEvent.quizId === activeQuiz.id &&
      Array.isArray(liveLeaderboardEvent.leaderboard)
    ) {
      setLeaderboard(liveLeaderboardEvent.leaderboard);
    }
  }, [activeQuiz, liveLeaderboardEvent]);

  // Countdown timer during play
  useEffect(() => {
    if (view !== 'play' || !activeQuiz?.startedAt) return undefined;
    const deadlineMs = activeQuiz.startedAt + activeQuiz.timeLimitSec * 1000;
    const offset = (activeQuiz.serverTime || Date.now()) - Date.now();

    const tick = () => {
      const rem = Math.max(0, Math.ceil((deadlineMs - (Date.now() + offset)) / 1000));
      setTimeLeftSec(rem);
      if (rem === 0 && !submitting) {
        handleFinishAttempt();
      }
    };
    tick();
    const id = setInterval(tick, 500);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, activeQuiz?.id, activeQuiz?.startedAt]);

  const handleCreateSubmit = async e => {
    e.preventDefault();
    if (submitting) return;
    setFormError('');
    setSubmitting(true);
    try {
      const res = await onCreateQuiz({
        title,
        description,
        timeLimitSec: Math.round(Number(timeLimitMin) * 60),
        questions: questions.map(q => ({
          prompt: q.prompt,
          options: q.options.map(o => o.trim()).filter(Boolean),
          correctIndex: q.correctIndex,
          explanation: q.explanation
        }))
      });
      if (res?.error) {
        setFormError(res.error);
        return;
      }
      setTitle('');
      setDescription('');
      setTimeLimitMin('5');
      setQuestions([emptyQuestion()]);
      setView('list');
    } finally {
      setSubmitting(false);
    }
  };

  const openPlayQuiz = async quizId => {
    const data = await onStartQuiz(quizId);
    if (!data?.quiz) return;
    setActiveQuiz(data.quiz);
    setPlayQuestions(data.questions || []);
    setSelectedAnswers({});
    setLeaderboard(data.leaderboard || []);
    setMyAttempts(data.myAttempts || []);
    setResultData(null);
    setView('play');
  };

  const handleFinishAttempt = async () => {
    if (!activeQuiz || submitting) return;
    setSubmitting(true);
    try {
      const data = await onSubmitQuiz(activeQuiz.id, selectedAnswers);
      if (data?.attempt) {
        setResultData(data);
        setLeaderboard(data.leaderboard || []);
        setMyAttempts(prev => [data.attempt, ...prev]);
        setView('results');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const openResults = async quiz => {
    const data = await onViewResults(quiz.id);
    if (!data) return;
    setActiveQuiz(quiz);
    setLeaderboard(data.leaderboard || []);
    setMyAttempts(data.myAttempts || []);
    setResultData(
      data.reviewQuestions
        ? {
            attempt: data.myAttempts?.[0] || null,
            breakdown: data.reviewQuestions.map(q => {
              const latestAnswers = data.myAttempts?.[0]?.answers || [];
              const found = latestAnswers.find(a => a.questionId === q.questionId);
              const selectedIndex = found ? found.selectedIndex : null;
              return {
                ...q,
                selectedIndex,
                isCorrect: selectedIndex === q.correctIndex
              };
            })
          }
        : null
    );
    setView('results');
  };

  if (view === 'create') {
    return (
      <div className="study-panel quizzes-panel">
        <div className="panel-toolbar">
          <button type="button" className="secondary btn-sm" onClick={() => setView('list')}>
            <ArrowLeft className="icon-xs" aria-hidden="true" />
            <span>Back to quizzes</span>
          </button>
        </div>

        <form className="quiz-builder-form" onSubmit={handleCreateSubmit}>
          <h3>Create Live Quiz</h3>
          <div className="resource-form-grid">
            <div className="field">
              <label htmlFor="quiz-title">Quiz Title</label>
              <input
                id="quiz-title"
                maxLength={120}
                required
                placeholder="e.g., Operating Systems — Deadlocks & Scheduling"
                value={title}
                onChange={e => setTitle(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="quiz-time-limit">Time Limit (minutes)</label>
              <input
                id="quiz-time-limit"
                type="number"
                min={1}
                max={60}
                required
                value={timeLimitMin}
                onChange={e => setTimeLimitMin(e.target.value)}
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="quiz-desc">Description (optional)</label>
            <input
              id="quiz-desc"
              maxLength={500}
              placeholder="Topics covered or instructions…"
              value={description}
              onChange={e => setDescription(e.target.value)}
            />
          </div>

          <div className="quiz-questions-builder">
            {questions.map((q, qIdx) => (
              <div key={qIdx} className="quiz-q-card">
                <div className="quiz-q-head">
                  <strong>Question {qIdx + 1}</strong>
                  {questions.length > 1 && (
                    <button
                      type="button"
                      className="msg-action-btn"
                      aria-label={`Remove question ${qIdx + 1}`}
                      onClick={() => setQuestions(prev => prev.filter((_, i) => i !== qIdx))}
                    >
                      <X className="icon-xs" aria-hidden="true" />
                    </button>
                  )}
                </div>

                <div className="field">
                  <input
                    id={`quiz-q-prompt-${qIdx}`}
                    name={`questionPrompt-${qIdx}`}
                    aria-label={`Question ${qIdx + 1} prompt`}
                    placeholder="Question prompt…"
                    maxLength={500}
                    required
                    value={q.prompt}
                    onChange={e =>
                      setQuestions(prev =>
                        prev.map((item, i) => (i === qIdx ? { ...item, prompt: e.target.value } : item))
                      )
                    }
                  />
                </div>

                <div className="quiz-options-grid">
                  {q.options.map((opt, oIdx) => (
                    <div key={oIdx} className="quiz-option-row">
                      <input
                        type="radio"
                        name={`correct-${qIdx}`}
                        aria-label={`Mark option ${oIdx + 1} as correct`}
                        checked={q.correctIndex === oIdx}
                        onChange={() =>
                          setQuestions(prev =>
                            prev.map((item, i) => (i === qIdx ? { ...item, correctIndex: oIdx } : item))
                          )
                        }
                      />
                      <input
                        id={`quiz-q-${qIdx}-opt-${oIdx}`}
                        name={`question-${qIdx}-opt-${oIdx}`}
                        aria-label={`Question ${qIdx + 1} option ${oIdx + 1}`}
                        placeholder={`Option ${oIdx + 1}`}
                        maxLength={200}
                        required={oIdx < 2}
                        value={opt}
                        onChange={e =>
                          setQuestions(prev =>
                            prev.map((item, i) =>
                              i === qIdx
                                ? {
                                    ...item,
                                    options: item.options.map((o, j) => (j === oIdx ? e.target.value : o))
                                  }
                                : item
                            )
                          )
                        }
                      />
                    </div>
                  ))}
                </div>

                <div className="field">
                  <input
                    id={`quiz-q-exp-${qIdx}`}
                    name={`questionExplanation-${qIdx}`}
                    aria-label={`Question ${qIdx + 1} explanation`}
                    placeholder="Answer explanation (shown after submission)…"
                    maxLength={600}
                    value={q.explanation}
                    onChange={e =>
                      setQuestions(prev =>
                        prev.map((item, i) => (i === qIdx ? { ...item, explanation: e.target.value } : item))
                      )
                    }
                  />
                </div>
              </div>
            ))}
          </div>

          {formError && <small className="form-error-text">{formError}</small>}

          <div className="quiz-builder-footer">
            {questions.length < 30 && (
              <button
                type="button"
                className="secondary btn-sm"
                onClick={() => setQuestions(prev => [...prev, emptyQuestion()])}
              >
                <Plus className="icon-xs" aria-hidden="true" />
                <span>Add Question</span>
              </button>
            )}
            <button type="submit" id="quiz-create-submit" disabled={submitting}>
              {submitting ? 'Publishing…' : 'Publish Live Quiz'}
            </button>
          </div>
        </form>
      </div>
    );
  }

  if (view === 'play' && activeQuiz) {
    return (
      <div className="study-panel quizzes-panel">
        <div className="quiz-play-header">
          <div>
            <h3>{activeQuiz.title}</h3>
            <p className="panel-sub">{playQuestions.length} questions · Server-scored</p>
          </div>
          <div className="quiz-timer-pill" data-urgent={String(timeLeftSec <= 30)}>
            <Clock className="icon-xs" aria-hidden="true" />
            <span>{formatMmSs(timeLeftSec)}</span>
          </div>
        </div>

        <div className="quiz-play-list">
          {playQuestions.map((q, idx) => (
            <div key={q.id} className="quiz-q-card">
              <p className="quiz-prompt">
                <strong>Q{idx + 1}.</strong> {q.prompt}
              </p>
              <div className="quiz-choices">
                {q.options.map((opt, oIdx) => {
                  const chosen = selectedAnswers[q.id] === oIdx;
                  return (
                    <button
                      key={oIdx}
                      type="button"
                      className={`quiz-choice-btn ${chosen ? 'is-chosen' : ''}`}
                      onClick={() => setSelectedAnswers(prev => ({ ...prev, [q.id]: oIdx }))}
                    >
                      <span className="choice-letter">{String.fromCharCode(65 + oIdx)}</span>
                      <span>{opt}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        <div className="quiz-play-footer">
          <button type="button" className="secondary" onClick={() => setView('list')}>
            Exit
          </button>
          <button
            type="button"
            id="quiz-submit-btn"
            disabled={submitting}
            onClick={handleFinishAttempt}
          >
            {submitting ? 'Scoring…' : 'Submit Answers'}
          </button>
        </div>
      </div>
    );
  }

  if (view === 'results' && activeQuiz) {
    return (
      <div className="study-panel quizzes-panel">
        <div className="panel-toolbar">
          <button type="button" className="secondary btn-sm" onClick={() => setView('list')}>
            <ArrowLeft className="icon-xs" aria-hidden="true" />
            <span>All Quizzes</span>
          </button>
          {activeQuiz.status === 'live' && (
            <button type="button" className="btn-sm" onClick={() => openPlayQuiz(activeQuiz.id)}>
              <Play className="icon-xs" aria-hidden="true" />
              <span>Retake Quiz</span>
            </button>
          )}
        </div>

        {resultData?.attempt && (
          <div className="quiz-score-banner">
            <Award className="quiz-award-icon" aria-hidden="true" />
            <div>
              <h3>
                Score: {resultData.attempt.score} / {resultData.attempt.total} (
                {Math.round((resultData.attempt.score / Math.max(1, resultData.attempt.total)) * 100)}%)
              </h3>
              <p className="panel-sub">Completed in {resultData.attempt.timeTakenSec}s</p>
            </div>
          </div>
        )}

        <div className="quiz-results-grid">
          <div className="quiz-leaderboard-card">
            <h4>
              <Trophy className="icon-xs" aria-hidden="true" /> Leaderboard
            </h4>
            {leaderboard.length === 0 ? (
              <p className="panel-empty">No submissions yet.</p>
            ) : (
              <ol className="leaderboard-list">
                {leaderboard.map((entry, idx) => (
                  <li key={entry.userId} className="leaderboard-row">
                    <span className="lb-rank">#{idx + 1}</span>
                    <Avatar name={entry.name} avatarUrl={entry.avatarUrl} size="sm" />
                    <span className="lb-name">{entry.name}</span>
                    <span className="lb-score">
                      {entry.score}/{entry.total}
                    </span>
                    <span className="lb-time">{entry.timeTakenSec}s</span>
                  </li>
                ))}
              </ol>
            )}

            {myAttempts.length > 0 && (
              <>
                <h4 className="mt-4">Your Attempt History</h4>
                <ul className="attempt-history-list">
                  {myAttempts.map(a => (
                    <li key={a.id} className="attempt-row">
                      <span>
                        {a.score}/{a.total} ({a.timeTakenSec}s)
                      </span>
                      <time>{new Date(a.submittedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>

          <div className="quiz-breakdown-col">
            {!resultData?.breakdown ? (
              <div className="quiz-q-card">
                <p className="panel-sub">
                  <Lock className="icon-xs" aria-hidden="true" /> Submit an attempt first to view correct answers and explanations.
                </p>
              </div>
            ) : (
              resultData.breakdown.map((q, idx) => (
                <div key={q.questionId} className={`quiz-q-card ${q.isCorrect ? 'is-right' : 'is-wrong'}`}>
                  <div className="quiz-q-head">
                    <strong>Q{idx + 1}. {q.prompt}</strong>
                    {q.isCorrect ? (
                      <CheckCircle2 className="icon-xs stat-check" aria-hidden="true" />
                    ) : (
                      <XCircle className="icon-xs text-danger" aria-hidden="true" />
                    )}
                  </div>
                  <ul className="quiz-review-opts">
                    {q.options.map((opt, oIdx) => {
                      const isCorrectOpt = oIdx === q.correctIndex;
                      const isSelected = oIdx === q.selectedIndex;
                      return (
                        <li
                          key={oIdx}
                          className={`quiz-review-opt ${isCorrectOpt ? 'is-correct' : ''} ${
                            isSelected && !isCorrectOpt ? 'is-incorrect' : ''
                          }`}
                        >
                          <span>{String.fromCharCode(65 + oIdx)}. {opt}</span>
                          {isCorrectOpt && <span className="opt-tag">Correct</span>}
                          {isSelected && !isCorrectOpt && <span className="opt-tag">Your pick</span>}
                        </li>
                      );
                    })}
                  </ul>
                  {q.explanation && <p className="quiz-explanation">Explanation: {q.explanation}</p>}
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="study-panel quizzes-panel">
      <div className="panel-toolbar">
        <div>
          <h3>Live Quizzes</h3>
          <p className="panel-sub">Test your knowledge together with server-verified scoring</p>
        </div>
        <button type="button" id="new-quiz-btn" className="btn-sm" onClick={() => setView('create')}>
          <Plus className="icon-xs" aria-hidden="true" />
          <span>Create Quiz</span>
        </button>
      </div>

      {loading ? (
        <p className="panel-empty">Loading quizzes…</p>
      ) : quizzes.length === 0 ? (
        <div className="panel-empty-box">
          <HelpCircle className="empty-icon" aria-hidden="true" />
          <p className="empty-title">No quizzes in this room yet</p>
          <p className="empty-hint">
            Create an MCQ quiz with a timer and explanations to challenge your study group.
          </p>
        </div>
      ) : (
        <div className="quizzes-grid">
          {quizzes.map(q => {
            const canManage = q.creatorId === currentUser.id || canModerate;
            return (
              <article key={q.id} className="quiz-card">
                <div className="quiz-card-top">
                  <span className={`doubt-status-badge status-${q.status === 'live' ? 'solved' : 'unanswered'}`}>
                    {q.status === 'live' ? 'Live' : 'Closed'}
                  </span>
                  {canManage && (
                    <div className="resource-card-actions">
                      <button
                        type="button"
                        className="secondary btn-sm"
                        onClick={() => onToggleStatus(q.id, q.status === 'live' ? 'closed' : 'live')}
                      >
                        {q.status === 'live' ? 'Close' : 'Reopen'}
                      </button>
                      <button
                        type="button"
                        className="msg-action-btn"
                        title="Delete quiz"
                        onClick={() => onDeleteQuiz(q.id)}
                      >
                        <Trash2 className="icon-xs" aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </div>

                <h4 className="quiz-card-title">{q.title}</h4>
                {q.description && <p className="resource-desc">{q.description}</p>}

                <div className="quiz-meta-row">
                  <span>{q.questionCount} Qs</span>
                  <span>·</span>
                  <span>{Math.round(q.timeLimitSec / 60)} min</span>
                  <span>·</span>
                  <span>{q.participantsCount} attempted</span>
                </div>

                {q.myBestScore !== null && (
                  <p className="quiz-best-note">
                    Your best: {q.myBestScore}/{q.questionCount} ({q.myAttemptsCount} attempts)
                  </p>
                )}

                <div className="quiz-card-actions">
                  {q.status === 'live' && (
                    <button type="button" className="btn-sm" onClick={() => openPlayQuiz(q.id)}>
                      <Play className="icon-xs" aria-hidden="true" />
                      <span>{q.myAttemptsCount > 0 ? 'Retry' : 'Start Quiz'}</span>
                    </button>
                  )}
                  <button type="button" className="secondary btn-sm" onClick={() => openResults(q)}>
                    <Trophy className="icon-xs" aria-hidden="true" />
                    <span>Leaderboard &amp; Results</span>
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
