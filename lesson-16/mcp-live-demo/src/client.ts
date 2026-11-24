// Test host: exercises progress + timeouts, log levels, cancellation, and subscriptions.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { LoggingMessageNotificationSchema, ResourceUpdatedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("./server.js", import.meta.url));
const text = (r: unknown) => (r as { content: { text: string }[] }).content[0].text;
const heading = (s: string) => console.log(`\n=== ${s} ===`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const client = new Client({ name: "live-host", version: "1" });
const logs: string[] = [];
let updates = 0;
client.setNotificationHandler(LoggingMessageNotificationSchema, (n) => { logs.push(`${n.params.level}: ${n.params.data}`); });
client.setNotificationHandler(ResourceUpdatedNotificationSchema, () => { updates++; });
await client.connect(new StdioClientTransport({ command: "node", args: [SERVER], stderr: "ignore" }));

const build = (steps: number, stepMs: number, opts: Record<string, unknown> = {}) =>
  client.callTool({ name: "run_build", arguments: { steps, stepMs } }, undefined, opts);
const bar = (p: { progress: number; total?: number; message?: string }) => {
  const total = p.total ?? 1;
  const filled = Math.round((p.progress / total) * 20);
  return `[${"#".repeat(filled)}${".".repeat(20 - filled)}] ${p.progress}/${total} ${p.message ?? ""}`;
};
const status = async () => {
  const c = (await client.readResource({ uri: "status://build" })).contents[0];
  if (!("text" in c)) throw new Error("expected a text resource"); // contents may be text OR a binary blob
  return JSON.parse(c.text);
};

heading("1. PROGRESS, and why it matters for timeouts");
{
  // A 2.5 second build against a 1 second timeout, WITHOUT progress resetting the clock:
  const t0 = Date.now();
  try {
    await build(5, 500, { timeout: 1000 });
    console.log("no timeout?!");
  } catch (e) {
    console.log(`timeout 1000ms, no progress callback -> FAILED after ${Date.now() - t0}ms: ${(e as Error).message}`);
  }
  await sleep(2500); // let the abandoned server-side build finish before the next test
  // Same build, same 1s timeout, but each progress message resets the clock:
  const t1 = Date.now();
  const r = await build(5, 500, {
    timeout: 1000,
    resetTimeoutOnProgress: true,
    onprogress: (p: { progress: number; total?: number; message?: string }) => console.log("   " + bar(p)),
  });
  console.log(`timeout 1000ms + resetTimeoutOnProgress -> OK after ${Date.now() - t1}ms: ${text(r)}`);
}

heading("2. LOGGING: severity filter chosen by the client");
for (const level of ["warning", "debug"] as const) {
  logs.length = 0;
  await client.setLoggingLevel(level);
  await build(3, 50);
  await sleep(100);
  console.log(`setLoggingLevel("${level}") -> ${logs.length} log line(s): ${[...new Set(logs.map((l) => l.split(":")[0]))].join(", ")}`);
  if (level === "warning") console.log("   " + logs.join("\n   "));
}

heading("3. CANCELLATION");
{
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(), 700);
  const t0 = Date.now();
  try {
    await build(10, 300, { signal: ctl.signal }); // would take 3s
    console.log("not cancelled?!");
  } catch (e) {
    console.log(`client aborted after ~${Date.now() - t0}ms -> call rejected: ${(e as Error).message.slice(0, 60)}`);
  }
  await sleep(400);
  const s = await status();
  console.log(`server noticed and stopped honestly: state=${s.state}, finished ${s.step}/${s.total} modules (not all 10)`);
}

heading("4. SUBSCRIPTIONS: push when a resource changes");
{
  await client.setLoggingLevel("error"); // quiet the logs for this section
  await client.subscribeResource({ uri: "status://build" });
  updates = 0;
  await build(3, 80);
  await sleep(150);
  console.log(`subscribed -> ${updates} "resource updated" notification(s) during one 3-step build`);
  console.log("   (a notification carries no data: the client re-reads status://build ->", JSON.stringify(await status()) + ")");
  await client.unsubscribeResource({ uri: "status://build" });
  updates = 0;
  await build(3, 80);
  await sleep(150);
  console.log(`after unsubscribe -> ${updates} notification(s) for the same kind of build`);
}
await client.close();
