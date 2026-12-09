/**
 * Connects to both instances of `./server.ts` and asserts that a task belongs
 * to the shared storage, not to the instance that created it: one task is
 * started on the first instance and followed, answered and completed through
 * the second; another is started on the first and cancelled through the second.
 *
 * HTTP only: `--http <url>` names the first instance; the second listens on
 * the next port.
 */
import { check, parseExampleArgs } from '@mcp-examples/shared';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { TasksClientExtension } from '@modelcontextprotocol/client/ext/tasks';

const { url } = parseExampleArgs();
const first = new URL(url);
const second = new URL(url);
second.port = String(Number(first.port) + 1);

async function connect(endpoint: URL, name: string): Promise<{ client: Client; tasks: TasksClientExtension }> {
    const tasks = new TasksClientExtension();
    const client = new Client(
        { name, version: '1.0.0' },
        // The elicitation capability lets the task ask for input; a task may only request what the creating client declared.
        { versionNegotiation: { mode: 'auto' }, capabilities: { elicitation: { form: {} } }, extensions: [tasks] }
    );
    await client.connect(new StreamableHTTPClientTransport(endpoint));
    return { client, tasks };
}

const a = await connect(first, 'persistent-tasks-client-a');
const b = await connect(second, 'persistent-tasks-client-b');

// 1. Started on A, followed to the end on B.
const started = await a.tasks.callTool({ name: 'bake_cake', arguments: { layers: 3 } });
if (started.kind !== 'task') throw new Error('expected a task handle');
const { taskId } = started.task;
console.log(`[client] task ${taskId} created on A`);

const seen: string[] = [];
const done = await b.tasks.waitFor(taskId, {
    onUpdate: async task => {
        seen.push(task.status);
        if (task.status !== 'input_required') return;
        check.deepEqual(Object.keys(task.inputRequests), ['frosting']);
        // An answer that is not an elicitation result is refused, and nothing is kept.
        await b.tasks.update(taskId, { frosting: { action: 'maybe' } as never }).then(
            () => check.fail('expected tasks/update to reject an invalid answer'),
            (error: unknown) => check.equal((error as { code?: number }).code, -32_602)
        );
        await b.tasks.update(taskId, { frosting: { action: 'accept', content: { frosting: 'chocolate' } } });
    }
});
console.log(`[client] B saw: ${[...new Set(seen)].join(' -> ')}`);
check.ok(seen.includes('input_required'));
check.equal(done.status, 'completed');
if (done.status !== 'completed') throw new Error('unreachable');
check.deepEqual(done.result['structuredContent'], { layers: 3, frosting: 'chocolate' });

// A reads the same result B saw.
const onA = await a.tasks.get(taskId);
check.equal(onA.status, 'completed');

// 2. Started on A, cancelled through B, cancelled as seen from A.
const second_ = await a.tasks.callTool({ name: 'bake_cake', arguments: { layers: 1 } });
if (second_.kind !== 'task') throw new Error('expected a task handle');
await b.tasks.cancel(second_.task.taskId);
const cancelled = await a.tasks.get(second_.task.taskId);
console.log(`[client] task ${second_.task.taskId} created on A, cancelled on B: ${cancelled.status}`);
check.equal(cancelled.status, 'cancelled');

await a.client.close();
await b.client.close();
