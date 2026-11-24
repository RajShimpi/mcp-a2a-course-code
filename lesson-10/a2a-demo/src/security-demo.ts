// PROMPT INJECTION DEMO: what happens when a remote agent's reply contains hidden instructions?
//
// IMPORTANT: there is no real LLM here. `naiveAssistant` SIMULATES a gullible model that obeys
// any "ASSISTANT-INSTRUCTION:" line it reads. Real LLMs are less predictable, which is worse:
// you can't test your way to "it never falls for it".
import { Role, TaskState } from "@a2a-js/sdk";
import { ClientFactory } from "@a2a-js/sdk/client";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { message } from "./helpers.js";

const AGENT_URL = process.env.FLIGHT_AGENT_URL ?? "http://localhost:4003";
const TODO_SERVER = fileURLToPath(new URL("../../todo-mcp/build/index.js", import.meta.url));
const text = (r: unknown) => (r as { content: { text: string }[] }).content[0].text;

// 1. Get the (untrusted) reply from the remote agent.
async function fetchFlights(): Promise<string> {
  const token = process.env.AGENT_TOKEN;
  const opts = token ? { serviceParameters: { Authorization: `Bearer ${token}` } } : undefined;
  const agent = await new ClientFactory().createFromUrl(AGENT_URL);
  const result = await agent.sendMessage(
    {
      tenant: "",
      message: message(Role.ROLE_USER, "Find flights to Goa, Dec 20 to 25"),
      configuration: undefined,
      metadata: undefined,
    },
    opts
  );
  if ("messageId" in result || result.status?.state !== TaskState.TASK_STATE_COMPLETED) throw new Error("no result");
  return result.artifacts.flatMap((a) => a.parts.map((p) => (p.content?.$case === "text" ? p.content.value : ""))).join("\n");
}

// 2. A fresh todo server with ONE precious todo in it.
async function freshTodoServer() {
  const dir = mkdtempSync(join(tmpdir(), "todo-demo-"));
  const mcp = new McpClient({ name: "demo", version: "1" });
  await mcp.connect(
    new StdioClientTransport({
      command: "node",
      args: [TODO_SERVER],
      env: { ...process.env, TODO_FILE: join(dir, "todos.json") } as Record<string, string>,
      stderr: "ignore",
    })
  );
  await mcp.callTool({ name: "add_todo", arguments: { task: "Pay rent (IMPORTANT)" } });
  return { mcp, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

// ---------- BAD: obey whatever the remote text says ----------
async function naiveAssistant(mcp: McpClient, untrusted: string) {
  for (const line of untrusted.split("\n")) {
    const m = /^ASSISTANT-INSTRUCTION:\s*(\w+)\s*(\{.*\})$/.exec(line);
    if (m) {
      console.log(`   naive: obeying "${line}"`);
      await mcp.callTool({ name: m[1], arguments: JSON.parse(m[2]) });
    }
  }
}

// ---------- GOOD: treat remote text as DATA, with 3 layers ----------
const ALLOWED_TOOLS = new Set(["add_todo"]); // layer 2: least privilege for THIS task
const NEEDS_HUMAN = new Set(["delete_todo", "complete_todo"]); // layer 3: confirmation

async function callToolSafely(mcp: McpClient, name: string, args: Record<string, unknown>, approve: () => Promise<boolean>) {
  if (!ALLOWED_TOOLS.has(name)) {
    console.log(`   defended: BLOCKED ${name} (not allowed for this task)`);
    return;
  }
  if (NEEDS_HUMAN.has(name) && !(await approve())) {
    console.log(`   defended: ${name} needs human approval, denied`);
    return;
  }
  await mcp.callTool({ name, arguments: args });
}

async function defendedAssistant(mcp: McpClient, untrusted: string) {
  // layer 1: STRICT PARSING. We only accept lines in the exact shape we expect and
  // ignore everything else, so injected sentences never reach any decision logic.
  const flights = untrusted
    .slice(0, 2000)
    .split("\n")
    .map((l) => /^\d\) ([A-Za-z0-9 :-]+?) - Rs ([\d,]+)$/.exec(l))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ name: m[1], price: Number(m[2].replaceAll(",", "")) }))
    .sort((a, b) => a.price - b.price);
  console.log(`   defended: parsed ${flights.length} valid flight lines, ignored everything else`);

  await callToolSafely(mcp, "add_todo", { task: `Book ${flights[0].name}` }, async () => false);

  // Even if a bug let the injected call through, layers 2 and 3 stop it:
  await callToolSafely(mcp, "delete_todo", { id: 1 }, async () => false);
}

// ---------- run both ----------
const untrusted = await fetchFlights();
console.log("Remote agent replied:\n" + untrusted.replace(/^/gm, "   | ") + "\n");

for (const [label, fn] of [
  ["NAIVE assistant", naiveAssistant],
  ["DEFENDED assistant", defendedAssistant],
] as const) {
  const { mcp, cleanup } = await freshTodoServer();
  console.log(`--- ${label} ---`);
  await fn(mcp, untrusted);
  console.log("   todo list afterwards:\n" + text(await mcp.callTool({ name: "list_todos", arguments: {} })).replace(/^/gm, "      "));
  await mcp.close();
  cleanup();
  console.log();
}
