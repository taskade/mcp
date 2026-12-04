import { describe, expect, it } from 'vitest';

import {
  OpenAPIToolRuntimeConfig,
  prepareToolCallOperation,
  ToolCallOpenApiOperation,
} from './runtime';

describe('prepareToolCallOperation', () => {
  it('splits input into path params, query params, and JSON body', () => {
    const result = prepareToolCallOperation({
      name: 'taskCreate',
      path: '/projects/{projectId}/tasks/',
      method: 'POST',
      input: { projectId: 'p1', limit: 10, content: 'hello' },
      pathParamKeys: ['projectId'],
      queryParamKeys: ['limit'],
    });

    expect(result.url).toBe('/projects/p1/tasks/?limit=10');
    expect(result.method).toBe('POST');
    expect(JSON.parse(result.body as string)).toEqual({ content: 'hello' });
    expect(result.headers['Content-Type']).toBe('application/json');
  });

  it('omits the body and content-type when there are no body params', () => {
    const result = prepareToolCallOperation({
      name: 'projectGet',
      path: '/projects/{projectId}',
      method: 'GET',
      input: { projectId: 'p1' },
      pathParamKeys: ['projectId'],
      queryParamKeys: [],
    });

    expect(result.url).toBe('/projects/p1');
    expect(result.body).toBeUndefined();
    expect(result.headers['Content-Type']).toBeUndefined();
  });

  it('skips undefined optional input keys instead of sending an empty JSON body', () => {
    const result = prepareToolCallOperation({
      name: 'projectGet',
      path: '/projects/{projectId}',
      method: 'GET',
      input: { projectId: 'p1', optionalFilter: undefined },
      pathParamKeys: ['projectId'],
      queryParamKeys: [],
    });

    expect(result.url).toBe('/projects/p1');
    expect(result.body).toBeUndefined();
    expect(result.headers['Content-Type']).toBeUndefined();
    expect(result.headers['Accept']).toBeUndefined();
  });

  it('keeps explicit null values in the JSON body', () => {
    const result = prepareToolCallOperation({
      name: 'createTask',
      path: '/createTask',
      method: 'POST',
      input: { taskId: null, optionalNote: undefined },
    });

    expect(JSON.parse(result.body as string)).toEqual({ taskId: null });
  });
});

const op: ToolCallOpenApiOperation = {
  name: 'thing',
  path: '/thing',
  method: 'POST',
  input: {},
};

const fakeFetch = (status: number, body: unknown) => async () => ({
  ok: status >= 200 && status < 300,
  status,
  statusText: `Status ${status}`,
  json: async () => body,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

describe('OpenAPIToolRuntimeConfig.executeToolCall', () => {
  it('returns the response body normally on a 2xx', async () => {
    const config = new OpenAPIToolRuntimeConfig({
      url: 'https://example.com',
      fetch: fakeFetch(200, { hello: 'world' }),
    });
    const result = await config.executeToolCall(op);
    expect(result.isError).toBeFalsy();
    expect(JSON.stringify(result.content)).toContain('hello');
  });

  it('handles 204 No Content and empty 2xx responses without throwing', async () => {
    const noContent = new OpenAPIToolRuntimeConfig({
      url: 'https://example.com',
      fetch: async () => ({
        ok: true,
        status: 204,
        statusText: 'No Content',
        json: async () => {
          throw new SyntaxError('Unexpected end of JSON input');
        },
        text: async () => '',
      }),
    });
    const res204 = await noContent.executeToolCall(op);
    expect(res204.isError).toBeFalsy();
    expect(res204.content).toEqual([{ type: 'text', text: 'null' }]);

    const empty200 = new OpenAPIToolRuntimeConfig({
      url: 'https://example.com',
      fetch: fakeFetch(200, ''),
    });
    const resEmpty = await empty200.executeToolCall(op);
    expect(resEmpty.isError).toBeFalsy();
    expect(resEmpty.content).toEqual([{ type: 'text', text: 'null' }]);
  });

  it('returns plain-text 2xx responses when content-type is not JSON', async () => {
    const config = new OpenAPIToolRuntimeConfig({
      url: 'https://example.com',
      fetch: async () => ({
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: new Headers({ 'content-type': 'text/plain; charset=utf-8' }),
        text: async () => 'Accepted',
      }),
    });
    const result = await config.executeToolCall(op);
    expect(result.isError).toBeFalsy();
    expect(result.content).toEqual([{ type: 'text', text: '"Accepted"' }]);
  });

  it('surfaces invalid JSON on 2xx responses when content-type is JSON', async () => {
    const config = new OpenAPIToolRuntimeConfig({
      url: 'https://example.com',
      fetch: async () => ({
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () => '{invalid-json',
      }),
    });
    const result = await config.executeToolCall(op);
    expect(result.isError).toBe(true);
  });

  it('surfaces a 401 as isError instead of a fake success', async () => {
    const config = new OpenAPIToolRuntimeConfig({
      url: 'https://example.com',
      fetch: fakeFetch(401, { error: 'Unauthorized' }),
    });
    const result = await config.executeToolCall(op);
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('401');
    expect(JSON.stringify(result.content)).toContain('Unauthorized');
  });

  it('surfaces a 500 as isError', async () => {
    const config = new OpenAPIToolRuntimeConfig({
      url: 'https://example.com',
      fetch: fakeFetch(500, 'Internal Server Error'),
    });
    const result = await config.executeToolCall(op);
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('500');
  });

  it('surfaces a network/transport failure as isError', async () => {
    const config = new OpenAPIToolRuntimeConfig({
      url: 'https://example.com',
      fetch: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    const result = await config.executeToolCall(op);
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('ECONNREFUSED');
  });
});
