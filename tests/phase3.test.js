const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { io: ioClient } = require('socket.io-client');
const { createAppServer } = require('../index');
const { ensureDb, getPool, closePool } = require('../lib/db');
const { completeIfExpired } = require('../lib/pomodoro');

const VALID_PDF_DATA_URL = `data:application/pdf;base64,${Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n').toString('base64')}`;

function extractCookies(setCookieHeaders = []) {
  const jar = new Map();
  for (const header of setCookieHeaders) {
    const first = header.split(';')[0];
    const eq = first.indexOf('=');
    if (eq > 0) jar.set(first.slice(0, eq).trim(), first.slice(eq + 1).trim());
  }
  return jar;
}

function cookieString(jar) {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

function mergeCookies(jar, response) {
  const headers = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
  for (const [k, v] of extractCookies(headers)) {
    if (v === '') jar.delete(k);
    else jar.set(k, v);
  }
}

async function request(baseUrl, path, { method = 'GET', jar, body } = {}) {
  const headers = {};
  if (jar && jar.size) {
    headers.Cookie = cookieString(jar);
    if (method !== 'GET' && method !== 'HEAD') {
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

test('Phase 3: Shared Pomodoro, Doubt Resolution, and Resource Library', { timeout: 120_000 }, async t => {
  await ensureDb();
  const { server, realtime } = createAppServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const suffix = crypto.randomBytes(4).toString('hex');
  const createdUserEmails = [];
  const createdRoomSlugs = [];
  const sockets = [];

  t.after(async () => {
    for (const s of sockets) s.disconnect();
    const db = getPool();
    for (const slug of createdRoomSlugs) {
      await db.query('DELETE FROM study_sessions WHERE room_slug = $1', [slug]).catch(() => {});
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

  const setupUser = async (name, email) => {
    createdUserEmails.push(email);
    const jar = new Map();
    await request(baseUrl, '/auth/me', { jar });
    const res = await request(baseUrl, '/auth/signup', {
      method: 'POST',
      jar,
      body: { email, name, password: 'password123' }
    });
    assert.equal(res.status, 201);
    return { jar, user: res.json.user };
  };

  const alice = await setupUser(`Alice_${suffix}`, `p3-alice-${suffix}@test.edu`);
  const bob = await setupUser(`Bob_${suffix}`, `p3-bob-${suffix}@test.edu`);
  const outsider = await setupUser(`Outsider_${suffix}`, `p3-out-${suffix}@test.edu`);

  const rRes = await request(baseUrl, '/rooms', {
    method: 'POST',
    jar: alice.jar,
    body: { name: `Focus Lab ${suffix}` }
  });
  assert.equal(rRes.status, 201);
  const room = rRes.json.slug;
  createdRoomSlugs.push(room);

  const joinRes = await request(baseUrl, '/rooms/join', {
    method: 'POST',
    jar: bob.jar,
    body: { inviteCode: rRes.json.inviteCode }
  });
  assert.equal(joinRes.status, 200);

  const connectSock = jar =>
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

  const sockA = await connectSock(alice.jar);
  const sockB = await connectSock(bob.jar);

  // 1. Shared Pomodoro Timer
  const badCustom = await request(baseUrl, `/pomodoro?room=${encodeURIComponent(room)}`, {
    method: 'POST',
    jar: alice.jar,
    body: { action: 'set_mode', mode: 'custom', customMinutes: 999 }
  });
  assert.equal(badCustom.status, 400);

  const pomoBroadcast = new Promise(resolve => {
    sockB.once('pomodoro:state', resolve);
  });
  const startAck = await new Promise(resolve => {
    sockA.emit('pomodoro:action', { room, action: 'start' }, resolve);
  });
  assert.equal(startAck.ok, true);
  assert.equal(startAck.state.status, 'running');
  assert.equal(startAck.state.durationSec, 1500);
  const bState = await pomoBroadcast;
  assert.equal(bState.status, 'running');

  await new Promise(r => setTimeout(r, 1150));
  const bobPomoGet = await request(baseUrl, `/pomodoro?room=${encodeURIComponent(room)}`, {
    jar: bob.jar
  });
  assert.equal(bobPomoGet.status, 200);
  assert.ok(bobPomoGet.json.state.remainingSec < 1500, 'Server-authoritative countdown should advance');

  const pauseAck = await new Promise(resolve => {
    sockB.emit('pomodoro:action', { room, action: 'pause' }, resolve);
  });
  assert.equal(pauseAck.ok, true);
  assert.equal(pauseAck.state.status, 'paused');

  // Verify idempotent completion logging when timer expires
  await getPool().query(
    `UPDATE pomodoro_rooms SET status = 'running', paused_remaining_sec = 60, duration_sec = 60, started_at = $2 WHERE room_slug = $1`,
    [room, Date.now() - 120_000]
  );
  const comp1 = await completeIfExpired(room, [alice.user.id, bob.user.id]);
  const comp2 = await completeIfExpired(room, [alice.user.id, bob.user.id]);
  assert.equal(comp1.completed, true);
  assert.equal(comp2.completed, false, 'Must not double-log completed Pomodoro session');

  const postCompStats = await request(baseUrl, `/pomodoro?room=${encodeURIComponent(room)}`, {
    jar: alice.jar
  });
  assert.equal(postCompStats.json.todayStats.sessionsCount, 1);
  assert.equal(postCompStats.json.state.completedCycles, 1);

  // 2. Doubt Resolution System
  const doubtEvt = new Promise(resolve => sockB.once('doubt:new', resolve));
  const askRes = await request(baseUrl, `/doubts?room=${encodeURIComponent(room)}`, {
    method: 'POST',
    jar: alice.jar,
    body: { body: 'Why does Dijkstra fail with negative edge weights?' }
  });
  assert.equal(askRes.status, 201);
  assert.equal(askRes.json.doubtStatus, 'unanswered');
  const doubtId = askRes.json.id;
  await doubtEvt;

  // Bob posts an answer -> transitions status to 'discussing'
  const ansRes = await request(
    baseUrl,
    `/doubts/answer?room=${encodeURIComponent(room)}&id=${doubtId}`,
    {
      method: 'POST',
      jar: bob.jar,
      body: { body: 'Because greedy vertex relaxation assumes distances only grow monotonically.' }
    }
  );
  assert.equal(ansRes.status, 201);
  assert.equal(ansRes.json.doubtStatus, 'discussing');
  const answerId = ansRes.json.answer.id;

  // Alice upvotes Bob's answer
  const upvoteRes = await request(
    baseUrl,
    `/doubts/upvote?room=${encodeURIComponent(room)}&answerId=${answerId}`,
    { method: 'POST', jar: alice.jar, body: {} }
  );
  assert.equal(upvoteRes.status, 200);
  assert.equal(upvoteRes.json.upvotesCount, 1);

  // Bob (not author or moderator) cannot accept answer (403)
  const bobAcceptForbidden = await request(
    baseUrl,
    `/doubts/accept?room=${encodeURIComponent(room)}&id=${doubtId}`,
    { method: 'POST', jar: bob.jar, body: { answerId } }
  );
  assert.equal(bobAcceptForbidden.status, 403);

  // Question author Alice accepts Bob's answer -> 'solved'
  const aliceAccept = await request(
    baseUrl,
    `/doubts/accept?room=${encodeURIComponent(room)}&id=${doubtId}`,
    { method: 'POST', jar: alice.jar, body: { answerId } }
  );
  assert.equal(aliceAccept.status, 200);
  assert.equal(aliceAccept.json.doubtStatus, 'solved');
  assert.equal(aliceAccept.json.acceptedAnswerId, answerId);

  const solvedSearch = await request(
    baseUrl,
    `/doubts?room=${encodeURIComponent(room)}&status=solved&q=monotonic`,
    { jar: bob.jar }
  );
  assert.equal(solvedSearch.status, 200);
  assert.equal(solvedSearch.json.doubts.length, 1);

  // 3. Study Resource Library
  const xssUrl = await request(baseUrl, `/resources?room=${encodeURIComponent(room)}`, {
    method: 'POST',
    jar: alice.jar,
    body: { title: 'Bad link', kind: 'link', category: 'link', url: 'javascript:alert(1)' }
  });
  assert.equal(xssUrl.status, 400);

  const badYt = await request(baseUrl, `/resources?room=${encodeURIComponent(room)}`, {
    method: 'POST',
    jar: alice.jar,
    body: { title: 'Not YT', kind: 'youtube', category: 'video', url: 'https://example.com/v' }
  });
  assert.equal(badYt.status, 400);

  const ytRes = await request(baseUrl, `/resources?room=${encodeURIComponent(room)}`, {
    method: 'POST',
    jar: bob.jar,
    body: {
      title: 'Bellman-Ford Lecture',
      kind: 'youtube',
      category: 'video',
      url: 'https://www.youtube.com/watch?v=obWXjtg0L64'
    }
  });
  assert.equal(ytRes.status, 201);
  assert.equal(ytRes.json.youtubeId, 'obWXjtg0L64');

  const pdfRes = await request(baseUrl, `/resources?room=${encodeURIComponent(room)}`, {
    method: 'POST',
    jar: alice.jar,
    body: {
      title: 'Algo PYQ 2025',
      kind: 'file',
      category: 'pyq',
      fileDataUrl: VALID_PDF_DATA_URL,
      fileName: 'algo-pyq-2025.pdf'
    }
  });
  assert.equal(pdfRes.status, 201);
  const pdfResourceId = pdfRes.json.id;
  const pdfUrl = pdfRes.json.url;

  // Outsider cannot download resource file
  const outsiderFile = await request(baseUrl, pdfUrl, { jar: outsider.jar });
  assert.equal(outsiderFile.status, 403);

  // Bookmark & filter
  const bmRes = await request(
    baseUrl,
    `/resources/bookmark?room=${encodeURIComponent(room)}&id=${pdfResourceId}`,
    { method: 'POST', jar: bob.jar, body: {} }
  );
  assert.equal(bmRes.status, 200);
  assert.equal(bmRes.json.bookmarked, true);

  const filtered = await request(
    baseUrl,
    `/resources?room=${encodeURIComponent(room)}&category=pyq&bookmarked=1`,
    { jar: bob.jar }
  );
  assert.equal(filtered.status, 200);
  assert.equal(filtered.json.resources.length, 1);

  // Bob cannot delete Alice's resource (403); Alice can and upload blob is cleaned up
  const bobDelForbidden = await request(
    baseUrl,
    `/resources?room=${encodeURIComponent(room)}&id=${pdfResourceId}`,
    { method: 'DELETE', jar: bob.jar }
  );
  assert.equal(bobDelForbidden.status, 403);

  const aliceDel = await request(
    baseUrl,
    `/resources?room=${encodeURIComponent(room)}&id=${pdfResourceId}`,
    { method: 'DELETE', jar: alice.jar }
  );
  assert.equal(aliceDel.status, 200);

  const afterDelFile = await request(baseUrl, pdfUrl, { jar: alice.jar });
  assert.equal(afterDelFile.status, 404);
});
