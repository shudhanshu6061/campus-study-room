import React, { useEffect, useState } from 'react';
import Avatar from './Avatar';
import MessageContent from './MessageContent';
import {
  CheckCircle2,
  HelpCircle,
  MessageSquare,
  Search,
  SendHorizontal,
  ThumbsUp
} from 'lucide-react';

const STATUS_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'unanswered', label: 'Unanswered' },
  { id: 'discussing', label: 'Under Discussion' },
  { id: 'solved', label: 'Solved' }
];

const STATUS_BADGES = {
  unanswered: 'Unanswered',
  discussing: 'Under Discussion',
  solved: 'Solved'
};

export default function DoubtsPanel({
  room,
  currentUser,
  canModerate,
  members,
  doubts,
  loading,
  statusFilter,
  searchQuery,
  onChangeFilter,
  onChangeSearch,
  onAskDoubt,
  onPostAnswer,
  onToggleUpvote,
  onAcceptAnswer
}) {
  const [questionText, setQuestionText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [answerDrafts, setAnswerDrafts] = useState({});
  const [answeringId, setAnsweringId] = useState(null);

  useEffect(() => {
    setQuestionText('');
    setAnswerDrafts({});
  }, [room]);

  const handleAsk = async e => {
    e.preventDefault();
    const trimmed = questionText.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      const ok = await onAskDoubt(trimmed);
      if (ok) setQuestionText('');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAnswer = async (e, questionId) => {
    e.preventDefault();
    const body = (answerDrafts[questionId] || '').trim();
    if (!body || answeringId) return;
    setAnsweringId(questionId);
    try {
      const ok = await onPostAnswer(questionId, body);
      if (ok) {
        setAnswerDrafts(prev => ({ ...prev, [questionId]: '' }));
      }
    } finally {
      setAnsweringId(null);
    }
  };

  return (
    <div className="study-panel doubts-panel">
      <form className="doubt-ask-form" onSubmit={handleAsk}>
        <label htmlFor="doubt-question-input">Ask an academic doubt</label>
        <div className="doubt-ask-row">
          <textarea
            id="doubt-question-input"
            rows={2}
            maxLength={2000}
            placeholder="Describe your question, paste a code block with ```lang, or explain where you're stuck..."
            value={questionText}
            onChange={e => setQuestionText(e.target.value)}
          />
          <button
            type="submit"
            id="doubt-submit-btn"
            className="btn-icon"
            disabled={submitting || !questionText.trim()}
          >
            <HelpCircle className="icon" aria-hidden="true" />
            <span>{submitting ? 'Posting…' : 'Ask Doubt'}</span>
          </button>
        </div>
      </form>

      <div className="panel-toolbar">
        <div className="filter-pills" role="tablist" aria-label="Filter doubts">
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
        </div>
        <div className="panel-search-box">
          <Search className="icon-xs" aria-hidden="true" />
          <input
            type="search"
            id="doubt-search-input"
            placeholder="Search doubts & solutions…"
            value={searchQuery}
            onChange={e => onChangeSearch(e.target.value)}
          />
        </div>
      </div>

      {loading ? (
        <p className="panel-empty">Loading doubts…</p>
      ) : doubts.length === 0 ? (
        <div className="panel-empty-box">
          <HelpCircle className="empty-icon" aria-hidden="true" />
          <p className="empty-title">No doubts match this view</p>
          <p className="empty-hint">
            Ask a question above or mark any message in Chat as a doubt to track solutions.
          </p>
        </div>
      ) : (
        <div className="doubts-list">
          {doubts.map(doubt => {
            const canAccept = doubt.userId === currentUser.id || canModerate;
            return (
              <article key={doubt.id} className={`doubt-card status-${doubt.doubtStatus}`}>
                <header className="doubt-card-head">
                  <div className="doubt-author-row">
                    <Avatar name={doubt.author} avatarUrl={doubt.avatarUrl} size="sm" />
                    <strong>{doubt.author}</strong>
                    <time>{new Date(doubt.time).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time>
                  </div>
                  <span className={`doubt-status-badge status-${doubt.doubtStatus}`}>
                    {STATUS_BADGES[doubt.doubtStatus] || 'Unanswered'}
                  </span>
                </header>

                <div className="doubt-body">
                  <MessageContent body={doubt.body} members={members} />
                </div>

                <div className="doubt-answers-section">
                  <div className="doubt-answers-heading">
                    <MessageSquare className="icon-xs" aria-hidden="true" />
                    <span>
                      {doubt.answers.length} {doubt.answers.length === 1 ? 'Answer' : 'Answers'}
                    </span>
                  </div>

                  {doubt.answers.map(ans => {
                    const isAccepted = doubt.acceptedAnswerId === ans.id;
                    const upvoted = Array.isArray(ans.upvoterIds) && ans.upvoterIds.includes(currentUser.id);
                    return (
                      <div key={ans.id} className={`doubt-answer-item ${isAccepted ? 'is-accepted' : ''}`}>
                        <div className="doubt-answer-head">
                          <Avatar name={ans.author} avatarUrl={ans.avatarUrl} size="sm" />
                          <strong>{ans.author}</strong>
                          <time>{new Date(ans.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
                          {isAccepted && (
                            <span className="accepted-badge">
                              <CheckCircle2 className="icon-xs" aria-hidden="true" />
                              Accepted Answer
                            </span>
                          )}
                        </div>
                        <MessageContent body={ans.body} members={members} />
                        <div className="doubt-answer-actions">
                          <button
                            type="button"
                            className={`reaction-pill ${upvoted ? 'is-active' : ''}`}
                            onClick={() => onToggleUpvote(ans.id)}
                          >
                            <ThumbsUp className="icon-xs" aria-hidden="true" />
                            <span>{ans.upvotesCount}</span>
                          </button>
                          {canAccept && (
                            <button
                              type="button"
                              className={`secondary btn-sm ${isAccepted ? 'is-accepted-btn' : ''}`}
                              onClick={() => onAcceptAnswer(doubt.id, ans.id)}
                            >
                              <CheckCircle2 className="icon-xs" aria-hidden="true" />
                              <span>{isAccepted ? 'Unaccept' : 'Accept answer'}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}

                  <form className="doubt-reply-form" onSubmit={e => handleAnswer(e, doubt.id)}>
                    <input
                      id={`answer-input-${doubt.id}`}
                      type="text"
                      maxLength={2000}
                      placeholder="Write a helpful explanation or solution…"
                      value={answerDrafts[doubt.id] || ''}
                      onChange={e =>
                        setAnswerDrafts(prev => ({ ...prev, [doubt.id]: e.target.value }))
                      }
                    />
                    <button
                      type="submit"
                      className="btn-sm"
                      disabled={answeringId === doubt.id || !(answerDrafts[doubt.id] || '').trim()}
                    >
                      <SendHorizontal className="icon-xs" aria-hidden="true" />
                      <span>Reply</span>
                    </button>
                  </form>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
