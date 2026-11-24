// OFFLINE TEST: verifies the LOOP's logic with a scripted stand-in for the model. No API call, no cost.
//
// WHAT THIS PROVES: our code builds correct tool_result messages, passes content back unchanged,
// validates and refuses bad calls, caps the loop, and handles refusals.
// WHAT IT CANNOT PROVE: that the real model chooses good tools. That needs a live run (npm run live).
import assert from "node:assert/strict";
import { runAgent, type AgentTool, type CreateFn, type CreateParams, type LlmMessage } from "./loop.js";
import { flightAgentTool, mcpTools, startTodoMcp, type FlightAgentPort } from "./tools.js";

// A scripted "model": each entry is what the model says on that turn. (Cast: it's a stub, not a real response.)
type Block = Record<string, unknown>;
const turn = (content: Block[], stop_reason: string, extra: Record<string, unknown> = {}) =>
  ({ id: "msg_x", type: "message", role: "assistant", model: "stub", content, stop_reason, stop_details: null, usage: {}, ...extra }) as unknown as LlmMessage;
const use = (id: string, name: string, input: unknown): Block => ({ type: "tool_use", id, name, input });
const text = (t: string): Block => ({ type: "text", text: t });

function scripted(turns: LlmMessage[]) {
  const seen: CreateParams[] = [];
  const create: CreateFn = async (p) => {
    seen.push(structuredClone(p)); // snapshot: the loop keeps mutating the same array
    const next = turns[seen.length - 1];
    if (!next) throw new Error("script ran out: the loop asked for more turns than expected");
    return next;
  };
  return { create, seen };
}

const fakeFlights: FlightAgentPort & { calls: unknown[] } = {
  calls: [],
  async ask(req) {
    this.calls.push(req);
    return req.taskId
      ? { state: "TASK_STATE_COMPLETED", text: "1) IndiGo 6E-211 - Rs 4,900", taskId: req.taskId, contextId: "c1" }
      : { state: "TASK_STATE_INPUT_REQUIRED", text: "Which dates?", taskId: "t1", contextId: "c1" };
  },
};
const base = { system: "test", goal: "test goal" };
let passed = 0;
const ok = (name: string) => {
  passed++;
  console.log(`PASS  ${name}`);
};

// ---------- 1. the happy path: parallel tool calls, A2A question loop, MCP call ----------
{
  const todo = await startTodoMcp();
  const tools = [...(await mcpTools(todo)), flightAgentTool(fakeFlights)];
  const thinking: Block = { type: "thinking", thinking: "", signature: "sig-abc" };
  const turn1Content = [thinking, text("Let me look."), use("tu_1", "ask_flight_agent", { request: "flights to Goa" }), use("tu_2", "list_todos", {})];
  const { create, seen } = scripted([
    turn(turn1Content, "tool_use"),
    turn([use("tu_3", "ask_flight_agent", { request: "Dec 20 to 25", task_id: "t1", context_id: "c1" })], "tool_use"),
    turn([use("tu_4", "add_todo", { task: "Book IndiGo 6E-211" })], "tool_use"),
    turn([text("All done: booked IndiGo and saved a todo.")], "end_turn"),
  ]);
  const r = await runAgent({ ...base, create, tools });
  assert.equal(r.status, "done");
  assert.equal(r.status === "done" && r.text, "All done: booked IndiGo and saved a todo.");

  const afterTurn1 = seen[1].messages;
  const assistant = afterTurn1[1];
  assert.deepEqual(assistant.content, turn1Content, "assistant content (incl. thinking block) must be passed back UNCHANGED");
  const resultsMsg = afterTurn1[2];
  assert.equal(resultsMsg.role, "user");
  const blocks = resultsMsg.content as { type: string; tool_use_id: string }[];
  assert.deepEqual(blocks.map((b) => b.type), ["tool_result", "tool_result"], "BOTH tool results in ONE user message");
  assert.deepEqual(blocks.map((b) => b.tool_use_id), ["tu_1", "tu_2"], "each result matches its tool_use id");
  assert.equal(fakeFlights.calls.length, 2, "A2A agent called twice: the question, then the answer");
  assert.deepEqual(fakeFlights.calls[1], { text: "Dec 20 to 25", taskId: "t1", contextId: "c1" }, "answer reuses the same task_id");
  const listed = ((await todo.callTool({ name: "list_todos", arguments: {} })).content as { text: string }[]).map((c) => c.text).join("");
  assert.match(listed, /Book IndiGo 6E-211/, "MCP tool really ran");
  assert.ok(seen.every((p) => !("tool_choice" in p)), "never force tool_choice on Opus 5.5 (it 400s)");
  assert.ok(seen.every((p) => p.model === "claude-opus-5-5" && !("thinking" in p)), "right model, and thinking param omitted");
  await todo.close();
  ok("happy path: parallel tools, unchanged content, A2A question loop, MCP call");
}

