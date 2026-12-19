const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { io: ioClient } = require('socket.io-client');
const { createAppServer } = require('../index');
const { ensureDb, getPool, closePool } = require('../lib/db');

const VALID_PDF_BASE64 = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n').toString('base64');
const VALID_PDF_DATA_URL = `data:application/pdf;base64,${VALID_PDF_BASE64}`;
const SPOOFED_PDF_DATA_URL = `data:application/pdf;base64,${Buffer.from('not-a-real-pdf').toString('base64')}`;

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

test('Phase 2: Replies, Edit/Delete, Reactions, Pins, Bookmarks, Search, Mentions & PDFs', { timeout: 120_000 }, async t => {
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

  const alice = await setupUser(`Alice_${suffix}`, `p2-alice-${suffix}@test.edu`);
  const bob = await setupUser(`Bob_${suffix}`, `p2-bob-${suffix}@test.edu`);
  const outsider = await setupUser(`Outsider_${suffix}`, `p2-out-${suffix}@test.edu`);

  // Alice creates Room 1; Outsider creates Room 2
  const r1Res = await request(baseUrl, '/rooms', {
    method: 'POST',
    jar: alice.jar,
    body: { name: `Systems ${suffix}` }
  });
  assert.equal(r1Res.status, 201);
  const room1 = r1Res.json.slug;
  createdRoomSlugs.push(room1);

  const r2Res = await request(baseUrl, '/rooms', {
    method: 'POST',
    jar: outsider.jar,
    body: { name: `Private ${suffix}` }
  });
  assert.equal(r2Res.status, 201);
  const room2 = r2Res.json.slug;
  createdRoomSlugs.push(room2);

  // Outsider posts message in room2
  const outsiderMsgRes = await request(baseUrl, `/messages?room=${encodeURIComponent(room2)}`, {
    method: 'POST',
    jar: outsider.jar,
    body: { body: 'Secret in room2' }
  });
  assert.equal(outsiderMsgRes.status, 201);
  const room2MsgId = outsiderMsgRes.json.id;

  // Bob joins room1
  const joinRes = await request(baseUrl, '/rooms/join', {
    method: 'POST',
    jar: bob.jar,
    body: { inviteCode: r1Res.json.inviteCode }
  });
  assert.equal(joinRes.status, 200);

  // Connect sockets for Alice & Bob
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

  // 1. Alice posts initial message with @Bob mention + code block
  const mentionPromise = new Promise(resolve => {
    sockB.once('notification:mention', resolve);
  });
  const msg1Ack = await new Promise(resolve => {
    sockA.emit(
      'message:send',
      {
        room: room1,
        body: `Hey @${bob.user.name} check \`\`\`js\nconst x = 42;\n\`\`\``,
        clientMsgId: crypto.randomUUID()
      },
      resolve
    );
  });
  assert.equal(msg1Ack.ok, true);
  const msg1Id = msg1Ack.message.id;
  const mentionEvt = await mentionPromise;
  assert.equal(mentionEvt.room, room1);
  assert.equal(mentionEvt.messageId, msg1Id);

  // 2. Cross-room reply must fail; same-room reply must succeed and hydrate replyTo
  const badReply = await new Promise(resolve => {
    sockB.emit(
      'message:send',
      {
        room: room1,
        body: 'Trying cross-room reply',
        replyToId: room2MsgId,
        clientMsgId: crypto.randomUUID()
      },
      resolve
    );
  });
  assert.equal(badReply.ok, false);

  const replyAck = await new Promise(resolve => {
    sockB.emit(
      'message:send',
      {
        room: room1,
        body: 'Got it, reviewing the code block!',
        replyToId: msg1Id,
        clientMsgId: crypto.randomUUID()
      },
      resolve
    );
  });
  assert.equal(replyAck.ok, true);
  assert.equal(replyAck.message.replyToId, msg1Id);
  assert.equal(replyAck.message.replyTo.author, alice.user.name);

  // 3. Edit permissions: Alice cannot edit Bob's message (403); Bob can edit his own
  const forbiddenEdit = await request(
    baseUrl,
    `/messages?room=${encodeURIComponent(room1)}&id=${replyAck.message.id}`,
    {
      method: 'PATCH',
      jar: alice.jar,
      body: { body: 'Hijacked edit' }
    }
  );
  assert.equal(forbiddenEdit.status, 403);

  const updatedEvtPromise = new Promise(resolve => {
    sockA.once('message:updated', resolve);
  });
  const okEdit = await request(
    baseUrl,
    `/messages?room=${encodeURIComponent(room1)}&id=${replyAck.message.id}`,
    {
      method: 'PATCH',
      jar: bob.jar,
      body: { body: 'Reviewed and confirmed!' }
    }
  );
  assert.equal(okEdit.status, 200);
  assert.ok(okEdit.json.editedAt);
  const updatedEvt = await updatedEvtPromise;
  assert.equal(updatedEvt.body, 'Reviewed and confirmed!');

  // 4. Reactions toggle
  const react1 = await new Promise(resolve => {
    sockB.emit('message:react', { room: room1, messageId: msg1Id, emoji: '👍' }, resolve);
  });
  assert.equal(react1.ok, true);
  assert.equal(react1.reactions[0].count, 1);

  const react2 = await new Promise(resolve => {
    sockA.emit('message:react', { room: room1, messageId: msg1Id, emoji: '👍' }, resolve);
  });
  assert.equal(react2.ok, true);
  assert.equal(react2.reactions[0].count, 2);

  const reactToggleOff = await new Promise(resolve => {
    sockB.emit('message:react', { room: room1, messageId: msg1Id, emoji: '👍' }, resolve);
  });
  assert.equal(reactToggleOff.reactions[0].count, 1);

  // 5. Pin / unpin permissions: Bob (member) gets 403; Alice (owner) succeeds
  const bobPin = await request(
    baseUrl,
    `/messages/pin?room=${encodeURIComponent(room1)}&id=${msg1Id}`,
    { method: 'POST', jar: bob.jar, body: {} }
  );
  assert.equal(bobPin.status, 403);

  const alicePin = await request(
    baseUrl,
    `/messages/pin?room=${encodeURIComponent(room1)}&id=${msg1Id}`,
    { method: 'POST', jar: alice.jar, body: {} }
  );
  assert.equal(alicePin.status, 200);
  assert.ok(alicePin.json.pinnedAt);

  const pinnedList = await request(baseUrl, `/messages/pinned?room=${encodeURIComponent(room1)}`, {
    jar: bob.jar
  });
  assert.equal(pinnedList.status, 200);
  assert.equal(pinnedList.json.pinned.length, 1);
  assert.equal(pinnedList.json.pinned[0].id, msg1Id);

  // 6. Bookmarks
  const bmOn = await request(
    baseUrl,
    `/messages/bookmark?room=${encodeURIComponent(room1)}&id=${msg1Id}`,
    { method: 'POST', jar: bob.jar, body: {} }
  );
  assert.equal(bmOn.status, 200);
  assert.equal(bmOn.json.bookmarked, true);

  const bmList = await request(baseUrl, '/bookmarks', { jar: bob.jar });
  assert.equal(bmList.status, 200);
  assert.equal(bmList.json.bookmarks.length, 1);
  assert.equal(bmList.json.bookmarks[0].id, msg1Id);

  // 7. PDF upload validation & room isolation
  const spoofPdfRes = await request(baseUrl, `/messages?room=${encodeURIComponent(room1)}`, {
    method: 'POST',
    jar: alice.jar,
    body: { body: 'Bad file', attachment: SPOOFED_PDF_DATA_URL, attachmentName: 'fake.pdf' }
  });
  assert.equal(spoofPdfRes.status, 400);

  const pdfRes = await request(baseUrl, `/messages?room=${encodeURIComponent(room1)}`, {
    method: 'POST',
    jar: alice.jar,
    body: {
      body: 'Lecture 5 syllabus',
      attachment: VALID_PDF_DATA_URL,
      attachmentName: 'os-lecture-5.pdf'
    }
  });
  assert.equal(pdfRes.status, 201);
  const pdfMsg = pdfRes.json;
  assert.match(pdfMsg.attachment.url, /^\/uploads\/[0-9a-f-]{36}\.pdf$/);
  assert.equal(pdfMsg.attachment.name, 'os-lecture-5.pdf');

  // Bob can download PDF; Outsider gets 403
  const pdfMemberGet = await request(baseUrl, pdfMsg.attachment.url, { jar: bob.jar });
  assert.equal(pdfMemberGet.status, 200);
  assert.equal(pdfMemberGet.headers.get('content-type'), 'application/pdf');

  const pdfOutsiderGet = await request(baseUrl, pdfMsg.attachment.url, { jar: outsider.jar });
  assert.equal(pdfOutsiderGet.status, 403);

  // 8. In-room search (matches text & attachment filename)
  const searchCode = await request(
    baseUrl,
    `/messages/search?room=${encodeURIComponent(room1)}&q=confirmed`,
    { jar: alice.jar }
  );
  assert.equal(searchCode.status, 200);
  assert.equal(searchCode.json.results.length, 1);
  assert.equal(searchCode.json.results[0].id, replyAck.message.id);

  const searchPdf = await request(
    baseUrl,
    `/messages/search?room=${encodeURIComponent(room1)}&q=os-lecture-5`,
    { jar: bob.jar }
  );
  assert.equal(searchPdf.status, 200);
  assert.equal(searchPdf.json.results.length, 1);
  assert.equal(searchPdf.json.results[0].id, pdfMsg.id);

  // 9. Delete permissions & upload cleanup: Bob (member) cannot delete Alice's PDF message (403); Alice can
  const bobDeleteAlice = await request(
    baseUrl,
    `/messages?room=${encodeURIComponent(room1)}&id=${pdfMsg.id}`,
    { method: 'DELETE', jar: bob.jar }
  );
  assert.equal(bobDeleteAlice.status, 403);

  const deletedEvtPromise = new Promise(resolve => {
    sockB.once('message:deleted', resolve);
  });
  const aliceDeletePdf = await request(
    baseUrl,
    `/messages?room=${encodeURIComponent(room1)}&id=${pdfMsg.id}`,
    { method: 'DELETE', jar: alice.jar }
  );
  assert.equal(aliceDeletePdf.status, 200);
  const deletedEvt = await deletedEvtPromise;
  assert.equal(deletedEvt.id, pdfMsg.id);

  const pdfAfterDelete = await request(baseUrl, pdfMsg.attachment.url, { jar: alice.jar });
  assert.equal(pdfAfterDelete.status, 404);
});
