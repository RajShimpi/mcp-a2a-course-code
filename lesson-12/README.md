# Lesson 12: MCP Authentication with OAuth

Lesson 5's HTTP server let anyone with the URL use it. Here the todo MCP server is protected with OAuth, using the auth toolkit built into the official MCP TypeScript SDK (tested with `@modelcontextprotocol/sdk` 1.32.2 and Express 5.3.0).

```bash
cd mcp-oauth-demo
npm install
npm run build
npm run serve      # terminal 1: http://localhost:3100/mcp
npm run demo       # terminal 2: discovery, the full flow, scopes, and 4 attacks
```

## Files

- `src/server.ts`: the todo server from Lesson 5, plus a scope check in every tool (`todo:read` / `todo:write`) that fails closed
- `src/http-auth.ts`: a demo **authorization server** (client registration, `/authorize`, `/token`) and the **resource server** (`/mcp` behind `requireBearerAuth` with `expectedResource`)
- `src/oauth-demo.ts`: the SDK client flow (`OAuthClientProvider`), plus raw OAuth requests for the attacks

## What the demo shows

| Test | Result |
|---|---|
| No token | **401**, `WWW-Authenticate` points to the protected-resource metadata |
| Full flow (register, authorize, PKCE, token, call) | `add_todo` works |
| Token with only `todo:read` | `list_todos` works; `add_todo` returns `isError` "needs the todo:write scope" |
| Garbage token | **401** `invalid_token` |
| Stolen code, wrong PKCE verifier | **400** `invalid_grant` |
| Replayed code | second use **400** |
| Token minted for a different server | **401** "Token was not issued for this resource" |

Note: the SDK client asks for every scope the server advertises (`scopes_supported`), not the scope you configure, and it registers for all of them. The client asks; the server (a user's consent or an admin policy) must decide.

## Not for production

Both roles run in one process, everything is in memory, `/authorize` auto-approves instead of showing a login and consent page, and there is no HTTPS (real OAuth requires it). In production, use a real provider (Auth0, Keycloak, Okta, Entra) as the authorization server and write only the resource-server half. Refresh tokens are implemented but were not tested in the video; check the current MCP authorization spec for edge cases.

## Exercise

Set `ACCESS_TTL_S` to 5 in `http-auth.ts`. In the demo, connect, wait 6 seconds, then call `list_todos` again. What status and message do you get, and what should a real client do next?
