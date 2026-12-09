/**
 * A `TaskStore` that keeps every task in one JSON file and nothing in memory:
 * any number of store objects, in any number of server instances, can share
 * the file. No timers, abort signals or pending promises; expiry is computed
 * on read, and each task's status is derived from the facts stored for it.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

import type { CallToolResult, ClientCapabilities } from '@modelcontextprotocol/server';
import type {
    CreateTaskParams,
    DetailedTask,
    InputRequests,
    InputResponses,
    Task,
    TaskAccess,
    TaskStore
} from '@modelcontextprotocol/server/ext/tasks';
import { assertValidInputResponse, findUncoveredInputRequest } from '@modelcontextprotocol/server/ext/tasks';

type TaskError = { code: number; message: string };

/** What the file holds for one task. */
export interface StoredTask {
    taskId: string;
    createdAt: number;
    lastUpdatedAt: number;
    ttlMs: number | null;
    pollIntervalMs?: number;
    principal?: string;
    context?: Record<string, unknown>;
    clientCapabilities?: ClientCapabilities;
    statusMessage?: string;
    /** Every input request the task has made, by key. */
    requests: InputRequests;
    answers: InputResponses;
    answeredAt?: number;
    outcome?: { status: 'completed'; result: CallToolResult } | { status: 'failed'; error: TaskError } | { status: 'cancelled' };
}

/** What a task's work records next, derived from its stored facts and the time. */
export interface Progress {
    statusMessage?: string;
    requireInput?: InputRequests;
    complete?: CallToolResult;
    fail?: TaskError;
}

type Tasks = Record<string, StoredTask>;

export class FileTaskStore implements TaskStore {
    constructor(
        readonly path: string,
        private readonly progress?: (task: Readonly<StoredTask>, now: number) => Progress | undefined
    ) {}

    async create(params: CreateTaskParams): Promise<Task> {
        return this.#transact((tasks, now) => {
            const task: StoredTask = {
                taskId: randomUUID(),
                createdAt: now,
                lastUpdatedAt: now,
                ttlMs: params.ttlMs,
                ...(params.pollIntervalMs !== undefined && { pollIntervalMs: params.pollIntervalMs }),
                ...(params.principal !== undefined && { principal: params.principal }),
                ...(params.context !== undefined && { context: params.context }),
                ...(params.clientCapabilities !== undefined && { clientCapabilities: params.clientCapabilities }),
                requests: {},
                answers: {}
            };
            tasks[task.taskId] = task;
            return snapshot(task);
        });
    }

    async get(taskId: string, access?: TaskAccess): Promise<DetailedTask | undefined> {
        return this.#transact((tasks, now) => {
            const task = this.#load(tasks, taskId, access, now);
            return task && detailed(task);
        });
    }

    async update(taskId: string, inputResponses: InputResponses, access?: TaskAccess): Promise<boolean> {
        return this.#transact((tasks, now) => {
            const task = this.#load(tasks, taskId, access, now);
            if (task === undefined) return false;
            if (task.outcome !== undefined) return true;
            // Unknown and already answered keys are ignored; every answer is checked before any is kept.
            const accepted: InputResponses = {};
            for (const [key, response] of Object.entries(inputResponses)) {
                if (!Object.hasOwn(task.requests, key) || Object.hasOwn(task.answers, key)) continue;
                assertValidInputResponse(key, task.requests[key]!, response);
                accepted[key] = response;
            }
            if (Object.keys(accepted).length > 0) {
                Object.assign(task.answers, accepted);
                task.answeredAt = task.lastUpdatedAt = now;
            }
            return true;
        });
    }

    async cancel(taskId: string, access?: TaskAccess): Promise<boolean> {
        return this.#transact((tasks, now) => {
            const task = this.#load(tasks, taskId, access, now);
            if (task === undefined) return false;
            if (task.outcome === undefined) settle(task, { status: 'cancelled' }, now);
            return true;
        });
    }

    /** Records that the task waits for these answers. Throws when it may not ask for them. */
    async requireInput(taskId: string, requests: InputRequests): Promise<void> {
        this.#transact((tasks, now) => ask(this.#live(tasks, taskId), requests, now));
    }

    async complete(taskId: string, result: CallToolResult): Promise<void> {
        this.#transact((tasks, now) => settle(this.#live(tasks, taskId), { status: 'completed', result }, now));
    }

    async fail(taskId: string, error: TaskError): Promise<void> {
        this.#transact((tasks, now) => settle(this.#live(tasks, taskId), { status: 'failed', error }, now));
    }

    // Synchronous I/O keeps each read-modify-write whole within a process; across processes, use a database.
    #transact<T>(change: (tasks: Tasks, now: number) => T): T {
        const now = Date.now();
        const before = existsSync(this.path) ? readFileSync(this.path, 'utf8') : '{}';
        const tasks = JSON.parse(before) as Tasks;
        for (const [id, task] of Object.entries(tasks)) {
            if (task.ttlMs !== null && now >= task.createdAt + task.ttlMs) delete tasks[id];
        }
        const value = change(tasks, now);
        const after = JSON.stringify(tasks);
        if (after !== before) {
            const temp = `${this.path}.${randomUUID()}.tmp`;
            writeFileSync(temp, after);
            renameSync(temp, this.path);
        }
        return value;
    }

    /** The task if this caller may reach it, brought up to date with what its stored facts say happens next. */
    #load(tasks: Tasks, taskId: string, access: TaskAccess | undefined, now: number): StoredTask | undefined {
        const task = Object.hasOwn(tasks, taskId) ? tasks[taskId] : undefined;
        if (task === undefined || (task.principal !== undefined && task.principal !== access?.principal)) return undefined;
        const next = task.outcome === undefined ? this.progress?.(task, now) : undefined;
        if (next?.statusMessage !== undefined && next.statusMessage !== task.statusMessage) {
            task.statusMessage = next.statusMessage;
            task.lastUpdatedAt = now;
        }
        if (next?.requireInput !== undefined) {
            try {
                ask(task, next.requireInput, now);
            } catch (error) {
                settle(task, { status: 'failed', error: { code: -32_603, message: String(error) } }, now);
            }
        }
        if (next?.complete !== undefined) settle(task, { status: 'completed', result: next.complete }, now);
        if (next?.fail !== undefined) settle(task, { status: 'failed', error: next.fail }, now);
        return task;
    }

    #live(tasks: Tasks, taskId: string): StoredTask | undefined {
        const task = Object.hasOwn(tasks, taskId) ? tasks[taskId] : undefined;
        return task?.outcome === undefined ? task : undefined;
    }
}

