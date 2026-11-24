// Turning MCP servers and an A2A agent into the SAME thing for the LLM: a list of tools.
import { z } from "zod";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Role, TaskState } from "@a2a-js/sdk";
import { ClientFactory } from "@a2a-js/sdk/client";
import type { AgentTool } from "./loop.js";
import { message, textOf } from "./helpers.js";

// ---------------- MCP: a tiny todo server, in-process (no files, no ports) ----------------
export async function startTodoMcp(): Promise<McpClient> {
  const todos: { id: number; task: string }[] = [];
  const server = new McpServer({ name: "todo", version: "1.0.0" });
  server.registerTool("add_todo", { description: "Add a task to the user's todo list", inputSchema: { task: z.string().trim().min(1).max(200) } },
    async ({ task }) => { const id = todos.length + 1; todos.push({ id, task }); return { content: [{ type: "text", text: `Added #${id}: ${task}` }] }; });
  server.registerTool("list_todos", { description: "List all tasks", annotations: { readOnlyHint: true } },
    async () => ({ content: [{ type: "text", text: todos.length ? todos.map((t) => `#${t.id} ${t.task}`).join("\n") : "(empty)" }] }));
  server.registerTool("delete_todo", { description: "Permanently delete a task by id", inputSchema: { id: z.number().int().positive() }, annotations: { destructiveHint: true } },
    async ({ id }) => { const i = todos.findIndex((t) => t.id === id); if (i < 0) return { isError: true, content: [{ type: "text", text: `No todo ${id}` }] }; todos.splice(i, 1); return { content: [{ type: "text", text: `Deleted #${id}` }] }; });

  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new McpClient({ name: "assistant", version: "1" });
  await client.connect(clientSide);
  return client;
}

/** MCP tool -> LLM tool. The mapping is almost 1:1: name, description, inputSchema -> input_schema. */
export async function mcpTools(client: McpClient): Promise<AgentTool[]> {
  const { tools } = await client.listTools();
  return tools.map((t): AgentTool => ({
    def: { name: t.name, description: t.description ?? t.name, input_schema: { ...t.inputSchema, type: "object" } },
    // Respect what the server SAYS about itself, but never rely on it for security:
    needsApproval: t.annotations?.destructiveHint === true,
    run: async (input) => {
      const r = await client.callTool({ name: t.name, arguments: input });
      const text = (r.content as { type: string; text?: string }[]).map((c) => c.text ?? "").join("\n");
      if (r.isError) throw new Error(text); // surfaces to the model as an is_error tool_result
      return text;
    },
  }));
}

// ---------------- A2A: the Flight Agent, wrapped as ONE tool ----------------
/** The tiny interface the tool needs. Real = A2A client; tests = a fake. */
export interface FlightAgentPort {
  ask(req: { text: string; taskId?: string; contextId?: string }): Promise<{ state: string; text: string; taskId: string; contextId: string }>;
}

export function a2aFlightPort(url: string, token?: string): FlightAgentPort {
  const opts = token ? { serviceParameters: { Authorization: `Bearer ${token}` } } : undefined;
  return {
    async ask({ text, taskId, contextId }) {
      const client = await new ClientFactory().createFromUrl(url);
      const r = await client.sendMessage(
        { tenant: "", message: message(Role.ROLE_USER, text, { taskId, contextId }), configuration: undefined, metadata: undefined },
        opts
      );
      if ("messageId" in r) return { state: "MESSAGE", text: textOf(r), taskId: "", contextId: "" };
      const artifact = r.artifacts.flatMap((a) => a.parts.map((p) => (p.content?.$case === "text" ? p.content.value : ""))).join("\n");
      return { state: TaskState[r.status?.state ?? 0], text: artifact || textOf(r.status?.message), taskId: r.id, contextId: r.contextId };
    },
  };
}

export function flightAgentTool(port: FlightAgentPort): AgentTool {
  const schema = z.object({
    request: z.string().trim().min(1).max(500),
    task_id: z.string().max(100).optional(),
    context_id: z.string().max(100).optional(),
  });
  return {
    def: {
      name: "ask_flight_agent",
      description:
        "Ask the remote Flight Agent to find flights. If it replies with state TASK_STATE_INPUT_REQUIRED it is asking YOU a question: " +
        "call this tool again with your answer as `request` and the same `task_id` and `context_id`. Never invent the user's travel dates; ask the user if you don't know them.",
      input_schema: {
        type: "object",
        properties: {
          request: { type: "string", description: "What to ask, or your answer to its question" },
          task_id: { type: "string", description: "Only when answering a question: the task_id it gave you" },
          context_id: { type: "string", description: "Only when answering a question: the context_id it gave you" },
        },
        required: ["request"],
      },
    },
    validate: schema,
    run: async (input) => {
      const a = schema.parse(input);
      const r = await port.ask({ text: a.request, taskId: a.task_id, contextId: a.context_id });
      // Everything the remote agent says is UNTRUSTED DATA. We label it so, and the loop truncates it.
      return JSON.stringify({ state: r.state, task_id: r.taskId, context_id: r.contextId, untrusted_agent_reply: r.text });
    },
  };
}
