const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { ensureDb, closePool } = require('./lib/db');
const { createApiHandler, rateLimiter } = require('./lib/backend');
const { createRealtimeServer } = require('./lib/realtime');
const { ensureCsrfCookieHeader, getSecurityHeaders } = require('./lib/security');

const staticAssets = new Map([
  ['/', [path.join(__dirname, 'public', 'index.html'), 'text/html; charset=utf-8', true]],
  ['/index.html', [path.join(__dirname, 'public', 'index.html'), 'text/html; charset=utf-8', true]],
  ['/style.css', [path.join(__dirname, 'public', 'style.css'), 'text/css; charset=utf-8', false]],
  ['/client.js', [path.join(__dirname, 'public', 'client.js'), 'text/javascript; charset=utf-8', false]]
]);

const assetCache = new Map();

async function getPreparedAsset(filePath) {
  const stat = await fs.promises.stat(filePath).catch(() => null);
  if (!stat || !stat.isFile()) return null;
  const cached = assetCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs) return cached;

  const raw = await fs.promises.readFile(filePath);
  const entry = {
    mtimeMs: stat.mtimeMs,
    etag: `"${crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16)}"`,
    raw,
    gzip: zlib.gzipSync(raw, { level: 6 }),
    br: zlib.brotliCompressSync(raw, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 }
    })
  };
  assetCache.set(filePath, entry);
  return entry;
}

function selectAssetEncoding(req, entry) {
  const accept = String(req.headers['accept-encoding'] || '');
  if (accept.includes('br')) return ['br', entry.br];
  if (accept.includes('gzip')) return ['gzip', entry.gzip];
  return [null, entry.raw];
}

function createAppServer() {
  let realtime = null;
  const handleApi = createApiHandler({
    rateLimiter,
    getRealtime: () => realtime
  });

  async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/favicon.ico' && (req.method === 'GET' || req.method === 'HEAD')) {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#1f5c45"/><path d="M9 10.5A2.5 2.5 0 0 1 11.5 8H23v16H11.5A2.5 2.5 0 0 0 9 26.5V10.5z" fill="none" stroke="#fcfbf8" stroke-width="2.2" stroke-linejoin="round"/></svg>';
      res.writeHead(200, {
        'Content-Type': 'image/svg+xml',
        'Content-Length': Buffer.byteLength(svg),
        'Cache-Control': 'public, max-age=86400',
        ...getSecurityHeaders(false)
      });
      res.end(req.method === 'HEAD' ? undefined : svg);
      return;
    }
    const asset = staticAssets.get(url.pathname);
    if (asset && (req.method === 'GET' || req.method === 'HEAD')) {
      const [filePath, contentType, isHtml] = asset;
      const prepared = await getPreparedAsset(filePath);
      if (prepared) {
        const [encoding, payload] = selectAssetEncoding(req, prepared);
        const headers = {
          'Content-Type': contentType,
          'Cache-Control': isHtml ? 'no-cache' : 'public, max-age=3600',
          Vary: 'Accept-Encoding',
          ETag: prepared.etag,
          ...getSecurityHeaders(isHtml)
        };
        if (isHtml) {
          const csrf = ensureCsrfCookieHeader(req);
          if (csrf.setCookie) {
            headers['Set-Cookie'] = csrf.setCookie;
          }
        }
        if (!isHtml && req.headers['if-none-match'] === prepared.etag) {
          res.writeHead(304, headers);
          res.end();
          return;
        }
        if (encoding) headers['Content-Encoding'] = encoding;
        headers['Content-Length'] = payload.length;
        res.writeHead(200, headers);
        res.end(req.method === 'HEAD' ? undefined : payload);
        return;
      }
      if (url.pathname === '/' && req.headers.host) {
        const proto = req.headers['x-forwarded-proto'] || 'https';
        const upstream = await fetch(`${proto}://${req.headers.host}/index.html`);
        const body = await upstream.text();
        res.writeHead(upstream.status, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': Buffer.byteLength(body),
          ...getSecurityHeaders(true)
        });
        res.end(req.method === 'HEAD' ? undefined : body);
        return;
      }
    }
    await handleApi(req, res);
  }

  const server = http.createServer((req, res) => {
    if (req.url && req.url.startsWith('/socket.io')) return;
    handler(req, res);
  });

  realtime = createRealtimeServer(server, rateLimiter);

  return { server, handler, realtime };
}

module.exports = createAppServer;
module.exports.createAppServer = createAppServer;

if (require.main === module) {
  const { server, realtime } = createAppServer();
  const PORT = Number(process.env.PORT) || 3000;
  const HOST = process.env.HOST || '0.0.0.0';

  server.on('error', error => {
    if (error.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} is already in use. Stop the existing server or set PORT to another value.`);
      process.exit(1);
    }
    console.error(error.message);
    process.exit(1);
  });

  const shutdown = () => {
    realtime.close();
    server.close(() => {
      closePool().finally(() => process.exit(0));
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  ensureDb()
    .then(() => {
      server.listen(PORT, HOST, () => {
        console.log(`Campus Study Room listening on http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}`);
      });
    })
    .catch(error => {
      console.error('Failed to initialize Neon Postgres:', error);
      process.exit(1);
    });
}
