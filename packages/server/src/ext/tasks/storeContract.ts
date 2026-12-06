/**
 * Contract cases for a {@link TaskStore}, independent of any test runner: each
 * case rejects with an `Error` naming the first rule the store broke.
 */

import type { CallToolResult, InputRequests, InputResponses } from '@modelcontextprotocol/core-internal';

import type { TaskStore } from './store';

/**
 * What a contract case needs from the store under test.
 *
 * Experimental: may change in a minor release while the extensions SEPs settle.
 *
 * @experimental
 */
export interface TaskStoreContractHarness {
    /** The store under test. */
    store: TaskStore;
    /** A second store object over the same storage; cases marked `requires: ['peer']` create through `store` and use this. */
    peer?: TaskStore;
    /** Drives a task the way this store's execution would. */
    drive: {
        /** Resolves once the task is `input_required` with `requests`; rejects when the store refuses them. */
        requireInput(taskId: string, requests: InputRequests): Promise<void>;
        complete(taskId: string, result: CallToolResult): Promise<void>;
        fail(taskId: string, error: { code: number; message: string }): Promise<void>;
    };
    /** Moves the store's clock forward; cases marked `requires: ['advanceTime']` need it. */
    advanceTime?(ms: number): Promise<void>;
    teardown?(): Promise<void>;
}

/**
 * One rule of the `TaskStore` contract.
 *
 * Experimental: may change in a minor release while the extensions SEPs settle.
 *
 * @experimental
 */
export interface TaskStoreContractCase {
    name: string;
    /** Harness members the case needs; skip it when the harness lacks them. */
    requires?: readonly ('peer' | 'advanceTime')[];
    /** Rejects with an `Error` describing the first violated rule. */
    run(setup: () => Promise<TaskStoreContractHarness>): Promise<void>;
}

interface Stores {
    h: TaskStoreContractHarness;
    /** Creates tasks and drives them. */
    writer: TaskStore;
    /** Reads, answers and cancels them: `peer` in the cross-instance variant. */
    other: TaskStore;
}

const ask = (message: string) =>
    ({
        method: 'elicitation/create',
        params: { message, mode: 'form', requestedSchema: { type: 'object', properties: {} } }
    }) as const;
const ACCEPT = { action: 'accept', content: {} } as const;
const INVALID = { action: 'maybe' } as unknown as InputResponses[string];
const TERMINAL = new Set(['completed', 'failed', 'cancelled']);
const ELICITATION = { elicitation: {} };

function check(condition: boolean, rule: string): asserts condition {
    if (!condition) throw new Error(`TaskStore contract: ${rule}`);
}

const canonical = (value: unknown): string =>
    JSON.stringify(value, (_key, v: unknown) =>
        v !== null && typeof v === 'object' && !Array.isArray(v)
            ? Object.fromEntries(Object.entries(v as Record<string, unknown>).toSorted(([a], [b]) => (a < b ? -1 : 1)))
            : v
    );

const settled = async (promise: Promise<unknown>): Promise<void> => {
    try {
        await promise;
    } catch {
        // Only the state the store ends in matters.
    }
};

const outstandingKeys = async (store: TaskStore, taskId: string): Promise<string[] | undefined> => {
    const task = await store.get(taskId);
    return task?.status === 'input_required' ? Object.keys(task.inputRequests).toSorted() : undefined;
};

