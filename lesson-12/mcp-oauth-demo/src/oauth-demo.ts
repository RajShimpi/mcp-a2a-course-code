// Drives the OAuth flow against http-auth.ts: discovery, the real client flow, and 3 attacks.
import { createHash, randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";

const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const MCP_URL = `${BASE}/mcp`;
const REDIRECT = "http://localhost:3999/callback"; // nothing listens here; we read the redirect ourselves
const text = (r: unknown) => (r as { content: { text: string }[] }).content[0].text;
const heading = (s: string) => console.log(`\n=== ${s} ===`);

// ---------- A. a client-side OAuth "wallet" the SDK drives for us ----------
class DemoOAuthProvider implements OAuthClientProvider {
  authCode?: string;
  private info?: OAuthClientInformationMixed;
  private tok?: OAuthTokens;
  private verifier?: string;
  private expectedState?: string;
  constructor(private scope: string) {}

  get redirectUrl() { return REDIRECT; }
  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: `demo-client (${this.scope})`,
      redirect_uris: [REDIRECT],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none", // a "public client": it can't keep a secret, so PKCE protects it
      scope: this.scope,
    };
  }
  state() { this.expectedState = randomBytes(16).toString("hex"); return this.expectedState; }
  clientInformation() { return this.info; }
  saveClientInformation(i: OAuthClientInformationMixed) { this.info = i; }
  tokens() { return this.tok; }
  saveTokens(t: OAuthTokens) { this.tok = t; }
  saveCodeVerifier(v: string) { this.verifier = v; }
  codeVerifier() { if (!this.verifier) throw new Error("no code verifier"); return this.verifier; }

  // A real client opens the user's BROWSER here. We play the browser: follow the redirect by hand.
  async redirectToAuthorization(url: URL) {
    const res = await fetch(url, { redirect: "manual" });
    const back = new URL(res.headers.get("location") ?? "");
    if (back.searchParams.get("state") !== this.expectedState) throw new Error("state mismatch (possible CSRF)");
    this.authCode = back.searchParams.get("code") ?? undefined;
  }
}

async function connect(scope: string) {
  const provider = new DemoOAuthProvider(scope);
  const mk = () => new StreamableHTTPClientTransport(new URL(MCP_URL), { authProvider: provider });
  const first = mk();
  try {
    await new Client({ name: "demo", version: "1" }).connect(first); // 401 -> discovery -> register -> authorize
  } catch (e) {
    if (!(e instanceof UnauthorizedError)) throw e; // expected: "go authorize"
  }
  if (!provider.authCode) throw new Error("did not get an authorization code");
  await first.finishAuth(provider.authCode); // code + PKCE verifier -> tokens
  const client = new Client({ name: "demo", version: "1" });
  await client.connect(mk()); // now the SDK attaches the Bearer token automatically
  return { client, provider };
}

// ---------- B. raw OAuth helpers, used for the attacks ----------
const b64url = (b: Buffer) => b.toString("base64url");
async function rawRegister(scope: string) {
  const r = await fetch(`${BASE}/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "raw", redirect_uris: [REDIRECT], grant_types: ["authorization_code"], response_types: ["code"], token_endpoint_auth_method: "none", scope }),
  });
  return (await r.json()) as { client_id: string };
}
async function rawAuthorize(clientId: string, scope: string, resource: string) {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const u = new URL(`${BASE}/authorize`);
  for (const [k, v] of Object.entries({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", scope, state: "s", resource }))
    u.searchParams.set(k, v);
  const res = await fetch(u, { redirect: "manual" });
  const code = new URL(res.headers.get("location") ?? "").searchParams.get("code")!;
  return { code, verifier };
}
async function rawToken(clientId: string, code: string, verifier: string, resource: string) {
  const r = await fetch(`${BASE}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: REDIRECT, client_id: clientId, resource }),
  });
  return { status: r.status, body: (await r.json()) as Record<string, string> };
}
const callMcp = (token?: string) =>
  fetch(MCP_URL, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });

