const el = id => document.getElementById(id);
let rooms = [];
let room = sessionStorage.getItem('room') || '';
let currentUser = null;
let authMode = 'login';
let authSubmitting = false;
let pendingInvite = new URLSearchParams(location.search).get('join') || '';
let clientId = sessionStorage.getItem('clientId');
if (!clientId) {
  clientId = (crypto.randomUUID && crypto.randomUUID()) || String(Date.now()) + '-' + Math.random().toString(36).slice(2);
  sessionStorage.setItem('clientId', clientId);
}
let pollTimer = null;
let syncGeneration = 0;
let lastMessageId = 0;
let connected = false;
let sending = false;
let creatingRoom = false;
let deletingRoom = false;
let pendingDeleteSlug = '';
let pendingImage = null;
let copyResetTimer = null;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const POLL_INTERVAL_MS = 2000;

function hashIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M3 6h10M3 10h10M6.5 2.5l-1 11M10.5 2.5l-1 11');
  svg.append(path);
  return svg;
}

function trashIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M2.5 4.5h11M6 4.5V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5M12 4.5v8a1.5 1.5 0 0 1-1.5 1.5h-5A1.5 1.5 0 0 1 4 12.5v-8');
  svg.append(path);
  return svg;
}

function getRoomInfo(slug) {
  return rooms.find(item => item.slug === slug) || null;
}

function setStatus(state, text) {
  const status = el('status');
  status.dataset.state = state;
  status.querySelector('.status-text').textContent = text;
}

function setJoinees(count) {
  const badge = el('joinees');
  if (typeof count !== 'number') {
    badge.textContent = '';
    return;
  }
  badge.textContent = `${count} ${count === 1 ? 'student' : 'students'} joined`;
}

function applyRooms(list) {
  const changed = list.length !== rooms.length || list.some((item, index) =>
    rooms[index]?.slug !== item.slug ||
    rooms[index]?.name !== item.name ||
    rooms[index]?.inviteCode !== item.inviteCode
  );
  if (!changed) return;
  rooms = list.slice();
  renderRooms();
}

function renderRooms() {
  const nav = el('rooms');
  nav.replaceChildren();
  for (const item of rooms) {
    const row = document.createElement('div');
    row.className = 'room-item';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'room-select';
    btn.dataset.room = item.slug;
    btn.setAttribute('aria-current', String(item.slug === room));
    const label = document.createElement('span');
    label.textContent = item.name;
    btn.append(hashIcon(), label);
    btn.onclick = () => {
      if (!sending && btn.dataset.room !== room) openRoom(btn.dataset.room);
    };

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'room-delete';
    const actionLabel = item.isOwner ? 'Delete' : 'Leave';
    delBtn.setAttribute('aria-label', `${actionLabel} ${item.name}`);
    delBtn.title = `${actionLabel} ${item.name}`;
    delBtn.append(trashIcon());
    delBtn.onclick = () => promptDeleteRoom(item);

    row.append(btn, delBtn);
    nav.append(row);
  }
}

function showNoRoomsState(noticeText) {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  syncGeneration++;
  room = '';
  lastMessageId = 0;
  connected = false;
  sessionStorage.removeItem('room');
  el('title').textContent = 'Your study rooms';
  el('copy-link').hidden = true;
  el('delete-room').hidden = true;
  el('status').hidden = true;
  el('compose').hidden = true;
  setJoinees(null);
  clearPendingImage();
  const feed = el('feed');
  feed.replaceChildren();
  const box = document.createElement('div');
  box.id = 'empty-rooms';
  const heading = document.createElement('p');
  heading.className = 'empty-heading';
  heading.textContent = noticeText || 'You have no study rooms yet.';
  const sub = document.createElement('p');
  sub.className = 'empty-sub';
  sub.textContent = 'Create a private room and share its link with classmates, or open a room link shared with you.';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = 'Create your first room';
  btn.onclick = () => el('new-room').click();
  box.append(heading, sub, btn);
  feed.append(box);
  renderRooms();
}

function updateSend() {
  el('send').disabled = sending || !connected;
}

