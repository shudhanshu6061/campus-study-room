const { Pool } = require('pg');
require('./config');

let pool;
let dbReady;
let cleanupTimer;

function getPool() {
  if (!process.env.DATABASE_URL) {
    throw new Error('Missing DATABASE_URL environment variable.');
  }
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 10,
      idleTimeoutMillis: 5_000,
      connectionTimeoutMillis: 25_000,
      keepAlive: true,
      allowExitOnIdle: true
    });
    pool.on('error', err => {
      console.error('Postgres idle pool client error:', err?.message || err);
    });
    const origQuery = pool.query.bind(pool);
    pool.query = async (text, params) => {
      try {
        return await origQuery(text, params);
      } catch (err) {
        const sql = typeof text === 'string' ? text : text?.text || '';
        const isTransient =
          err?.code === 'ECONNRESET' ||
          err?.code === 'EPIPE' ||
          String(err?.message || '').includes('Connection terminated unexpectedly');
        if (isTransient && /^\s*SELECT\b/i.test(sql)) {
          return await origQuery(text, params);
        }
        throw err;
      }
    };
  }
  return pool;
}

async function cleanupExpiredSessions() {
  const db = getPool();
  await db.query('DELETE FROM sessions WHERE expires_at < $1', [Date.now()]);
}

function startSessionCleanupSchedule() {
  if (cleanupTimer) return;
  cleanupTimer = setInterval(() => {
    cleanupExpiredSessions().catch(err => {
      console.error('Expired session cleanup failed:', err.message);
    });
  }, 60 * 60 * 1000);
  if (typeof cleanupTimer.unref === 'function') {
    cleanupTimer.unref();
  }
}

