// THE AGENT LOOP. The LLM never runs anything: it asks, THIS code decides whether to run it.
//
//   messages ──► LLM ──► wants tools? ──yes──► validate, approve, run ──► add results ──┐
//        ▲                    │ no                                                        │
//        └────────────────────┴──► final answer                       (repeat, capped) ◄──┘
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";

export type Msg = Anthropic.Beta.BetaMessageParam;
export type LlmMessage = Anthropic.Beta.BetaMessage;
export type CreateParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
/** One call to the model. In production this wraps client.beta.messages.create; tests pass a fake. */
export type CreateFn = (params: CreateParams) => Promise<LlmMessage>;

export interface AgentTool {
  def: { name: string; description: string; input_schema: { type: "object"; [k: string]: unknown } };
  /** Optional extra validation of the model's arguments (the model is NOT a trusted caller). */
  validate?: z.ZodType;
  /** Destructive/irreversible tools need a human "yes" before they run. */
  needsApproval?: boolean;
  run: (input: Record<string, unknown>) => Promise<string>;
}

export interface AgentOptions {
  create: CreateFn;
  system: string;
  goal: string;
  tools: AgentTool[];
  approve?: (toolName: string, input: unknown) => Promise<boolean>; // default: deny
  maxSteps?: number; // ALWAYS cap the loop
  maxResultChars?: number; // cap what tool output can re-enter the model's context
  log?: (line: string) => void;
}

export type AgentResult =
  | { status: "done"; text: string; steps: number }
  | { status: "refused"; detail: string; steps: number }
  | { status: "truncated"; steps: number }
  | { status: "max_steps"; steps: number };

export const MODEL = "claude-opus-5-5";

export async function runAgent(opts: AgentOptions): Promise<AgentResult> {
  const { create, system, goal, tools, approve = async () => false, maxSteps = 8, maxResultChars = 4000, log = () => {} } = opts;
  const byName = new Map(tools.map((t) => [t.def.name, t]));
  const messages: Msg[] = [{ role: "user", content: goal }];

  for (let step = 1; step <= maxSteps; step++) {
    const res = await create({
      model: MODEL,
      max_tokens: 16000,
      system,
      tools: tools.map((t) => t.def),
      messages,
      // Opus 5.5: thinking is always on (leave `thinking` out). Effort defaults to "medium"; we state it.
      output_config: { effort: "medium" },
      // Opus 5.5 can decline some requests. Let the API retry on a fallback model instead of just stopping.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      // NOTE: no `tool_choice: {type:"any"|"tool"}`. Forced tool use returns a 400 on this model.
    });

    // IMPORTANT: append the FULL content (thinking blocks included), unchanged. Never rebuild it from text.
    messages.push({ role: "assistant", content: res.content });

    // Check the stop reason BEFORE trusting the content.
    if (res.stop_reason === "refusal") return { status: "refused", detail: res.stop_details?.category ?? "unknown", steps: step };
    if (res.stop_reason === "max_tokens") return { status: "truncated", steps: step };
    if (res.stop_reason !== "tool_use") {
      const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");
      return { status: "done", text, steps: step };
    }

    // The model may ask for several tools at once: run them in parallel, answer ALL in ONE user message.
    const calls = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    const results = await Promise.all(
      calls.map(async (call): Promise<Anthropic.Beta.BetaToolResultBlockParam> => {
        const tool = byName.get(call.name);
        const fail = (msg: string) => {
          log(`   x ${call.name}: ${msg}`);
          return { type: "tool_result" as const, tool_use_id: call.id, is_error: true, content: msg };
        };
        if (!tool) return fail(`Unknown tool "${call.name}".`); // never run what you didn't offer
        const input = (call.input ?? {}) as Record<string, unknown>;
        if (tool.validate) {
          const parsed = tool.validate.safeParse(input);
          if (!parsed.success) return fail(`Invalid arguments: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
        }
        if (tool.needsApproval && !(await approve(call.name, input))) return fail("The user did not approve this action.");
        try {
          let out = await tool.run(input);
          if (out.length > maxResultChars) out = out.slice(0, maxResultChars) + `\n[truncated at ${maxResultChars} chars]`;
          log(`   > ${call.name}(${JSON.stringify(input)}) ok`);
          return { type: "tool_result", tool_use_id: call.id, content: out };
        } catch (e) {
          return fail(`Tool failed: ${(e as Error).message}`);
        }
      })
    );
    messages.push({ role: "user", content: results });
  }
  return { status: "max_steps", steps: maxSteps };
}
