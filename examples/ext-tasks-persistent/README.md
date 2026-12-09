# ext-tasks-persistent

A [Tasks extension](https://github.com/modelcontextprotocol/ext-tasks) server whose tasks outlive any one server instance. `FileTaskStore` keeps every task in one JSON file and nothing in memory: no timers, abort signals or pending promises. Expiry is computed on read, and a task's status is derived from what the file holds for it.

`server.ts` runs two instances in one process, each with its own `createMcpHandler` and its own `FileTaskStore` object over the same file, as two hosts behind a load balancer would. The one tool, `bake_cake`, starts nothing: the store works out on each read whether the cake is mixing, waiting for a frosting answer, baking, or done.

The client starts a task on the first instance and follows, answers and completes it through the second, then starts another on the first and cancels it through the second.

```bash
pnpm tsx examples/ext-tasks-persistent/server.ts --http --port 3000     # instances on :3000 and :3001
pnpm tsx examples/ext-tasks-persistent/client.ts --http http://127.0.0.1:3000/mcp
```

`FileTaskStore` makes the two checks every store owes the contract with the SDK's own functions: `findUncoveredInputRequest` before a task asks for input, and `assertValidInputResponse` for each answer. Synchronous file access keeps each read-modify-write whole within one process; across processes, a database's transactions do that job.