function openImageViewer(src, alt, caption) {
  el('viewer-img').src = src;
  el('viewer-img').alt = alt;
  el('viewer-caption').textContent = caption;
  el('image-viewer').showModal();
}

function closeImageViewer() {
  if (!el('image-viewer').open) return;
  el('image-viewer').close();
  el('viewer-img').removeAttribute('src');
}

function appendMessage(message) {
  if (message.id && message.id <= lastMessageId) return;
  if (message.id) lastMessageId = message.id;
  el('empty')?.remove();
  const article = document.createElement('article');
  const meta = document.createElement('div');
  meta.className = 'meta';
  const by = document.createElement('span');
  by.className = 'author';
  by.textContent = message.author;
  const formattedTime = new Date(message.time).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
  const time = document.createElement('time');
  time.textContent = formattedTime;
  meta.append(by, time);
  const body = document.createElement('p');
  if (message.body) {
    body.textContent = message.body;
    article.append(meta, body);
  } else {
    article.append(meta);
  }
  if (message.image) {
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'attachment';
    const altText = message.body ? `Image from ${message.author}: ${message.body}` : `Image shared by ${message.author}`;
    trigger.setAttribute('aria-label', `View ${altText}`);
    const img = document.createElement('img');
    img.src = message.image;
    img.alt = altText;
    img.loading = 'lazy';
    img.onload = () => { el('feed').scrollTop = el('feed').scrollHeight; };
    trigger.onclick = () => openImageViewer(message.image, altText, `${message.author} • ${formattedTime}`);
    trigger.append(img);
    article.append(trigger);
  }
  el('feed').append(article);
  el('feed').scrollTop = el('feed').scrollHeight;
}

function clearPendingImage() {
  pendingImage = null;
  el('image-input').value = '';
  el('preview-img').removeAttribute('src');
  el('preview-name').textContent = '';
  el('preview').hidden = true;
}

function selectImageFile(file) {
  if (!file) return;
  el('error').textContent = '';
  if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
    el('error').textContent = 'Please choose a PNG, JPEG, GIF, or WebP image.';
    el('image-input').value = '';
    return;
  }
  if (file.size > MAX_IMAGE_BYTES) {
    el('error').textContent = 'Image must be 3 MB or smaller.';
    el('image-input').value = '';
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    pendingImage = reader.result;
    el('preview-img').src = pendingImage;
    el('preview-name').textContent = file.name || 'Pasted image';
    el('preview').hidden = false;
    el('message').focus();
  };
  reader.onerror = () => {
    el('error').textContent = 'Could not read that image.';
    clearPendingImage();
  };
  reader.readAsDataURL(file);
}

function handleUnauthorized() {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  syncGeneration++;
  currentUser = null;
  rooms = [];
  room = '';
  lastMessageId = 0;
  connected = false;
  sessionStorage.removeItem('room');
  el('identity').textContent = '';
  el('logout-btn').hidden = true;
  el('copy-link').hidden = true;
  el('delete-room').hidden = true;
  el('status').hidden = true;
  el('compose').hidden = true;
  setJoinees(null);
  el('title').textContent = 'Select a room';
  el('feed').replaceChildren();
  renderRooms();
  showAuthDialog();
}

async function syncLoop(gen, targetRoom) {
  if (gen !== syncGeneration || !currentUser) return;
  const isInitial = !connected && lastMessageId === 0;
  try {
    const params = new URLSearchParams({
      room: targetRoom,
      after: String(lastMessageId),
      clientId
    });
    const response = await fetch('/sync?' + params.toString());
    if (gen !== syncGeneration) return;
    if (response.status === 401) {
      handleUnauthorized();
      return;
    }
    if (response.status === 403 || response.status === 404) {
      const listRes = await fetch('/rooms').catch(() => null);
      if (listRes?.ok) {
        applyRooms(await listRes.json());
      } else {
        rooms = rooms.filter(item => item.slug !== targetRoom);
        renderRooms();
      }
      if (rooms.length) openRoom(rooms[0].slug);
      else showNoRoomsState('This room is no longer available.');
      return;
    }
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (gen !== syncGeneration) return;

    if (Array.isArray(data.rooms)) applyRooms(data.rooms);
    const activeRoom = getRoomInfo(targetRoom);
    if (isInitial) {
      el('feed').replaceChildren();
      if (!data.messages.length) {
        const empty = document.createElement('p');
        empty.id = 'empty';
        empty.textContent = 'Start the conversation in ' + (activeRoom?.name || targetRoom);
        el('feed').append(empty);
      }
    }
    data.messages.forEach(appendMessage);
    setJoinees(data.count);
    connected = true;
    setStatus('live', 'Live');
    updateSend();
  } catch {
    if (gen !== syncGeneration) return;
    connected = false;
    setStatus('connecting', 'Reconnecting…');
    updateSend();
  }
  if (gen === syncGeneration && currentUser) {
    pollTimer = setTimeout(() => syncLoop(gen, targetRoom), POLL_INTERVAL_MS);
  }
}