// ---------- 2. the model asks for a tool we never offered ----------
{
  let ran = false;
  const tools: AgentTool[] = [{ def: { name: "safe", description: "d", input_schema: { type: "object" } }, run: async () => ((ran = true), "ok") }];
  const { create, seen } = scripted([turn([use("a", "rm_rf", { path: "/" })], "tool_use"), turn([text("ok")], "end_turn")]);
  await runAgent({ ...base, create, tools });
  const res = (seen[1].messages[2].content as { is_error?: boolean; content: string }[])[0];
  assert.equal(res.is_error, true);
  assert.match(res.content, /Unknown tool/);
  assert.equal(ran, false);
  ok("unknown tool name -> is_error, nothing executed");
}

// ---------- 3. invalid arguments are rejected before the tool runs ----------
{
  const before = fakeFlights.calls.length;
  const { create, seen } = scripted([turn([use("a", "ask_flight_agent", { request: "" })], "tool_use"), turn([text("ok")], "end_turn")]);
  await runAgent({ ...base, create, tools: [flightAgentTool(fakeFlights)] });
  const res = (seen[1].messages[2].content as { is_error?: boolean; content: string }[])[0];
  assert.equal(res.is_error, true);
  assert.match(res.content, /Invalid arguments/);
  assert.equal(fakeFlights.calls.length, before, "tool body never ran");
  ok("invalid arguments -> is_error, tool not run");
}

// ---------- 4. destructive tools need a human ----------
{
  for (const [approved, expectRun] of [[false, false], [true, true]] as const) {
    const todo = await startTodoMcp();
    await todo.callTool({ name: "add_todo", arguments: { task: "precious" } });
    const tools = await mcpTools(todo);
    const { create, seen } = scripted([turn([use("a", "delete_todo", { id: 1 })], "tool_use"), turn([text("ok")], "end_turn")]);
    await runAgent({ ...base, create, tools, approve: async () => approved });
    const res = (seen[1].messages[2].content as { is_error?: boolean; content: string }[])[0];
    const still = (await todo.callTool({ name: "list_todos", arguments: {} })).content as { text: string }[];
    assert.equal(!res.is_error, expectRun);
    assert.equal(/precious/.test(still[0].text), !expectRun);
    await todo.close();
  }
  ok("delete_todo: denied -> item survives; approved -> deleted");
}

// ---------- 5. oversized tool output is truncated before re-entering the context ----------
{
  const tools: AgentTool[] = [{ def: { name: "big", description: "d", input_schema: { type: "object" } }, run: async () => "x".repeat(10_000) }];
  const { create, seen } = scripted([turn([use("a", "big", {})], "tool_use"), turn([text("ok")], "end_turn")]);
  await runAgent({ ...base, create, tools, maxResultChars: 100 });
  const res = (seen[1].messages[2].content as { content: string }[])[0];
  assert.ok(res.content.length < 200 && /truncated/.test(res.content));
  ok("oversized tool output truncated");
}

// ---------- 6. a model that never stops is capped ----------
{
  const tools: AgentTool[] = [{ def: { name: "t", description: "d", input_schema: { type: "object" } }, run: async () => "ok" }];
  const forever = Array.from({ length: 10 }, (_, i) => turn([use(`id${i}`, "t", {})], "tool_use"));
  const { create, seen } = scripted(forever);
  const r = await runAgent({ ...base, create, tools, maxSteps: 3 });
  assert.equal(r.status, "max_steps");
  assert.equal(seen.length, 3, "exactly 3 model calls, not 10");
  ok("infinite tool loop -> stops at maxSteps");
}

// ---------- 7. refusal and truncation are surfaced, not mistaken for answers ----------
{
  const refusal = turn([], "refusal", { stop_details: { type: "refusal", category: "cyber", explanation: null } });
  const r1 = await runAgent({ ...base, create: scripted([refusal]).create, tools: [] });
  assert.deepEqual(r1, { status: "refused", detail: "cyber", steps: 1 });
  const r2 = await runAgent({ ...base, create: scripted([turn([text("cut off mid-sen")], "max_tokens")]).create, tools: [] });
  assert.equal(r2.status, "truncated");
  ok("refusal and max_tokens reported, not returned as answers");
}

// ---------- 8. a tool that throws becomes an is_error result, and the loop continues ----------
{
  const tools: AgentTool[] = [{ def: { name: "boom", description: "d", input_schema: { type: "object" } }, run: async () => { throw new Error("db is down"); } }];
  const { create, seen } = scripted([turn([use("a", "boom", {})], "tool_use"), turn([text("recovered")], "end_turn")]);
  const r = await runAgent({ ...base, create, tools });
  assert.equal(r.status, "done");
  const res = (seen[1].messages[2].content as { is_error?: boolean; content: string }[])[0];
  assert.equal(res.is_error, true);
  assert.match(res.content, /db is down/);
  ok("tool exception -> is_error result, loop continues");
}

console.log(`\n${passed} scenarios passed (stand-in model; the live model was NOT called)`);
