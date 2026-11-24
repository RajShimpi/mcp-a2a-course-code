// CLIENT + WEBHOOK RECEIVER in one process:
//   1. start a tiny web server (the webhook) that accepts only requests carrying our secret token
//   2. ask the agent for a report, passing the webhook URL, and return IMMEDIATELY
//   3. do NOT poll and do NOT hold a stream open: just wait for the agent to call us
import express from "express";
import { Role, TaskState } from "@a2a-js/sdk";
import type { SendMessageRequest } from "@a2a-js/sdk";
import { ClientFactory } from "@a2a-js/sdk/client";
import { message } from "./helpers.js";

const AGENT_URL = process.env.AGENT_URL ?? "http://localhost:4202";
const HOOK_PORT = Number(process.env.HOOK_PORT ?? 4201);
const SECRET = "webhook-secret-123"; // in real life: random, per task, never logged
const TOKEN_HEADER = "x-a2a-notification-token"; // Node lower-cases header names

const t0 = Date.now();
const at = () => `+${String(Date.now() - t0).padStart(5)}ms`;

// ---------- the webhook receiver ----------
type Hit = { kind: string; detail: string };
const hits: Hit[] = [];
let rejected = 0;
let onCompleted: () => void = () => {};
const completed = new Promise<void>((r) => (onCompleted = r));

const hook = express();
hook.use(express.json({ type: () => true })); // accept whatever content-type the agent uses
hook.post("/hook", (req, res) => {
  // SECURITY: anyone can POST to a public URL. Only believe callers who know our secret.
  if (req.header(TOKEN_HEADER) !== SECRET) {
    rejected++;
    console.log(`${at()}  WEBHOOK  REJECTED a request with a bad/missing token (401)`);
    res.status(401).end();
    return;
  }
  const body = req.body as Record<string, any>;
  // The payload mirrors a streaming event: exactly one of task / statusUpdate / artifactUpdate / message
  const kind = Object.keys(body).find((k) => ["task", "statusUpdate", "artifactUpdate", "message"].includes(k)) ?? "unknown";
  const inner = body[kind] ?? {};
  const state = inner.status?.state ?? inner.task?.status?.state ?? "";
  const note = inner.status?.message?.parts?.[0]?.text ?? "";
  const detail = [state, note].filter(Boolean).join(" ");
  hits.push({ kind, detail });
  console.log(`${at()}  WEBHOOK  accepted ${kind.padEnd(14)} ${detail}`);
  res.status(200).end();
  if (String(state).includes("COMPLETED")) onCompleted();
});
const server = hook.listen(HOOK_PORT, "127.0.0.1");

// ---------- ask for the report, non-blocking ----------
const request: SendMessageRequest = {
  tenant: "",
  message: message(Role.ROLE_USER, "Build the Q3 report"),
  configuration: {
    acceptedOutputModes: [],
    historyLength: undefined,
    returnImmediately: true, // "don't make me wait"
    taskPushNotificationConfig: {
      tenant: "",
      id: "",
      taskId: "", // must be empty here: the server fills it in
      url: `http://localhost:${HOOK_PORT}/hook`,
      token: SECRET,
      authentication: undefined,
    },
  },
  metadata: undefined,
};

try {
  const client = await new ClientFactory().createFromUrl(AGENT_URL);
  console.log(`${at()}  CLIENT   sending request with a webhook URL (returnImmediately=true)`);
  const first = await client.sendMessage(request);
  if ("messageId" in first) throw new Error("expected a task");
  console.log(`${at()}  CLIENT   call RETURNED already: state=${TaskState[first.status?.state ?? 0]}  (task still running)`);
  console.log(`${at()}  CLIENT   now idle: no polling, no open stream`);

  // An attacker tries to forge a "completed" notification straight to our webhook:
  const forged = await fetch(`http://localhost:${HOOK_PORT}/hook`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ statusUpdate: { status: { state: "TASK_STATE_COMPLETED" } } }),
  });
  console.log(`${at()}  ATTACKER forged POST without token -> HTTP ${forged.status}`);

  await Promise.race([completed, new Promise((_, rej) => setTimeout(() => rej(new Error("no completion push within 15s")), 15000))]);

  // Webhooks are a nudge. The source of truth is the task itself: confirm with one getTask.
  const final = await client.getTask({ tenant: "", id: first.id, historyLength: undefined });
  console.log(`${at()}  CLIENT   getTask to confirm -> state=${TaskState[final.status?.state ?? 0]}, artifact="${final.artifacts[0]?.name}"`);
  console.log(`\nwebhook accepted ${hits.length} pushes, rejected ${rejected} forged request(s)`);
} finally {
  server.close();
}
