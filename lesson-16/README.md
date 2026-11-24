# Lesson 16: MCP Live Updates

A tool call can take a long time. This build server keeps its client informed and in control in four ways: **progress**, **logging**, **cancellation** and **resource subscriptions**, using the official MCP TypeScript SDK (tested with `@modelcontextprotocol/sdk` 1.32.2 on Node 26).

```bash
cd mcp-live-demo
npm install
npm run build
npm run demo       # starts the server over stdio and runs all four tests (about 9 seconds)
```

## Files

- `src/server.ts`: a build server with one slow tool, `run_build`. It declares `logging` and `resources.subscribe`, sends progress when the client sends a `progressToken`, logs at debug/info/warning, stops on `extra.signal` with a truthful state, and sends `resources/updated` for `status://build` to subscribers
- `src/client.ts`: a test host that exercises all four features and prints what really happened

## What the demo shows

| Test | Result |
|---|---|
| 2.5 s build, 1 s timeout, no progress | fails after 1 s: `-32001 Request timed out` |
| Same build with `resetTimeoutOnProgress` + `onprogress` | succeeds after about 2.5 s; each progress message restarts the clock |
| `setLoggingLevel("warning")` | 1 log line (the warning) |
| `setLoggingLevel("debug")` | 7 log lines: debug, info, warning |
| Abort after about 700 ms | call rejected; the server reports `cancelled`, 2 of 10 modules done |
| Subscribed to `status://build` | 5 `resources/updated` notifications in one 3-step build; the client re-reads the resource |
| After unsubscribe | 0 notifications |

Note: the server sent 5 progress updates but the client showed 4. In SDK 1.32.2 the client handles notifications in a microtask but responses at once, so when the last progress message and the result arrive together, the result removes the progress handler first (the client's `onerror` reports an unknown progress token). The call still succeeds. Don't rely on every progress update arriving; rely on the final result.

## Honest limits

- Tested with a scripted client, not real hosts. Hosts differ in which of these features they support and how they show them.
- Progress and subscription notifications are best-effort. Read the final result, and re-read a resource when it matters.
- The build is simulated, and the state is one in-memory object for one client.
- Never put secrets or personal data in log messages: they travel to the client.

## Exercise

`resetTimeoutOnProgress` can keep a call alive forever. Add `maxTotalTimeout: 2000` to the progress test in `client.ts` and run `npm run demo`. What happens to the 2.5 second build now, and what error do you get?
