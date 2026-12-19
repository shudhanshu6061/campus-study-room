import React from 'react';

const TONES = ['sage', 'indigo', 'rose', 'amber', 'slate'];

function pickTone(seed = '') {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return TONES[hash % TONES.length];
}

function getInitials(name = '') {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export default function Avatar({ name, avatarUrl, size = 'md', online = null }) {
  const tone = pickTone(name);
  const initials = getInitials(name);

  return (
    <span className={`csr-avatar-wrap csr-avatar-wrap-${size}`}>
      {avatarUrl ? (
        <img src={avatarUrl} alt={name} className={`csr-avatar-img csr-avatar-${size}`} />
      ) : (
        <span className={`csr-avatar csr-avatar-${tone} csr-avatar-${size}`} aria-hidden="true">
          {initials}
        </span>
      )}
      {online !== null && (
        <span
          className={`csr-presence-dot ${online ? 'is-online' : 'is-offline'}`}
          title={online ? 'Online' : 'Offline'}
          aria-hidden="true"
        />
      )}
    </span>
  );
}
