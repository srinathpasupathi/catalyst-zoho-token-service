'use strict';

// A fake Zoho accounts server and CRM on one local port. It follows the public docs:
// 10 token requests in 10 minutes, and 10 active access tokens per refresh token.

const http = require('node:http');

const CLIENT = { id: '1000.FAKECLIENT', secret: 'fake-client-secret', refresh: '1000.fake-refresh.token' };

async function startFakeZoho() {
  const fake = {
    tokenRequests: [],
    crmRequests: [],
    active: [],           // valid access tokens, oldest first
    tokenReply: null,     // answer this instead: { status, body }
    crmReply: null,
    tokenDelayMs: 0,
    issue() {
      const token = `1000.fakeaccess${++count}.${'a'.repeat(32)}`;
      fake.active.push(token);
      if (fake.active.length > 10) fake.active.shift();
      return token;
    }
  };
  let count = 0;

  function token(url, body) {
    const now = Date.now();
    const recent = fake.tokenRequests.filter((r) => r.at > now - 600_000).length;
    fake.tokenRequests.push({ at: now, search: url.search, body: Object.fromEntries(body) });
    if (fake.tokenReply) return fake.tokenReply;
    if (recent >= 10) {
      return { status: 400, body: { error: 'Access Denied', error_description: 'You have made too many requests continuously.' } };
    }
    if (body.get('client_id') !== CLIENT.id) return { status: 200, body: { error: 'invalid_client' } };
    if (body.get('client_secret') !== CLIENT.secret) return { status: 200, body: { error: 'invalid_client_secret' } };
    if (body.get('refresh_token') !== CLIENT.refresh) return { status: 200, body: { error: 'invalid_code' } };
    return { status: 200, body: { access_token: fake.issue(), api_domain: 'https://www.zohoapis.com', token_type: 'Bearer', expires_in: 3600 } };
  }

  function crm(req, url) {
    fake.crmRequests.push({ method: req.method, path: url.pathname + url.search, authorization: req.headers.authorization });
    if (fake.crmReply) return fake.crmReply;
    if (!fake.active.includes(String(req.headers.authorization).replace('Zoho-oauthtoken ', ''))) {
      return { status: 401, body: { code: 'INVALID_TOKEN', message: 'invalid oauth token', status: 'error' } };
    }
    return { status: 200, body: { data: [{ id: '100000000000001', Last_Name: 'Example', Company: 'Example Ltd' }], info: { more_records: false } } };
  }

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const url = new URL(req.url, 'http://localhost');
    const isToken = url.pathname === '/oauth/v2/token' && req.method === 'POST';
    const reply = isToken ? token(url, new URLSearchParams(Buffer.concat(chunks).toString())) : crm(req, url);
    if (isToken && fake.tokenDelayMs) await new Promise((r) => setTimeout(r, fake.tokenDelayMs));
    res.writeHead(reply.status, { 'Content-Type': 'application/json', ...reply.headers });
    res.end(reply.body === undefined ? '' : JSON.stringify(reply.body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${server.address().port}`;
  fake.centres = { us: { accounts: address, api: address } };
  fake.stop = () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
  return fake;
}

module.exports = { startFakeZoho, CLIENT };
