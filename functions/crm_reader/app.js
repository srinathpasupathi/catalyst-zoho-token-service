'use strict';

const { createHash, timingSafeEqual } = require('node:crypto');
const { AppError, safeToLog } = require('./errors');
const { centreFor } = require('./data-centres');
const { fromConnection } = require('./from-connection');
const { newestLeads } = require('./crm');

const TOKEN_TIMEOUT_MS = 12_000; // SDK calls have no timeout of their own

// Tests pass their own `centres`, which point to a fake Zoho.
function createHandler({ catalyst, env = process.env, centres, log = console.error, waitMs, now, tokenTimeoutMs = TOKEN_TIMEOUT_MS }) {
  const logError = (err) => log('crm_reader', JSON.stringify(safeToLog(err)));

  function tokenSource(req, centre) {
    const source = env.TOKEN_SOURCE || 'connection';
    if (source === 'connection') {
      return fromConnection({
        name: env.CONNECTION_NAME,
        getConnectionCredentials: (name) => catalyst.getConnectionCredentials(req, name)
      });
    }
    if (source === 'refresh_token') {
      // Loaded only here, so you can delete the folder if you use Connections.
      const { fromRefreshToken } = require('./fallback/from-refresh-token');
      const { tokenStore } = require('./fallback/token-store');
      return fromRefreshToken({
        accounts: centre.accounts,
        clientId: env.ZOHO_CLIENT_ID,
        clientSecret: env.ZOHO_CLIENT_SECRET,
        refreshToken: env.ZOHO_REFRESH_TOKEN,
        store: tokenStore(req),
        waitMs,
        now,
        onProblem: logError
      });
    }
    throw new AppError(500, 'bad_config', 'TOKEN_SOURCE must be connection or refresh_token');
  }

  async function route(req) {
    const { pathname } = new URL(req.url, 'http://localhost');
    checkKey(req.headers['x-service-key'], env.SERVICE_KEY);
    // There is no route that returns a token, on purpose.
    if (pathname !== '/leads') throw new AppError(404, 'not_found', 'Not found');
    if (req.method !== 'GET') throw new AppError(405, 'method_not_allowed', 'Use GET');
    const centre = centreFor(env.ZOHO_DC, centres);
    const source = tokenSource(req, centre);
    return { leads: await newestLeads({ api: centre.api, getAuthorization: (rejected) => withTimeout(source(rejected), tokenTimeoutMs) }) };
  }

  return async (req, res) => {
    let status = 200;
    let body;
    const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
    try {
      body = await route(req);
    } catch (problem) {
      // Catalyst limits how many calls run at once. That passes, so say "try again".
      const err = problem?.statusCode === 429 ? new AppError(503, 'busy', 'Catalyst is busy. Try again', 5) : problem;
      const known = err instanceof AppError;
      status = known ? err.status : 500;
      if (status >= 500) logError(err);
      // Setup mistakes go to the log. The caller only learns that something is wrong.
      const visible = known && err.code !== 'bad_config';
      body = visible ? { error: err.code, message: err.message } : { error: 'internal_error' };
      if (known && err.retryAfter) headers['Retry-After'] = String(err.retryAfter);
    }
    res.writeHead(status, headers);
    res.end(JSON.stringify(body));
  };
}

function checkKey(given, expected) {
  if (!expected || expected.length < 32) {
    throw new AppError(500, 'bad_config', 'SERVICE_KEY must have at least 32 characters');
  }
  const hash = (value) => createHash('sha256').update(String(value ?? '')).digest();
  if (!timingSafeEqual(hash(given), hash(expected))) throw new AppError(401, 'unauthorized', 'Wrong or missing x-service-key');
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new AppError(503, 'token_timeout', 'Getting a token took too long', 30)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

module.exports = { createHandler };