// ================= run =================
heading("1. DISCOVERY: how a client learns what to do");
const noToken = await callMcp();
console.log("POST /mcp with no token ->", noToken.status);
console.log("WWW-Authenticate:", noToken.headers.get("www-authenticate"));
const prm = (await (await fetch(`${BASE}/.well-known/oauth-protected-resource/mcp`)).json()) as Record<string, unknown>;
console.log("protected-resource metadata:", JSON.stringify({ resource: prm.resource, authorization_servers: prm.authorization_servers, scopes_supported: prm.scopes_supported }));
const asm = (await (await fetch(`${BASE}/.well-known/oauth-authorization-server`)).json()) as Record<string, unknown>;
console.log("authorization-server metadata:", JSON.stringify({ authorization_endpoint: asm.authorization_endpoint, token_endpoint: asm.token_endpoint, registration_endpoint: asm.registration_endpoint, code_challenge_methods_supported: asm.code_challenge_methods_supported }));

heading("2. FULL FLOW: client with scopes 'todo:read todo:write'");
const rw = await connect("todo:read todo:write");
console.log("tools:", (await rw.client.listTools()).tools.map((t) => t.name).join(", "));
console.log("add_todo ->", text(await rw.client.callTool({ name: "add_todo", arguments: { task: "OAuth works" } })));
console.log("list_todos ->", text(await rw.client.callTool({ name: "list_todos", arguments: {} })));
await rw.client.close();

heading("3a. WHO DECIDES SCOPE? SDK client that 'asked' for only todo:read");
{
  const c = await connect("todo:read");
  console.log("scope the token actually carries:", JSON.stringify(c.provider.tokens()?.scope));
  console.log("-> the SDK client requests every scope the server advertises, and this demo server approved it.");
  await c.client.close();
}

heading("3b. SCOPES ENFORCED: a token that genuinely has only 'todo:read'");
{
  const reg = await rawRegister("todo:read");
  const { code, verifier } = await rawAuthorize(reg.client_id, "todo:read", MCP_URL);
  const tok = await rawToken(reg.client_id, code, verifier, MCP_URL);
  console.log("token scope:", JSON.stringify(tok.body.scope));
  const ro = new Client({ name: "ro", version: "1" });
  await ro.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), { requestInit: { headers: { Authorization: `Bearer ${tok.body.access_token}` } } }));
  console.log("list_todos ->", text(await ro.callTool({ name: "list_todos", arguments: {} })).replaceAll("\n", " | "));
  const denied = await ro.callTool({ name: "add_todo", arguments: { task: "sneaky write" } });
  console.log("add_todo   -> isError =", denied.isError, "|", text(denied));
  await ro.close();
}

heading("4. ATTACK: garbage token");
const bad = await callMcp("not-a-real-token");
console.log("status", bad.status, "|", bad.headers.get("www-authenticate")?.split(",")[0], "|", JSON.stringify(await bad.json()));

heading("5. ATTACK: stolen authorization code, but the attacker lacks the PKCE verifier");
{
  const c = await rawRegister("todo:read");
  const { code, verifier } = await rawAuthorize(c.client_id, "todo:read", MCP_URL);
  const wrong = await rawToken(c.client_id, code, b64url(randomBytes(32)), MCP_URL);
  console.log("exchange with WRONG verifier ->", wrong.status, JSON.stringify(wrong.body));
  const retry = await rawToken(c.client_id, code, verifier, MCP_URL);
  console.log("then the real client retries with the RIGHT verifier ->", retry.status, retry.body.error ?? "(token issued)");
}

heading("6. ATTACK: replaying a code that was already used");
{
  const c = await rawRegister("todo:read");
  const { code, verifier } = await rawAuthorize(c.client_id, "todo:read", MCP_URL);
  const first = await rawToken(c.client_id, code, verifier, MCP_URL);
  const again = await rawToken(c.client_id, code, verifier, MCP_URL);
  console.log("first use ->", first.status, "| second use ->", again.status, JSON.stringify(again.body));
}

heading("7. ATTACK: token minted for a DIFFERENT server, replayed here");
{
  const c = await rawRegister("todo:read");
  const other = `${BASE}/some-other-server`;
  const { code, verifier } = await rawAuthorize(c.client_id, "todo:read", other);
  const t = await rawToken(c.client_id, code, verifier, other);
  console.log("token issued for:", other, "->", t.status);
  const used = await callMcp(t.body.access_token);
  console.log("using it at /mcp ->", used.status, JSON.stringify(await used.json()));
}
