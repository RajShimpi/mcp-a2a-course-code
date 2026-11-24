// A TaskStore that keeps tasks in a SQLite file, so they survive a restart or a crash.
// Uses Node's built-in `node:sqlite` (no native add-on to install).
//
// The contract is only three methods: save, load, list.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { Task } from "@a2a-js/sdk";
import type { ListTasksRequest, ListTasksResponse } from "@a2a-js/sdk";
import { resolveUserScope, type ServerCallContext, type TaskStore } from "@a2a-js/sdk/server";

export class SqliteTaskStore implements TaskStore {
  private db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL"); // safer + faster writes; survives a hard kill
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS tasks (
        owner      TEXT NOT NULL,          -- WHO owns the task (see "owner scoping" below)
        id         TEXT NOT NULL,
        context_id TEXT NOT NULL,
        state      INTEGER NOT NULL,
        body       TEXT NOT NULL,          -- the whole task as JSON
        updated_at TEXT NOT NULL,
        PRIMARY KEY (owner, id)
      );
      CREATE INDEX IF NOT EXISTS tasks_by_context ON tasks (owner, context_id);
    `);
  }

  // The SDK calls save() after every change to a task (an upsert).
  async save(task: Task, context: ServerCallContext): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO tasks (owner, id, context_id, state, body, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (owner, id) DO UPDATE SET
           context_id = excluded.context_id, state = excluded.state,
           body = excluded.body, updated_at = excluded.updated_at`
      )
      .run(resolveUserScope(context), task.id, task.contextId, task.status?.state ?? 0, JSON.stringify(Task.toJSON(task)), new Date().toISOString());
  }

  // OWNER SCOPING: always filter by the caller's owner. Without this, anyone who guesses a
  // task id could read someone else's task. (The in-memory store does the same.)
  async load(taskId: string, context: ServerCallContext): Promise<Task | undefined> {
    const row = this.db.prepare("SELECT body FROM tasks WHERE owner = ? AND id = ?").get(resolveUserScope(context), taskId) as { body: string } | undefined;
    return row ? Task.fromJSON(JSON.parse(row.body)) : undefined;
  }

  async list(params: ListTasksRequest, context: ServerCallContext): Promise<ListTasksResponse> {
    const owner = resolveUserScope(context);
    const where = ["owner = ?"];
    const args: (string | number)[] = [owner];
    if (params.contextId) { where.push("context_id = ?"); args.push(params.contextId); }
    if (params.status) { where.push("state = ?"); args.push(params.status); } // 0 = unspecified = no filter
    const pageSize = Math.min(params.pageSize ?? 50, 100);
    const rows = this.db
      .prepare(`SELECT body FROM tasks WHERE ${where.join(" AND ")} ORDER BY updated_at DESC LIMIT ?`)
      .all(...args, pageSize) as { body: string }[];
    const total = this.db.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE ${where.join(" AND ")}`).get(...args) as { n: number };
    // NOTE: simplified. A production store should implement real pagination via pageToken.
    return { tasks: rows.map((r) => Task.fromJSON(JSON.parse(r.body))), nextPageToken: "", pageSize, totalSize: total.n };
  }
}
