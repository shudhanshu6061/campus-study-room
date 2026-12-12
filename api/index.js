const { handleApi } = require('../lib/app');

module.exports = async (req, res) => {
  await handleApi(req, res);
};
