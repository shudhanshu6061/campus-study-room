const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createAppServer } = require('../index');
const { ensureDb, getPool, closePool } = require('../lib/db');

const VALID_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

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

test('Phase 5: Personal Dashboard, Profile, Notifications & Room RBAC', { timeout: 120_000 }, async t => {
  await ensureDb();
  const { server, realtime } = createAppServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const suffix = crypto.randomBytes(4).toString('hex');
  const createdUserEmails = [];
  const createdRoomSlugs = [];

  t.after(async () => {
    const db = getPool();
    for (const slug of createdRoomSlugs) {
      await db.query('DELETE FROM study_sessions WHERE room_slug = $1', [slug]).catch(() => {});
      await db.query('DELETE FROM uploads WHERE room_slug = $1', [slug]).catch(() => {});
      await db.query('DELETE FROM messages WHERE room = $1', [slug]).catch(() => {});
      await db.query('DELETE FROM rooms WHERE slug = $1', [slug]).catch(() => {});
    }
    if (createdUserEmails.length) {
      await db.query(
        `DELETE FROM uploads WHERE room_slug = '__avatar__' AND uploader_id IN (SELECT id FROM users WHERE email = ANY($1))`,
        [createdUserEmails]
      ).catch(() => {});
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
    return { jar, user: res.json.user, email };
  };

  const alice = await setupUser(`Alice_${suffix}`, `p5-alice-${suffix}@test.edu`);
  const bob = await setupUser(`Bob_${suffix}`, `p5-bob-${suffix}@test.edu`);
  const charlie = await setupUser(`Charlie_${suffix}`, `p5-charlie-${suffix}@test.edu`);

  // 1. Profile & Password Updates
  const profRes = await request(baseUrl, '/profile', {
    method: 'PATCH',
    jar: alice.jar,
    body: {
      name: `AliceUpdated_${suffix}`,
      bio: 'Final-year CSE student',
      college: 'IIT Demo',
      branch: 'CSE',
      semester: '7th',
      dailyGoalMinutes: 180
    }
  });
  assert.equal(profRes.status, 200);
  assert.equal(profRes.json.user.college, 'IIT Demo');
  assert.equal(profRes.json.user.dailyGoalMinutes, 180);

  const avRes = await request(baseUrl, '/profile/avatar', {
    method: 'POST',
    jar: alice.jar,
    body: { image: VALID_PNG_DATA_URL }
  });
  assert.equal(avRes.status, 200);
  const avatarUrl = avRes.json.user.avatarUrl;
  assert.match(avatarUrl, /^\/uploads\/[0-9a-f-]{36}\.png$/);

  const avFetch = await request(baseUrl, avatarUrl, { jar: bob.jar });
  assert.equal(avFetch.status, 200);

  const badPwd = await request(baseUrl, '/profile/password', {
    method: 'POST',
    jar: alice.jar,
    body: { currentPassword: 'wrongpassword', newPassword: 'newpassword123' }
  });
  assert.equal(badPwd.status, 401);

  const okPwd = await request(baseUrl, '/profile/password', {
    method: 'POST',
    jar: alice.jar,
    body: { currentPassword: 'password123', newPassword: 'newpassword123' }
  });
  assert.equal(okPwd.status, 200);

  // Verify login with new password works
  const loginCheckJar = new Map();
  await request(baseUrl, '/auth/me', { jar: loginCheckJar });
  const loginCheck = await request(baseUrl, '/auth/login', {
    method: 'POST',
    jar: loginCheckJar,
    body: { email: alice.email, password: 'newpassword123' }
  });
  assert.equal(loginCheck.status, 200);

  // 2. Room Admin, Roles, Invite Regeneration & Removal
  const rRes = await request(baseUrl, '/rooms', {
    method: 'POST',
    jar: alice.jar,
    body: { name: `Admin Lab ${suffix}`, description: 'Initial desc', icon: 'cpu' }
  });
  assert.equal(rRes.status, 201);
  const room = rRes.json.slug;
  const oldInvite = rRes.json.inviteCode;
  createdRoomSlugs.push(room);

  await request(baseUrl, '/rooms/join', {
    method: 'POST',
    jar: bob.jar,
    body: { inviteCode: oldInvite }
  });

  // Member Bob cannot edit room settings (403)
  const bobEditRoom = await request(baseUrl, `/rooms/settings?room=${encodeURIComponent(room)}`, {
    method: 'PATCH',
    jar: bob.jar,
    body: { description: 'Unauthorized edit' }
  });
  assert.equal(bobEditRoom.status, 403);

  // Owner promotes Bob to moderator
  const promoteRes = await request(baseUrl, `/rooms/members/role?room=${encodeURIComponent(room)}`, {
    method: 'PATCH',
    jar: alice.jar,
    body: { userId: bob.user.id, role: 'moderator' }
  });
  assert.equal(promoteRes.status, 200);
  assert.equal(promoteRes.json.role, 'moderator');

  // Moderator Bob can now update room settings & regenerate invite link
  const modEditRoom = await request(baseUrl, `/rooms/settings?room=${encodeURIComponent(room)}`, {
    method: 'PATCH',
    jar: bob.jar,
    body: { description: 'Updated by moderator', icon: 'code' }
  });
  assert.equal(modEditRoom.status, 200);
  assert.equal(modEditRoom.json.room.icon, 'code');

  const regenRes = await request(baseUrl, `/rooms/invite/regenerate?room=${encodeURIComponent(room)}`, {
    method: 'POST',
    jar: bob.jar,
    body: {}
  });
  assert.equal(regenRes.status, 200);
  const newInvite = regenRes.json.inviteCode;
  assert.notEqual(newInvite, oldInvite);

  // Old invite fails (404); new invite works (200)
  const oldJoin = await request(baseUrl, '/rooms/join', {
    method: 'POST',
    jar: charlie.jar,
    body: { inviteCode: oldInvite }
  });
  assert.equal(oldJoin.status, 404);

  const newJoin = await request(baseUrl, '/rooms/join', {
    method: 'POST',
    jar: charlie.jar,
    body: { inviteCode: newInvite }
  });
  assert.equal(newJoin.status, 200);

  // Moderator Bob cannot remove Owner Alice (403), but CAN remove Member Charlie (200)
  const modRemoveOwner = await request(baseUrl, `/rooms/members/remove?room=${encodeURIComponent(room)}`, {
    method: 'POST',
    jar: bob.jar,
    body: { userId: alice.user.id }
  });
  assert.equal(modRemoveOwner.status, 403);

  const modRemoveCharlie = await request(baseUrl, `/rooms/members/remove?room=${encodeURIComponent(room)}`, {
    method: 'POST',
    jar: bob.jar,
    body: { userId: charlie.user.id }
  });
  assert.equal(modRemoveCharlie.status, 200);

  const charlieMsgs = await request(baseUrl, `/messages?room=${encodeURIComponent(room)}`, {
    jar: charlie.jar
  });
  assert.equal(charlieMsgs.status, 403);

  // Room notification preferences
  const prefRes = await request(baseUrl, `/rooms/preferences?room=${encodeURIComponent(room)}`, {
    method: 'PATCH',
    jar: bob.jar,
    body: { notifyPref: 'mentions' }
  });
  assert.equal(prefRes.status, 200);
  assert.equal(prefRes.json.notifyPref, 'mentions');

  // 3. Notifications
  await request(baseUrl, `/messages?room=${encodeURIComponent(room)}`, {
    method: 'POST',
    jar: alice.jar,
    body: { body: `Hey @${bob.user.name} check the dashboard!` }
  });
  const notifGet = await request(baseUrl, '/notifications', { jar: bob.jar });
  assert.equal(notifGet.status, 200);
  assert.ok(notifGet.json.unreadCount >= 1);

  await request(baseUrl, '/notifications/read', { method: 'POST', jar: bob.jar, body: {} });
  const notifAfter = await request(baseUrl, '/notifications', { jar: bob.jar });
  assert.equal(notifAfter.json.unreadCount, 0);

  // Muting room suppresses subsequent mention notifications for Bob
  const muteRes = await request(baseUrl, `/rooms/preferences?room=${encodeURIComponent(room)}`, {
    method: 'PATCH',
    jar: bob.jar,
    body: { notifyPref: 'mute' }
  });
  assert.equal(muteRes.status, 200);
  await request(baseUrl, `/messages?room=${encodeURIComponent(room)}`, {
    method: 'POST',
    jar: alice.jar,
    body: { body: `Muted ping @${bob.user.name}` }
  });
  const notifMuted = await request(baseUrl, '/notifications', { jar: bob.jar });
  assert.equal(notifMuted.json.unreadCount, 0);

  // 4. Personal Dashboard real DB stats
  await getPool().query(
    `INSERT INTO study_sessions(user_id, room_slug, mode, duration_sec, completed_at) VALUES($1, $2, 'focus', 1500, $3)`,
    [alice.user.id, room, Date.now()]
  );
  await request(baseUrl, `/resources?room=${encodeURIComponent(room)}`, {
    method: 'POST',
    jar: alice.jar,
    body: { title: 'Notes Link', kind: 'link', category: 'notes', url: 'https://example.com' }
  });
  await request(baseUrl, `/tasks?room=${encodeURIComponent(room)}`, {
    method: 'POST',
    jar: alice.jar,
    body: {
      title: 'Review Algorithms',
      assigneeId: alice.user.id,
      dueAt: Date.now() + 3600_000
    }
  });

  const dashRes = await request(baseUrl, '/dashboard', { jar: alice.jar });
  assert.equal(dashRes.status, 200);
  assert.equal(dashRes.json.stats.todayMinutes, 25);
  assert.equal(dashRes.json.stats.studyStreakDays, 1);
  assert.equal(dashRes.json.stats.totalRoomsJoined, 1);
  assert.equal(dashRes.json.stats.completedPomodoros, 1);
  assert.equal(dashRes.json.stats.resourcesShared, 1);
  assert.equal(dashRes.json.stats.pendingTasks, 1);
  assert.equal(dashRes.json.weeklyChart.length, 7);
  assert.ok(dashRes.json.upcomingDeadlines.length >= 1);
  assert.ok(dashRes.json.recentActivity.length >= 2);
});
