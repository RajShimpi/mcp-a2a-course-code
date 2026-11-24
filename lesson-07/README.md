# Lesson 7: MCP and A2A Together

A Personal Assistant that uses **both** protocols in one program:

- **A2A** to ask the Flight Agent (Lesson 6) for flights, answering its "Which dates?" question in a loop
- **MCP** to save reminders with the todo server (Lessons 3–5)

```text
USER: "Plan my trip to Goa"
         |
   PERSONAL ASSISTANT  (src/assistant.ts)
         |
   +-----+------------------------------+
   | A2A (agent to agent)               | MCP (agent to tool)
   v                                    v
 Flight Agent                        todo server
 "Which dates?" (asks back)          add_todo, list_todos
 -> 3 flight options                 -> saved to ~/.todo-mcp/todos.json
```

## Setup

The assistant starts the todo server from `../todo-mcp/build/index.js`, so put the two projects side by side:

```text
some-folder/
  a2a-demo/    this folder
  todo-mcp/    from lesson-05 (run npm install && npm run build in it)
```

```bash
cd a2a-demo
npm install
npm run check
```

## Run

```bash
npm run agent                          # terminal 1: the Flight Agent on http://localhost:4001
npm run assistant                      # terminal 2: plan a trip to Goa, Dec 20 to 25
npm run assistant -- Goa "no idea"     # bad dates: gives up after 3 rounds, exit code 1
```

## The endless-loop bug

`steps/step1-assistant.ts` is the first version from the video. It has no round cap, so with bad dates the agent asks again and the assistant answers again, forever. The fix in `src/assistant.ts`: a `MAX_ROUNDS` cap, then `cancelTask` and a clear error.

## Exercise

Replace the preset `askUser` with a real question in the terminal (`node:readline/promises`). Try bad answers on purpose: does the cap still save you?