function openRoom(next) {
  const prevRoom = room;
  const info = getRoomInfo(next);
  if (!info) {
    if (rooms.length) openRoom(rooms[0].slug);
    else showNoRoomsState();
    return;
  }
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  if (connected && prevRoom && prevRoom !== next) {
    fetch(`/presence?room=${encodeURIComponent(prevRoom)}&clientId=${encodeURIComponent(clientId)}`, {
      method: 'DELETE',
      keepalive: true
    }).catch(() => {});
  }
  syncGeneration++;
  const gen = syncGeneration;
  room = next;
  lastMessageId = 0;
  connected = false;
  sessionStorage.setItem('room', room);
  el('title').textContent = info.name;
  el('copy-link').hidden = !info.inviteCode;
  el('copy-link').textContent = 'Copy room link';
  el('delete-room').hidden = false;
  el('delete-room').textContent = info.isOwner ? 'Delete room' : 'Leave room';
  el('status').hidden = false;
  el('compose').hidden = false;
  setJoinees(null);
  setStatus('connecting', 'Connecting…');
  el('feed').replaceChildren();
  el('message').value = '';
  el('message').placeholder = 'Message ' + info.name;
  el('error').textContent = '';
  clearPendingImage();
  updateSend();
  document.querySelectorAll('[data-room]').forEach(btn =>
    btn.setAttribute('aria-current', String(btn.dataset.room === room)));
  syncLoop(gen, room);
}

function setAuthMode(mode) {
  authMode = mode;
  const isSignup = mode === 'signup';
  el('tab-login').setAttribute('aria-selected', String(!isSignup));
  el('tab-signup').setAttribute('aria-selected', String(isSignup));
  el('auth-heading').textContent = isSignup ? 'Create account' : 'Sign in';
  el('auth-name-field').hidden = !isSignup;
  el('auth-name').required = isSignup;
  el('auth-password').autocomplete = isSignup ? 'new-password' : 'current-password';
  el('auth-submit').textContent = isSignup ? 'Create account' : 'Sign in';
  el('auth-error').textContent = '';
}

function showAuthDialog() {
  setAuthMode(authMode);
  el('auth-invite-note').hidden = !pendingInvite;
  el('auth-password').value = '';
  if (!el('auth-dialog').open) el('auth-dialog').showModal();
  (authMode === 'signup' ? el('auth-name') : el('auth-email')).focus();
}

function clearInviteQueryParam() {
  const url = new URL(location.href);
  if (url.searchParams.has('join')) {
    url.searchParams.delete('join');
    history.replaceState(null, '', url.pathname + url.search + url.hash);
  }
}

async function joinByInvite(inviteCode) {
  const response = await fetch('/rooms/join', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ inviteCode })
  });
  if (response.status === 401) {
    handleUnauthorized();
    return null;
  }
  if (!response.ok) {
    const msg = await response.text();
    throw new Error(msg || 'Could not join this room.');
  }
  return await response.json();
}

