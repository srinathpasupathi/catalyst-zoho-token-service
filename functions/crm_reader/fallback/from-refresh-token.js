'use strict';

const { setTimeout: sleep } = require('node:timers/promises');
const { AppError } = require('../errors');

// Only for when you can't use Connections. See "When Connections doesn't fit" in the README.
//
// Zoho allows 10 access token requests in 10 minutes, and keeps 10 active access tokens per
// refresh token (https://www.zoho.com/developer/oauth/token-limits.html).
// If every request or every function instance asked for its own token, that would run out fast. So:
// - the token is shared through Catalyst Cache
// - time is cut into slots of 75 seconds, and only one instance may refresh in each slot.
//   It gets the slot by inserting a row with a unique key into the Data Store.
// A slot is never given back, also not after an error. Any 10 minutes touch at most 9 slots,
// so there are at most 9 requests.
const SLOT_MS = 75_000;
const WAIT_MS = 6_000;      // how long the others wait for the winner's token
const POLL_MS = 300;
const SPARE_MS = 2 * 60_000; // stop using a token this long before it expires

const PROBLEMS = {
  invalid_client: 'Zoho does not know this client here. Check ZOHO_DC first, then ZOHO_CLIENT_ID',
  invalid_client_secret: 'Check ZOHO_CLIENT_SECRET. It can differ per data centre',
  invalid_code: 'The refresh token is wrong or revoked'
};

function fromRefreshToken({ accounts, clientId, clientSecret, refreshToken, store, now = Date.now, waitMs = WAIT_MS, onProblem = () => {} }) {
  if (!clientId || !clientSecret || !refreshToken) {
    throw new AppError(500, 'bad_config', 'Set ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET and ZOHO_REFRESH_TOKEN');
  }

  const headerFor = ({ token }) => `Zoho-oauthtoken ${token}`;

  // The shared token, unless it's nearly expired or the one that Zoho just turned down.
  async function shared(rejected) {
    const saved = await store.readToken();
    if (!saved || saved.expiresMs - SPARE_MS <= now()) return null;
    return headerFor(saved) === rejected ? null : headerFor(saved);
  }

  // `rejected` is the Authorization header that Zoho just turned down, if any.
  return async (rejected) => {
    const ready = await shared(rejected);
    if (ready) return ready;

    if (await store.takeLease(now(), SLOT_MS)) {
      const fresh = await requestToken({ accounts, clientId, clientSecret, refreshToken, now });
      // Without the cache the others have to wait for the next slot, but this request is fine.
      await store.saveToken(fresh).catch(onProblem);
      return headerFor(fresh);
    }

    for (const until = Date.now() + waitMs; Date.now() < until;) {
      await sleep(POLL_MS);
      // One failed read is no reason to stop waiting.
      const theirs = await shared(rejected).catch(onProblem);
      if (theirs) return theirs;
    }
    throw new AppError(503, 'token_busy', 'No token yet. Try again in a minute', SLOT_MS / 1000);
  };
}

async function requestToken({ accounts, clientId, clientSecret, refreshToken, now }) {
  let reply;
  try {
    const response = await fetch(`${accounts}/oauth/v2/token`, {
      method: 'POST',
      // In the body, not in the URL, because URLs end up in logs.
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken
      }),
      redirect: 'error', // never send the secrets on to another address
      signal: AbortSignal.timeout(5_000)
    });
    reply = await response.json();
  } catch {
    // No automatic retry: every try counts towards the limit.
    throw new AppError(502, 'accounts_unreachable', 'No usable answer from the Zoho accounts server');
  }
  // Look at the body, not only at the status. And never repeat the body in an error.
  const token = reply?.access_token;
  if (typeof token !== 'string' || !/^[\w.-]{10,}$/.test(token)) {
    if (/^access.denied$/i.test(String(reply?.error))) {
      throw new AppError(503, 'token_limit', 'Zoho refused: too many token requests', 600);
    }
    const known = Object.hasOwn(PROBLEMS, String(reply?.error)) ? reply.error : null;
    throw new AppError(502, known || 'refresh_failed', known ? PROBLEMS[known] : 'Zoho gave no access token');
  }
  const seconds = Number(reply.expires_in) > 0 ? Math.min(Number(reply.expires_in), 3600) : 3600;
  return { token, expiresMs: now() + seconds * 1000 };
}

module.exports = { fromRefreshToken, SLOT_MS };
