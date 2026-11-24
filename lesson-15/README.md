# Lesson 15: A2A Persistent Task Storage

Every agent so far kept its tasks in memory, so a restart lost them, including a conversation waiting for the user's answer. Here a `TaskStore` for the A2A JS SDK (`@a2a-js/sdk` 1.3.0) keeps tasks in a SQLite file, using Node's built-in `node:sqlite` (no native package to install). Tested on Node 26.

```bash
cd a2a-persist-demo
npm install
npm run check
npm run demo       # the crash test: STORE=memory, then STORE=sqlite
```

To look inside the database yourself:

```bash
npm run agent      # terminal 1: the Booking Agent on port 4301, db in ./data/tasks.db
curl -s localhost:4301/a2a/jsonrpc -H 'content-type: application/json' -H 'A2A-Version: 1.0' -d @book.json | jq   # terminal 2
sqlite3 -box data/tasks.db "SELECT owner, substr(id, 1, 8) AS id, state, length(body) AS bytes FROM tasks"
```

## Files

- `src/sqlite-task-store.ts`: `save` (an upsert, called by the SDK after every change), `load` and `list`, all filtered by owner; WAL mode; tasks stored with `Task.toJSON` / `Task.fromJSON`
- `src/agent.ts`: a two-turn Booking Agent (asks "Which dates?", then books); `STORE=memory` or `STORE=sqlite` (default), `DB_PATH` (default `./data/tasks.db`)
- `src/demo.ts`: the crash test. Turn 1, then `SIGKILL` the agent, start a brand-new process, `getTask`, and turn 2 with the same task id
- `src/helpers.ts`: message helpers from Lesson 6
- `book.json`: one JSON-RPC `SendMessage` request for curl

## What the demo shows

| Store | getTask after the crash | Turn 2 (same task id) |
|---|---|---|
| memory | `Task not found` | `Task not found` |
| sqlite | `TASK_STATE_INPUT_REQUIRED`, 2 messages of history | `TASK_STATE_COMPLETED`, artifact "Booked: Dec 20 to 25" |

## Honest limits

- The owner comes from `resolveUserScope(context)`: the user's name, or `"unknown"`. With `UserBuilder.noAuthentication` **every caller is "unknown"**, so owner scoping only protects tasks once you add authentication (Lesson 8). It was not tested with two users.
- `list()` ignores `pageToken` (first page only) and the tenant, which the SDK's `InMemoryTaskStore` does use.
- Only what is in the task survives. Anything the executor keeps in its own memory is still lost.
- `node:sqlite` loaded without a warning on Node 26; check its status on the Node version you deploy.
- One SQLite file means one machine. For several instances, use Postgres or MySQL. The SDK ships a `DatabaseTaskStore` (Kysely) in `@a2a-js/sdk/server/database`, which was not tested here.

## Exercise

Add the bearer-token auth from Lesson 8 with two tokens and a `userBuilder` that names each caller. Create a task as user A, then `getTask` it as user B. What do you get? What is in the `owner` column now?