async function ensureDb() {
  if (!dbReady) {
    dbReady = (async () => {
      const db = getPool();
      try {
        const fast = await db.query(
          `SELECT 1 FROM schema_migrations WHERE id = '004_phase4_quizzes_tasks' LIMIT 1`
        );
        if (fast.rows.length > 0) {
          startSessionCleanupSchedule();
          cleanupExpiredSessions().catch(() => {});
          return;
        }
      } catch {
        // Fresh database: fall through to create schema and migrations
      }
      await db.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          id TEXT PRIMARY KEY,
          applied_at BIGINT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          email TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          password_hash TEXT NOT NULL,
          created_at BIGINT NOT NULL
        );
        ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS bio TEXT NOT NULL DEFAULT '';
        ALTER TABLE users ADD COLUMN IF NOT EXISTS college TEXT NOT NULL DEFAULT '';
        ALTER TABLE users ADD COLUMN IF NOT EXISTS branch TEXT NOT NULL DEFAULT '';
        ALTER TABLE users ADD COLUMN IF NOT EXISTS semester TEXT NOT NULL DEFAULT '';
        ALTER TABLE users ADD COLUMN IF NOT EXISTS theme_pref TEXT NOT NULL DEFAULT 'light';
        ALTER TABLE users ADD COLUMN IF NOT EXISTS daily_goal_minutes INT NOT NULL DEFAULT 120;
        ALTER TABLE users ADD COLUMN IF NOT EXISTS updated_at BIGINT;

        CREATE TABLE IF NOT EXISTS sessions (
          token_hash TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          expires_at BIGINT NOT NULL,
          created_at BIGINT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);
        CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions (expires_at);

        CREATE TABLE IF NOT EXISTS rooms (
          slug TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          created_at BIGINT NOT NULL
        );
        ALTER TABLE rooms ADD COLUMN IF NOT EXISTS owner_id TEXT;
        ALTER TABLE rooms ADD COLUMN IF NOT EXISTS invite_code TEXT;
        ALTER TABLE rooms ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';
        ALTER TABLE rooms ADD COLUMN IF NOT EXISTS icon TEXT NOT NULL DEFAULT 'hash';
        ALTER TABLE rooms ADD COLUMN IF NOT EXISTS updated_at BIGINT;
        CREATE UNIQUE INDEX IF NOT EXISTS rooms_invite_code_idx ON rooms (invite_code) WHERE invite_code IS NOT NULL;

        CREATE TABLE IF NOT EXISTS room_members (
          room_slug TEXT NOT NULL REFERENCES rooms(slug) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          joined_at BIGINT NOT NULL,
          PRIMARY KEY (room_slug, user_id)
        );
        ALTER TABLE room_members ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'member';
        ALTER TABLE room_members ADD COLUMN IF NOT EXISTS last_read_message_id BIGINT NOT NULL DEFAULT 0;
        ALTER TABLE room_members ADD COLUMN IF NOT EXISTS notify_pref TEXT NOT NULL DEFAULT 'all';
        CREATE INDEX IF NOT EXISTS room_members_user_idx ON room_members (user_id, joined_at ASC);

        CREATE TABLE IF NOT EXISTS messages (
          id BIGSERIAL PRIMARY KEY,
          room TEXT NOT NULL,
          author TEXT NOT NULL,
          body TEXT NOT NULL DEFAULT '',
          image TEXT,
          time BIGINT NOT NULL
        );
        ALTER TABLE messages ADD COLUMN IF NOT EXISTS user_id TEXT;
        ALTER TABLE messages ADD COLUMN IF NOT EXISTS client_msg_id TEXT;
        ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_to_id BIGINT;
        ALTER TABLE messages ADD COLUMN IF NOT EXISTS edited_at BIGINT;
        ALTER TABLE messages ADD COLUMN IF NOT EXISTS deleted_at BIGINT;
        ALTER TABLE messages ADD COLUMN IF NOT EXISTS pinned_at BIGINT;
        ALTER TABLE messages ADD COLUMN IF NOT EXISTS pinned_by TEXT;
        ALTER TABLE messages ADD COLUMN IF NOT EXISTS attachment_url TEXT;
        ALTER TABLE messages ADD COLUMN IF NOT EXISTS attachment_name TEXT;
        ALTER TABLE messages ADD COLUMN IF NOT EXISTS attachment_mime TEXT;
        ALTER TABLE messages ADD COLUMN IF NOT EXISTS attachment_size INT;
        ALTER TABLE messages ADD COLUMN IF NOT EXISTS is_doubt BOOLEAN NOT NULL DEFAULT FALSE;
        ALTER TABLE messages ADD COLUMN IF NOT EXISTS doubt_status TEXT NOT NULL DEFAULT 'unanswered';
        ALTER TABLE messages ADD COLUMN IF NOT EXISTS accepted_answer_id BIGINT;
        CREATE INDEX IF NOT EXISTS messages_room_id_idx ON messages (room, id DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS messages_dedup_idx
          ON messages (room, user_id, client_msg_id)
          WHERE client_msg_id IS NOT NULL AND user_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS messages_body_search_idx
          ON messages USING GIN (to_tsvector('english', body));
        CREATE INDEX IF NOT EXISTS messages_pinned_idx
          ON messages (room, pinned_at DESC)
          WHERE pinned_at IS NOT NULL AND deleted_at IS NULL;
        CREATE INDEX IF NOT EXISTS messages_doubts_idx
          ON messages (room, is_doubt, doubt_status, id DESC)
          WHERE is_doubt = TRUE AND deleted_at IS NULL;

        CREATE TABLE IF NOT EXISTS message_reactions (
          message_id BIGINT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          emoji TEXT NOT NULL,
          created_at BIGINT NOT NULL,
          PRIMARY KEY (message_id, user_id, emoji)
        );
        CREATE INDEX IF NOT EXISTS message_reactions_msg_idx ON message_reactions (message_id);

        CREATE TABLE IF NOT EXISTS message_bookmarks (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          message_id BIGINT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
          created_at BIGINT NOT NULL,
          PRIMARY KEY (user_id, message_id)
        );
        CREATE INDEX IF NOT EXISTS message_bookmarks_user_idx ON message_bookmarks (user_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS notifications (
          id BIGSERIAL PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          room_slug TEXT REFERENCES rooms(slug) ON DELETE CASCADE,
          type TEXT NOT NULL,
          payload JSONB NOT NULL DEFAULT '{}'::jsonb,
          read_at BIGINT,
          created_at BIGINT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications (user_id, read_at, created_at DESC);

        CREATE TABLE IF NOT EXISTS pomodoro_rooms (
          room_slug TEXT PRIMARY KEY REFERENCES rooms(slug) ON DELETE CASCADE,
          mode TEXT NOT NULL DEFAULT 'focus',
          duration_sec INT NOT NULL DEFAULT 1500,
          status TEXT NOT NULL DEFAULT 'idle',
          started_at BIGINT,
          paused_remaining_sec INT NOT NULL DEFAULT 1500,
          completed_cycles INT NOT NULL DEFAULT 0,
          last_logged_started_at BIGINT,
          updated_by TEXT,
          updated_at BIGINT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS study_sessions (
          id BIGSERIAL PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          room_slug TEXT REFERENCES rooms(slug) ON DELETE SET NULL,
          mode TEXT NOT NULL DEFAULT 'focus',
          duration_sec INT NOT NULL,
          completed_at BIGINT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS study_sessions_user_idx ON study_sessions (user_id, completed_at DESC);
        CREATE INDEX IF NOT EXISTS study_sessions_room_idx ON study_sessions (room_slug, completed_at DESC);

        CREATE TABLE IF NOT EXISTS doubt_answers (
          id BIGSERIAL PRIMARY KEY,
          question_msg_id BIGINT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          body TEXT NOT NULL,
          created_at BIGINT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS doubt_answers_q_idx ON doubt_answers (question_msg_id, created_at ASC);

        CREATE TABLE IF NOT EXISTS doubt_upvotes (
          answer_id BIGINT NOT NULL REFERENCES doubt_answers(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at BIGINT NOT NULL,
          PRIMARY KEY (answer_id, user_id)
        );

        CREATE TABLE IF NOT EXISTS room_resources (
          id BIGSERIAL PRIMARY KEY,
          room_slug TEXT NOT NULL REFERENCES rooms(slug) ON DELETE CASCADE,
          uploader_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          category TEXT NOT NULL DEFAULT 'notes',
          kind TEXT NOT NULL DEFAULT 'link',
          url TEXT,
          upload_id TEXT REFERENCES uploads(filename) ON DELETE SET NULL,
          mime TEXT,
          size_bytes INT,
          code_language TEXT,
          code_content TEXT,
          created_at BIGINT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS room_resources_room_idx ON room_resources (room_slug, category, created_at DESC);

        CREATE TABLE IF NOT EXISTS resource_bookmarks (
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          resource_id BIGINT NOT NULL REFERENCES room_resources(id) ON DELETE CASCADE,
          created_at BIGINT NOT NULL,
          PRIMARY KEY (user_id, resource_id)
        );
        CREATE INDEX IF NOT EXISTS resource_bookmarks_user_idx ON resource_bookmarks (user_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS quizzes (
          id BIGSERIAL PRIMARY KEY,
          room_slug TEXT NOT NULL REFERENCES rooms(slug) ON DELETE CASCADE,
          creator_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          time_limit_sec INT NOT NULL DEFAULT 300,
          status TEXT NOT NULL DEFAULT 'live',
          created_at BIGINT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS quizzes_room_idx ON quizzes (room_slug, created_at DESC);

        CREATE TABLE IF NOT EXISTS quiz_questions (
          id BIGSERIAL PRIMARY KEY,
          quiz_id BIGINT NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
          prompt TEXT NOT NULL,
          options JSONB NOT NULL,
          correct_index INT NOT NULL,
          explanation TEXT NOT NULL DEFAULT '',
          position INT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS quiz_questions_quiz_idx ON quiz_questions (quiz_id, position ASC);

        CREATE TABLE IF NOT EXISTS quiz_starts (
          quiz_id BIGINT NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          started_at BIGINT NOT NULL,
          PRIMARY KEY (quiz_id, user_id)
        );

        CREATE TABLE IF NOT EXISTS quiz_attempts (
          id BIGSERIAL PRIMARY KEY,
          quiz_id BIGINT NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          answers JSONB NOT NULL DEFAULT '[]'::jsonb,
          score INT NOT NULL,
          total INT NOT NULL,
          time_taken_sec INT NOT NULL DEFAULT 0,
          submitted_at BIGINT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS quiz_attempts_quiz_idx ON quiz_attempts (quiz_id, score DESC, time_taken_sec ASC);
        CREATE INDEX IF NOT EXISTS quiz_attempts_user_idx ON quiz_attempts (user_id, submitted_at DESC);

        CREATE TABLE IF NOT EXISTS room_tasks (
          id BIGSERIAL PRIMARY KEY,
          room_slug TEXT NOT NULL REFERENCES rooms(slug) ON DELETE CASCADE,
          creator_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          assignee_id TEXT REFERENCES users(id) ON DELETE SET NULL,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'pending',
          priority TEXT NOT NULL DEFAULT 'medium',
          due_at BIGINT,
          completed_at BIGINT,
          created_at BIGINT NOT NULL,
          updated_at BIGINT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS room_tasks_room_idx ON room_tasks (room_slug, status, due_at ASC);
        CREATE INDEX IF NOT EXISTS room_tasks_assignee_idx ON room_tasks (assignee_id, status, due_at ASC);

        CREATE TABLE IF NOT EXISTS uploads (
          filename TEXT PRIMARY KEY,
          mime TEXT NOT NULL,
          data BYTEA NOT NULL,
          created_at BIGINT NOT NULL
        );
        ALTER TABLE uploads ADD COLUMN IF NOT EXISTS room_slug TEXT;
        ALTER TABLE uploads ADD COLUMN IF NOT EXISTS uploader_id TEXT;
        ALTER TABLE uploads ADD COLUMN IF NOT EXISTS original_name TEXT;
        ALTER TABLE uploads ADD COLUMN IF NOT EXISTS size_bytes INT;
        CREATE INDEX IF NOT EXISTS uploads_room_idx ON uploads (room_slug);

        CREATE TABLE IF NOT EXISTS presence (
          room TEXT NOT NULL,
          client_id TEXT NOT NULL,
          last_seen BIGINT NOT NULL,
          PRIMARY KEY (room, client_id)
        );

        UPDATE room_members rm
        SET role = 'owner'
        FROM rooms r
        WHERE rm.room_slug = r.slug AND rm.user_id = r.owner_id AND rm.role <> 'owner';
      `);

      await db.query(
        `INSERT INTO schema_migrations (id, applied_at)
         VALUES ('001_phase1_security_realtime', $1),
                ('002_phase2_advanced_messaging', $1),
                ('003_phase3_study_suite', $1),
                ('004_phase4_quizzes_tasks', $1)
         ON CONFLICT (id) DO NOTHING`,
        [Date.now()]
      );

      await cleanupExpiredSessions();
      startSessionCleanupSchedule();
    })().catch(err => {
      dbReady = null;
      throw err;
    });
  }
  return dbReady;
}

async function closePool() {
  if (cleanupTimer) {
    clearInterval(cleanupTimer);
    cleanupTimer = null;
  }
  if (pool) {
    await pool.end();
    pool = null;
  }
  dbReady = null;
}

module.exports = { getPool, ensureDb, cleanupExpiredSessions, closePool };
