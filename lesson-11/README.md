# Lesson 11: Adding a Real LLM

The assistant becomes an agent: Claude (Opus 5.5) chooses the steps, and **your code** decides what really runs. MCP tools and the A2A Flight Agent become one list of tools for the model. Built with the Anthropic TypeScript SDK (type-checked against 1.11.0 and 1.14.0), the MCP SDK and the A2A JS SDK.

```bash
cd llm-assistant-demo
npm install
npm run check      # type-check against the real SDKs
npm test           # 8 offline scenarios with a scripted stand-in model: no API call, no cost
```

## Files

- `src/loop.ts`: the tool-use loop (model call, stop_reason checks, parallel tool results in one message, is_error, defences)
- `src/tools.ts`: MCP tools (an in-process todo server) and the Flight Agent wrapped as the `ask_flight_agent` tool
- `src/offline-test.ts`: the offline test
- `src/live.ts`: the real Claude call
- `src/helpers.ts`: A2A message helpers from Lesson 6

## Running it for real

This calls the Claude API and spends a small amount of credit. It was **not** run in the video.

```bash
# credentials: ANTHROPIC_API_KEY, or a profile from `ant auth login` (never hard-code a key)
# optional: start the Flight Agent from Lesson 6/7 first (npm run agent in a2a-demo, port 4001)
npm run live -- "Find flights to Goa for Dec 20 to 25 and save the cheapest as a todo"
```

With no credentials at all, the SDK stops before sending anything: `Could not resolve authentication method`.

## Rules for Claude Opus 5.5 used here

- Leave out `thinking` (always on; `disabled` or `budget_tokens` return a 400). Set `output_config.effort` yourself (default `medium`).
- Never force a tool: `tool_choice` `any` / `tool` return a 400.
- Append `res.content` whole (thinking blocks must come back unchanged). Check `stop_reason` before reading content.
- Return all tool results in one user message; use `is_error: true` for failures.
- `fallbacks: "default"` with the `server-side-fallback-2026-07-01` beta retries on another model if a safety classifier declines.

## Exercise

Add a ninth scenario to `offline-test.ts`: the model calls `add_todo` with an empty task. What should the model get back? Write the assertion and run `npm test`.
