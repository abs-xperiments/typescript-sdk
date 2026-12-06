/**
 * The checks the `TaskStore` contract asks of every store, as functions a
 * store outside the SDK can call. `InMemoryTaskStore` uses them too.
 */

import type { ClientCapabilities, InputRequest, InputRequests, InputResponse } from '@modelcontextprotocol/core-internal';
import {
    codecForVersion,
    missingClientCapabilities,
    MODERN_WIRE_REVISION,
    ProtocolError,
    ProtocolErrorCode,
    requiredClientCapabilitiesForInputRequest
} from '@modelcontextprotocol/core-internal';

/**
 * Throws a `ProtocolError` (`-32602`) when `response` is not a valid result
 * for `request`, as `TaskStore.update` must for the answer at `key`. Call it
 * for every answer in an update before keeping any of them.
 *
 * Experimental: may change in a minor release while the extensions SEPs settle.
 *
 * @experimental
 */
export function assertValidInputResponse(key: string, request: InputRequest, response: InputResponse): void {
    const outcome = codecForVersion(MODERN_WIRE_REVISION).validateInputResponse(request.method, response);
    if (!outcome.ok && outcome.reason === 'invalid') {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, `inputResponses["${key}"] is not a valid ${request.method} result`);
    }
}

/**
 * The first of `requests` that needs a client capability `clientCapabilities`
 * does not declare, or `undefined` when all are covered or
 * `clientCapabilities` is `undefined`. Pass the `clientCapabilities` the task
 * was created with, and check before moving the task to `input_required`.
 *
 * Experimental: may change in a minor release while the extensions SEPs settle.
 *
 * @experimental
 */
export function findUncoveredInputRequest(
    requests: InputRequests,
    clientCapabilities: ClientCapabilities | undefined
): { key: string; method: string } | undefined {
    if (clientCapabilities === undefined) return undefined;
    for (const [key, request] of Object.entries(requests)) {
        const required = requiredClientCapabilitiesForInputRequest(request);
        if (required !== undefined && missingClientCapabilities(required, clientCapabilities) !== undefined) {
            return { key, method: request.method };
        }
    }
    return undefined;
}
