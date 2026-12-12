const el = id => document.getElementById(id);
const rooms = {daa:'DAA', placement:'Placement Prep'};
let room = sessionStorage.getItem('room') || 'daa';
let author = sessionStorage.getItem('author');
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
let pendingImage = null;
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
  let changed = Object.keys(rooms).length !== list.length;
  if (!changed) {
    for (const item of list) {
      if (rooms[item.slug] !== item.name) { changed = true; break; }
    }
  }
  if (!changed) return;
  for (const key of Object.keys(rooms)) delete rooms[key];
  for (const item of list) rooms[item.slug] = item.name;
  renderRooms();
}
function renderRooms() {
  const nav = el('rooms');
  nav.replaceChildren();
  for (const [slug, name] of Object.entries(rooms)) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.room = slug;
    btn.setAttribute('aria-current', String(slug === room));
    const label = document.createElement('span');
    label.textContent = name;
    btn.append(hashIcon(), label);
    btn.onclick = () => {
      if (!sending && btn.dataset.room !== room) openRoom(btn.dataset.room);
    };
    nav.append(btn);
  }
}
async function loadRooms() {
  try {
    const response = await fetch('/rooms');
    if (!response.ok) return;
    const list = await response.json();
    applyRooms(list);
    if (!Object.hasOwn(rooms, room)) room = list[0]?.slug || 'daa';
  } catch {}
  renderRooms();
}
function updateSend() {
  el('send').disabled = sending || !connected;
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
  const time = document.createElement('time');
  time.textContent = new Date(message.time).toLocaleString([], {month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
  meta.append(by, time);
  const body = document.createElement('p');
  if (message.body) {
    body.textContent = message.body;
    article.append(meta, body);
  } else {
    article.append(meta);
  }
  if (message.image) {
    const link = document.createElement('a');
    link.className = 'attachment';
    link.href = message.image;
    link.target = '_blank';
    link.rel = 'noopener';
    const img = document.createElement('img');
    img.src = message.image;
    img.alt = message.body ? `Image from ${message.author}: ${message.body}` : `Image shared by ${message.author}`;
    img.loading = 'lazy';
    img.onload = () => { el('feed').scrollTop = el('feed').scrollHeight; };
    link.append(img);
    article.append(link);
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
async function syncLoop(gen, targetRoom) {
  if (gen !== syncGeneration) return;
  const isInitial = !connected && lastMessageId === 0;
  try {
    const params = new URLSearchParams({
      room: targetRoom,
      after: String(lastMessageId),
      clientId
    });
    const response = await fetch('/sync?' + params.toString());
    if (gen !== syncGeneration) return;
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (gen !== syncGeneration) return;

    if (Array.isArray(data.rooms)) applyRooms(data.rooms);
    if (isInitial) {
      el('feed').replaceChildren();
      if (!data.messages.length) {
        const empty = document.createElement('p');
        empty.id = 'empty';
        empty.textContent = 'Start the conversation in ' + rooms[targetRoom];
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
  if (gen === syncGeneration) {
    pollTimer = setTimeout(() => syncLoop(gen, targetRoom), POLL_INTERVAL_MS);
  }
}
function openRoom(next) {
  const prevRoom = room;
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
  el('title').textContent = rooms[room];
  setJoinees(null);
  setStatus('connecting', 'Connecting…');
  el('feed').replaceChildren();
  el('message').value = '';
  el('message').placeholder = 'Message ' + rooms[room];
  el('error').textContent = '';
  clearPendingImage();
  updateSend();
  document.querySelectorAll('[data-room]').forEach(btn =>
    btn.setAttribute('aria-current', String(btn.dataset.room === room)));
  syncLoop(gen, room);
}
async function start() {
  el('identity').textContent = author;
  await loadRooms();
  openRoom(room);
}
window.addEventListener('pagehide', () => {
  if (author && room && navigator.sendBeacon) {
    navigator.sendBeacon(`/presence?room=${encodeURIComponent(room)}&clientId=${encodeURIComponent(clientId)}`);
  }
});
el('join').oncancel = event => event.preventDefault();
el('entry').onsubmit = event => {
  event.preventDefault();
  author = el('name').value.trim();
  if (!author) return el('name').focus();
  sessionStorage.setItem('author', author);
  el('join').close();
  start();
};
el('new-room').onclick = () => {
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
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({name})
    });
    if (!response.ok) {
      el('room-error').textContent = await response.text() || 'Could not create room.';
      return;
    }
    const created = await response.json();
    rooms[created.slug] = created.name;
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
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({author, body, image: pendingImage})
    });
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
if (author) start(); else el('join').showModal();
