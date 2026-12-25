# Zoho token service on Catalyst by Zoho

How to call Zoho APIs from [Catalyst by Zoho](https://catalyst.zoho.com/) functions with a valid OAuth access token: use Catalyst Connections, and only if you can't, the refresh token fallback in this repo.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**About Catalyst by Zoho:** it is an [agent-ready, full-stack cloud](https://catalyst.zoho.com/). One project brings front-end hosting, functions, app hosting, databases, file storage, sign-in, jobs, events and AI services. Coding agents can work with it through [agent skills](https://catalyst.zoho.com/catalyst-agent-skills.html), an [MCP server](https://docs.catalyst.zoho.com/en/ai-toolkit/catalyst-mcp-server/overview/) and a [CLI mode without prompts](https://docs.catalyst.zoho.com/en/ai-toolkit/ni-cli/motivation/).

**Not tested against real Zoho services.** No Zoho CRM account, connection or OAuth client was used. So a successful reply from Connections, the CRM call and a real token refresh are untested. The parts that run on Catalyst itself were tested live. See [Status](#status).

## Use Connections. You may not need this repo

[Catalyst Connections](https://docs.catalyst.zoho.com/en/cloud-scale/help/connections/introduction/) already does this job. You sign in to Zoho CRM once in the console, and Catalyst [produces the tokens that keep the connection live](https://docs.catalyst.zoho.com/en/cloud-scale/help/connections/establish-default-connection/). There's no table, no cache and no refresh code. In your function, this is all you need:

```js
const { zcAuth } = require('@zcatalyst/auth');
const { Connections } = require('@zcatalyst/connections');

const app = await zcAuth.init(req, { scope: 'admin' });
const { headers } = await new Connections(app).getConnectionCredentials('zoho_crm_read');
const response = await fetch('https://www.zohoapis.com/crm/v8/Leads?fields=Last_Name', { headers });
```

If that's enough for you, copy those lines and stop here. The repo adds two things:

- **A small function around those lines**, with a key check, errors that don't leak tokens, and the right API domain for each data centre.
- **A fallback**, in `functions/crm_reader/fallback/`, for when you have a refresh token and can't use Connections. It shares one access token between all function instances and stays under Zoho's limit. If you use Connections, delete that folder.

## How it fits together

```text
your program --x-service-key--> functions/crm_reader  GET /leads
                                   |
                                   +--> Connections                  (default)
                                   |      or
                                   |    refresh token                (fallback)
                                   |      Cache: the shared token
                                   |      Data Store: who may refresh
                                   |
                                   +--> Zoho CRM: GET /crm/v8/Leads
```

| File | What's in it |
| --- | --- |
| `app.js` | the route, the key check and the replies |
| `from-connection.js` | the default way to get a token |
| `crm.js` | the CRM call, and a second try with a new token |
| `data-centres.js` | accounts servers and API domains |
| `errors.js` | what may be logged |
| `catalyst.js` | the Connections call |
| `fallback/from-refresh-token.js` | the token request and the waiting |
| `fallback/token-store.js` | Cache and Data Store |

There's no endpoint that hands out a token, on purpose. Put your Zoho calls next to `crm.js` instead, and return only the data that the caller needs.

## Set it up

The quickest way is to open the repo in Claude Code, Codex or Cursor and paste the prompt from [PROMPT.md](PROMPT.md).

To do it yourself, you need Node.js 22 or later (I use 24), a Catalyst project, and the Catalyst CLI (`npm install -g zcatalyst-cli`, then `catalyst login`).

1. Link the folder to your project. It keeps the existing `catalyst.json`. The project ID is in the [General settings](https://docs.catalyst.zoho.com/en/getting-started/set-up-a-catalyst-project/general-settings/) of your project, and the org ID is part of the [console URL](https://docs.catalyst.zoho.com/en/getting-started/catalyst-organizations/).

   ```bash
   catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
   ```

2. In the console, open **CloudScale > Connections** and create a connection with the default service **Zoho CRM** ([docs](https://docs.catalyst.zoho.com/en/cloud-scale/help/connections/establish-default-connection/)). Choose only the scope `ZohoCRM.modules.leads.READ`. Note the **Connection Link Name**. You can't change the scopes later.

3. Copy the config file. Git ignores the copy.

   ```bash
   cp functions/crm_reader/catalyst-config.example.json functions/crm_reader/catalyst-config.json
   ```

   | Variable | Value |
   | --- | --- |
   | `SERVICE_KEY` | a long random value, for example from `openssl rand -hex 32` |
   | `ZOHO_DC` | where the CRM account lives: `us`, `eu`, `in`, `au`, `jp`, `ca`, `sa`, `ae` or `cn` |
   | `TOKEN_SOURCE` | `connection` |
   | `CONNECTION_NAME` | the Connection Link Name |

4. Test and deploy. The deploy prints the function's URL.

   ```bash
   npm run setup
   npm test
   catalyst deploy --only functions:crm_reader
   ```

5. Call it.

   ```bash
   curl -H "x-service-key: YOUR_SERVICE_KEY" https://YOUR_PROJECT_DOMAIN/server/crm_reader/leads
   ```

   ```json
   { "leads": [{ "id": "100000000000001", "last_name": "Example", "company": "Example Ltd" }] }
   ```

The key is for calls between servers. Don't put it in a web page. Anyone who has it can read your five newest leads.

## When Connections doesn't fit

You may already have a refresh token, for example from a [self client](https://www.zoho.com/developer/oauth/self-client/authorization-code-flow.html), and want to keep using it. Then set `TOKEN_SOURCE` to `refresh_token`, and add `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET` and `ZOHO_REFRESH_TOKEN` to the config file.

You also need a table called `ZohoTokenLease` in **CloudScale > Data Store**:

| Column | Type | Mandatory | Unique |
| --- | --- | --- | --- |
| `lease_key` | Var Char | yes | **yes** |
| `lease_owner` | Var Char | yes | no |

Clear all permissions of the **App User** role for this table ([docs](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/scopes-and-permissions/)). The function uses admin scope. The token goes into the default segment of Catalyst Cache.

This is why the fallback needs more than a `fetch`:

- Zoho allows [10 access token requests in 10 minutes](https://www.zoho.com/developer/oauth/token-limits.html).
- It also limits the active access tokens per refresh token. One more makes the oldest one invalid. The docs disagree on the number: [10 in the Zoho OAuth docs](https://www.zoho.com/developer/oauth/token-limits.html), [15 in the CRM docs](https://www.zoho.com/crm/developer/docs/api/v8/token-validity.html). This code never needs more than two or three.
- An access token works for [one hour](https://www.zoho.com/developer/oauth/web-server-apps/refresh-access-token.html).
- Function instances don't share memory. If each one refreshed for itself, a busy minute could use up the 10 requests.

So the token is shared through Catalyst Cache. To refresh it, an instance first inserts a row for the current 75-second slot. `lease_key` is unique, so one insert succeeds. The others wait up to 6 seconds for the new token, then answer 503 with `Retry-After`. A failed refresh uses up its slot too. That makes at most 9 requests in any 10 minutes. Other programs that use the same client count towards the same limit, and this code can't see them.

## Things that can catch you out

- **A conditional UPDATE is not a lock.** Use an insert into a unique column, as the fallback does with `lease_key`. Measured on 25 December 2026 in the Development environment: of 20 overlapping inserts with the same key, one succeeded in every round. That's an observation, not a documented guarantee.
- **A missing connection looks like a server error.** On the same day, asking for a connection that doesn't exist gave `INTERNAL_SERVER_ERROR` with status 500. If you see that code, check `CONNECTION_NAME` first.
- **Catalyst limits how many calls run at once.** With 20 callers at the same moment, some SDK calls were refused with `TOO_MANY_REQUESTS` in one run. The function then answers 503 with `Retry-After`, so callers should try again.
- **`invalid_client` often means the wrong data centre.** Zoho's docs list a wrong accounts server as [the first reason](https://www.zoho.com/developer/oauth/web-server-apps/refresh-access-token.html) for it. The client secret can also differ per data centre.
- **Some places aren't in the list.** Zoho's [public server list](https://accounts.zoho.com/oauth/serverinfo) also has the UK and others, but I found no public page with their API domains. Use the `api_domain` from a token reply and add a line to `data-centres.js`.
- **Connections doesn't say when a token expires.** The reply has only `headers` and `parameters`. So the code asks for every request and keeps nothing.
- **A 401 isn't always an old token.** A missing scope is a 401 as well, with the code `OAUTH_SCOPE_MISMATCH`. A new token doesn't help, so the code doesn't ask for one.
- **Error objects can carry tokens.** When `zcAuth.init` fails, the error can contain all request headers. When the SDK can't parse a reply, it puts the whole reply in the error message. And `fetch` quotes a header value it doesn't like. Never log a whole error here.
- **No refresh token in the reply?** For server-based apps, Zoho sends one only if you passed `access_type=offline` in the authorization request ([docs](https://www.zoho.com/developer/oauth/web-server-apps/get-access-token.html)). With the client credentials flow you [never get one](https://www.zoho.com/developer/oauth/self-client/overview.html).
- **The fallback needs Catalyst Cache.** If the token can't be saved there, one request per 75 seconds works and the others get a 503.
- **The fallback leaves small rows behind**, one per refresh, so about 25 a day under steady use. Delete old ones when you like.
- **People with access to your project can read the secrets**, in the function's settings and, with the fallback, in the cache.
- **On Node 20, npm quietly installs an old SDK.** `npm install @zcatalyst/auth` gives you 0.0.4 instead of 1.0.1, because the 1.x packages ask for Node 22 or later. This repo pins the exact versions and runs on the `node24` stack.
- **A deploy replaces all environment variables** with the ones in `catalyst-config.json`. Keep the file complete.
- **Always pass the app to the service class**, so calls run with the scope you chose.

## When not to use this

- Each of your customers connects their own Zoho account. This repo handles one account. You'd need to store a refresh token for each customer, and the location Zoho sends back with it.
- Your code runs outside Catalyst. The Connections SDK [works only inside Catalyst services](https://docs.catalyst.zoho.com/en/sdk/javascript/v1/cloudscale/connections/get-auth-credentials/).
- You want to react to changes in CRM. A webhook or [Catalyst Signals](https://docs.catalyst.zoho.com/en/signals/) fits better than asking again and again.

## Status

Tested on 25 December 2026.

- **Live, in the Development environment** (India data centre, stack `node24`): every route without a key and with a wrong key, the 404 and 405 answers, a connection that doesn't exist, and missing settings. For the fallback, 20 overlapping callers against a stand-in for Zoho inside the function: one token request each time, for a first token, a revoked one, an expiring one and a failed refresh. No reply and no log line had a token in it. The numbers are in [RESULTS.md](RESULTS.md).
- **Only locally**, with 32 automated tests on Node.js 24: broken SDK replies, lost connections, a cache that fails, hanging calls and the documented Zoho errors. The tests run the real `@zcatalyst` packages against a small fake Catalyst API and a fake Zoho server in `test/`, both written from the public docs.
- **Not tested:** anything with a real Zoho account. That includes a working connection, the CRM call, a real token refresh and Zoho's limits. When you set it up, first check that your connection returns an `Authorization` header, because the code only assumes that. Production, other data centres and the table's App User permissions weren't tested either.

## Limits

Limits of Catalyst itself that this repo mentions are defaults or what one test project showed, not fixed ceilings. Catalyst support can raise soft limits on request: write to support@zohocatalyst.com with your project, the limit and the number you need. See [Catalyst limits and how to raise them](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

## Related examples

- [catalyst-crm-duplicate-phone-check](https://github.com/srinathpasupathi/catalyst-crm-duplicate-phone-check): find Zoho CRM records that share a phone number
- [catalyst-stripe-to-zoho-books](https://github.com/srinathpasupathi/catalyst-stripe-to-zoho-books): record Stripe payments and refunds once in Zoho Books
- [catalyst-api-keys](https://github.com/srinathpasupathi/catalyst-api-keys): add API keys and rate limits to an API
- [catalyst-feature-flags](https://github.com/srinathpasupathi/catalyst-feature-flags): switch features on for some users without a deployment

All examples, sorted by what you want to build: [catalyst-examples](https://github.com/srinathpasupathi/catalyst-examples).

## License

MIT
