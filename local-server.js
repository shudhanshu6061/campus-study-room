const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { handleApi, ensureDb } = require('./lib/backend');

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ['/client.js', ['client.js', 'text/javascript']]
]);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const asset = assets.get(url.pathname);
  if (asset && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': asset[1] + '; charset=utf-8' });
    return res.end(fs.readFileSync(path.join(__dirname, 'public', asset[0])));
  }
  await handleApi(req, res);
});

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
