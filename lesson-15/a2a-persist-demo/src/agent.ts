// A small two-turn agent (asks for dates, then answers) whose TASK STORE is switchable:
//   STORE=memory  -> InMemoryTaskStore (state lost on restart)
//   STORE=sqlite  -> SqliteTaskStore at DB_PATH (state survives restart / crash)
import express from "express";
import { Role, TaskState } from "@a2a-js/sdk";
import type { AgentCard } from "@a2a-js/sdk";
import {
  DefaultRequestHandler,
  InMemoryTaskStore,
  type AgentExecutor,
  type ExecutionEventBus,
  type RequestContext,
  type TaskStore,
} from "@a2a-js/sdk/server";
import { agentCardHandler, jsonRpcHandler, UserBuilder } from "@a2a-js/sdk/server/express";
import { message, status, textOf, textPart } from "./helpers.js";
import { SqliteTaskStore } from "./sqlite-task-store.js";

const PORT = Number(process.env.PORT ?? 4301);
const STORE = process.env.STORE ?? "sqlite";
const DB_PATH = process.env.DB_PATH ?? "./data/tasks.db";

const agentCard: AgentCard = {
  name: "Booking Agent",
  description: "Asks for dates, then confirms a booking.",
  version: "1.0.0",
  supportedInterfaces: [{ url: `http://localhost:${PORT}/a2a/jsonrpc`, protocolBinding: "JSONRPC", protocolVersion: "1.0", tenant: "" }],
  provider: undefined,
  capabilities: { streaming: false, pushNotifications: false, extensions: [] },
  securitySchemes: {},
  securityRequirements: [],
  defaultInputModes: ["text/plain"],
  defaultOutputModes: ["text/plain"],
  skills: [{ id: "book", name: "Book a room", description: "Books a hotel room", tags: ["booking"], examples: ["Book a room in Goa"], inputModes: [], outputModes: [], securityRequirements: [] }],
  signatures: [],
};

const hasDates = (t: string) => /\bdec\b|\d{1,2}\s*(to|-)\s*\d{1,2}/i.test(t);

class BookingExecutor implements AgentExecutor {
  async execute(ctx: RequestContext, bus: ExecutionEventBus): Promise<void> {
    const { taskId, contextId } = ctx;
    const text = textOf(ctx.userMessage);
    // Show what the store gave us: on turn 2, ctx.task is the task loaded from storage.
    console.error(`[agent:${STORE}] task ${taskId.slice(0, 8)} "${text}"  (task found in store: ${ctx.task ? "yes, " + (ctx.task.history?.length ?? 0) + " earlier message(s)" : "no"})`);

    bus.publish({
      kind: "task",
      data: { id: taskId, contextId, status: status(TaskState.TASK_STATE_SUBMITTED), artifacts: ctx.task?.artifacts ?? [], history: [...(ctx.task?.history ?? []), ctx.userMessage], metadata: undefined },
    });
    if (!hasDates(text)) {
      bus.publish({
        kind: "statusUpdate",
        data: { taskId, contextId, status: status(TaskState.TASK_STATE_INPUT_REQUIRED, message(Role.ROLE_AGENT, "Which dates?", { taskId, contextId })), metadata: undefined },
      });
    } else {
      bus.publish({
        kind: "artifactUpdate",
        data: { taskId, contextId, append: false, lastChunk: true, metadata: undefined, artifact: { artifactId: "booking", name: "Booking", description: "", parts: [textPart(`Booked: ${text}`)], metadata: undefined, extensions: [] } },
      });
      bus.publish({ kind: "statusUpdate", data: { taskId, contextId, status: status(TaskState.TASK_STATE_COMPLETED), metadata: undefined } });
    }
    bus.finished();
  }
  async cancelTask(taskId: string, bus: ExecutionEventBus): Promise<void> {
    bus.publish({ kind: "statusUpdate", data: { taskId, contextId: "", status: status(TaskState.TASK_STATE_CANCELED), metadata: undefined } });
    bus.finished();
  }
}

const store: TaskStore = STORE === "memory" ? new InMemoryTaskStore() : new SqliteTaskStore(DB_PATH);
const handler = new DefaultRequestHandler(agentCard, store, new BookingExecutor());

const app = express();
app.use("/.well-known/agent-card.json", agentCardHandler({ agentCardProvider: handler }));
app.use("/a2a/jsonrpc", jsonRpcHandler({ requestHandler: handler, userBuilder: UserBuilder.noAuthentication }));
app.listen(PORT, "127.0.0.1", () => console.error(`[agent:${STORE}] http://localhost:${PORT}${STORE === "sqlite" ? "  db=" + DB_PATH : ""}`));
