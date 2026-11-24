// CRASH TEST: a conversation is interrupted by a hard kill (SIGKILL). Does it survive?
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Role, TaskState } from "@a2a-js/sdk";
import type { Client as A2AClient } from "@a2a-js/sdk/client";
import { ClientFactory } from "@a2a-js/sdk/client";
import type { SendMessageRequest } from "@a2a-js/sdk";
import { message, textOf } from "./helpers.js";

const PORT = 4301;
const URL_ = `http://localhost:${PORT}`;

const req = (text: string, ids: { taskId?: string; contextId?: string } = {}): SendMessageRequest => ({
  tenant: "", message: message(Role.ROLE_USER, text, ids), configuration: undefined, metadata: undefined,
});

async function startAgent(store: "memory" | "sqlite", dbPath: string): Promise<ChildProcess> {
  // Run node directly (not via npx) so that kill() kills the real server process.
  const child = spawn("node", ["--import", "tsx", "src/agent.ts"], {
    env: { ...process.env, STORE: store, DB_PATH: dbPath, PORT: String(PORT) },
    stdio: ["ignore", "ignore", "inherit"], // let the agent's own log lines through
  });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${URL_}/.well-known/agent-card.json`)).ok) return child; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  child.kill("SIGKILL");
  throw new Error("agent did not start");
}
const crash = (c: ChildProcess) => new Promise<void>((res) => { c.once("exit", () => res()); c.kill("SIGKILL"); });
const stateOf = (r: { status?: { state: TaskState } }) => TaskState[r.status?.state ?? 0];

async function scenario(store: "memory" | "sqlite") {
  console.log(`\n=== STORE = ${store} ===`);
  const dir = mkdtempSync(join(tmpdir(), "a2a-persist-"));
  const db = join(dir, "tasks.db");
  try {
    let agent = await startAgent(store, db);
    let client: A2AClient = await new ClientFactory().createFromUrl(URL_);

    const t1 = await client.sendMessage(req("Book a room in Goa"));
    if ("messageId" in t1) throw new Error("expected task");
    console.log(`turn 1 -> ${stateOf(t1)}: "${textOf(t1.status?.message)}"   (task ${t1.id.slice(0, 8)})`);

    console.log(">>> CRASH: SIGKILL the agent, then start a brand-new process");
    await crash(agent);
    agent = await startAgent(store, db);
    client = await new ClientFactory().createFromUrl(URL_);

    // Ask for the old task by id, as a monitoring tool or a returning user would:
    try {
      const again = await client.getTask({ tenant: "", id: t1.id, historyLength: undefined });
      console.log(`getTask after restart -> ${stateOf(again)} (history: ${again.history.length} message(s))`);
    } catch (e) {
      console.log(`getTask after restart -> FAILED: ${(e as Error).message.slice(0, 90)}`);
    }

    // Continue the SAME conversation:
    try {
      const t2 = await client.sendMessage(req("Dec 20 to 25", { taskId: t1.id, contextId: t1.contextId }));
      if ("messageId" in t2) throw new Error("expected task");
      console.log(`turn 2 (same taskId) -> ${stateOf(t2)}, artifact="${t2.artifacts[0]?.parts.map((p) => (p.content?.$case === "text" ? p.content.value : "")).join("")}"`);
    } catch (e) {
      console.log(`turn 2 (same taskId) -> FAILED: ${(e as Error).message.slice(0, 90)}`);
    }
    await crash(agent);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

await scenario("memory");
await scenario("sqlite");
