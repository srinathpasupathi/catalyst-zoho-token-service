'use strict';

// An error that this code wrote itself, so its message is safe to log and to send back.
class AppError extends Error {
  constructor(status, code, message, retryAfter) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter; // seconds
  }
}

// Any other error may have a token in it. Three real cases:
// - a failed zcAuth.init can carry all request headers
// - when the SDK can't parse a reply, it puts the whole reply in the message, and a reply
//   from Connections holds a token
// - fetch quotes a header value that it finds invalid
// So this keeps the code and the status, and drops the message.
function safeToLog(err) {
  if (err instanceof AppError) return { code: err.code, message: err.message };
  const code = /^[\w/-]{1,60}$/.test(String(err?.code)) ? String(err.code) : 'unknown_error';
  return { code, status: Number(err?.statusCode) || undefined };
}

module.exports = { AppError, safeToLog };
