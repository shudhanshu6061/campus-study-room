import React, { useEffect, useRef, useState } from 'react';
import Avatar from './Avatar';
import { Camera, KeyRound, Trash2, User, X } from 'lucide-react';

export default function ProfileSettingsModal({
  open,
  initialTab = 'profile',
  user,
  theme,
  onClose,
  onSaveProfile,
  onUploadAvatar,
  onChangePassword,
  onChangeTheme
}) {
  const dialogRef = useRef(null);
  const avatarInputRef = useRef(null);
  const [tab, setTab] = useState(initialTab);
  const [name, setName] = useState('');
  const [bio, setBio] = useState('');
  const [college, setCollege] = useState('');
  const [branch, setBranch] = useState('');
  const [semester, setSemester] = useState('');
  const [dailyGoalMinutes, setDailyGoalMinutes] = useState('120');
  const [profileMsg, setProfileMsg] = useState('');
  const [profileErr, setProfileErr] = useState('');
  const [saving, setSaving] = useState(false);

  const [currPwd, setCurrPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [pwdMsg, setPwdMsg] = useState('');
  const [pwdErr, setPwdErr] = useState('');
  const [savingPwd, setSavingPwd] = useState(false);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab, open]);

  useEffect(() => {
    if (!user) return;
    setName(user.name || '');
    setBio(user.bio || '');
    setCollege(user.college || '');
    setBranch(user.branch || '');
    setSemester(user.semester || '');
    setDailyGoalMinutes(String(user.dailyGoalMinutes || 120));
    setProfileMsg('');
    setProfileErr('');
    setPwdMsg('');
    setPwdErr('');
  }, [user, open]);

  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);

  const handleAvatarFile = file => {
    if (!file) return;
    setProfileErr('');
    const reader = new FileReader();
    reader.onload = async () => {
      const res = await onUploadAvatar(reader.result);
      if (res?.error) setProfileErr(res.error);
      else setProfileMsg('Profile picture updated.');
    };
    reader.readAsDataURL(file);
  };

  const handleProfileSubmit = async e => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setProfileErr('');
    setProfileMsg('');
    try {
      const res = await onSaveProfile({
        name,
        bio,
        college,
        branch,
        semester,
        dailyGoalMinutes: Number(dailyGoalMinutes)
      });
      if (res?.error) setProfileErr(res.error);
      else setProfileMsg('Profile saved.');
    } finally {
      setSaving(false);
    }
  };

  const handlePasswordSubmit = async e => {
    e.preventDefault();
    if (savingPwd) return;
    setSavingPwd(true);
    setPwdErr('');
    setPwdMsg('');
    try {
      const res = await onChangePassword(currPwd, newPwd);
      if (res?.error) setPwdErr(res.error);
      else {
        setPwdMsg('Password updated.');
        setCurrPwd('');
        setNewPwd('');
      }
    } finally {
      setSavingPwd(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      id="profile-dialog"
      className="wide-dialog"
      onClick={e => {
        if (e.target === dialogRef.current) onClose();
      }}
      onClose={onClose}
    >
      <div className="auth-header-row">
        <h2>{tab === 'profile' ? 'Student Profile' : 'Account Settings'}</h2>
        <button type="button" className="secondary auth-close-btn" aria-label="Close" onClick={onClose}>
          <X className="icon" aria-hidden="true" />
        </button>
      </div>

      <div className="auth-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={String(tab === 'profile')}
          className="auth-tab"
          onClick={() => setTab('profile')}
        >
          <User className="icon-xs" aria-hidden="true" /> Profile
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={String(tab === 'settings')}
          className="auth-tab"
          onClick={() => setTab('settings')}
        >
          <KeyRound className="icon-xs" aria-hidden="true" /> Settings
        </button>
      </div>

      {tab === 'profile' ? (
        <form onSubmit={handleProfileSubmit}>
          <div className="profile-avatar-row">
            <Avatar name={name || user?.name || 'S'} avatarUrl={user?.avatarUrl} size="lg" />
            <input
              ref={avatarInputRef}
              id="prof-avatar-input"
              name="avatar"
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              hidden
              onChange={e => handleAvatarFile(e.target.files?.[0])}
            />
            <button
              type="button"
              className="secondary btn-sm"
              onClick={() => avatarInputRef.current?.click()}
            >
              <Camera className="icon-xs" aria-hidden="true" />
              <span>Upload photo</span>
            </button>
            {user?.avatarUrl && (
              <button
                type="button"
                className="secondary btn-sm"
                onClick={async () => {
                  await onUploadAvatar(null);
                  setProfileMsg('Avatar removed.');
                }}
              >
                <Trash2 className="icon-xs" aria-hidden="true" />
                <span>Remove</span>
              </button>
            )}
          </div>

          <div className="field">
            <label htmlFor="prof-name">Display name</label>
            <input id="prof-name" maxLength={32} required value={name} onChange={e => setName(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="prof-bio">Short bio</label>
            <input
              id="prof-bio"
              maxLength={240}
              placeholder="e.g., Final-year CSE student preparing for GATE & system design"
              value={bio}
              onChange={e => setBio(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="prof-college">College name</label>
            <input
              id="prof-college"
              maxLength={100}
              placeholder="e.g., NIT Trichy"
              value={college}
              onChange={e => setCollege(e.target.value)}
            />
          </div>
          <div className="resource-form-grid">
            <div className="field">
              <label htmlFor="prof-branch">Branch</label>
              <input
                id="prof-branch"
                maxLength={80}
                placeholder="e.g., Computer Science"
                value={branch}
                onChange={e => setBranch(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="prof-sem">Semester</label>
              <input
                id="prof-sem"
                maxLength={32}
                placeholder="e.g., 7th"
                value={semester}
                onChange={e => setSemester(e.target.value)}
              />
            </div>
          </div>

          {profileErr && <small className="form-error-text">{profileErr}</small>}
          {profileMsg && <small className="form-success-text">{profileMsg}</small>}

          <div className="actions">
            <button type="submit" id="save-profile-btn" disabled={saving}>
              {saving ? 'Saving…' : 'Save Profile'}
            </button>
          </div>
        </form>
      ) : (
        <div className="settings-stack">
          <form onSubmit={handleProfileSubmit}>
            <div className="resource-form-grid">
              <div className="field">
                <label htmlFor="set-theme">Appearance</label>
                <select
                  id="set-theme"
                  className="styled-select"
                  value={theme}
                  onChange={e => onChangeTheme(e.target.value)}
                >
                  <option value="light">Light Theme</option>
                  <option value="dark">Dark Theme</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="set-goal">Daily Study Goal (min)</label>
                <input
                  id="set-goal"
                  type="number"
                  min={15}
                  max={600}
                  value={dailyGoalMinutes}
                  onChange={e => setDailyGoalMinutes(e.target.value)}
                />
              </div>
            </div>
            {profileErr && <small className="form-error-text">{profileErr}</small>}
            {profileMsg && <small className="form-success-text">{profileMsg}</small>}
            <div className="actions">
              <button type="submit" className="secondary btn-sm" disabled={saving}>
                Save Preferences
              </button>
            </div>
          </form>

          <hr className="settings-divider" />

          <form onSubmit={handlePasswordSubmit}>
            <h3>Change Password</h3>
            <div className="field">
              <label htmlFor="curr-pwd">Current password</label>
              <input
                id="curr-pwd"
                type="password"
                required
                value={currPwd}
                onChange={e => setCurrPwd(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="new-pwd">New password</label>
              <input
                id="new-pwd"
                type="password"
                minLength={6}
                maxLength={128}
                required
                value={newPwd}
                onChange={e => setNewPwd(e.target.value)}
              />
            </div>
            {pwdErr && <small className="form-error-text">{pwdErr}</small>}
            {pwdMsg && <small className="form-success-text">{pwdMsg}</small>}
            <div className="actions">
              <button type="submit" disabled={savingPwd}>
                {savingPwd ? 'Updating…' : 'Update Password'}
              </button>
            </div>
          </form>
        </div>
      )}
    </dialog>
  );
}
