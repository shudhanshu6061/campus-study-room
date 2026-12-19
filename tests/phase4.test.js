const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { io: ioClient } = require('socket.io-client');
const { createAppServer } = require('../index');
const { ensureDb, getPool, closePool } = require('../lib/db');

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

test('Phase 4: Server-Scored Live Quizzes and Collaborative Tasks', { timeout: 120_000 }, async t => {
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

  const alice = await setupUser(`Alice_${suffix}`, `p4-alice-${suffix}@test.edu`);
  const bob = await setupUser(`Bob_${suffix}`, `p4-bob-${suffix}@test.edu`);
  const outsider = await setupUser(`Outsider_${suffix}`, `p4-out-${suffix}@test.edu`);

  const rRes = await request(baseUrl, '/rooms', {
    method: 'POST',
    jar: alice.jar,
    body: { name: `Quiz Lab ${suffix}` }
  });
  assert.equal(rRes.status, 201);
  const room = rRes.json.slug;
  createdRoomSlugs.push(room);

  await request(baseUrl, '/rooms/join', {
    method: 'POST',
    jar: bob.jar,
    body: { inviteCode: rRes.json.inviteCode }
  });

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

  // 1. Live Quizzes
  const quizBroadcast = new Promise(resolve => sockB.once('quiz:new', resolve));
  const createQuizRes = await request(baseUrl, `/quizzes?room=${encodeURIComponent(room)}`, {
    method: 'POST',
    jar: alice.jar,
    body: {
      title: 'OS Midsem Prep',
      description: 'Processes and memory',
      timeLimitSec: 180,
      questions: [
        {
          prompt: 'Which scheduling algorithm can cause starvation?',
          options: ['Round Robin', 'Priority Scheduling', 'FCFS'],
          correctIndex: 1,
          explanation: 'Low-priority processes can starve without aging.'
        },
        {
          prompt: 'What is thrashing?',
          options: ['Excessive paging activity', 'CPU overheating', 'Deadlock recovery'],
          correctIndex: 0,
          explanation: 'Working set exceeds physical frames.'
        }
      ]
    }
  });
  assert.equal(createQuizRes.status, 201);
  const quizId = createQuizRes.json.id;
  await quizBroadcast;

  // Bob opens quiz to play -> MUST NOT expose correctIndex or explanation!
  const playRes = await request(
    baseUrl,
    `/quizzes/play?room=${encodeURIComponent(room)}&id=${quizId}&start=1`,
    { jar: bob.jar }
  );
  assert.equal(playRes.status, 200);
  assert.equal(playRes.json.questions.length, 2);
  for (const q of playRes.json.questions) {
    assert.equal(q.correctIndex, undefined, 'Must NEVER expose correctIndex before submission');
    assert.equal(q.explanation, undefined, 'Must NEVER expose explanation before submission');
  }

  // Bob checks results before submitting -> reviewQuestions must be null
  const preResults = await request(
    baseUrl,
    `/quizzes/results?room=${encodeURIComponent(room)}&id=${quizId}`,
    { jar: bob.jar }
  );
  assert.equal(preResults.status, 200);
  assert.equal(preResults.json.reviewQuestions, null);

  // Bob submits 1 correct, 1 wrong -> server calculates 1/2
  const q1Id = playRes.json.questions[0].id;
  const q2Id = playRes.json.questions[1].id;
  const lbPromise = new Promise(resolve => sockA.once('quiz:leaderboard', resolve));
  const submitBob = await request(
    baseUrl,
    `/quizzes/submit?room=${encodeURIComponent(room)}&id=${quizId}`,
    {
      method: 'POST',
      jar: bob.jar,
      body: { answers: { [q1Id]: 1, [q2Id]: 2 } }
    }
  );
  assert.equal(submitBob.status, 200);
  assert.equal(submitBob.json.attempt.score, 1);
  assert.equal(submitBob.json.attempt.total, 2);
  assert.equal(submitBob.json.breakdown[0].isCorrect, true);
  assert.equal(submitBob.json.breakdown[1].isCorrect, false);
  assert.ok(submitBob.json.breakdown[1].explanation.includes('Working set'));
  await lbPromise;

  // Alice submits 2/2 -> ranks #1 on leaderboard
  await request(
    baseUrl,
    `/quizzes/play?room=${encodeURIComponent(room)}&id=${quizId}&start=1`,
    { jar: alice.jar }
  );
  const submitAlice = await request(
    baseUrl,
    `/quizzes/submit?room=${encodeURIComponent(room)}&id=${quizId}`,
    {
      method: 'POST',
      jar: alice.jar,
      body: { answers: { [q1Id]: 1, [q2Id]: 0 } }
    }
  );
  assert.equal(submitAlice.status, 200);
  assert.equal(submitAlice.json.attempt.score, 2);
  assert.equal(submitAlice.json.leaderboard[0].userId, alice.user.id);
  assert.equal(submitAlice.json.leaderboard[1].userId, bob.user.id);

  // Bob cannot close or delete Alice's quiz (403)
  const bobClose = await request(
    baseUrl,
    `/quizzes/status?room=${encodeURIComponent(room)}&id=${quizId}`,
    { method: 'PATCH', jar: bob.jar, body: { status: 'closed' } }
  );
  assert.equal(bobClose.status, 403);

  const bobDelQuiz = await request(
    baseUrl,
    `/quizzes?room=${encodeURIComponent(room)}&id=${quizId}`,
    { method: 'DELETE', jar: bob.jar }
  );
  assert.equal(bobDelQuiz.status, 403);

  // Alice closes quiz -> further submission rejected (400)
  const aliceClose = await request(
    baseUrl,
    `/quizzes/status?room=${encodeURIComponent(room)}&id=${quizId}`,
    { method: 'PATCH', jar: alice.jar, body: { status: 'closed' } }
  );
  assert.equal(aliceClose.status, 200);

  const closedSubmit = await request(
    baseUrl,
    `/quizzes/submit?room=${encodeURIComponent(room)}&id=${quizId}`,
    { method: 'POST', jar: bob.jar, body: { answers: { [q1Id]: 1, [q2Id]: 0 } } }
  );
  assert.equal(closedSubmit.status, 400);

  // 2. Collaborative Task Management
  const badAssignee = await request(baseUrl, `/tasks?room=${encodeURIComponent(room)}`, {
    method: 'POST',
    jar: alice.jar,
    body: { title: 'Assign outsider', assigneeId: outsider.user.id }
  });
  assert.equal(badAssignee.status, 400);

  const taskEvt = new Promise(resolve => sockB.once('task:new', resolve));
  const dueInTwoHours = Date.now() + 2 * 60 * 60 * 1000;
  const createTaskRes = await request(baseUrl, `/tasks?room=${encodeURIComponent(room)}`, {
    method: 'POST',
    jar: alice.jar,
    body: {
      title: 'Solve OS Sheet 4',
      description: 'Focus on Banker algorithm',
      assigneeId: bob.user.id,
      priority: 'high',
      dueAt: dueInTwoHours
    }
  });
  assert.equal(createTaskRes.status, 201);
  const taskId = createTaskRes.json.id;
  await taskEvt;

  // Bob sees dueSoon reminder count === 1
  const bobTasks = await request(baseUrl, `/tasks?room=${encodeURIComponent(room)}&mine=1`, {
    jar: bob.jar
  });
  assert.equal(bobTasks.status, 200);
  assert.equal(bobTasks.json.tasks.length, 1);
  assert.equal(bobTasks.json.summary.myDueSoon, 1);

  // Outsider blocked (403)
  const outTasks = await request(baseUrl, `/tasks?room=${encodeURIComponent(room)}`, {
    jar: outsider.jar
  });
  assert.equal(outTasks.status, 403);

  // Bob updates assigned task to completed
  const updEvt = new Promise(resolve => sockA.once('task:updated', resolve));
  const updTask = await request(
    baseUrl,
    `/tasks?room=${encodeURIComponent(room)}&id=${taskId}`,
    {
      method: 'PATCH',
      jar: bob.jar,
      body: { status: 'completed' }
    }
  );
  assert.equal(updTask.status, 200);
  assert.equal(updTask.json.status, 'completed');
  assert.ok(updTask.json.completedAt);
  await updEvt;

  // Bob (assignee, not creator/mod) cannot delete Alice's task (403); Alice can
  const bobDelTask = await request(
    baseUrl,
    `/tasks?room=${encodeURIComponent(room)}&id=${taskId}`,
    { method: 'DELETE', jar: bob.jar }
  );
  assert.equal(bobDelTask.status, 403);

  const aliceDelTask = await request(
    baseUrl,
    `/tasks?room=${encodeURIComponent(room)}&id=${taskId}`,
    { method: 'DELETE', jar: alice.jar }
  );
  assert.equal(aliceDelTask.status, 200);
});
