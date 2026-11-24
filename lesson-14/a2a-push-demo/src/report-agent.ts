// A SLOW agent ("Report Agent") that supports PUSH NOTIFICATIONS.
// The client doesn't wait or poll: it gives us a webhook URL, and we POST every update there.
import express from "express";
import { Role, TaskState } from "@a2a-js/sdk";
import type { AgentCard } from "@a2a-js/sdk";
import {
  DefaultPushNotificationSender,
  DefaultRequestHandler,
  InMemoryPushNotificationStore,
  InMemoryTaskStore,
  type AgentExecutor,
  type ExecutionEventBus,
  type RequestContext,
} from "@a2a-js/sdk/server";
import { agentCardHandler, jsonRpcHandler, UserBuilder } from "@a2a-js/sdk/server/express";
import { message, status, textPart } from "./helpers.js";

const PORT = Number(process.env.PORT ?? 4202);

const agentCard: AgentCard = {
  name: "Report Agent",
  description: "Builds a (slow) report and pushes progress to your webhook.",
  version: "1.0.0",
  supportedInterfaces: [
    { url: `http://localhost:${PORT}/a2a/jsonrpc`, protocolBinding: "JSONRPC", protocolVersion: "1.0", tenant: "" },
  ],
  provider: undefined,
  // TELL CLIENTS we can push. Without this flag a client must not ask.
  capabilities: { streaming: true, pushNotifications: true, extensions: [] },
  securitySchemes: {},
  securityRequirements: [],
  defaultInputModes: ["text/plain"],
  defaultOutputModes: ["text/plain"],
  skills: [
    { id: "report", name: "Build report", description: "Compiles a quarterly report", tags: ["reports"], examples: ["Build the Q3 report"], inputModes: [], outputModes: [], securityRequirements: [] },
  ],
  signatures: [],
};

const STEPS = ["Collecting data...", "Cleaning data...", "Analysing...", "Writing summary..."];

class ReportExecutor implements AgentExecutor {
  async execute(ctx: RequestContext, bus: ExecutionEventBus): Promise<void> {
    const { taskId, contextId } = ctx;
    console.error(`[report-agent] task ${taskId.slice(0, 8)} started`);
    bus.publish({
      kind: "task",
      data: { id: taskId, contextId, status: status(TaskState.TASK_STATE_SUBMITTED), artifacts: [], history: [ctx.userMessage], metadata: undefined },
    });
    for (const step of STEPS) {
      await new Promise((r) => setTimeout(r, 600));
      bus.publish({
        kind: "statusUpdate",
        data: { taskId, contextId, status: status(TaskState.TASK_STATE_WORKING, message(Role.ROLE_AGENT, step, { taskId, contextId })), metadata: undefined },
      });
    }
    bus.publish({
      kind: "artifactUpdate",
      data: {
        taskId, contextId, append: false, lastChunk: true, metadata: undefined,
        artifact: { artifactId: "q3-report", name: "Q3 report", description: "", parts: [textPart("Q3: revenue up 12%, costs flat, churn down 1.1 pts.")], metadata: undefined, extensions: [] },
      },
    });
    bus.publish({ kind: "statusUpdate", data: { taskId, contextId, status: status(TaskState.TASK_STATE_COMPLETED), metadata: undefined } });
    bus.finished();
    console.error(`[report-agent] task ${taskId.slice(0, 8)} done`);
  }
  async cancelTask(taskId: string, bus: ExecutionEventBus): Promise<void> {
    bus.publish({ kind: "statusUpdate", data: { taskId, contextId: "", status: status(TaskState.TASK_STATE_CANCELED), metadata: undefined } });
    bus.finished();
  }
}

// The two extra pieces vs. a normal agent: a STORE of webhook configs, and a SENDER that POSTs to them.
const pushStore = new InMemoryPushNotificationStore();
const pushSender = new DefaultPushNotificationSender(pushStore); // sends the client's token in X-A2A-Notification-Token

const handler = new DefaultRequestHandler(
  agentCard,
  new InMemoryTaskStore(),
  new ReportExecutor(),
  undefined, // default event bus manager
  pushStore,
  pushSender
);

const app = express();
app.use("/.well-known/agent-card.json", agentCardHandler({ agentCardProvider: handler }));
app.use("/a2a/jsonrpc", jsonRpcHandler({ requestHandler: handler, userBuilder: UserBuilder.noAuthentication }));
app.listen(PORT, "127.0.0.1", () => console.error(`[report-agent] http://localhost:${PORT}  (push enabled)`));
