'use strict';

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startFakeCatalyst, catalystHeaders, ADMIN } = require('./fake-catalyst');
const { startFakeZoho, CLIENT } = require('./fake-zoho');
const { createHandler } = require('../functions/crm_reader/app');
const catalyst = require('../functions/crm_reader/catalyst');
const { SLOT_MS } = require('../functions/crm_reader/fallback/from-refresh-token');
const { tokenStore } = require('../functions/crm_reader/fallback/token-store');

const KEY = 'k'.repeat(32);
const NOW = Date.now(); // the clock stands still, so a test never crosses into the next slot
let zoho, cat, logs, servers, seen;

beforeEach(async () => {
  zoho = await startFakeZoho();
  cat = await startFakeCatalyst();
  logs = [];
  servers = [];
  seen = [];
});

afterEach(async () => {
  for (const server of servers) { server.close(); server.closeAllConnections(); }
  await zoho.stop();
  await cat.stop();
  // In every test: no token, secret or credential in a reply or a log line.
  const output = [...logs, ...seen].join('\n');
  for (const secret of ['1000.fake', 'fakeaccess', CLIENT.id, CLIENT.secret, CLIENT.refresh, ADMIN, KEY]) {
    assert.ok(!output.includes(secret), `Found "${secret}" in the output:\n${output}`);
  }
});

const connectionEnv = { SERVICE_KEY: KEY, ZOHO_DC: 'us', CONNECTION_NAME: 'zoho_crm_read' };
const refreshEnv = {
  SERVICE_KEY: KEY, ZOHO_DC: 'us', TOKEN_SOURCE: 'refresh_token',
  ZOHO_CLIENT_ID: CLIENT.id, ZOHO_CLIENT_SECRET: CLIENT.secret, ZOHO_REFRESH_TOKEN: CLIENT.refresh
};

// Each call to this is a separate function instance, with its own memory.
async function instance(env, options = {}) {
  const handler = createHandler({ catalyst, env, centres: zoho.centres, log: (...parts) => logs.push(parts.join(' ')), waitMs: 2000, now: () => NOW, ...options });
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return async (path = '/leads', { method = 'GET', key = KEY } = {}) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method, headers: { ...catalystHeaders, ...(key && { 'x-service-key': key }) }
    });
    const text = await res.text();
    seen.push(text, JSON.stringify([...res.headers]));
    return { status: res.status, body: JSON.parse(text), retryAfter: res.headers.get('retry-after') };
  };
}

const useConnection = () => {
  let token = zoho.issue();
  cat.connection = () => ({ headers: { Authorization: `Zoho-oauthtoken ${token}` }, parameters: {} });
  return { replace: () => { zoho.active = []; token = zoho.issue(); } };
};
const connectionReads = () => cat.calls.filter((c) => c.path === '/connection-details').length;

// --- Connections ---

test('reads leads through a connection, with one GET and no token request', async () => {
  useConnection();
  const call = await instance(connectionEnv);
  const { status, body } = await call();
  assert.equal(status, 200);
  assert.deepEqual(body, { leads: [{ id: '100000000000001', last_name: 'Example', company: 'Example Ltd' }] });
  assert.equal(zoho.tokenRequests.length, 0);
  assert.deepEqual(zoho.crmRequests.map((r) => r.method), ['GET']);
});

test('asks the connection for every request, so a replaced token works at once', async () => {
  const connection = useConnection();
  const call = await instance(connectionEnv);
  await call();
  connection.replace();
  assert.equal((await call()).status, 200);
  assert.equal(connectionReads(), 2);
  assert.equal(zoho.crmRequests.length, 2);
});

test('when Zoho turns a token down, it asks the connection again and uses the new one', async () => {
  const good = zoho.issue();
  cat.connection = () => ({ headers: { Authorization: `Zoho-oauthtoken ${connectionReads() > 1 ? good : '1000.fakeold.abc'}` } });
  const call = await instance(connectionEnv);
  assert.equal((await call()).status, 200);
  assert.equal(connectionReads(), 2);
  assert.equal(zoho.crmRequests.length, 2);
});

test('the same token is not sent to Zoho twice', async () => {
  useConnection();
  zoho.active = [];
  const call = await instance(connectionEnv);
  const { status, body } = await call();
  assert.equal(status, 502);
  assert.equal(body.error, 'crm_refused');
  assert.equal(zoho.crmRequests.length, 1);
});

test('a connection that never answers ends with an error', async () => {
  const hangs = { getConnectionCredentials: () => new Promise(() => {}) };
  const call = await instance(connectionEnv, { catalyst: hangs, tokenTimeoutMs: 20 });
  const { status, body } = await call();
  assert.deepEqual([status, body.error], [503, 'token_timeout']);
});

test('a missing scope is not retried', async () => {
  useConnection();
  zoho.crmReply = { status: 401, body: { code: 'OAUTH_SCOPE_MISMATCH' } };
  const call = await instance(connectionEnv);
  const { body } = await call();
  assert.match(body.message, /OAUTH_SCOPE_MISMATCH/);
  assert.equal(zoho.crmRequests.length, 1);
  assert.equal(connectionReads(), 1);
});

