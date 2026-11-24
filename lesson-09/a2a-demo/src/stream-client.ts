// STREAMING client: print each event the moment the agent publishes it.
import { Role, TaskState } from "@a2a-js/sdk";
import type { SendMessageRequest } from "@a2a-js/sdk";
import { ClientFactory } from "@a2a-js/sdk/client";
import { message, textOf } from "./helpers.js";

const AGENT_URL = process.env.FLIGHT_AGENT_URL ?? "http://localhost:4001";
const token = process.env.AGENT_TOKEN;
const options = token ? { serviceParameters: { Authorization: `Bearer ${token}` } } : undefined;

const request: SendMessageRequest = {
  tenant: "",
  message: message(Role.ROLE_USER, process.argv[2] ?? "Find flights to Goa, Dec 20 to 25"),
  configuration: undefined,
  metadata: undefined,
};

const client = await new ClientFactory().createFromUrl(AGENT_URL);
const t0 = Date.now();
const at = () => `+${String(Date.now() - t0).padStart(4)}ms`;

// sendMessageStream is an AsyncGenerator: `for await` hands us each event as it arrives.
for await (const event of client.sendMessageStream(request, options)) {
  switch (event.payload?.$case) {
    case "task":
      console.log(`${at()}  TASK created      state=${TaskState[event.payload.value.status?.state ?? 0]}`);
      break;
    case "statusUpdate": {
      const s = event.payload.value.status;
      const note = textOf(s?.message);
      console.log(`${at()}  STATUS            state=${TaskState[s?.state ?? 0]}${note ? `  "${note}"` : ""}`);
      break;
    }
    case "artifactUpdate": {
      const a = event.payload.value.artifact;
      console.log(`${at()}  ARTIFACT          "${a?.name}" (${a?.parts.length} part)`);
      break;
    }
    case "message":
      console.log(`${at()}  MESSAGE           "${textOf(event.payload.value)}"`);
      break;
  }
}
console.log(`${at()}  stream closed`);
