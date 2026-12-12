let handleApi;
let loadError;
try {
  ({ handleApi } = require('../lib/backend'));
} catch (err) {
  loadError = err;
}

module.exports = async (req, res) => {
  if (loadError) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('Load error: ' + (loadError.stack || loadError.message));
    return;
  }
  try {
    await handleApi(req, res);
  } catch (err) {
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('Handler error: ' + (err.stack || err.message));
    } else {
      res.end();
    }
  }
};
