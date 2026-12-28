/**
 * Returns a clean JSON 404 response for unmatched routes.
 */
export function notFoundHandler(req, res) {
  res.status(404).json({
    error: `Route not found: ${req.method} ${req.originalUrl}`,
  });
}

/**
 * Central Express 5 error handler returning structured JSON without leaking stack traces in production.
 */
export function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    return next(err);
  }

  const isProduction = process.env.NODE_ENV === 'production';

  if (err?.code === 11000) {
    const duplicateFields = Object.keys(err.keyPattern || err.keyValue || {});
    const field = duplicateFields[0];
    const message =
      field === 'email'
        ? 'An account with this email already exists'
        : field
          ? `A record with this ${field} already exists`
          : 'Duplicate resource conflict';

    return res.status(409).json({ error: message });
  }

  if (err?.name === 'ValidationError' && err.errors) {
    const messages = Object.values(err.errors)
      .map((item) => item?.message)
      .filter(Boolean);
    return res.status(400).json({
      error: messages.join('; ') || 'Validation failed',
    });
  }

  if (err?.name === 'CastError') {
    return res.status(400).json({ error: 'Invalid resource identifier' });
  }

  if (err?.name === 'JsonWebTokenError' || err?.name === 'TokenExpiredError') {
    return res.status(401).json({ error: 'Invalid or expired authentication token' });
  }

  if (err?.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400)) {
    return res.status(400).json({ error: 'Invalid JSON request body' });
  }

  const statusCode =
    Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode < 600
      ? err.statusCode
      : Number.isInteger(err?.status) && err.status >= 400 && err.status < 600
        ? err.status
        : 500;

  if (statusCode >= 500) {
    console.error(`[error] ${req.method} ${req.originalUrl}:`, err);
  }

  const message =
    statusCode >= 500 && isProduction
      ? 'Internal server error'
      : err?.message || 'Internal server error';

  const payload = { error: message };
  if (!isProduction && statusCode >= 500 && err?.stack) {
    payload.stack = err.stack;
  }

  return res.status(statusCode).json(payload);
}

export default errorHandler;
