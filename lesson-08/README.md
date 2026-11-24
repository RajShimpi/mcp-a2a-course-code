# Lesson 8: Authentication for A2A

The Flight Agent from Lessons 6 and 7, now protected by a bearer token. The **Agent Card stays public** (discovery must work before you have credentials) and the **work endpoint needs a token**. The Personal Assistant sends the token on every call.

You need the todo MCP server from Lesson 5 next to this folder, built, because the assistant starts it:

```text
your-folder/
  todo-mcp/    (lesson-05: npm install && npm run build)
  a2a-demo/    (this folder)
```

```bash
cd a2a-demo
npm install
npm run check
```

## Turn auth on

`AGENT_TOKEN` switches it on. Unset means open (local learning only). The token below is a demo value; never commit a real one.

```bash
AGENT_TOKEN=demo-token-123 npm run agent      # terminal 1
```

## Test it with curl (terminal 2)

```bash
# the card is public on purpose -> 200, and it declares the bearer scheme
curl -s -o /dev/null -w 'card -> HTTP %{http_code}\n' localhost:4001/.well-known/agent-card.json
curl -s localhost:4001/.well-known/agent-card.json | jq '{securitySchemes, securityRequirements}'

# no token -> 401
curl -s -w '\n-> HTTP %{http_code}\n' localhost:4001/a2a/jsonrpc -H 'content-type: application/json' -H 'A2A-Version: 1.0' -d @request1.json

# wrong token -> 401
curl -s -w '\n-> HTTP %{http_code}\n' localhost:4001/a2a/jsonrpc -H 'content-type: application/json' -H 'A2A-Version: 1.0' -H 'Authorization: Bearer wrong-token' -d @request1.json

# right token -> the agent answers
curl -s localhost:4001/a2a/jsonrpc -H 'content-type: application/json' -H 'A2A-Version: 1.0' -H 'Authorization: Bearer demo-token-123' -d @request1.json | jq '.result.task | {state: .status.state, says: .status.message.parts[0].text}'
```

## The assistant

```bash
npm run assistant                               # no token -> fails with 401
AGENT_TOKEN=demo-token-123 npm run assistant    # works
```

## When a server ignores your change

An old process may still be serving the port. Check who is listening:

```bash
ss -ltnp | grep 4001
```

## 401 or 403?

- **401 Unauthorized**: "I don't know who you are" (missing or bad credentials).
- **403 Forbidden**: "I know who you are, but you are not allowed."

## Caveats

One shared secret is the simplest possible scheme. Real systems use signed JWTs or OAuth (tokens that expire, belong to a user and can be revoked), and always HTTPS. Lesson 12 secures the MCP HTTP server with OAuth.

## Exercise

Accept **two** valid tokens at once (for example `AGENT_TOKENS=old-token,new-token`), so you can rotate a token without downtime.
