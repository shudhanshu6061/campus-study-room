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

const DOC_TYPES = new Map([
  ['application/pdf', ['pdf', 'application/pdf']],
  ['text/plain', ['txt', 'text/plain']],
  ['text/markdown', ['md', 'text/markdown']],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', ['pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation']],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']]
]);

module.exports = {
  SESSION_COOKIE: 'csr_session',
  CSRF_COOKIE: 'csr_csrf',
  SESSION_TTL_MS: 30 * 24 * 60 * 60 * 1000,
  MAX_IMAGE_BYTES: 3 * 1024 * 1024,
  MAX_DOC_BYTES: 10 * 1024 * 1024,
  MAX_JSON_BYTES: 16 * 1024 * 1024,
  MESSAGE_PAGE_LIMIT: 40,
  MAX_MESSAGE_LENGTH: 2000,
  EMAIL_PATTERN: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
  UPLOAD_PATTERN: /^\/uploads\/([0-9a-f-]{36}\.(png|jpg|gif|webp|pdf|txt|md|docx|pptx|xlsx))$/,
  IMAGE_TYPES,
  DOC_TYPES
};