const RULES: { name: string; requires?: readonly 'advanceTime'[]; crossOnly?: true; run(s: Stores): Promise<void> }[] = [
    {
        name: 'get succeeds as soon as create resolves',
        async run({ writer, other }) {
            const task = await writer.create({ ttlMs: null });
            const read = await other.get(task.taskId);
            check(read?.taskId === task.taskId, 'get(taskId) must find a task once create has resolved');
            check(read.status === 'working', `a new task is working, got ${read.status}`);
        }
    },
    {
        name: 'an unknown task id is not found by get, update or cancel',
        async run({ other }) {
            const id = `unknown-${crypto.randomUUID()}`;
            check((await other.get(id)) === undefined, 'get must resolve undefined for an unknown task');
            check((await other.update(id, { a: ACCEPT })) === false, 'update must resolve false for an unknown task');
            check((await other.cancel(id)) === false, 'cancel must resolve false for an unknown task');
        }
    },
    {
        name: 'a task bound to one principal is not found by another',
        async run({ writer, other }) {
            const { taskId } = await writer.create({ ttlMs: null, principal: 'alice' });
            for (const access of [{ principal: 'bob' }, {}, undefined]) {
                const who = access?.principal ?? 'no principal';
                check((await other.get(taskId, access)) === undefined, `get with ${who} must not find alice's task`);
                check((await other.update(taskId, { a: ACCEPT }, access)) === false, `update with ${who} must not find alice's task`);
                check((await other.cancel(taskId, access)) === false, `cancel with ${who} must not find alice's task`);
            }
            const own = await other.get(taskId, { principal: 'alice' });
            check(own?.status === 'working', "alice still finds her task, unchanged by another principal's cancel");
        }
    },
    {
        name: 'a task created without a principal is found without one',
        async run({ writer, other }) {
            const { taskId } = await writer.create({ ttlMs: null });
            const found = await other.get(taskId);
            check(found?.taskId === taskId, 'get without a principal must find an unbound task');
            check((await other.cancel(taskId)) === true, 'cancel without a principal must find an unbound task');
        }
    },
    {
        name: 'update ignores unknown keys and keys already answered',
        async run({ h, writer, other }) {
            const { taskId } = await writer.create({ ttlMs: null, clientCapabilities: ELICITATION });
            await h.drive.requireInput(taskId, { a: ask('a'), b: ask('b') });
            check(
                (await other.update(taskId, { a: ACCEPT, zzz: INVALID })) === true,
                'update must ignore an unknown key, even an invalid answer'
            );
            check(
                (await other.update(taskId, { a: INVALID })) === true,
                'update must ignore a key already answered, even an invalid answer'
            );
            check(canonical(await outstandingKeys(other, taskId)) === canonical(['b']), 'only the unanswered key stays outstanding');
        }
    },
    {
        name: 'a partial update keeps the task input_required; the last answer moves it on',
        async run({ h, writer, other }) {
            const { taskId } = await writer.create({ ttlMs: null, clientCapabilities: ELICITATION });
            await h.drive.requireInput(taskId, { a: ask('a'), b: ask('b') });
            check(canonical(await outstandingKeys(other, taskId)) === canonical(['a', 'b']), 'input_required lists every requested key');
            await other.update(taskId, { a: ACCEPT });
            check(
                canonical(await outstandingKeys(other, taskId)) === canonical(['b']),
                'after a partial update the task is input_required for the rest'
            );
            await other.update(taskId, { b: ACCEPT });
            const after = await other.get(taskId);
            check(after !== undefined && after.status !== 'input_required', 'once every key is answered the task leaves input_required');
        }
    },
    {
        name: 'an invalid answer is refused with -32602 and nothing from that update is kept',
        async run({ h, writer, other }) {
            const { taskId } = await writer.create({ ttlMs: null, clientCapabilities: ELICITATION });
            await h.drive.requireInput(taskId, { a: ask('a'), b: ask('b') });
            let error: unknown;
            try {
                await other.update(taskId, { a: ACCEPT, b: INVALID });
            } catch (error_) {
                error = error_;
            }
            check((error as { code?: unknown } | undefined)?.code === -32_602, 'update must throw a -32602 error for an invalid answer');
            check(
                canonical(await outstandingKeys(other, taskId)) === canonical(['a', 'b']),
                'the valid answer in a refused update must not be kept'
            );
        }
    },
    {
        name: 'cancel acknowledges a known task and is idempotent once terminal',
        async run({ h, writer, other }) {
            const working = await writer.create({ ttlMs: null });
            check((await other.cancel(working.taskId)) === true, 'cancel must resolve true for a known task');
            check((await other.cancel(working.taskId)) === true, 'a second cancel must resolve true');
            const done = await writer.create({ ttlMs: null });
            await h.drive.complete(done.taskId, { content: [] });
            check((await other.cancel(done.taskId)) === true, 'cancel must resolve true for a completed task');
        }
    },
    {
        name: 'after cancel the task ends cancelled, completed or failed, and stays terminal',
        async run({ h, writer, other }) {
            const { taskId } = await writer.create({ ttlMs: null, clientCapabilities: ELICITATION });
            await other.cancel(taskId);
            await settled(h.drive.complete(taskId, { content: [] }));
            const ended = await other.get(taskId);
            const status = ended?.status;
            check(status !== undefined && TERMINAL.has(status), `a cancelled task must end terminal, got ${status}`);
            await settled(h.drive.requireInput(taskId, { late: ask('late') }));
            const later = await other.get(taskId);
            check(later?.status === status, `a terminal task must stay ${status}`);
        }
    },
    {
        name: "a terminal task's status, result and error never change",
        async run({ h, writer, other }) {
            const result: CallToolResult = { content: [{ type: 'text', text: 'done' }] };
            const done = await writer.create({ ttlMs: null, clientCapabilities: ELICITATION });
            await h.drive.complete(done.taskId, result);
            const failed = await writer.create({ ttlMs: null, clientCapabilities: ELICITATION });
            const error = { code: -32_000, message: 'boom' };
            await h.drive.fail(failed.taskId, error);
            for (const { taskId } of [done, failed]) {
                await settled(h.drive.complete(taskId, { content: [{ type: 'text', text: 'again' }] }));
                await settled(h.drive.fail(taskId, { code: -32_001, message: 'again' }));
                await settled(h.drive.requireInput(taskId, { late: ask('late') }));
                await settled(other.update(taskId, { late: ACCEPT }));
                await other.cancel(taskId);
            }
            const a = await other.get(done.taskId);
            check(a?.status === 'completed' && canonical(a.result) === canonical(result), 'a completed task keeps its status and result');
            const b = await other.get(failed.taskId);
            check(b?.status === 'failed' && canonical(b.error) === canonical(error), 'a failed task keeps its status and error');
        }
    },
    {
        name: 'a task is not found once its ttlMs has passed',
        requires: ['advanceTime'],
        async run({ h, writer, other }) {
            const { taskId } = await writer.create({ ttlMs: 1000 });
            await h.advanceTime!(999);
            check((await other.get(taskId)) !== undefined, 'a task is found before its ttlMs has passed');
            await h.advanceTime!(2);
            check((await other.get(taskId)) === undefined, 'get must not find a task after its ttlMs');
            check((await other.update(taskId, { a: ACCEPT })) === false, 'update must not find a task after its ttlMs');
            check((await other.cancel(taskId)) === false, 'cancel must not find a task after its ttlMs');
        }
    },
    {
        name: 'each write through one store object is seen through the other at once',
        crossOnly: true,
        async run({ h, writer, other }) {
            const { taskId } = await writer.create({ ttlMs: null, clientCapabilities: ELICITATION });
            const created = await other.get(taskId);
            check(created?.status === 'working', 'the other store object finds the new task working');
            await h.drive.requireInput(taskId, { a: ask('a') });
            check(
                canonical(await outstandingKeys(other, taskId)) === canonical(['a']),
                'the other store object sees the input request at once'
            );
            await other.update(taskId, { a: ACCEPT });
            const answered = await writer.get(taskId);
            check(answered !== undefined && answered.status !== 'input_required', 'the creating store object sees the answer at once');
            await other.cancel(taskId);
            const cancelled = await writer.get(taskId);
            check(cancelled?.status === 'cancelled', 'the creating store object sees the cancel at once');
        }
    },
    {
        name: 'an input request key is never requested twice in a task',
        async run({ h, writer, other }) {
            const { taskId } = await writer.create({ ttlMs: null, clientCapabilities: ELICITATION });
            await h.drive.requireInput(taskId, { a: ask('a') });
            await other.update(taskId, { a: ACCEPT });
            await settled(h.drive.requireInput(taskId, { a: ask('again') }));
            const keys = await outstandingKeys(other, taskId);
            check(!keys?.includes('a'), 'a key already used must not be requested again');
        }
    }
];

const withStores = (run: (s: Stores) => Promise<void>, cross: boolean) => async (setup: () => Promise<TaskStoreContractHarness>) => {
    const h = await setup();
    try {
        const other = cross ? h.peer : h.store;
        check(other !== undefined, 'this case needs a peer store');
        await run({ h, writer: h.store, other });
    } finally {
        await h.teardown?.();
    }
};

/**
 * The `TaskStore` contract as runner-neutral cases. Each rule appears twice:
 * once through `store` alone, and once creating through `store` and reading,
 * answering and cancelling through `peer`; the rule about seeing each other's
 * writes appears only across the two.
 *
 * Experimental: may change in a minor release while the extensions SEPs settle.
 *
 * @experimental
 */
export const taskStoreContractCases: readonly TaskStoreContractCase[] = RULES.flatMap(rule => [
    ...(rule.crossOnly ? [] : [{ name: rule.name, ...(rule.requires && { requires: rule.requires }), run: withStores(rule.run, false) }]),
    { name: `${rule.name} (across instances)`, requires: [...(rule.requires ?? []), 'peer'], run: withStores(rule.run, true) }
]);
