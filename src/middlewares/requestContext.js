const { randomUUID } = require('crypto');
const Logger = require('../utils/logger');

const requestContext = (req, res, next) => {
  const incomingId = req.header('x-correlation-id');
  const correlationId = incomingId && /^[A-Za-z0-9._:-]{1,128}$/.test(incomingId) ? incomingId : randomUUID();
  const requestStart = process.hrtime.bigint();

  req.context = {
    correlationId,
    requestStart,
  };

  res.setHeader('x-correlation-id', correlationId);
  res.setHeader('x-api-version', '1');

  res.on('finish', () => {
    const elapsedNs = Number(process.hrtime.bigint() - requestStart);
    const durationMs = Math.round((elapsedNs / 1_000_000) * 100) / 100;

    Logger.http('request.completed', {
      correlationId,
      method: req.method,
      path: req.path,
      statusCode: res.statusCode,
      durationMs,
      userId: req.user ? req.user._id : null,
    });
  });

  next();
};

module.exports = requestContext;
