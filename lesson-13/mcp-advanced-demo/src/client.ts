// A test "host". It answers the server's requests: roots, sampling, elicitation.
// NOTE: the "LLM" below is a FAKE (a few lines of code), and the "human" is a script.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CreateMessageRequestSchema, ElicitRequestSchema, ListRootsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SERVER = fileURLToPath(new URL("./server.js", import.meta.url));
const text = (r: unknown) => (r as { content: { text: string }[] }).content[0].text;
const heading = (s: string) => console.log(`\n=== ${s} ===`);

// A throwaway sandbox folder: the ONLY place the server may touch.
const sandbox = mkdtempSync(join(tmpdir(), "mcp-sandbox-"));
writeFileSync(join(sandbox, "notes.txt"), "Meeting moved to Friday. Bring the budget report and the signed contract.");
writeFileSync(join(sandbox, "old-draft.txt"), "delete me");
writeFileSync(join(sandbox, "keep.txt"), "important");

type Options = { sampling?: boolean; elicitation?: boolean; roots?: boolean; userAnswers?: ("yes" | "no" | "decline")[] };

async function host(opts: Options) {
  const answers = [...(opts.userAnswers ?? [])];
  const client = new Client(
    { name: "test-host", version: "1" },
    {
      // CAPABILITY NEGOTIATION: tell the server what we can do. Anything we omit, the server must not use.
      capabilities: {
        ...(opts.sampling ? { sampling: {} } : {}),
        ...(opts.elicitation ? { elicitation: {} } : {}),
        ...(opts.roots ? { roots: { listChanged: true } } : {}),
      },
    }
  );

  if (opts.roots) {
    client.setRequestHandler(ListRootsRequestSchema, async () => {
      console.log("   [host] server asked for roots -> sharing only the sandbox");
      return { roots: [{ uri: pathToFileURL(sandbox).href, name: "sandbox" }] };
    });
  }
  if (opts.sampling) {
    client.setRequestHandler(CreateMessageRequestSchema, async (req) => {
      // content may be one block or an array of blocks; normalise, then keep only text blocks.
      const prompt = req.params.messages
        .flatMap((m) => (Array.isArray(m.content) ? m.content : [m.content]))
        .map((b) => (b.type === "text" ? b.text : ""))
        .join(" ");
      console.log(`   [host] server asked MY llm to think (${prompt.length} chars). A real host would ask the user to approve this.`);
      const body = prompt.replace(/^Summarize:\s*/i, "");
      return { model: "FAKE-LLM", role: "assistant" as const, content: { type: "text" as const, text: `Short version: ${body.split(" ").slice(0, 6).join(" ")}...` } };
    });
  }
  if (opts.elicitation) {
    client.setRequestHandler(ElicitRequestSchema, async (req) => {
      const a = answers.shift() ?? "decline";
      console.log(`   [host] server asks the human: "${req.params.message}" -> human says: ${a}`);
      if (a === "decline") return { action: "decline" as const };
      return { action: "accept" as const, content: { confirm: a === "yes" } };
    });
  }

  await client.connect(new StdioClientTransport({ command: "node", args: [SERVER], stderr: "ignore" }));
  return client;
}

try {
  heading("A. SAMPLING (server borrows the host's LLM)");
  {
    const c = await host({ sampling: true });
    console.log("summarize_note ->", text(await c.callTool({ name: "summarize_note", arguments: { text: "Meeting moved to Friday. Bring the budget report and the signed contract." } })));
    await c.close();
  }
  heading("A2. same tool, but the host does NOT support sampling");
  {
    const c = await host({});
    const r = await c.callTool({ name: "summarize_note", arguments: { text: "anything" } });
    console.log("isError =", r.isError, "|", text(r));
    await c.close();
  }

  heading("B. ROOTS (the folder boundary)");
  {
    const c = await host({ roots: true });
    console.log("list_files ->\n" + text(await c.callTool({ name: "list_files", arguments: {} })).replace(/^/gm, "   "));
    console.log("read_file notes.txt        ->", text(await c.callTool({ name: "read_file", arguments: { path: "notes.txt" } })));
    for (const evil of ["/etc/hostname", "../../../etc/hostname", "/etc/passwd"]) {
      const r = await c.callTool({ name: "read_file", arguments: { path: evil } });
      console.log(`read_file ${evil.padEnd(22)} -> isError=${r.isError} | ${text(r)}`);
    }
    await c.close();
  }
  heading("B2. host provides NO roots capability");
  {
    const c = await host({});
    const r = await c.callTool({ name: "read_file", arguments: { path: "notes.txt" } });
    console.log("isError =", r.isError, "|", text(r));
    await c.close();
  }

  heading("C. ELICITATION (ask the human before deleting)");
  {
    const c = await host({ roots: true, elicitation: true, userAnswers: ["no", "decline", "yes"] });
    for (const [file, label] of [["keep.txt", "human says NO"], ["keep.txt", "human DECLINES"], ["old-draft.txt", "human says YES"]]) {
      console.log(`\n-- delete ${file} (${label})`);
      console.log("   result ->", text(await c.callTool({ name: "delete_file", arguments: { path: file } })));
      console.log(`   file still exists? ${existsSync(join(sandbox, file))}`);
    }
    await c.close();
  }
  heading("C2. host can't elicit: server must FAIL CLOSED");
  {
    const c = await host({ roots: true });
    const r = await c.callTool({ name: "delete_file", arguments: { path: "keep.txt" } });
    console.log("isError =", r.isError, "|", text(r), "| keep.txt exists?", existsSync(join(sandbox, "keep.txt")));
    await c.close();
  }
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}
