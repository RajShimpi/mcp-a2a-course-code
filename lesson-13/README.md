# Lesson 13: MCP Advanced: Roots, Sampling, Elicitation

Until now the client asked and the server answered. Here **the server asks the client**: which folders may I touch (roots), can you use your LLM for me (sampling), and can you ask the human (elicitation). Built with the official MCP TypeScript SDK (tested with `@modelcontextprotocol/sdk` 1.32.2).

```bash
cd mcp-advanced-demo
npm install
npm run build
npm run demo
```

## Files

- `src/server.ts`: a file-helper MCP server (stdio). `list_files` / `read_file` use **roots** through `safePath()` (resolve the real path first, then prove it is inside a root). `summarize_note` uses **sampling** (`createMessage`): the server has no model of its own. `delete_file` uses **elicitation** (`elicitInput`) and deletes only on `accept` with `confirm: true`.
- `src/client.ts`: a test host that declares capabilities and answers the server's requests. Its "LLM" is a **fake** (first few words) and its "human" is a **script**.

## What the demo shows

| Test | Result |
|---|---|
| Sampling supported | the host's (fake) LLM answers `summarize_note` |
| Sampling not supported | `isError`: "This client doesn't support sampling" |
| `read_file notes.txt` inside the root | read |
| `/etc/hostname`, `../../../etc/hostname`, `/etc/passwd` | **Refused** |
| Host with no roots capability | **Refused** (fails closed) |
| Delete, human says no / declines | kept |
| Delete, human says yes | deleted |
| Host that can't elicit | **Refused to delete** (fails closed) |

## Rules

- Every feature is optional: check `getClientCapabilities()` first. By default the SDK does not block a request the client never declared (only with `enforceStrictCapabilities`).
- Roots are guidance from the host, **not a sandbox**. Real protection is OS permissions or containers.
- Never put passwords or secrets through elicitation: the form data passes through the host.

## Not verified

Which real hosts support these features (check each host's docs), symlink escapes, root-change notifications, URL-mode elicitation, and sampling with tools.

## Exercise

In `client.ts`, after the sandbox files are written, add a symlink inside the sandbox that points to `/etc/hostname` (`symlinkSync` from `node:fs`), then call `read_file` on it. Predict first: read or refused?