const outstanding = (task: StoredTask): string[] => Object.keys(task.requests).filter(key => !Object.hasOwn(task.answers, key));

function ask(task: StoredTask | undefined, requests: InputRequests, now: number): void {
    if (task === undefined) throw new Error('The task is not running');
    if (outstanding(task).length > 0) throw new Error(`Task "${task.taskId}" is already waiting for input`);
    const reused = Object.keys(requests).find(key => Object.hasOwn(task.requests, key));
    if (reused !== undefined) throw new Error(`Task "${task.taskId}" already used the input request key "${reused}"`);
    const uncovered = findUncoveredInputRequest(requests, task.clientCapabilities);
    if (uncovered !== undefined) {
        throw new Error(`Task "${task.taskId}" cannot request "${uncovered.key}" (${uncovered.method}): the client did not declare it`);
    }
    Object.assign(task.requests, requests);
    task.lastUpdatedAt = now;
}

function settle(task: StoredTask | undefined, outcome: NonNullable<StoredTask['outcome']>, now: number): void {
    if (task === undefined || task.outcome !== undefined) return;
    task.outcome = outcome;
    task.lastUpdatedAt = now;
}

function snapshot(task: StoredTask): Task {
    return {
        taskId: task.taskId,
        status: 'working',
        ...(task.statusMessage !== undefined && { statusMessage: task.statusMessage }),
        createdAt: new Date(task.createdAt).toISOString(),
        lastUpdatedAt: new Date(task.lastUpdatedAt).toISOString(),
        ttlMs: task.ttlMs,
        ...(task.pollIntervalMs !== undefined && { pollIntervalMs: task.pollIntervalMs })
    };
}

function detailed(task: StoredTask): DetailedTask {
    const base = snapshot(task);
    switch (task.outcome?.status) {
        case 'completed': {
            return { ...base, status: 'completed', result: task.outcome.result as { [key: string]: unknown } };
        }
        case 'failed': {
            return { ...base, status: 'failed', error: task.outcome.error };
        }
        case 'cancelled': {
            return { ...base, status: 'cancelled' };
        }
    }
    const keys = outstanding(task);
    if (keys.length === 0) return { ...base, status: 'working' };
    return { ...base, status: 'input_required', inputRequests: Object.fromEntries(keys.map(key => [key, task.requests[key]!])) };
}
