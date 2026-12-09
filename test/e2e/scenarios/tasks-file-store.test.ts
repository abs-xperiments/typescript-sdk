/**
 * The `TaskStore` contract cases against a store that keeps nothing in memory:
 * `FileTaskStore` from `examples/ext-tasks-persistent`, with a second store
 * object over the same file as the peer.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { expect, vi } from 'vitest';

import { FileTaskStore } from '../../../examples/ext-tasks-persistent/fileTaskStore';
import type { TaskStoreContractHarness } from '../../../packages/server/src/ext/tasks/storeContract';
import { taskStoreContractCases } from '../../../packages/server/src/ext/tasks/storeContract';
import { verifies } from '../helpers/verifies';

const fileStores = async (): Promise<TaskStoreContractHarness> => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const dir = mkdtempSync(path.join(tmpdir(), 'file-task-store-'));
    const file = path.join(dir, 'tasks.json');
    const store = new FileTaskStore(file);
    return {
        store,
        peer: new FileTaskStore(file),
        drive: {
            requireInput: (taskId, requests) => store.requireInput(taskId, requests),
            complete: (taskId, result) => store.complete(taskId, result),
            fail: (taskId, error) => store.fail(taskId, error)
        },
        advanceTime: async ms => {
            vi.advanceTimersByTime(ms);
        },
        teardown: async () => {
            vi.useRealTimers();
            rmSync(dir, { recursive: true, force: true });
        }
    };
};

verifies('typescript:tasks:store:shared-file-contract', async () => {
    const broken: string[] = [];
    for (const contractCase of taskStoreContractCases) {
        try {
            await contractCase.run(fileStores);
        } catch (error) {
            broken.push(`${contractCase.name}: ${(error as Error).message}`);
        }
    }
    expect(broken).toEqual([]);
});