test('a missing connection is an error, and the next request can work', async () => {
  const call = await instance(connectionEnv);
  cat.connection = () => { throw Object.assign(new Error('1000.fakeecho'), { status: 404, code: 'INVALID_ID' }); };
  const { status, body } = await call();
  assert.deepEqual([status, body.error], [502, 'bad_connection']);
  assert.match(logs[0], /INVALID_ID/);
  useConnection();
  assert.equal((await call()).status, 200);
});

test('an unparsable reply from Connections does not put its token in the log', async () => {
  cat.rawConnection = '{"data": {"headers": {"Authorization": "Zoho-oauthtoken 1000.fakeleak.abc"';
  const call = await instance(connectionEnv);
  assert.equal((await call()).status, 502);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /UNPARSABLE_RESPONSE/);
});

test('a token that fetch would quote in an error does not leak', async () => {
  cat.connection = () => ({ headers: { Authorization: 'Zoho-oauthtoken 1000.fakeleak\n.abc' }, parameters: {} });
  const call = await instance(connectionEnv);
  assert.equal((await call()).body.error, 'bad_connection');
  assert.equal(zoho.crmRequests.length, 0);
});

test('a connection without an Authorization header is an error', async () => {
  cat.connection = () => ({ headers: {}, parameters: { token: '1000.fakeparam' } });
  const call = await instance(connectionEnv);
  assert.equal((await call()).body.error, 'bad_connection');
  assert.equal(zoho.crmRequests.length, 0);
});

// --- Refresh token ---

test('gets a token, shares it, and sends the secrets in the body only', async () => {
  const first = await instance(refreshEnv);
  const second = await instance(refreshEnv);
  assert.equal((await first()).status, 200);
  assert.equal((await second()).status, 200);
  assert.equal(zoho.tokenRequests.length, 1);
  assert.equal(zoho.tokenRequests[0].search, '');
  assert.equal(zoho.tokenRequests[0].body.grant_type, 'refresh_token');
});

test('12 instances with 5 requests each make one token request', async () => {
  zoho.tokenDelayMs = 200;
  const instances = await Promise.all(Array.from({ length: 12 }, () => instance(refreshEnv)));
  const replies = await Promise.all(instances.flatMap((call) => Array.from({ length: 5 }, () => call())));
  assert.deepEqual([...new Set(replies.map((r) => r.status))], [200]);
  assert.equal(zoho.tokenRequests.length, 1);
});

test('of 20 callers at once, exactly one may refresh, in each of 5 rounds', async () => {
  for (let round = 0; round < 5; round++) {
    const callers = Array.from({ length: 20 }, () => tokenStore({ headers: catalystHeaders }));
    const won = await Promise.all(callers.map((store) => store.takeLease(NOW + round * SLOT_MS, SLOT_MS)));
    assert.equal(won.filter(Boolean).length, 1);
  }
});

test('a token near its end is replaced', async () => {
  const old = zoho.issue();
  cat.cache.set('token:zoho-crm', JSON.stringify({ token: old, expiresMs: NOW + 60_000 }));
  const call = await instance(refreshEnv);
  await call();
  assert.equal(zoho.tokenRequests.length, 1);
  assert.ok(!zoho.crmRequests[0].authorization.includes(old));
});

test('a shared token that Zoho turns down is replaced, not taken from the cache again', async () => {
  cat.cache.set('token:zoho-crm', JSON.stringify({ token: '1000.fakerevoked.abc', expiresMs: NOW + 3_000_000 }));
  const call = await instance(refreshEnv);
  assert.equal((await call()).status, 200);
  assert.equal(zoho.tokenRequests.length, 1);
});

test('after a failed refresh nobody asks again in the same slot', async () => {
  zoho.tokenReply = { status: 200, body: { error: 'invalid_code' } };
  const first = await instance(refreshEnv, { waitMs: 400 });
  assert.equal((await first()).body.error, 'invalid_code');
  for (let i = 0; i < 3; i++) {
    const { status, body, retryAfter } = await first();
    assert.deepEqual([status, body.error, retryAfter], [503, 'token_busy', '75']);
  }
  assert.equal(zoho.tokenRequests.length, 1);
  zoho.tokenReply = null;
  const later = await instance(refreshEnv, { now: () => NOW + SLOT_MS });
  assert.equal((await later()).status, 200);
});

test('the slots allow at most 9 token requests in any 10 minutes', async () => {
  const store = tokenStore({ headers: catalystHeaders });
  const start = 1_000_000_000_000; // not the start of a slot
  const wins = [];
  for (let t = start; t <= start + 1_200_000; t += 5_000) if (await store.takeLease(t, SLOT_MS)) wins.push(t);
  const busiest = Math.max(...wins.map((from) => wins.filter((t) => t >= from && t < from + 600_000).length));
  assert.ok(busiest > 1 && busiest <= 9, `${busiest} requests`);
});

