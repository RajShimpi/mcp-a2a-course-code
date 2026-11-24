// A file-helper MCP server that uses the three "server asks the client" features:
//   SAMPLING     -> ask the client's LLM to think        (summarize_note)
//   ROOTS        -> ask which folders we may touch       (list_files, read_file, delete_file)
//   ELICITATION  -> ask the human a question mid-task    (delete_file)
//
// Every feature is OPTIONAL for a client. We must check what the client supports and degrade safely.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, sep } from "node:path";

const mcp = new McpServer({ name: "file-helper", version: "1.0.0" });
const low = mcp.server; // the low-level Server: this is where createMessage / elicitInput / listRoots live

const ok = (text: string) => ({ content: [{ type: "text" as const, text }] });
const fail = (text: string) => ({ isError: true, content: [{ type: "text" as const, text }] });

// ---------- ROOTS: the boundary the user gave us ----------
async function allowedRoots(): Promise<string[] | undefined> {
  if (!low.getClientCapabilities()?.roots) return undefined; // client doesn't do roots
  const { roots } = await low.listRoots();
  return roots.filter((r) => r.uri.startsWith("file://")).map((r) => realpathSync(fileURLToPath(r.uri)));
}

// Resolve a user-supplied path and PROVE it is inside a root. Fails closed.
async function safePath(input: string): Promise<{ path: string } | { error: string }> {
  const roots = await allowedRoots();
  if (!roots) return { error: "Refusing: the client did not provide any roots, so I have no safe place to work." };
  if (roots.length === 0) return { error: "Refusing: the client's root list is empty." };
  let real: string;
  try {
    // realpath resolves "..", symlinks, etc. BEFORE we compare, so tricks like ../../etc don't work.
    real = realpathSync(resolve(roots[0], input));
  } catch {
    return { error: `Not found: ${input}` };
  }
  const inside = roots.some((r) => real === r || real.startsWith(r + sep));
  return inside ? { path: real } : { error: `Refusing: "${input}" is outside the allowed folders.` };
}

mcp.registerTool(
  "list_files",
  { description: "List files in the user's allowed folder (a 'root')", annotations: { readOnlyHint: true } },
  async () => {
    const roots = await allowedRoots();
    if (!roots?.length) return fail("No roots available from the client.");
    return ok(roots.map((r) => `${r}:\n` + readdirSync(r).map((f) => `  ${f}`).join("\n")).join("\n"));
  }
);

mcp.registerTool(
  "read_file",
  {
    description: "Read a text file inside the allowed folder",
    inputSchema: { path: z.string().min(1).max(300) },
    annotations: { readOnlyHint: true },
  },
  async ({ path }) => {
    const p = await safePath(path);
    if ("error" in p) return fail(p.error);
    if (!statSync(p.path).isFile()) return fail("Not a file.");
    return ok(readFileSync(p.path, "utf8").slice(0, 2000));
  }
);

// ---------- SAMPLING: borrow the client's LLM ----------
mcp.registerTool(
  "summarize_note",
  {
    description: "Summarize a note in one sentence",
    inputSchema: { text: z.string().min(1).max(5000) },
    annotations: { readOnlyHint: true },
  },
  async ({ text }) => {
    if (!low.getClientCapabilities()?.sampling) {
      return fail("This client doesn't support sampling, so I can't summarize. (I have no LLM of my own.)");
    }
    // We send a request to the CLIENT; the client's own LLM answers (and the client can show the user / refuse).
    const result = await low.createMessage({
      systemPrompt: "You write one-sentence summaries. Reply with the sentence only.",
      messages: [{ role: "user", content: { type: "text", text: `Summarize:\n\n${text}` } }],
      maxTokens: 100,
    });
    return ok(result.content.type === "text" ? `(by ${result.model}) ${result.content.text}` : "Unexpected non-text reply.");
  }
);

// ---------- ELICITATION: ask the human before something irreversible ----------
mcp.registerTool(
  "delete_file",
  {
    description: "Permanently delete a file in the allowed folder. Asks the user to confirm first.",
    inputSchema: { path: z.string().min(1).max(300) },
    annotations: { destructiveHint: true },
  },
  async ({ path }) => {
    const p = await safePath(path);
    if ("error" in p) return fail(p.error);

    // FAIL CLOSED: no way to ask the human => no deletion.
    if (!low.getClientCapabilities()?.elicitation) {
      return fail("Refusing to delete: this client can't ask the user to confirm.");
    }
    const answer = await low.elicitInput({
      message: `Permanently delete "${path}"? This cannot be undone.`,
      requestedSchema: {
        type: "object",
        properties: { confirm: { type: "boolean", title: "Yes, delete it" } },
        required: ["confirm"],
      },
    });
    // The user has THREE choices: accept (with data), decline, or cancel/dismiss.
    if (answer.action !== "accept" || answer.content?.confirm !== true) {
      return ok(`Not deleted (user response: ${answer.action}${answer.action === "accept" ? ", confirm=false" : ""}).`);
    }
    rmSync(p.path);
    return ok(`Deleted ${path}.`);
  }
);

await mcp.connect(new StdioServerTransport());
console.error("file-helper running on stdio");
