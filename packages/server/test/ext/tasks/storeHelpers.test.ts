import { ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/core-internal';
import { describe, expect, it } from 'vitest';

import type { InputRequest, InputResponse } from '../../../src/ext/tasks/index';
import { assertValidInputResponse, findUncoveredInputRequest } from '../../../src/ext/tasks/index';

const form = {
    method: 'elicitation/create',
    params: { message: 'q', mode: 'form', requestedSchema: { type: 'object', properties: {} } }
} as const satisfies InputRequest;
const url = {
    method: 'elicitation/create',
    params: { message: 'q', mode: 'url', url: 'https://example.com', elicitationId: 'e1' }
} as const satisfies InputRequest;
const sampling = { method: 'sampling/createMessage', params: { messages: [], maxTokens: 10 } } as const satisfies InputRequest;
const samplingWithTools = {
    method: 'sampling/createMessage',
    params: { messages: [], maxTokens: 10, tools: [{ name: 't', inputSchema: { type: 'object' } }] }
} as const satisfies InputRequest;
const roots = { method: 'roots/list' } as const satisfies InputRequest;

describe('assertValidInputResponse', () => {
    it.each([
        ['elicitation/create', form, { action: 'accept', content: { a: 'x' } }],
        ['sampling/createMessage', sampling, { role: 'assistant', content: { type: 'text', text: 'hi' }, model: 'm' }],
        ['roots/list', roots, { roots: [{ uri: 'file:///a' }] }]
    ])('accepts a valid %s result', (_method, request, response) => {
        expect(() => assertValidInputResponse('k', request, response as InputResponse)).not.toThrow();
    });

    it.each([
        ['elicitation/create', form, { action: 'maybe' }],
        ['sampling/createMessage', sampling, { role: 'assistant', content: { type: 'text', text: 'hi' } }],
        ['roots/list', roots, {}]
    ])('throws -32602 for an invalid %s result', (method, request, response) => {
        let thrown: unknown;
        try {
            assertValidInputResponse('k', request, response as InputResponse);
        } catch (error) {
            thrown = error;
        }
        expect(thrown).toBeInstanceOf(ProtocolError);
        expect(thrown).toMatchObject({
            code: ProtocolErrorCode.InvalidParams,
            message: `inputResponses["k"] is not a valid ${method} result`
        });
    });

    it('does not judge a method that is not an input request on 2026-07-28', () => {
        const unknown = { method: 'tools/list' } as unknown as InputRequest;
        expect(() => assertValidInputResponse('k', unknown, {} as InputResponse)).not.toThrow();
    });
});

describe('findUncoveredInputRequest', () => {
    it('returns undefined when no client capabilities were recorded', () => {
        expect(findUncoveredInputRequest({ a: form, b: sampling }, undefined)).toBeUndefined();
    });

    it('returns undefined when every request is covered', () => {
        expect(findUncoveredInputRequest({ a: form, b: sampling, c: roots }, { elicitation: {}, sampling: {}, roots: {} })).toBeUndefined();
    });

    it('returns the first request whose capability is absent', () => {
        expect(findUncoveredInputRequest({ a: form, b: roots, c: sampling }, { elicitation: {} })).toEqual({
            key: 'b',
            method: 'roots/list'
        });
    });

    it('follows the mode and tools sub-capabilities', () => {
        expect(findUncoveredInputRequest({ a: form }, { elicitation: { url: {} } })).toEqual({ key: 'a', method: 'elicitation/create' });
        expect(findUncoveredInputRequest({ a: url }, { elicitation: {} })).toEqual({ key: 'a', method: 'elicitation/create' });
        expect(findUncoveredInputRequest({ a: url }, { elicitation: { url: {} } })).toBeUndefined();
        expect(findUncoveredInputRequest({ a: samplingWithTools }, { sampling: {} })).toEqual({
            key: 'a',
            method: 'sampling/createMessage'
        });
        expect(findUncoveredInputRequest({ a: samplingWithTools }, { sampling: { tools: {} } })).toBeUndefined();
    });
});
