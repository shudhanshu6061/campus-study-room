import React, { useEffect, useRef, useState } from 'react';
import Avatar from './Avatar';
import { Copy, RefreshCw, Shield, Trash2, UserMinus, X } from 'lucide-react';

const ICON_OPTIONS = [
  { id: 'hash', label: '# Default' },
  { id: 'book', label: 'Book / Theory' },
  { id: 'code', label: 'Code / DSA' },
  { id: 'cpu', label: 'Systems / OS' },
  { id: 'atom', label: 'Science / Physics' },
  { id: 'flask', label: 'Chemistry / Lab' },
  { id: 'calculator', label: 'Math / Algo' },
  { id: 'graduation', label: 'Exam / Placement' }
];

export default function RoomSettingsModal({
  open,
  room,
  currentUser,
  members,
  onClose,
  onUpdateRoom,
  onUpdateRole,
  onRemoveMember,
  onRegenerateInvite,
  onCopyInvite,
  onUpdateNotifyPref,
  onPromptDeleteOrLeave
}) {
  const dialogRef = useRef(null);
  const initKeyRef = useRef('');
  const [tab, setTab] = useState('general');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [icon, setIcon] = useState('hash');
  const [notifyPref, setNotifyPref] = useState('all');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);

  const canModerate = room?.isOwner || room?.role === 'moderator';

  useEffect(() => {
    if (!open || !room) {
      if (!open) initKeyRef.current = '';
      return;
    }
    const key = `${room.slug}:${open}`;
    if (initKeyRef.current === key) return;
    initKeyRef.current = key;
    setName(room.name || '');
    setDescription(room.description || '');
    setIcon(room.icon || 'hash');
    setNotifyPref(room.notifyPref || 'all');
    setMsg('');
    setErr('');
  }, [room, open]);

  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);

  if (!room) return null;

  const handleSaveGeneral = async e => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setErr('');
    setMsg('');
    try {
      if (canModerate) {
        const res = await onUpdateRoom({ name, description, icon });
        if (res?.error) {
          setErr(res.error);
          return;
        }
      }
      const prefRes = await onUpdateNotifyPref(notifyPref);
      if (prefRes?.error) {
        setErr(prefRes.error);
        return;
      }
      setMsg('Room settings updated.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      id="room-settings-dialog"
      className="wide-dialog"
      onClick={e => {
        if (e.target === dialogRef.current) onClose();
      }}
      onClose={onClose}
    >
      <div className="auth-header-row">
        <h2>Room Settings — {room.name}</h2>
        <button type="button" className="secondary auth-close-btn" aria-label="Close" onClick={onClose}>
          <X className="icon" aria-hidden="true" />
        </button>
      </div>

      <div className="auth-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={String(tab === 'general')}
          className="auth-tab"
          onClick={() => setTab('general')}
        >
          General
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={String(tab === 'members')}
          className="auth-tab"
          onClick={() => setTab('members')}
        >
          Members ({members.length})
        </button>
      </div>

      {tab === 'general' ? (
        <form onSubmit={handleSaveGeneral}>
          {canModerate && (
            <>
              <div className="resource-form-grid">
                <div className="field">
                  <label htmlFor="rs-name">Room name</label>
                  <input id="rs-name" maxLength={40} required value={name} onChange={e => setName(e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="rs-icon">Room icon</label>
                  <select id="rs-icon" className="styled-select" value={icon} onChange={e => setIcon(e.target.value)}>
                    {ICON_OPTIONS.map(opt => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="field">
                <label htmlFor="rs-desc">Description</label>
                <input
                  id="rs-desc"
                  maxLength={200}
                  placeholder="Course code, exam date, or study focus…"
                  value={description}
                  onChange={e => setDescription(e.target.value)}
                />
              </div>
            </>
          )}

          <div className="field">
            <label htmlFor="rs-notify">Notification preference</label>
            <select
              id="rs-notify"
              className="styled-select"
              value={notifyPref}
              onChange={e => setNotifyPref(e.target.value)}
            >
              <option value="all">All messages &amp; mentions</option>
              <option value="mentions">Mentions only (@{currentUser?.name})</option>
              <option value="mute">Muted</option>
            </select>
          </div>

          {canModerate && (
            <div className="invite-regen-row">
              <div>
                <strong>Invitation Link</strong>
                <p className="panel-sub">Regenerating invalidates the previous invite URL immediately.</p>
              </div>
              <div className="invite-regen-actions">
                {onCopyInvite && room.inviteCode && (
                  <button
                    type="button"
                    id="modal-copy-invite-btn"
                    className="secondary btn-sm"
                    onClick={() => {
                      onCopyInvite();
                      setMsg('Invite link copied.');
                    }}
                  >
                    <Copy className="icon-xs" aria-hidden="true" />
                    <span>Copy Link</span>
                  </button>
                )}
                <button
                  type="button"
                  id="regen-invite-btn"
                  className="secondary btn-sm"
                  onClick={async () => {
                    const res = await onRegenerateInvite();
                    if (res?.error) setErr(res.error);
                    else setMsg('New invite link generated.');
                  }}
                >
                  <RefreshCw className="icon-xs" aria-hidden="true" />
                  <span>Regenerate</span>
                </button>
              </div>
            </div>
          )}

          {err && <small className="form-error-text">{err}</small>}
          {msg && <small className="form-success-text">{msg}</small>}

          <div className="room-settings-footer">
            <button
              type="button"
              className="danger-outline btn-sm"
              onClick={() => {
                onClose();
                onPromptDeleteOrLeave(room);
              }}
            >
              <Trash2 className="icon-xs" aria-hidden="true" />
              <span>{room.isOwner ? 'Delete room' : 'Leave room'}</span>
            </button>
            <button type="submit" id="save-room-settings-btn" disabled={saving}>
              {saving ? 'Saving…' : 'Save Settings'}
            </button>
          </div>
        </form>
      ) : (
        <ul className="admin-members-list">
          {members.map(m => {
            const isSelf = m.id === currentUser?.id;
            const canRemove =
              !isSelf &&
              m.role !== 'owner' &&
              (room.isOwner || (room.role === 'moderator' && m.role === 'member'));
            return (
              <li key={m.id} className="admin-member-row">
                <Avatar name={m.name} avatarUrl={m.avatarUrl} size="sm" online={m.online} />
                <div className="admin-member-info">
                  <strong>{m.name}</strong>
                  <span className="panel-sub">
                    {m.role}
                    {m.branch ? ` · ${m.branch}` : ''}
                  </span>
                </div>
                {room.isOwner && m.role !== 'owner' && (
                  <button
                    type="button"
                    className="secondary btn-sm"
                    onClick={() => onUpdateRole(m.id, m.role === 'moderator' ? 'member' : 'moderator')}
                  >
                    <Shield className="icon-xs" aria-hidden="true" />
                    <span>{m.role === 'moderator' ? 'Demote' : 'Make Mod'}</span>
                  </button>
                )}
                {canRemove && (
                  <button
                    type="button"
                    className="danger-outline btn-sm"
                    title={`Remove ${m.name}`}
                    onClick={() => onRemoveMember(m.id)}
                  >
                    <UserMinus className="icon-xs" aria-hidden="true" />
                    <span>Remove</span>
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </dialog>
  );
}
