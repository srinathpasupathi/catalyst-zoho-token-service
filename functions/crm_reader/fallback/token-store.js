'use strict';

// Shares one access token between function instances. Used only with TOKEN_SOURCE=refresh_token.

const { randomUUID } = require('node:crypto');
const { zcAuth } = require('@zcatalyst/auth');
const { Cache } = require('@zcatalyst/cache');
const { Datastore } = require('@zcatalyst/datastore');

const ACCOUNT = 'zoho-crm'; // part of the lease key and the cache key

function tokenStore(req) {
  let app;
  // Admin scope: the caller is another program with a service key, not a signed-in user.
  const connect = () => (app ??= zcAuth.init(req, { scope: 'admin' }));
  const segment = async () => new Cache(await connect()).segment(); // the default segment
  return {
    async readToken() {
      const value = await (await segment()).getValue(`token:${ACCOUNT}`);
      return value ? JSON.parse(value) : null;
    },
    async saveToken(token) {
      // Expiry is in hours. The token has its own expiry time inside. update() also adds a new key.
      await (await segment()).update(`token:${ACCOUNT}`, JSON.stringify(token), 1);
    },

    // True for one caller per time slot, across all instances. lease_key is a unique column, so
    // the database picks the winner. A conditional UPDATE is not a lock: don't use one here.
    async takeLease(nowMs, slotMs) {
      const key = `${ACCOUNT}-${Math.floor(nowMs / slotMs)}`;
      const owner = randomUUID();
      const datastore = new Datastore(await connect());
      try {
        await datastore.table('ZohoTokenLease').insertRow({ lease_key: key, lease_owner: owner });
        return true;
      } catch (err) {
        if (err?.code !== 'DUPLICATE_VALUE') throw err;
        // The SDK sends an insert again when the connection breaks, so the duplicate can be
        // our own row. The key is made of a constant and a number, so it's safe in the query.
        const rows = await datastore.executeZCQLQuery(
          `SELECT lease_owner FROM ZohoTokenLease WHERE lease_key = '${key}' LIMIT 1`
        );
        return rows?.[0]?.ZohoTokenLease.lease_owner === owner;
      }
    }
  };
}

module.exports = { tokenStore };
