'use strict';

const { AppError } = require('./errors');

// One read-only call: the newest leads. Scope: ZohoCRM.modules.leads.READ
// https://www.zoho.com/crm/developer/docs/api/v8/get-records.html
const PATH = '/crm/v8/Leads?fields=Last_Name,Company&sort_by=Created_Time&sort_order=desc&per_page=5';

// `getAuthorization(rejected)` returns the Authorization header.
async function newestLeads({ api, getAuthorization }) {
  const authorization = await getAuthorization();
  let reply = await get(api + PATH, authorization);
  // A token can stop working early, for example when somebody revokes it. Ask again, and try
  // once more if there's another one. A missing scope is also a 401, and a new token won't fix that.
  if (reply.status === 401 && reply.code !== 'OAUTH_SCOPE_MISMATCH') {
    const other = await getAuthorization(authorization);
    if (other !== authorization) reply = await get(api + PATH, other);
  }
  if (reply.status === 204) return []; // no leads
  if (reply.status === 200 && Array.isArray(reply.body?.data)) {
    return reply.body.data.map((lead) => ({ id: lead.id, last_name: lead.Last_Name, company: lead.Company }));
  }
  if (reply.status === 401 || reply.status === 403) {
    throw new AppError(502, 'crm_refused', `Zoho CRM refused the token (${reply.code}). Check the scopes and ZOHO_DC`);
  }
  if (reply.status === 429) throw new AppError(503, 'crm_limit', 'Zoho CRM is over its API limit', 60);
  throw new AppError(502, 'crm_failed', `Zoho CRM answered ${reply.status} (${reply.code})`);
}

async function get(url, authorization) {
  try {
    const response = await fetch(url, {
      headers: { Authorization: authorization },
      redirect: 'error',
      signal: AbortSignal.timeout(8_000)
    });
    const text = await response.text();
    let body = null;
    try { body = JSON.parse(text); } catch { /* not JSON, or empty */ }
    const code = /^[A-Z_]{1,60}$/.test(String(body?.code)) ? body.code : 'no code';
    return { status: response.status, code, body };
  } catch {
    // The original error isn't passed on: it can quote a header.
    throw new AppError(502, 'crm_unreachable', 'No answer from Zoho CRM');
  }
}

module.exports = { newestLeads };