async function startAuthenticatedApp(user) {
  currentUser = user;
  el('identity').textContent = user.name;
  el('logout-btn').hidden = false;

  let joinError = '';
  if (pendingInvite) {
    const code = pendingInvite;
    pendingInvite = '';
    clearInviteQueryParam();
    try {
      const joined = await joinByInvite(code);
      if (joined) {
        room = joined.slug;
        sessionStorage.setItem('room', room);
      }
    } catch (err) {
      joinError = err?.message || 'Could not join this room.';
    }
  }

  try {
    const response = await fetch('/rooms');
    if (response.status === 401) {
      handleUnauthorized();
      return;
    }
    if (response.ok) {
      applyRooms(await response.json());
    }
  } catch {}

  if (!rooms.length) {
    showNoRoomsState(joinError || 'You have no study rooms yet.');
    return;
  }

  if (!getRoomInfo(room)) {
    room = rooms[0].slug;
  }
  openRoom(room);
  if (joinError) {
    el('error').textContent = joinError;
  }
}

async function boot() {
  try {
    const response = await fetch('/auth/me');
    if (response.ok) {
      const data = await response.json();
      await startAuthenticatedApp(data.user);
      return;
    }
  } catch {}
  showAuthDialog();
}

window.addEventListener('pagehide', () => {
  if (currentUser && room && navigator.sendBeacon) {
    navigator.sendBeacon(`/presence?room=${encodeURIComponent(room)}&clientId=${encodeURIComponent(clientId)}`);
  }
});

el('auth-dialog').oncancel = event => event.preventDefault();
el('tab-login').onclick = () => {
  setAuthMode('login');
  el('auth-email').focus();
};
el('tab-signup').onclick = () => {
  setAuthMode('signup');
  el('auth-name').focus();
};

el('auth-form').onsubmit = async event => {
  event.preventDefault();
  if (authSubmitting) return;
  const email = el('auth-email').value.trim();
  const password = el('auth-password').value;
  const name = el('auth-name').value.trim();
  const endpoint = authMode === 'signup' ? '/auth/signup' : '/auth/login';
  const payload = authMode === 'signup' ? { email, name, password } : { email, password };

  authSubmitting = true;
  el('auth-submit').disabled = true;
  el('auth-error').textContent = '';
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!response.ok) {
      el('auth-error').textContent = await response.text() || 'Authentication failed.';
      return;
    }
    const data = await response.json();
    el('auth-dialog').close();
    await startAuthenticatedApp(data.user);
  } catch {
    el('auth-error').textContent = 'Could not connect — please try again.';
  } finally {
    authSubmitting = false;
    el('auth-submit').disabled = false;
  }
};

el('logout-btn').onclick = async () => {
  if (connected && room) {
    fetch(`/presence?room=${encodeURIComponent(room)}&clientId=${encodeURIComponent(clientId)}`, {
      method: 'DELETE',
      keepalive: true
    }).catch(() => {});
  }
  await fetch('/auth/logout', { method: 'POST' }).catch(() => {});
  handleUnauthorized();
};

el('copy-link').onclick = async () => {
  const info = getRoomInfo(room);
  if (!info?.inviteCode) return;
  const inviteUrl = `${location.origin}/?join=${encodeURIComponent(info.inviteCode)}`;
  try {
    await navigator.clipboard.writeText(inviteUrl);
    el('copy-link').textContent = 'Link copied!';
  } catch {
    prompt('Share this room link with other students:', inviteUrl);
    return;
  }
  if (copyResetTimer) clearTimeout(copyResetTimer);
  copyResetTimer = setTimeout(() => {
    el('copy-link').textContent = 'Copy room link';
  }, 2000);
};

function promptDeleteRoom(info) {
  if (!info || deletingRoom) return;
  pendingDeleteSlug = info.slug;
  const isOwner = Boolean(info.isOwner);
  el('delete-room-heading').textContent = isOwner ? `Delete "${info.name}"?` : `Leave "${info.name}"?`;
  el('delete-room-text').textContent = isOwner
    ? 'This permanently deletes the room and all its messages for everyone.'
    : 'This removes the room from your account. You can rejoin later with the room link.';
  el('confirm-delete-submit').textContent = isOwner ? 'Delete room' : 'Leave room';
  el('delete-room-error').textContent = '';
  el('confirm-delete').showModal();
}

el('delete-room').onclick = () => promptDeleteRoom(getRoomInfo(room));

