# Lesson 9: Streaming

The same Flight Agent, now watched **live**. A streaming client sends one request and prints every event the moment the agent publishes it, over **SSE** (Server-Sent Events): a normal HTTP response that stays open, with `Content-Type: text/event-stream`.

The agent needed **no changes**: since Lesson 6 its executor publishes three progress updates ("Searching 3 airlines...", "Comparing prices...", "Checking seat availability..."), and its card says `capabilities.streaming: true`. The new file is `src/stream-client.ts`.

```bash
cd a2a-demo
npm install
npm run check
npm run agent          # terminal 1: the agent on http://localhost:4001
```

(`npm run assistant` from Lessons 7 and 8 still needs the Lesson 5 todo server next to this folder; streaming does not.)

## The raw stream with curl (terminal 2)

`stream1.json` is `request1.json` with the method `SendStreamingMessage` and the dates included. `-N` turns off curl's buffering so each event prints as it arrives.

```bash
curl -s localhost:4001/.well-known/agent-card.json | jq .capabilities
curl -sN -i localhost:4001/a2a/jsonrpc -H 'content-type: application/json' -H 'A2A-Version: 1.0' -d @stream1.json
```

## The streaming client

```bash
npm run stream                              # task, working, 3 progress notes, artifact, completed
npm run stream -- "Find flights to Goa"     # no dates: the stream ends at input-required
```

With auth on (Lesson 8), the client sends the token from `AGENT_TOKEN`:

```bash
AGENT_TOKEN=demo-token-123 npm run agent    # terminal 1
AGENT_TOKEN=demo-token-123 npm run stream   # terminal 2
```

If the agent's card says `streaming: false`, the SDK's `sendMessageStream` falls back to one normal `SendMessage` and yields a single event (the final task), so the same client works with both kinds of agent.

## Exercise

1. In `stream-client.ts`, print the artifact's text (the three flights) when it arrives. Hint: `a.parts`, and each part's `content`.
2. Add a fourth progress step, "Holding your seat...", to the executor. Restart the agent (a running agent keeps its old code) and watch it stream.
