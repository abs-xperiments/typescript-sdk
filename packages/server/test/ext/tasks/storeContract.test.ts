import { describe, it, vi } from 'vitest';

import { InMemoryTaskStore } from '../../../src/ext/tasks/index';
import type { TaskStoreContractHarness } from '../../../src/ext/tasks/storeContract';
import { taskStoreContractCases } from '../../../src/ext/tasks/storeContract';

// requireInput's refusals are already-rejected promises, so a few microtasks tell refused from waiting.
const flush = async () => {
    for (let i = 0; i < 3; i++) await Promise.resolve();
};

const inMemory = (withPeer: boolean) => async (): Promise<TaskStoreContractHarness> => {
    vi.useFakeTimers();
    const store = new InMemoryTaskStore();
    return {
        store,
        // One object is its own peer: this proves the harness, not cross-process storage.
        ...(withPeer && { peer: store }),
        drive: {
            async requireInput(taskId, requests) {
                let refused: unknown;
                store
                    .handle(taskId)
                    .requireInput(requests)
                    .catch((error: unknown) => (refused ??= error));
                await flush();
                if (refused !== undefined) throw refused;
            },
            complete: (taskId, result) => store.handle(taskId).complete(result),
            fail: (taskId, error) => store.handle(taskId).fail(error)
        },
        advanceTime: async ms => {
            await vi.advanceTimersByTimeAsync(ms);
        },
        teardown: async () => {
            store.close();
            vi.useRealTimers();
        }
    };
};

for (const withPeer of [false, true]) {
    describe(`TaskStore contract: InMemoryTaskStore${withPeer ? ' with a peer' : ''}`, () => {
        for (const contractCase of taskStoreContractCases) {
            it.skipIf(!withPeer && contractCase.requires?.includes('peer'))(contractCase.name, () => contractCase.run(inMemory(withPeer)));
        }
    });
}
