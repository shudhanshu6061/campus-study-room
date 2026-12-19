import React, { useState } from 'react';
import { motion } from 'motion/react';
import Avatar from './Avatar';
import MessageContent from './MessageContent';
import {
  AlertCircle,
  Bookmark,
  Check,
  CheckCheck,
  Clock,
  Copy,
  Download,
  Eye,
  FileText,
  HelpCircle,
  Pencil,
  Pin,
  PinOff,
  Reply,
  RotateCcw,
  SmilePlus,
  Trash2,
  X
} from 'lucide-react';

const QUICK_EMOJIS = ['👍', '❤️', '🔥', '🎉', '🤔', '✅', '👏', '💯'];

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatMessageTime(value) {
  return new Date(value).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit'
  });
}

function formatFullTime(value) {
  return new Date(value).toLocaleString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

export default function MessageItem({
  msg,
  currentUser,
  canModerate,
  members,
  highlighted,
  onReply,
  onEdit,
  onDelete,
  onReact,
  onPin,
  onBookmark,
  onCopy,
  onMarkDoubt,
  onJumpToMessage,
  onRetry,
  onOpenImage,
  onOpenPdf,
  onImageLoad
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState(msg.body || '');
  const [savingEdit, setSavingEdit] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const isOwn = msg.userId === currentUser.id;
  const canEdit = isOwn && !msg.deletedAt;
  const canDelete = (isOwn || canModerate) && !msg.deletedAt;
  const canPin = canModerate && !msg.deletedAt;

  const formattedTime = formatMessageTime(msg.time);
  const fullTime = formatFullTime(msg.time);

  const handleSaveEdit = async event => {
    event?.preventDefault();
    const trimmed = editText.trim();
    if ((!trimmed && !msg.image && !msg.attachment) || savingEdit) return;
    setSavingEdit(true);
    const ok = await onEdit(msg.id, trimmed);
    setSavingEdit(false);
    if (ok) setEditing(false);
  };

  const altText = msg.body
    ? `Image from ${msg.author}: ${msg.body}`
    : `Image shared by ${msg.author}`;

  const isPdf = msg.attachment && msg.attachment.mime === 'application/pdf';
  const showDocCard = msg.attachment && !msg.image;

  return (
    <motion.article
      id={msg.id ? `msg-${msg.id}` : undefined}
      className={`msg-item ${msg.deliveryState === 'sending' ? 'is-pending' : ''} ${
        msg.pinnedAt ? 'is-pinned' : ''
      } ${highlighted ? 'is-highlighted' : ''}`}
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
      onMouseLeave={() => {
        setPickerOpen(false);
        setConfirmingDelete(false);
      }}
    >
      {msg.pinnedAt && (
        <div className="msg-pinned-tag">
          <Pin className="icon-xs" aria-hidden="true" />
          <span>Pinned message</span>
        </div>
      )}

      <div className="msg-row">
        <Avatar name={msg.author} avatarUrl={msg.avatarUrl} size="lg" />
        <div className="msg-content">
          <div className="meta">
            <span className="author">{msg.author}</span>
            <time dateTime={new Date(msg.time).toISOString()} title={fullTime}>
              {formattedTime}
            </time>
            {msg.editedAt && !msg.deletedAt && <span className="msg-edited">(edited)</span>}
            {isOwn && msg.deliveryState === 'sending' && (
              <span className="delivery-badge" title="Sending…">
                <Clock className="delivery-icon" aria-hidden="true" />
              </span>
            )}
            {isOwn && msg.deliveryState === 'sent' && (
              <span className="delivery-badge is-sent" title="Delivered">
                <CheckCheck className="delivery-icon" aria-hidden="true" />
              </span>
            )}
            {isOwn && msg.deliveryState === 'failed' && (
              <button type="button" className="retry-msg-btn" onClick={() => onRetry(msg)}>
                <AlertCircle className="delivery-icon" aria-hidden="true" />
                <RotateCcw className="delivery-icon" aria-hidden="true" />
                <span>Retry</span>
              </button>
            )}
          </div>

          {msg.replyTo && !msg.deletedAt && (
            <button
              type="button"
              className="msg-reply-quote"
              onClick={() => onJumpToMessage(msg.replyTo.id)}
            >
              <Reply className="icon-xs" aria-hidden="true" />
              <span className="reply-quote-author">{msg.replyTo.author}</span>
              <span className="reply-quote-snippet">
                {msg.replyTo.deletedAt
                  ? 'Original message deleted'
                  : msg.replyTo.body
                    ? msg.replyTo.body.slice(0, 90)
                    : msg.replyTo.attachment?.name || 'Attachment'}
              </span>
            </button>
          )}

          {msg.deletedAt ? (
            <p className="msg-deleted-text">This message was deleted.</p>
          ) : editing ? (
            <form className="msg-edit-form" onSubmit={handleSaveEdit}>
              <textarea
                id={`edit-msg-${msg.id}`}
                name="editMessageBody"
                aria-label="Edit message"
                rows={2}
                maxLength={2000}
                value={editText}
                onChange={e => setEditText(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSaveEdit();
                  } else if (e.key === 'Escape') {
                    setEditing(false);
                    setEditText(msg.body || '');
                  }
                }}
                autoFocus
              />
              <div className="msg-edit-actions">
                <button
                  type="button"
                  className="secondary btn-sm"
                  onClick={() => {
                    setEditing(false);
                    setEditText(msg.body || '');
                  }}
                >
                  <X className="icon-xs" aria-hidden="true" />
                  <span>Cancel</span>
                </button>
                <button type="submit" className="btn-sm" disabled={savingEdit}>
                  <Check className="icon-xs" aria-hidden="true" />
                  <span>{savingEdit ? 'Saving…' : 'Save'}</span>
                </button>
              </div>
            </form>
          ) : (
            <>
              <MessageContent body={msg.body} members={members} />

              {msg.image && (
                <motion.button
                  type="button"
                  className="attachment"
                  aria-label={`View ${altText}`}
                  whileHover={{ scale: 1.01 }}
                  whileTap={{ scale: 0.99 }}
                  onClick={() =>
                    onOpenImage({
                      src: msg.image,
                      alt: altText,
                      caption: `${msg.author} • ${fullTime}`
                    })
                  }
                >
                  <img src={msg.image} alt={altText} loading="lazy" onLoad={onImageLoad} />
                </motion.button>
              )}

              {showDocCard && (
                <div className="msg-doc-card">
                  <FileText className="msg-doc-icon" aria-hidden="true" />
                  <div className="msg-doc-info">
                    <span className="msg-doc-name">{msg.attachment.name}</span>
                    <span className="msg-doc-meta">
                      {isPdf ? 'PDF' : msg.attachment.name.split('.').pop()?.toUpperCase() || 'FILE'}
                      {msg.attachment.size ? ` · ${formatBytes(msg.attachment.size)}` : ''}
                    </span>
                  </div>
                  {isPdf && (
                    <button
                      type="button"
                      className="secondary btn-sm"
                      onClick={() => onOpenPdf({ url: msg.attachment.url, name: msg.attachment.name })}
                    >
                      <Eye className="icon-xs" aria-hidden="true" />
                      <span>Preview</span>
                    </button>
                  )}
                  <a
                    href={`${msg.attachment.url}?download=1`}
                    download={msg.attachment.name}
                    className="doc-download-link"
                    title="Download file"
                  >
                    <Download className="icon-xs" aria-hidden="true" />
                    <span>Download</span>
                  </a>
                </div>
              )}
            </>
          )}

          {!msg.deletedAt && Array.isArray(msg.reactions) && msg.reactions.length > 0 && (
            <div className="msg-reactions-row">
              {msg.reactions.map(r => {
                const reacted = Array.isArray(r.userIds) && r.userIds.includes(currentUser.id);
                return (
                  <button
                    key={r.emoji}
                    type="button"
                    className={`reaction-pill ${reacted ? 'is-active' : ''}`}
                    onClick={() => onReact(msg.id, r.emoji)}
                  >
                    <span>{r.emoji}</span>
                    <span className="reaction-count">{r.count}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {!msg.deletedAt && msg.id && !editing && (
        <div className="msg-actions-bar" role="toolbar" aria-label="Message actions">
          <div className="reaction-picker-wrap">
            <button
              type="button"
              className="msg-action-btn"
              title="Add reaction"
              aria-label="Add reaction"
              onClick={() => setPickerOpen(v => !v)}
            >
              <SmilePlus className="icon-xs" aria-hidden="true" />
            </button>
            {pickerOpen && (
              <div className="emoji-picker-popover">
                {QUICK_EMOJIS.map(emoji => (
                  <button
                    key={emoji}
                    type="button"
                    className="emoji-choice-btn"
                    onClick={() => {
                      setPickerOpen(false);
                      onReact(msg.id, emoji);
                    }}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button
            type="button"
            className="msg-action-btn"
            title="Reply"
            aria-label="Reply to message"
            onClick={() => onReply(msg)}
          >
            <Reply className="icon-xs" aria-hidden="true" />
          </button>
          {!msg.isDoubt && onMarkDoubt && (
            <button
              type="button"
              className="msg-action-btn"
              title="Mark as academic doubt"
              aria-label="Mark as doubt"
              onClick={() => onMarkDoubt(msg.id)}
            >
              <HelpCircle className="icon-xs" aria-hidden="true" />
            </button>
          )}
          {msg.body && (
            <button
              type="button"
              className="msg-action-btn"
              title="Copy text"
              aria-label="Copy message"
              onClick={() => onCopy(msg.body)}
            >
              <Copy className="icon-xs" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className={`msg-action-btn ${msg.bookmarked ? 'is-bookmarked' : ''}`}
            title={msg.bookmarked ? 'Remove bookmark' : 'Bookmark message'}
            aria-label={msg.bookmarked ? 'Remove bookmark' : 'Bookmark message'}
            onClick={() => onBookmark(msg.id)}
          >
            <Bookmark className="icon-xs" aria-hidden="true" />
          </button>
          {canPin && (
            <button
              type="button"
              className={`msg-action-btn ${msg.pinnedAt ? 'is-pinned-btn' : ''}`}
              title={msg.pinnedAt ? 'Unpin message' : 'Pin message'}
              aria-label={msg.pinnedAt ? 'Unpin message' : 'Pin message'}
              onClick={() => onPin(msg.id)}
            >
              {msg.pinnedAt ? (
                <PinOff className="icon-xs" aria-hidden="true" />
              ) : (
                <Pin className="icon-xs" aria-hidden="true" />
              )}
            </button>
          )}
          {canEdit && (
            <button
              type="button"
              className="msg-action-btn"
              title="Edit message"
              aria-label="Edit message"
              onClick={() => {
                setEditText(msg.body || '');
                setEditing(true);
              }}
            >
              <Pencil className="icon-xs" aria-hidden="true" />
            </button>
          )}
          {canDelete && (
            confirmingDelete ? (
              <button
                type="button"
                className="msg-action-btn is-danger"
                title="Confirm delete"
                onClick={() => {
                  setConfirmingDelete(false);
                  onDelete(msg.id);
                }}
              >
                <Check className="icon-xs" aria-hidden="true" />
                <span>Delete?</span>
              </button>
            ) : (
              <button
                type="button"
                className="msg-action-btn"
                title="Delete message"
                aria-label="Delete message"
                onClick={() => setConfirmingDelete(true)}
              >
                <Trash2 className="icon-xs" aria-hidden="true" />
              </button>
            )
          )}
        </div>
      )}
    </motion.article>
  );
}
