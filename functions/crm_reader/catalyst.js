'use strict';

// The only file outside fallback/ that uses the Catalyst SDK.

const { zcAuth } = require('@zcatalyst/auth');
const { Connections } = require('@zcatalyst/connections');

// Admin scope: the caller is another program with a service key, not a signed-in user, and
// the docs list Admin as the required scope for reading a connection.
async function getConnectionCredentials(req, name) {
  const app = await zcAuth.init(req, { scope: 'admin' });
  return new Connections(app).getConnectionCredentials(name);
}

module.exports = { getConnectionCredentials };
