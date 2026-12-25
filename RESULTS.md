# Test results

Measured on 25 December 2026 against a real Catalyst project, with Claude Code driving the tests. They are observations from one morning, not a documented guarantee.

No Zoho CRM account, connection or OAuth client was used. Where a test needed Zoho, a stand-in answered. The stand-in shows how this code behaves, not how Zoho does.

## Setup

| | |
|---|---|
| Catalyst environment | Development, India data centre |
| Function | Advanced I/O, stack `node24` |
| Packages | `@zcatalyst/auth` 1.0.1, `@zcatalyst/connections` 1.0.0, `@zcatalyst/cache` 1.0.0, `@zcatalyst/datastore` 1.0.0 |
| Table | `ZohoTokenLease`, columns as in the README. App User permissions were left at the default |
| Data | Made up. The functions were deleted afterwards |

Other tests ran in the same project at the same time.

## The endpoint

```bash
curl -H "x-service-key: $KEY" "$URL/leads"
```

| Request | Answer |
|---|---|
| `/`, `/leads`, `/token`, `/credentials` without a key, and `POST /leads` without a key | 401 |
| `/leads` with a wrong key, or with the key in the URL | 401 |
| `/`, `/token`, `/credentials` with the key | 404 |
| `POST /leads` with the key | 405 |
| `/leads`, but the connection doesn't exist | 502, see below |
| `TOKEN_SOURCE=refresh_token` without the secrets | 500 `{"error":"internal_error"}` |
| `ZOHO_DC=uk` | 500 `{"error":"internal_error"}` |

```text
{"error":"bad_connection","message":"Catalyst gave no credentials (INTERNAL_SERVER_ERROR). Check that the connection exists and is active"}
```

The first version answered this with a plain 500, which told nobody what to fix.

## Who may refresh

A temporary function started 20 calls to `takeLease` together with `Promise.all`. All 20 were running at the same time in every round.

| Run | Winners in 6 rounds |
|---|---|
| 1 | 1, 1, 1, 1, 1, 1 |
| 2 | 1, 1, 1, 1, 1, 1 |
| 3 | 1, 1, 1, 1, 1, 1 |
| 4 | 1, 1, 1, 1, 1, 1 |

## The whole fallback

The same temporary function made 20 separate handlers, like 20 function instances. They shared only Catalyst Cache and the Data Store. The stand-in for the Zoho accounts server and CRM ran on a local port inside the function and took 150 ms per answer. The clock was moved forward between the steps.

| 20 requests at once | Answers | Token requests |
|---|---|---|
| No token yet | 20 times 200 | 1 |
| Token in the cache | 20 times 200 | 0 |
| The token was revoked | 20 times 200 | 1 |
| The token is nearly expired | 20 times 200 | 1 |
| Zoho refuses the refresh token | one 502 `invalid_code`, 19 times 503 with `Retry-After: 75` | 1 |
| The same again, in the same 75 seconds | 20 times 503 | 0 |

The final version gave these numbers in 3 of 3 runs. Every reply and every log line was searched for the tokens and the made-up secrets: none found. The log lines were caught inside the function, not read back from the Catalyst console.

One run of an earlier version had two plain 500 answers, because Catalyst refused two SDK calls with `TOO_MANY_REQUESTS`. Since then, a refused read doesn't end the waiting, and the caller gets a 503 with `Retry-After` instead of a 500. That change was tested locally. Catalyst didn't refuse a call in the live runs after it.

## Not tested

- A working connection, the CRM call, a real token refresh, and Zoho's limits.
- Production, other data centres, and what a signed-in App User can reach.
- Lost connections and broken SDK replies are covered by local tests only.
