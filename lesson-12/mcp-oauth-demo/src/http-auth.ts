// OAuth-protected MCP server over Streamable HTTP.
//
// In ONE process (for learning) this plays TWO roles that are normally separate:
//   1. AUTHORIZATION SERVER: registers clients, runs /authorize and /token, issues tokens.
//      (In production you'd use Auth0 / Keycloak / Entra / Okta and NOT write this part.)
//   2. RESOURCE SERVER: the /mcp endpoint. It only checks tokens; it never issues them.
//
// Demo shortcuts (NOT for production): in-memory storage, and /authorize auto-approves
// instead of showing a login + consent page.
import express from "express";
import { randomBytes } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { InvalidGrantError, InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { AuthorizationParams, OAuthServerProvider } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { OAuthClientInformationFull, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { createServer } from "./server.js";

const PORT = Number(process.env.PORT ?? 3100);
const BASE = new URL(process.env.PUBLIC_URL ?? `http://localhost:${PORT}`);
const MCP_URL = new URL("/mcp", BASE); // the "resource" tokens must be issued for
const SCOPES = ["todo:read", "todo:write"];
const ACCESS_TTL_S = 3600;

// ---------------- 1. the authorization server's brain ----------------
type CodeRecord = { clientId: string; params: AuthorizationParams; expiresAt: number };
type RefreshRecord = { clientId: string; scopes: string[]; resource?: URL };

class DemoProvider implements OAuthServerProvider {
  private clients = new Map<string, OAuthClientInformationFull>();
  private codes = new Map<string, CodeRecord>();
  private tokens = new Map<string, AuthInfo>();
  private refresh = new Map<string, RefreshRecord>();

  // Who is allowed to ask for tokens? Anyone who registers (Dynamic Client Registration).
  clientsStore: OAuthRegisteredClientsStore = {
    getClient: (id) => this.clients.get(id),
    registerClient: (client) => {
      const full = client as OAuthClientInformationFull;
      this.clients.set(full.client_id, full);
      console.error(`[auth] registered client "${full.client_name}" (${full.client_id.slice(0, 8)})`);
      return full;
    },
  };

  // Step 1 of the flow. A real server shows login + consent here. We auto-approve.
  async authorize(client: OAuthClientInformationFull, rawParams: AuthorizationParams, res: express.Response) {
    // THE CLIENT ASKS, THE SERVER DECIDES. We grant only scopes the client registered for.
    // CAUTION: with OPEN Dynamic Client Registration a client chooses its own registered scope
    // (the SDK client registers for everything the server advertises), so this cap alone proves
    // nothing. The real decision belongs to the logged-in USER's consent screen or admin policy.
    const allowed = (client.scope ?? "").split(" ").filter(Boolean);
    const granted = (rawParams.scopes ?? []).filter((s) => allowed.includes(s));
    const params = { ...rawParams, scopes: granted };

    const code = randomBytes(24).toString("hex");
    this.codes.set(code, { clientId: client.client_id, params, expiresAt: Date.now() + 60_000 }); // 60s life
    const back = new URL(params.redirectUri);
    back.searchParams.set("code", code);
    if (params.state) back.searchParams.set("state", params.state); // echo state so the client can detect CSRF
    console.error(`[auth] approved ${client.client_name}: scopes=[${(params.scopes ?? []).join(" ")}] resource=${params.resource}`);
    res.redirect(back.toString());
  }

  // The PKCE challenge the client committed to up front.
  async challengeForAuthorizationCode(_client: OAuthClientInformationFull, code: string) {
    const rec = this.codes.get(code);
    if (!rec) throw new InvalidGrantError("Unknown or expired authorization code");
    return rec.params.codeChallenge;
  }

  // Step 2: swap the one-time code for tokens. (The SDK has already verified the PKCE verifier.)
  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    code: string,
    _verifier?: string,
    redirectUri?: string
  ): Promise<OAuthTokens> {
    const rec = this.codes.get(code);
    this.codes.delete(code); // SINGLE USE: delete before anything else can fail
    if (!rec || rec.clientId !== client.client_id || rec.expiresAt < Date.now()) {
      throw new InvalidGrantError("Invalid, expired, or already-used authorization code");
    }
    if (redirectUri && redirectUri !== rec.params.redirectUri) throw new InvalidGrantError("redirect_uri mismatch");
    return this.issue(client.client_id, rec.params.scopes ?? [], rec.params.resource);
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string): Promise<OAuthTokens> {
    const rec = this.refresh.get(refreshToken);
    this.refresh.delete(refreshToken); // ROTATE: each refresh token works once
    if (!rec || rec.clientId !== client.client_id) throw new InvalidGrantError("Invalid refresh token");
    return this.issue(rec.clientId, rec.scopes, rec.resource);
  }

  // Used by the resource server's guard on EVERY request to /mcp.
  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const info = this.tokens.get(token);
    if (!info) throw new InvalidTokenError("Unknown token");
    return info;
  }

  private issue(clientId: string, scopes: string[], resource?: URL): OAuthTokens {
    const access = randomBytes(32).toString("hex");
    const refresh = randomBytes(32).toString("hex");
    this.tokens.set(access, {
      token: access,
      clientId,
      scopes,
      expiresAt: Math.floor(Date.now() / 1000) + ACCESS_TTL_S,
      resource, // the AUDIENCE: which server this token is for
    });
    this.refresh.set(refresh, { clientId, scopes, resource });
    return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_S, scope: scopes.join(" "), refresh_token: refresh };
  }
}

const provider = new DemoProvider();
const app = express();

// Serves: /authorize, /token, /register, /.well-known/oauth-authorization-server,
// and /.well-known/oauth-protected-resource/mcp (the discovery documents).
app.use(
  mcpAuthRouter({
    provider,
    issuerUrl: BASE,
    baseUrl: BASE,
    scopesSupported: SCOPES,
    resourceName: "Todo MCP Server",
    resourceServerUrl: MCP_URL,
  })
);

// ---------------- 2. the resource server (the MCP endpoint) ----------------
const guard = requireBearerAuth({
  verifier: provider,
  expectedResource: MCP_URL, // reject tokens minted for some OTHER server
  resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(MCP_URL), // tells clients where to start
});

app.post("/mcp", express.json(), guard, async (req, res) => {
  // `guard` already verified the token and set req.auth, which flows to each tool as extra.authInfo.
  const server = createServer({ enforceScopes: true });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    transport.close();
    server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) res.status(500).json({ error: "internal error" });
  }
});
app.all("/mcp", (_req, res) => {
  res.status(405).set("Allow", "POST").json({ error: "use POST" });
});

// Bind to localhost only: this demo has no TLS. Real OAuth REQUIRES HTTPS.
app.listen(PORT, "127.0.0.1", () => console.error(`[todo-oauth] ${MCP_URL.href}  (issuer ${BASE.href})`));
