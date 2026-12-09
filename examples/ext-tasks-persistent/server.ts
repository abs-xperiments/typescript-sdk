/**
 * Two server instances in one process, each with its own `createMcpHandler`
 * and its own `FileTaskStore` over the same file: a task created through one
 * is read, answered and cancelled through the other, as it would be behind a
 * load balancer or on a serverless host.
 *
 * One tool, `bake_cake`. Nothing runs between requests: the store derives the
 * task's progress on each read from its stored facts (when it was created,
 * whether the frosting question was answered and when), so it mixes, asks
 * which frosting (`input_required`), bakes, and completes.
 *
 * HTTP only: the first instance listens on `--port <N>`, the second on N + 1.
 */
import { tmpdir } from 'node:os';
import path from 'node:path';

import { serve } from '@hono/node-server';
import { parseExampleArgs } from '@mcp-examples/shared';
import { createMcpHonoApp } from '@modelcontextprotocol/hono';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { TasksExtension } from '@modelcontextprotocol/server/ext/tasks';
import * as z from 'zod/v4';

import type { Progress, StoredTask } from './fileTaskStore';
import { FileTaskStore } from './fileTaskStore';

const MIX_MS = 200;
const BAKE_MS = 200;

/** The bake, as a function of what the store holds: no timer drives it. */
function bake(task: Readonly<StoredTask>, now: number): Progress | undefined {
    const layers = task.context?.['layers'] as number;
    if (!Object.hasOwn(task.requests, 'frosting')) {
        if (now - task.createdAt < MIX_MS) return { statusMessage: `mixing ${layers} layers` };
        return {
            requireInput: {
                frosting: {
                    method: 'elicitation/create',
                    params: {
                        message: 'Which frosting?',
                        mode: 'form',
                        requestedSchema: { type: 'object', properties: { frosting: { type: 'string', enum: ['vanilla', 'chocolate'] } } }
                    }
                }
            }
        };
    }
    const answer = task.answers['frosting'] as { content?: { frosting?: string } } | undefined;
    if (answer === undefined || task.answeredAt === undefined) return undefined;
    const frosting = answer.content?.frosting ?? 'plain';
    if (now - task.answeredAt < BAKE_MS) return { statusMessage: `baking with ${frosting} frosting` };
    return {
        complete: {
            content: [{ type: 'text', text: `${layers}-layer cake, ${frosting} frosting` }],
            structuredContent: { layers, frosting }
        }
    };
}

const file = path.join(tmpdir(), `mcp-ext-tasks-persistent-${process.pid}.json`);

function serveInstance(port: number, name: string): void {
    // This instance's own store object; the file is the only thing it shares.
    const tasks = new TasksExtension(new FileTaskStore(file, bake), { defaultPollIntervalMs: 50 });

    const handler = createMcpHandler(() => {
        const mcp = new McpServer({ name, version: '1.0.0' }, { extensions: [tasks] });
        mcp.registerTool(
            'bake_cake',
            {
                description: 'Bake a cake as a task: mixes, asks for a frosting, bakes.',
                inputSchema: z.object({ layers: z.number().int().min(1).max(5) })
            },
            // The task's context is all the work needs; any instance can read it.
            async ({ layers }, ctx) => tasks.create(ctx, { ttlMs: 60_000, context: { layers } })
        );
        return mcp;
    });

    // `createMcpHonoApp()` arms localhost host/origin validation by default; bind loopback explicitly to match.
    const app = createMcpHonoApp();
    app.all('/mcp', c => handler.fetch(c.req.raw));
    serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => {
        console.error(`[${name}] listening on http://127.0.0.1:${port}/mcp, tasks in ${file}`);
    });
}

const { port } = parseExampleArgs();
serveInstance(port + 1, 'instance-b');
serveInstance(port, 'instance-a');
