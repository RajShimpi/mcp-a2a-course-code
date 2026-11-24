// A "build server" that shows the four ways an MCP server keeps a client informed during slow work:
//   1. PROGRESS notifications   (how far along is this one call?)
//   2. LOGGING notifications    (what is the server saying, at what severity?)
//   3. CANCELLATION             (the client changed its mind: stop)
//   4. RESOURCE SUBSCRIPTIONS   (tell me when this piece of data changes)
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { SubscribeRequestSchema, UnsubscribeRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

// Declare the optional capabilities we use. Clients only rely on what we advertise here.
const mcp = new McpServer({ name: "build-server", version: "1.0.0" }, { capabilities: { logging: {} } });
mcp.server.registerCapabilities({ resources: { subscribe: true } });

type Build = { state: "idle" | "running" | "done" | "cancelled"; step: number; total: number };
let build: Build = { state: "idle", step: 0, total: 0 };
const subscribed = new Set<string>();
const STATUS_URI = "status://build";

const ok = (text: string) => ({ content: [{ type: "text" as const, text }] });
const log = (level: "debug" | "info" | "warning", data: string) => mcp.server.sendLoggingMessage({ level, logger: "build", data });
async function statusChanged() {
  // Only notify clients that asked. (Notifications carry NO data: the client re-reads the resource.)
  if (subscribed.has(STATUS_URI)) await mcp.server.sendResourceUpdated({ uri: STATUS_URI });
}

// An abortable sleep: resolves false if the request was cancelled meanwhile.
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<boolean>((resolve) => {
    if (signal.aborted) return resolve(false);
    const t = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(true); }, ms);
    const onAbort = () => { clearTimeout(t); resolve(false); };
    signal.addEventListener("abort", onAbort, { once: true });
  });

mcp.registerResource("build-status", STATUS_URI, { description: "Current build state", mimeType: "application/json" }, async (uri) => ({
  contents: [{ uri: uri.href, text: JSON.stringify(build) }],
}));

// Subscriptions are low-level requests, so we handle them ourselves.
mcp.server.setRequestHandler(SubscribeRequestSchema, async (req) => { subscribed.add(req.params.uri); return {}; });
mcp.server.setRequestHandler(UnsubscribeRequestSchema, async (req) => { subscribed.delete(req.params.uri); return {}; });

mcp.registerTool(
  "run_build",
  {
    description: "Run a (simulated) build. Reports progress, logs, and can be cancelled.",
    inputSchema: {
      steps: z.number().int().min(1).max(10).describe("How many modules to compile"),
      stepMs: z.number().int().min(20).max(2000).describe("Milliseconds per module"),
    },
  },
  async ({ steps, stepMs }, extra) => {
    build = { state: "running", step: 0, total: steps };
    await statusChanged();

    // The client asks for progress by sending a token. No token = it doesn't want progress.
    const progressToken = extra._meta?.progressToken;

    for (let i = 1; i <= steps; i++) {
      const finished = await sleep(stepMs, extra.signal);
      if (!finished) {
        build = { state: "cancelled", step: i - 1, total: steps }; // clean up honestly: say what happened
        await statusChanged();
        return ok(`Cancelled after ${i - 1}/${steps} modules`);
      }
      build.step = i;
      await log("debug", `module ${i}: cache miss, recompiling`); // noisy detail
      if (i === 2) await log("warning", "module 2 uses a deprecated API");
      await log("info", `compiled module ${i}/${steps}`);
      if (progressToken !== undefined) {
        await extra.sendNotification({
          method: "notifications/progress",
          // `progress` must INCREASE each time. `total` and `message` are optional.
          params: { progressToken, progress: i, total: steps, message: `Compiling module ${i}` },
        });
      }
      await statusChanged();
    }
    build.state = "done";
    await statusChanged();
    return ok(`Build finished: ${steps} modules`);
  }
);

await mcp.connect(new StdioServerTransport());
console.error("build-server running on stdio");