test('still knows its own lease when the SDK sends the insert twice', async () => {
  const isInsert = (c) => c.path.startsWith('/table/');
  cat.dropAfter = isInsert;
  const call = await instance(refreshEnv);
  assert.equal((await call()).status, 200);
  assert.equal(cat.calls.filter(isInsert).length, 2);
  assert.equal(zoho.tokenRequests.length, 1);
});

test('without the cache, the winner still gets an answer, and it is logged', async () => {
  cat.failCacheWrites = true;
  const call = await instance(refreshEnv, { waitMs: 400 });
  assert.equal((await call()).status, 200);
  assert.match(logs[0], /CACHE_DOWN/);
  // The token can't be shared, so the others wait for the next slot. The limit still holds.
  assert.equal((await call()).body.error, 'token_busy');
  assert.equal(zoho.tokenRequests.length, 1);
});

test('explains the documented errors from the accounts server', async () => {
  for (const [reply, code, text] of [
    [{ status: 200, body: { error: 'invalid_client' } }, 'invalid_client', /ZOHO_DC/],
    [{ status: 200, body: { error: 'invalid_client_secret' } }, 'invalid_client_secret', /SECRET/],
    [{ status: 400, body: { error: 'Access Denied' } }, 'token_limit', /too many/],
    [{ status: 200, body: { error: 'constructor' } }, 'refresh_failed', /no access token/],
    [{ status: 200, body: { access_token: '1000.fakebad\r\nx: y' } }, 'refresh_failed', /no access token/],
    [{ status: 302, headers: { Location: 'https://example.com/' }, body: {} }, 'accounts_unreachable', /./]
  ]) {
    cat.lease = [];
    zoho.tokenReply = reply;
    const { body } = await (await instance(refreshEnv))();
    assert.equal(body.error, code);
    assert.match(body.message, text);
  }
});

test('a read that Catalyst refuses while waiting does not end the wait', async () => {
  zoho.tokenDelayMs = 700;
  const [first, second] = [await instance(refreshEnv), await instance(refreshEnv)];
  const winner = first();
  await new Promise((resolve) => setTimeout(resolve, 200));
  let reads = 0;
  cat.refuse = (c) => c.method === 'GET' && c.path === '/cache' && ++reads === 2; // the first poll
  assert.deepEqual([(await second()).status, (await winner).status], [200, 200]);
  assert.ok(reads > 2);
  assert.equal(zoho.tokenRequests.length, 1);
});

// --- The endpoint ---

test('when Catalyst refuses a call under load, the caller is told to try again', async () => {
  cat.refuse = () => true;
  for (const env of [connectionEnv, refreshEnv]) {
    const { status, body, retryAfter } = await (await instance(env))();
    assert.deepEqual([status, body.error, retryAfter], [503, 'busy', '5']);
  }
  assert.equal(zoho.tokenRequests.length, 0);
});

test('needs the service key, before anything else happens', async () => {
  const call = await instance(connectionEnv);
  assert.equal((await call('/leads', { key: null })).status, 401);
  assert.equal((await call('/leads', { key: 'x'.repeat(32) })).status, 401);
  assert.equal(cat.calls.length, 0);
});

test('a missing or placeholder service key closes the endpoint', async () => {
  for (const SERVICE_KEY of [undefined, '', 'replace-me']) {
    const call = await instance({ ...connectionEnv, SERVICE_KEY });
    assert.equal((await call('/leads', { key: SERVICE_KEY || null })).status, 500);
  }
});

test('has no route for a token, and only reads', async () => {
  const call = await instance(connectionEnv);
  for (const path of ['/', '/token', '/credentials']) assert.equal((await call(path)).status, 404);
  assert.equal((await call('/leads', { method: 'POST' })).status, 405);
});

test('a wrong setup is explained in the log, not to the caller', async () => {
  for (const env of [{ ZOHO_DC: undefined }, { ZOHO_DC: 'uk' }, { ZOHO_DC: 'constructor' }, { CONNECTION_NAME: '' }, { TOKEN_SOURCE: 'magic' }]) {
    const { status, body } = await (await instance({ ...connectionEnv, ...env }))();
    assert.deepEqual([status, body], [500, { error: 'internal_error' }]);
    assert.match(logs.pop(), /ZOHO_DC|CONNECTION_NAME|TOKEN_SOURCE/);
  }
});

test('handles an empty CRM and the CRM limits', async () => {
  useConnection();
  const call = await instance(connectionEnv);
  zoho.crmReply = { status: 204 };
  assert.deepEqual((await call()).body, { leads: [] });
  zoho.crmReply = { status: 429, body: { code: 'TOO_MANY_REQUESTS' } };
  assert.deepEqual([(await call()).status, (await call()).retryAfter], [503, '60']);
  zoho.crmReply = { status: 500, body: { code: 'INTERNAL_ERROR', message: '1000.fakeecho' } };
  assert.equal((await call()).body.error, 'crm_failed');
});
