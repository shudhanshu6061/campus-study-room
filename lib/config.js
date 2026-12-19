const fs = require('node:fs');
const path = require('node:path');

for (const file of ['.env.local', '.env']) {
  const envPath = path.join(process.cwd(), file);
  if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envPath);
  }
}

const IMAGE_TYPES = new Map([
  ['image/png', ['png', 'image/png']],
  ['image/jpeg', ['jpg', 'image/jpeg']],
  ['image/gif', ['gif', 'image/gif']],
  ['image/webp', ['webp', 'image/webp']]
]);

module.exports = {
  SESSION_COOKIE: 'csr_session',
  CSRF_COOKIE: 'csr_csrf',
  SESSION_TTL_MS: 30 * 24 * 60 * 60 * 1000,
  MAX_IMAGE_BYTES: 3 * 1024 * 1024,
  MAX_JSON_BYTES: 8 * 1024 * 1024,
  MESSAGE_PAGE_LIMIT: 40,
  MAX_MESSAGE_LENGTH: 2000,
  EMAIL_PATTERN: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
  UPLOAD_PATTERN: /^\/uploads\/([0-9a-f-]{36}\.(png|jpg|gif|webp))$/,
  IMAGE_TYPES
};
