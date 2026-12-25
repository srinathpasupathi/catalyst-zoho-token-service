'use strict';

// A small local HTTP server for the few Catalyst API calls this repo makes, so that the tests
// run the real @zcatalyst packages without a Catalyst project. My approximation, not an
// official emulator. It refuses everything it doesn't know.

const http = require('node:http');

const PROJECT = '1000';
const ADMIN = 'fake-admin-credential';

async function startFakeCatalyst() {
  const fake = {
    calls: [],
    cache: new Map(),
    lease: [],               // rows of ZohoTokenLease
    connection: () => ({}),  // what Connections answers
    rawConnection: null,     // or an unparsable reply
    failCacheWrites: false,
    refuse: null,            // (call) => true: answer 429, as Catalyst does under load
    dropAfter: null          // (call) => true: do the work, then break the connection once
  };

  // Only the one SELECT that the code uses. An UPDATE is refused on purpose: it is not a lock.
  function query(sql) {
    const [, key] = /^SELECT lease_owner FROM ZohoTokenLease WHERE lease_key = '([\w-]+)' LIMIT 1$/.exec(sql) || [];
    if (!key) throw Object.assign(new Error('Unknown query'), { status: 400, code: 'INVALID_QUERY' });
    return fake.lease.filter((r) => r.lease_key === key).map((r) => ({ ZohoTokenLease: { lease_owner: r.lease_owner } }));
  }

  function answer(method, path, params, body) {
    if (path === '/connection-details' && method === 'GET') return fake.connection(params.get('connection-link-name'));
    if (path === '/query' && method === 'POST') return query(body.query);
    if (path === '/cache' && method === 'GET') return { cache_value: fake.cache.get(params.get('cacheKey')) ?? null };
    if (path === '/cache' && method === 'PUT') {
      if (fake.failCacheWrites) throw Object.assign(new Error('Cache is down'), { status: 500, code: 'CACHE_DOWN' });
      fake.cache.set(body.cache_name, body.cache_value);
      return body;
    }
    if (path === '/table/ZohoTokenLease/row' && method === 'POST') {
      const [row] = body;
      if (fake.lease.some((r) => r.lease_key === row.lease_key)) {
        throw Object.assign(new Error('Duplicate'), { status: 409, code: 'DUPLICATE_VALUE' });
      }
      fake.lease.push(Object.fromEntries(Object.entries(row).map(([k, v]) => [k, String(v)])));
      return [row];
    }
    throw Object.assign(new Error('Unknown call'), { status: 404, code: 'UNKNOWN_CALL' });
  }

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname.replace(`/baas/v1/project/${PROJECT}`, '');
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined;
    const call = { method: req.method, path, body };
    fake.calls.push(call);
    // Calls overlap: each waits a moment before it reads or writes, in no fixed order.
    await new Promise((resolve) => setTimeout(resolve, Math.random() * 8));
    let status = 200;
    let data;
    try {
      if (!String(req.headers.authorization).includes(ADMIN)) throw Object.assign(new Error('Not admin'), { status: 403, code: 'NO_ACCESS' });
      if (fake.refuse?.(call)) throw Object.assign(new Error('Too many'), { status: 429, code: 'TOO_MANY_REQUESTS' });
      data = answer(req.method, path, url.searchParams, body);
    } catch (err) {
      status = err.status || 500;
      data = { error_code: err.code || 'FAKE_BUG', message: err.message };
    }
    if (fake.dropAfter?.(call)) {
      fake.dropAfter = null;
      return req.socket.destroy();
    }
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(path === '/connection-details' && fake.rawConnection ? fake.rawConnection : JSON.stringify({ data }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  // The SDK reads this variable when it builds the API address.
  process.env.X_ZOHO_CATALYST_CONSOLE_URL = `http://127.0.0.1:${server.address().port}`;
  fake.stop = () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
  return fake;
}

// What Catalyst adds to a request before the function sees it.
const catalystHeaders = {
  'x-zc-projectid': PROJECT,
  'x-zc-project-key': 'local',
  'x-zc-environment': 'Development',
  'x-zc-admin-cred-type': 'token',
  'x-zc-admin-cred-token': ADMIN,
  'x-zc-user-type': 'admin'
};

module.exports = { startFakeCatalyst, catalystHeaders, ADMIN };