el('cancel-delete').onclick = () => {
  pendingDeleteSlug = '';
  el('confirm-delete').close();
};

el('delete-room-form').onsubmit = async event => {
  event.preventDefault();
  const targetSlug = pendingDeleteSlug || room;
  if (!targetSlug || deletingRoom) return;
  deletingRoom = true;
  el('confirm-delete-submit').disabled = true;
  el('delete-room-error').textContent = '';
  try {
    const response = await fetch('/rooms?room=' + encodeURIComponent(targetSlug), {
      method: 'DELETE'
    });
    if (response.status === 401) {
      pendingDeleteSlug = '';
      el('confirm-delete').close();
      handleUnauthorized();
      return;
    }
    if (!response.ok) {
      el('delete-room-error').textContent = await response.text() || 'Could not remove room.';
      return;
    }
    pendingDeleteSlug = '';
    rooms = rooms.filter(item => item.slug !== targetSlug);
    renderRooms();
    el('confirm-delete').close();
    if (targetSlug === room) {
      if (rooms.length) openRoom(rooms[0].slug);
      else showNoRoomsState();
    }
  } catch {
    el('delete-room-error').textContent = 'Could not remove room — please try again.';
  } finally {
    deletingRoom = false;
    el('confirm-delete-submit').disabled = false;
  }
};

el('new-room').onclick = () => {
  if (!currentUser) return showAuthDialog();
  el('room-name').value = '';
  el('room-error').textContent = '';
  el('create-room').showModal();
  el('room-name').focus();
};

el('cancel-room').onclick = () => el('create-room').close();

el('room-form').onsubmit = async event => {
  event.preventDefault();
  const name = el('room-name').value.trim();
  if (!name || creatingRoom) return el('room-name').focus();
  creatingRoom = true;
  el('create-room-submit').disabled = true;
  el('room-error').textContent = '';
  try {
    const response = await fetch('/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name })
    });
    if (response.status === 401) {
      el('create-room').close();
      handleUnauthorized();
      return;
    }
    if (!response.ok) {
      el('room-error').textContent = await response.text() || 'Could not create room.';
      return;
    }
    const created = await response.json();
    rooms.push(created);
    renderRooms();
    el('create-room').close();
    openRoom(created.slug);
  } catch {
    el('room-error').textContent = 'Could not create room — please try again';
  } finally {
    creatingRoom = false;
    el('create-room-submit').disabled = false;
  }
};

el('viewer-close').onclick = closeImageViewer;
el('image-viewer').onclick = event => {
  if (event.target === el('image-viewer')) closeImageViewer();
};
el('image-viewer').onclose = () => {
  el('viewer-img').removeAttribute('src');
};

el('attach').onclick = () => {
  if (!sending) el('image-input').click();
};
el('image-input').onchange = () => selectImageFile(el('image-input').files?.[0]);
el('remove-image').onclick = () => {
  clearPendingImage();
  el('message').focus();
};
el('message').onpaste = event => {
  const item = [...(event.clipboardData?.items || [])].find(i => i.type.startsWith('image/'));
  if (!item) return;
  event.preventDefault();
  selectImageFile(item.getAsFile());
};

el('compose').onsubmit = async event => {
  event.preventDefault();
  const body = el('message').value.trim();
  if ((!body && !pendingImage) || sending || !connected) return;
  sending = true;
  updateSend();
  el('message').readOnly = true;
  el('error').textContent = '';
  try {
    const response = await fetch('/messages?room=' + encodeURIComponent(room), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body, image: pendingImage })
    });
    if (response.status === 401) {
      handleUnauthorized();
      return;
    }
    if (!response.ok) throw new Error(await response.text() || 'Failed');
    const saved = await response.json();
    el('message').value = '';
    clearPendingImage();
    appendMessage(saved);
  } catch (err) {
    el('error').textContent = err?.message && err.message !== 'Failed' ? err.message : 'Delivery unconfirmed — check the chat before retrying';
  } finally {
    sending = false;
    el('message').readOnly = false;
    updateSend();
    el('message').focus();
  }
};

boot();
