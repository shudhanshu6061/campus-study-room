const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { handleApi, ensureDb } = require('./lib/backend');

const staticAssets = new Map([
  ['/', [path.join(__dirname, 'public', 'index.html'), 'text/html; charset=utf-8']],
  ['/index.html', [path.join(__dirname, 'public', 'index.html'), 'text/html; charset=utf-8']],
  ['/style.css', [path.join(__dirname, 'public', 'style.css'), 'text/css; charset=utf-8']],
  ['/client.js', [path.join(__dirname, 'public', 'client.js'), 'text/javascript; charset=utf-8']]
]);

async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const asset = staticAssets.get(url.pathname);
  if (asset && req.method === 'GET') {
    if (fs.existsSync(asset[0])) {
      const body = fs.readFileSync(asset[0], 'utf8');
      res.writeHead(200, {
        'Content-Type': asset[1],
        'Content-Length': Buffer.byteLength(body)
      });
      res.end(body);
      return;
    }
    if (url.pathname === '/' && req.headers.host) {
      const proto = req.headers['x-forwarded-proto'] || 'https';
      const upstream = await fetch(`${proto}://${req.headers.host}/index.html`);
      const body = await upstream.text();
      res.writeHead(upstream.status, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(body)
      });
      res.end(body);
      return;
    }
  }
  await handleApi(req, res);
}

module.exports = handler;

if (require.main === module) {
  const server = http.createServer(handler);
  const PORT = Number(process.env.PORT) || 3000;
  const HOST = process.env.HOST || '127.0.0.1';
  server.on('error', error => {
    if (error.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} is already in use. Stop the existing server or set PORT to another value.`);
      process.exit(1);
    }
    console.error(error.message);
    process.exit(1);
  });
  ensureDb()
    .then(() => {
      server.listen(PORT, HOST, () => console.log(`Open http://${HOST}:${PORT} in two browser windows. Keep this window open.`));
    })
    .catch(error => {
      console.error('Failed to initialize Neon Postgres:', error);
      process.exit(1);
    });
}
