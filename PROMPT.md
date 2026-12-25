# The prompt

Open this folder in Claude Code, Codex or Cursor, fill in the last line, and paste this:

```text
Set up this repo in my own Catalyst project, so my functions can call Zoho APIs. Read README.md and AGENTS.md first.

1. Check that I have Node 22 or later, and that the Catalyst CLI is installed and logged in.
   If not, tell me what to run and wait.
2. Run `npm run setup` and `npm test`. Stop if a test fails.
3. Show me my Catalyst projects and ask which one to use. Don't pick one for me.
4. Run `catalyst init` for that project. Keep the existing catalyst.json and functions folder.
5. Tell me how to create the Zoho CRM connection in the console, with read-only scopes. I'll do the sign-in.
   Ask me for the Connection Link Name and for the data centre of my CRM account.
   Use the refresh token fallback only if I say that I can't use Connections. Otherwise you may delete
   functions/crm_reader/fallback, its tests, and the cache and datastore packages.
6. Copy functions/crm_reader/catalyst-config.example.json to catalyst-config.json in the same folder and
   fill it in. Put a new random value in SERVICE_KEY. Don't print it and don't commit it.
7. If I describe another Zoho call below, add it next to crm.js, with a test. Keep it read-only unless I say
   otherwise, check the call in Zoho's API docs, and tell me which scope it needs.
8. Show me what will be deployed and ask before you deploy.
   Then run `catalyst deploy --only functions:crm_reader`.
9. Call the function once. Show me the result, but never a token or a key.

The Zoho call I need: <write it here, or "only the example">
```
