# MCP & A2A Complete Course: lesson code

The code from the **MCP & A2A Complete Course** video lessons. Each lesson folder holds exactly the code typed and run in that video, so you can follow along or skip straight to running it.

| Lesson | Video topic | Folder |
|---|---|---|
| 1 | Why MCP and A2A exist: a first MCP server and a first A2A agent | [lesson-01](lesson-01) |
| 2 | MCP in detail: handshake, JSON-RPC, transports, tools/resources/prompts | [lesson-02](lesson-02) |
| 3 | Your first MCP server, step by step + MCP Inspector + Claude Code | [lesson-03](lesson-03) |
| 4 | Resources, resource templates and prompts; isError | [lesson-04](lesson-04) |
| 5 | Making it real: persistence, validation, annotations, HTTP | [lesson-05](lesson-05) |
| 6 | Your first A2A agent: Agent Card, tasks, input-required, raw JSON-RPC | [lesson-06](lesson-06) |
| 7 | MCP and A2A together: a personal assistant that uses both | [lesson-07](lesson-07) |
| 8 | Securing A2A: bearer token auth, a public Agent Card, 401 vs 403 | [lesson-08](lesson-08) |
| 9 | A2A streaming: watch an agent work live over SSE | [lesson-09](lesson-09) |
| 10 | Security: prompt injection between agents, and how to defend | [lesson-10](lesson-10) |
| 11 | Add a real LLM: a Claude tool-use loop over MCP tools and an A2A agent | [lesson-11](lesson-11) |
| 12 | MCP authentication with OAuth: PKCE, scopes, audience binding, 4 attacks | [lesson-12](lesson-12) |
| 13 | MCP advanced: roots, sampling, elicitation (the server asks the client) | [lesson-13](lesson-13) |
| 14 | A2A push notifications: webhooks for long-running tasks, token check, SSRF | [lesson-14](lesson-14) |
| 15 | A2A persistent task storage: a SQLite TaskStore that survives a crash | [lesson-15](lesson-15) |
| 16 | MCP live updates: progress, logging, cancellation and resource subscriptions | [lesson-16](lesson-16) |

The course is complete: 16 lessons.

## Requirements

- **Node.js 20 or newer** (the A2A SDK in Lesson 1 needs 20+; the videos used Node 26)
- npm
- Optional: `jq` for the raw JSON-RPC demo in Lesson 2, and [Claude Code](https://claude.com/claude-code) to use the MCP server with a real AI

## Quick start

```bash
git clone https://github.com/RajShimpi/mcp-a2a-course-code.git
cd mcp-a2a-course-code/lesson-01/todo-mcp
npm install
npm run build
node test-client.mjs
```

Every lesson folder has its own README with the exact commands from the video.

> Tip: run `npm run build` after every code change. MCP hosts run the compiled `build/index.js`, not the `.ts` file.
