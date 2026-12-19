const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { io: ioClient } = require('socket.io-client');
const { createAppServer } = require('../index');
const { ensureDb, getPool, closePool } = require('../lib/db');

// 1x1 transparent PNG
const VALID_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

function extractCookies(setCookieHeaders = []) {
  const jar = new Map();
  for (const header of setCookieHeaders) {
    const first = header.split(';')[0];
    const eq = first.indexOf('=');
    if (eq > 0) {
      jar.set(first.slice(0, eq).trim(), first.slice(eq + 1).trim());
    }
  }
  return jar;
}

function cookieString(jar) {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

function mergeCookies(jar, response) {
  const headers = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
  const next = extractCookies(headers);
  for (const [k, v] of next) {
    if (v === '') jar.delete(k);
    else jar.set(k, v);
  }
}

async function request(baseUrl, path, { method = 'GET', jar, body, csrf = true } = {}) {
  const headers = {};
  if (jar && jar.size) {
    headers.Cookie = cookieString(jar);
    if (csrf && method !== 'GET' && method !== 'HEAD') {
      const token = jar.get('csr_csrf');
      if (token) headers['X-CSRF-Token'] = decodeURIComponent(token);
    }
  }
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${path}`, { method, headers, body: payload });
  if (jar) mergeCookies(jar, res);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, headers: res.headers, text, json };
}

test('Phase 1: Security, Real-Time Socket.IO, Pagination, and Isolation', { timeout: 120_000 }, async t => {
  await ensureDb();
  const { server, realtime } = createAppServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const suffix = crypto.randomBytes(4).toString('hex');
  const createdUserEmails = [];
  const createdRoomSlugs = [];
  const sockets = [];

  t.after(async () => {
    for (const s of sockets) {
      s.disconnect();
    }
    const db = getPool();
    for (const slug of createdRoomSlugs) {
      await db.query('DELETE FROM uploads WHERE room_slug = $1', [slug]).catch(() => {});
      await db.query('DELETE FROM messages WHERE room = $1', [slug]).catch(() => {});
      await db.query('DELETE FROM rooms WHERE slug = $1', [slug]).catch(() => {});
    }
    if (createdUserEmails.length) {
      await db.query('DELETE FROM users WHERE email = ANY($1)', [createdUserEmails]).catch(() => {});
    }
    realtime.close();
    await new Promise(resolve => server.close(resolve));
    await closePool();
  });

  // 1. Security headers & CSRF bootstrap
  const home = await request(baseUrl, '/');
  assert.equal(home.status, 200);
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(home.headers.get('x-frame-options'), 'DENY');
  assert.ok(home.headers.get('content-security-policy'));

  const jarA = new Map();
  const meAnon = await request(baseUrl, '/auth/me', { jar: jarA });
  assert.equal(meAnon.status, 401);
  assert.ok(jarA.get('csr_csrf'), 'GET /auth/me must issue csr_csrf cookie');

  // CSRF rejection check
  const noCsrfSignup = await request(baseUrl, '/auth/signup', {
    method: 'POST',
    jar: jarA,
    csrf: false,
    body: { email: `nocsrf-${suffix}@test.edu`, name: 'NoCsrf', password: 'password123' }
  });
  assert.equal(noCsrfSignup.status, 403);

  // 2. Signup 3 users
  const emailA = `alice-${suffix}@test.edu`;
  const emailB = `bob-${suffix}@test.edu`;
  const emailC = `charlie-${suffix}@test.edu`;
  createdUserEmails.push(emailA, emailB, emailC);

  const signupA = await request(baseUrl, '/auth/signup', {
    method: 'POST',
    jar: jarA,
    body: { email: emailA, name: 'Alice', password: 'password123' }
  });
  assert.equal(signupA.status, 201);
  assert.ok(signupA.json.user.id);

  const jarB = new Map();
  await request(baseUrl, '/auth/me', { jar: jarB });
  const signupB = await request(baseUrl, '/auth/signup', {
    method: 'POST',
    jar: jarB,
    body: { email: emailB, name: 'Bob', password: 'password123' }
  });
  assert.equal(signupB.status, 201);

  const jarC = new Map();
  await request(baseUrl, '/auth/me', { jar: jarC });
  const signupC = await request(baseUrl, '/auth/signup', {
    method: 'POST',
    jar: jarC,
    body: { email: emailC, name: 'Charlie', password: 'password123' }
  });
  assert.equal(signupC.status, 201);

  // 3. Room creation & invite isolation
  const roomRes = await request(baseUrl, '/rooms', {
    method: 'POST',
    jar: jarA,
    body: { name: `Algorithms ${suffix}` }
  });
  assert.equal(roomRes.status, 201);
  const roomSlug = roomRes.json.slug;
  const inviteCode = roomRes.json.inviteCode;
  createdRoomSlugs.push(roomSlug);

  // Charlie cannot access Alice's room
  const forbiddenMsgs = await request(baseUrl, `/messages?room=${encodeURIComponent(roomSlug)}`, {
    jar: jarC
  });
  assert.equal(forbiddenMsgs.status, 403);

  // Bob joins via invite code
  const joinB = await request(baseUrl, '/rooms/join', {
    method: 'POST',
    jar: jarB,
    body: { inviteCode }
  });
  assert.equal(joinB.status, 200);
  assert.equal(joinB.json.slug, roomSlug);

  // 4. Socket.IO auth check & real-time messaging
  await assert.rejects(
    () =>
      new Promise((resolve, reject) => {
        const bad = ioClient(baseUrl, { path: '/socket.io', reconnection: false });
        bad.on('connect', () => {
          bad.disconnect();
          resolve();
        });
        bad.on('connect_error', err => {
          bad.disconnect();
          reject(err);
        });
      }),
    /Unauthorized/
  );

  const connectAuthedSocket = jar =>
    new Promise((resolve, reject) => {
      const s = ioClient(baseUrl, {
        path: '/socket.io',
        reconnection: false,
        extraHeaders: { Cookie: cookieString(jar) }
      });
      s.on('connect', () => {
        sockets.push(s);
        resolve(s);
      });
      s.on('connect_error', reject);
    });

  const sockA = await connectAuthedSocket(jarA);
  const sockB = await connectAuthedSocket(jarB);

  const syncA = await new Promise(resolve => {
    sockA.emit('room:sync', { room: roomSlug, afterId: 0 }, resolve);
  });
  assert.equal(syncA.ok, true);
  assert.equal(syncA.members.length, 2);
  assert.equal(syncA.activeCount, 2);

  // Typing indicator
  const typingPromise = new Promise(resolve => {
    sockB.once('typing:update', payload => resolve(payload));
  });
  sockA.emit('typing:start', { room: roomSlug });
  const typingPayload = await typingPromise;
  assert.equal(typingPayload.room, roomSlug);
  assert.equal(typingPayload.typing, true);
  assert.equal(typingPayload.name, 'Alice');

  // Instant message + ACK + duplicate prevention
  const clientMsgId = crypto.randomUUID();
  const receivedByB = new Promise(resolve => {
    sockB.once('message:new', msg => resolve(msg));
  });
  const sendAck1 = await new Promise(resolve => {
    sockA.emit(
      'message:send',
      { room: roomSlug, body: 'Hello from Socket.IO!', clientMsgId },
      resolve
    );
  });
  assert.equal(sendAck1.ok, true);
  assert.equal(sendAck1.duplicate, false);
  const msgOnB = await receivedByB;
  assert.equal(msgOnB.id, sendAck1.message.id);
  assert.equal(msgOnB.body, 'Hello from Socket.IO!');

  // Duplicate check with same clientMsgId
  const sendAckDup = await new Promise(resolve => {
    sockA.emit(
      'message:send',
      { room: roomSlug, body: 'Hello from Socket.IO!', clientMsgId },
      resolve
    );
  });
  assert.equal(sendAckDup.ok, true);
  assert.equal(sendAckDup.duplicate, true);
  assert.equal(sendAckDup.message.id, sendAck1.message.id);

  // Unread count for Bob before and after room:read
  const roomsB1 = await request(baseUrl, '/rooms', { jar: jarB });
  const r1 = roomsB1.json.find(r => r.slug === roomSlug);
  assert.equal(r1.unreadCount, 1);

  await new Promise(resolve => {
    sockB.emit('room:read', { room: roomSlug, messageId: sendAck1.message.id }, resolve);
  });
  const roomsB2 = await request(baseUrl, '/rooms', { jar: jarB });
  const r2 = roomsB2.json.find(r => r.slug === roomSlug);
  assert.equal(r2.unreadCount, 0);

  // 5. Image upload magic-byte validation & room-level authorization
  const badImageAck = await new Promise(resolve => {
    sockA.emit(
      'message:send',
      {
        room: roomSlug,
        body: '',
        image: 'data:image/png;base64,aGVsbG8gd29ybGQhMTIzNDU2',
        clientMsgId: crypto.randomUUID()
      },
      resolve
    );
  });
  assert.equal(badImageAck.ok, false);

  const imgAck = await new Promise(resolve => {
    sockA.emit(
      'message:send',
      {
        room: roomSlug,
        body: 'Notes diagram',
        image: VALID_PNG_DATA_URL,
        clientMsgId: crypto.randomUUID()
      },
      resolve
    );
  });
  assert.equal(imgAck.ok, true);
  const imageUrl = imgAck.message.image;
  assert.match(imageUrl, /^\/uploads\/[0-9a-f-]{36}\.png$/);

  const imgMemberRes = await request(baseUrl, imageUrl, { jar: jarB });
  assert.equal(imgMemberRes.status, 200);

  const imgOutsiderRes = await request(baseUrl, imageUrl, { jar: jarC });
  assert.equal(imgOutsiderRes.status, 403);

  // 6. Reconnection sync (Bob disconnects, Alice posts 2 messages, Bob reconnects & syncs afterId)
  sockB.disconnect();
  const afterIdBeforeDisconnect = imgAck.message.id;

  const ack3 = await new Promise(resolve => {
    sockA.emit(
      'message:send',
      { room: roomSlug, body: 'Missed message 1', clientMsgId: crypto.randomUUID() },
      resolve
    );
  });
  const ack4 = await new Promise(resolve => {
    sockA.emit(
      'message:send',
      { room: roomSlug, body: 'Missed message 2', clientMsgId: crypto.randomUUID() },
      resolve
    );
  });
  assert.equal(ack3.ok, true);
  assert.equal(ack4.ok, true);

  const sockB2 = await connectAuthedSocket(jarB);
  const syncMissed = await new Promise(resolve => {
    sockB2.emit('room:sync', { room: roomSlug, afterId: afterIdBeforeDisconnect }, resolve);
  });
  assert.equal(syncMissed.ok, true);
  assert.equal(syncMissed.messages.length, 2);
  assert.equal(syncMissed.messages[0].body, 'Missed message 1');
  assert.equal(syncMissed.messages[1].body, 'Missed message 2');

  // 7. Cursor pagination (4 total messages in room -> limit=2 + before)
  const page1 = await request(baseUrl, `/messages?room=${encodeURIComponent(roomSlug)}&limit=2`, {
    jar: jarA
  });
  assert.equal(page1.status, 200);
  assert.equal(page1.json.messages.length, 2);
  assert.equal(page1.json.hasMore, true);
  assert.equal(page1.json.messages[0].body, 'Missed message 1');

  const page2 = await request(
    baseUrl,
    `/messages?room=${encodeURIComponent(roomSlug)}&before=${page1.json.messages[0].id}&limit=2`,
    { jar: jarA }
  );
  assert.equal(page2.status, 200);
  assert.equal(page2.json.messages.length, 2);
  assert.equal(page2.json.hasMore, false);
  assert.equal(page2.json.messages[0].body, 'Hello from Socket.IO!');

  // 8. Room deletion & upload cleanup
  const deletedRoomEvent = new Promise(resolve => {
    sockB2.once('room:deleted', resolve);
  });
  const delRes = await request(baseUrl, `/rooms?room=${encodeURIComponent(roomSlug)}`, {
    method: 'DELETE',
    jar: jarA
  });
  assert.equal(delRes.status, 200);
  assert.equal(delRes.json.deleted, true);
  const deletedEvt = await deletedRoomEvent;
  assert.equal(deletedEvt.slug, roomSlug);

  const imgAfterDelete = await request(baseUrl, imageUrl, { jar: jarA });
  assert.equal(imgAfterDelete.status, 404);
});
