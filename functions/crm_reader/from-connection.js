'use strict';

const { AppError, safeToLog } = require('./errors');

// The default way. Catalyst Connections keeps the refresh token and gets new access tokens.
// Its reply is { headers, parameters } and doesn't say when a token expires, so this asks for
// every request and keeps nothing.
function fromConnection({ getConnectionCredentials, name }) {
  if (!name) throw new AppError(500, 'bad_config', 'CONNECTION_NAME is not set');
  return async () => {
    let headers;
    try {
      ({ headers } = (await getConnectionCredentials(name)) || {});
    } catch (err) {
      if (err?.statusCode === 429) throw err; // too many calls at once, see app.js
      // Only the code. The original message can hold the whole reply, token included.
      throw new AppError(502, 'bad_connection', `Catalyst gave no credentials (${safeToLog(err).code}). Check that the connection exists and is active`);
    }
    const authorization = Object.entries(headers || {}).find(([key]) => key.toLowerCase() === 'authorization')?.[1];
    // Check it here, because fetch puts an invalid header value in its error message.
    if (typeof authorization !== 'string' || !/^[\x21-\x7e]+( [\x21-\x7e]+)?$/.test(authorization)) {
      throw new AppError(502, 'bad_connection', 'The connection gave no usable Authorization header');
    }
    return authorization;
  };
}

module.exports = { fromConnection };
