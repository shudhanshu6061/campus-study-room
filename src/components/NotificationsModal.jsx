import React, { useEffect, useRef } from 'react';
import { Bell, CheckCheck, X } from 'lucide-react';

export default function NotificationsModal({
  open,
  notifications,
  loading,
  onClose,
  onMarkAllRead,
  onOpenRoom
}) {
  const dialogRef = useRef(null);

  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      id="notifications-dialog"
      className="wide-dialog"
      onClick={e => {
        if (e.target === dialogRef.current) onClose();
      }}
      onClose={onClose}
    >
      <div className="auth-header-row">
        <h2>Notifications</h2>
        <div className="viewer-actions">
          {notifications.some(n => !n.readAt) && (
            <button type="button" className="secondary btn-sm" onClick={onMarkAllRead}>
              <CheckCheck className="icon-xs" aria-hidden="true" />
              <span>Mark all read</span>
            </button>
          )}
          <button type="button" className="secondary auth-close-btn" aria-label="Close" onClick={onClose}>
            <X className="icon" aria-hidden="true" />
          </button>
        </div>
      </div>

      {loading ? (
        <p className="popover-empty">Loading notifications…</p>
      ) : notifications.length === 0 ? (
        <div className="panel-empty-box">
          <Bell className="empty-icon" aria-hidden="true" />
          <p className="empty-title">You&apos;re all caught up</p>
          <p className="empty-hint">@mentions and room updates will appear here.</p>
        </div>
      ) : (
        <ul className="saved-list">
          {notifications.map(n => (
            <li key={n.id} className={`saved-item ${n.readAt ? '' : 'is-unread-notif'}`}>
              <div className="saved-item-head">
                <span className="saved-room-tag">#{n.roomName || n.roomSlug}</span>
                <strong>{n.payload?.fromName || 'Activity'}</strong>
                <time>{new Date(n.createdAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time>
              </div>
              <p className="saved-item-body">{n.payload?.snippet || n.type}</p>
              {n.roomSlug && (
                <div className="saved-item-actions">
                  <button
                    type="button"
                    className="secondary btn-sm"
                    onClick={() => {
                      onClose();
                      onOpenRoom(n.roomSlug);
                    }}
                  >
                    Open room
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </dialog>
  );
}
