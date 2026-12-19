import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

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

  it.each(['.', '..'])('refuses a path parameter of exactly "%s"', (value) => {
    expect(() =>
      prepareToolCallOperation({
        name: 'taskGet',
        path: '/projects/{projectId}/tasks/{taskId}',
        method: 'GET',
        input: { projectId: value, taskId: 't1' },
        pathParamKeys: ['projectId', 'taskId'],
        queryParamKeys: [],
      }),
    ).toThrow(`Path parameter "projectId" cannot be "${value}"`);
  });

  it('keeps path parameters that only contain dots', () => {
    const result = prepareToolCallOperation({
      name: 'fileGet',
      path: '/files/{a}/{b}/{c}/{d}',
      method: 'GET',
      input: { a: '...', b: '.env', c: 'v1..2', d: '%2e%2e' },
      pathParamKeys: ['a', 'b', 'c', 'd'],
      queryParamKeys: [],
    });

    expect(result.url).toBe('/files/.../.env/v1..2/%252e%252e');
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

  it('omits body on GET/HEAD (even for null/extra keys) and skips undefined keys while keeping null on POST', () => {
    const getResult = prepareToolCallOperation({
      name: 'projectGet',
      path: '/projects/{projectId}',
      method: 'GET',
      input: { projectId: 'p1', optionalFilter: undefined, extraNull: null },
      pathParamKeys: ['projectId'],
      queryParamKeys: [],
    });

    expect(getResult.url).toBe('/projects/p1');
    expect(getResult.body).toBeUndefined();
    expect(getResult.headers['Content-Type']).toBeUndefined();
    expect(getResult.headers['Accept']).toBeUndefined();

    const headResult = prepareToolCallOperation({
      name: 'projectHead',
      path: '/projects/{projectId}',
      method: 'HEAD',
      input: { projectId: 'p1', optionalFilter: undefined, extraNull: null },
      pathParamKeys: ['projectId'],
      queryParamKeys: [],
    });

    expect(headResult.url).toBe('/projects/p1');
    expect(headResult.method).toBe('HEAD');
    expect(headResult.body).toBeUndefined();
    expect(headResult.headers['Content-Type']).toBeUndefined();
    expect(headResult.headers['Accept']).toBeUndefined();

    const postResult = prepareToolCallOperation({
      name: 'createTask',
      path: '/createTask',
      method: 'POST',
      input: { taskId: null, optionalNote: undefined },
    });

    expect(JSON.parse(postResult.body as string)).toEqual({ taskId: null });
  });

  it('sends no body and sets no Content-Type for a POST whose keys are all undefined (#186)', () => {
    const result = prepareToolCallOperation({
      name: 'createTask',
      path: '/createTask',
      method: 'POST',
      input: { title: undefined, note: undefined },
    });

    expect(result.method).toBe('POST');
    expect(result.body).toBeUndefined();
    expect(result.headers['Content-Type']).toBeUndefined();
    expect(result.headers['Accept']).toBeUndefined();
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

describe('OpenAPIToolRuntimeConfig option names', () => {
  it('accepts url and baseUrl when they are equal', () => {
    expect(
      () =>
        new OpenAPIToolRuntimeConfig({
          url: 'https://example.com',
          baseUrl: 'https://example.com',
        }),
    ).not.toThrow();
  });

  it('refuses url and baseUrl with different values', () => {
    expect(
      () =>
        new OpenAPIToolRuntimeConfig({ url: 'https://example.com', baseUrl: 'https://other.com' }),
    ).toThrow(
      'OpenAPIToolRuntimeConfig: "url" and "baseUrl" are set to different values. Set one of them.',
    );
  });

  it.each([
    ['an empty url', { url: '', baseUrl: 'https://example.invalid' }],
    ['an empty baseUrl', { url: 'https://example.invalid', baseUrl: '' }],
  ])('refuses %s next to a different value', (_label, urls) => {
    expect(() => new OpenAPIToolRuntimeConfig(urls)).toThrow(
      'OpenAPIToolRuntimeConfig: "url" and "baseUrl" are set to different values. Set one of them.',
    );
  });

  it('refuses fetch and fetchFn set to different functions', () => {
    expect(
      () =>
        new OpenAPIToolRuntimeConfig({
          url: 'https://example.com',
          fetch: fakeFetch(200, {}),
          fetchFn: fakeFetch(200, {}),
        }),
    ).toThrow(
      'OpenAPIToolRuntimeConfig: "fetch" and "fetchFn" are set to different functions. Set one of them.',
    );
  });

  it('reports a missing url or baseUrl as a failed tool call', async () => {
    const config = new OpenAPIToolRuntimeConfig({ fetch: fakeFetch(200, {}) });

    const result = await config.executeToolCall(op);

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('\\"url\\" (or \\"baseUrl\\") is not defined');
  });
});

describe('OpenAPIToolRuntimeConfig responseNormalizers', () => {
  it('returns the null result of a normalizer that returns nothing', async () => {
    const config = new OpenAPIToolRuntimeConfig({
      url: 'https://example.com',
      fetch: fakeFetch(200, { hello: 'world' }),
      responseNormalizers: { thing: () => undefined },
    });

    const result = await config.executeToolCall(op);

    expect(result.content).toEqual([{ type: 'text', text: 'null' }]);
  });

  it('refuses an operation in both normalizeResponse and responseNormalizers', () => {
    expect(
      () =>
        new OpenAPIToolRuntimeConfig({
          url: 'https://example.com',
          normalizeResponse: { thing: () => ({ content: [] }) },
          responseNormalizers: { thing: (data) => data },
        }),
    ).toThrow(
      'OpenAPIToolRuntimeConfig: operation "thing" is in both "normalizeResponse" and "responseNormalizers". Set one of them.',
    );
  });

  it.each([
    ['responseNormalizers', { responseNormalizers: { listThings: () => 'normalized' } }],
    ['normalizeResponse', { normalizeResponse: { listThings: () => ({ content: [] }) } }],
  ])(
    'falls back to the default for an operation named like an Object method (%s)',
    async (_label, normalizers) => {
      const config = new OpenAPIToolRuntimeConfig({
        url: 'https://example.com',
        fetch: fakeFetch(200, { hello: 'world' }),
        ...normalizers,
      });

      const result = await config.executeToolCall({ ...op, name: 'toString' });

      expect(result.content).toEqual([{ type: 'text', text: '{"hello":"world"}' }]);
    },
  );

  it('accepts normalizer maps that share no operation', () => {
    expect(
      () =>
        new OpenAPIToolRuntimeConfig({
          url: 'https://example.com',
          normalizeResponse: { listThings: () => ({ content: [] }) },
          responseNormalizers: { toString: (data: unknown) => data },
        }),
    ).not.toThrow();
  });

  it('awaits a normalizer that returns a promise', async () => {
    const config = new OpenAPIToolRuntimeConfig({
      url: 'https://example.com',
      fetch: fakeFetch(200, { hello: 'world' }),
      responseNormalizers: { thing: async () => [1] },
    });

    const result = await config.executeToolCall(op);

    expect(result.content).toEqual([{ type: 'text', text: '[1]' }]);
  });

  it('reports a normalizer promise that rejects as a failed tool call', async () => {
    const config = new OpenAPIToolRuntimeConfig({
      url: 'https://example.com',
      fetch: fakeFetch(200, { hello: 'world' }),
      responseNormalizers: { thing: async () => Promise.reject(new Error('async failure')) },
    });

    const result = await config.executeToolCall(op);

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('async failure');
  });

  it('reports a normalizer that throws as a failed tool call', async () => {
    const config = new OpenAPIToolRuntimeConfig({
      url: 'https://example.com',
      fetch: fakeFetch(200, { hello: 'world' }),
      responseNormalizers: {
        thing: () => {
          throw new Error('cannot normalize');
        },
      },
    });

    const result = await config.executeToolCall(op);

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('cannot normalize');
  });
});

// These tests use the Response class of Node, so that `json()` behaves as with a real fetch:
// it throws on an empty body.
describe('OpenAPIToolRuntimeConfig.executeToolCall with the Response class of Node', () => {
  it.each([
    ['a 204 No Content', () => new Response(null, { status: 204 })],
    ['an empty 200', () => new Response('', { status: 200 })],
    ['a 200 with a body of only whitespace', () => new Response('\n', { status: 200 })],
  ])('returns null for %s, not a failure', async (_label, response) => {
    const config = new OpenAPIToolRuntimeConfig({
      url: 'https://example.com',
      fetch: async () => response(),
    });
    const result = await config.executeToolCall({ ...op, method: 'DELETE' });
    expect(result.isError).toBeFalsy();
    expect(result.content).toEqual([{ type: 'text', text: 'null' }]);
  });

  it('gives null to a normalizeResponse handler', async () => {
    let received: unknown = 'not called';
    const config = new OpenAPIToolRuntimeConfig({
      url: 'https://example.com',
      fetch: async () => new Response(null, { status: 204 }),
      normalizeResponse: {
        thing: (response) => {
          received = response;
          return { content: [{ type: 'text', text: 'Deleted' }] };
        },
      },
    });
    const result = await config.executeToolCall(op);
    expect(received).toBeNull();
    expect(result.content).toEqual([{ type: 'text', text: 'Deleted' }]);
  });

  it('still parses a JSON body', async () => {
    const config = new OpenAPIToolRuntimeConfig({
      url: 'https://example.com',
      fetch: async () =>
        new Response(JSON.stringify({ id: 'p1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    });
    const result = await config.executeToolCall(op);
    expect(result.isError).toBeFalsy();
    expect(result.content).toEqual([{ type: 'text', text: '{"id":"p1"}' }]);
  });
});

describe('OpenAPIToolRuntimeConfig.executeToolCall with a dot segment path parameter', () => {
  it.each(['.', '..'])('returns an error for "%s" and sends no request', async (value) => {
    const seenUrls: Array<string | undefined> = [];

    const server = createServer((req, res) => {
      seenUrls.push(req.url);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const { port } = server.address() as AddressInfo;
      const config = new OpenAPIToolRuntimeConfig({ url: `http://127.0.0.1:${port}` });
      const result = await config.executeToolCall({
        name: 'taskGet',
        path: '/projects/{projectId}/tasks/{taskId}',
        method: 'GET',
        input: { projectId: value, taskId: 't1' },
        pathParamKeys: ['projectId', 'taskId'],
        queryParamKeys: [],
      });

      expect(result.isError).toBe(true);
      expect(result.content).toEqual([
        {
          type: 'text',
          text: `Tool "taskGet" failed: Path parameter "projectId" cannot be "${value}"`,
        },
      ]);
      expect(seenUrls).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('OpenAPIToolRuntimeConfig.executeToolCall with real fetch', () => {
  it('sends a GET request with no body when optional input keys are undefined', async () => {
    let seenMethod: string | undefined;
    let seenUrl: string | undefined;
    let seenContentType: string | undefined;
    let seenBody = '';

    const server = createServer((req, res) => {
      seenMethod = req.method;
      seenUrl = req.url;
      seenContentType = req.headers['content-type'];
      req.on('data', (chunk) => {
        seenBody += chunk;
      });
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'p1' }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const { port } = server.address() as AddressInfo;
      // Uses globalThis.fetch, which throws TypeError if GET carries a "{}" body.
      const config = new OpenAPIToolRuntimeConfig({ url: `http://127.0.0.1:${port}` });
      const result = await config.executeToolCall({
        name: 'projectGet',
        path: '/projects/{projectId}',
        method: 'GET',
        input: { projectId: 'p1', optionalFilter: undefined, extraNull: null },
        pathParamKeys: ['projectId'],
        queryParamKeys: [],
      });

      expect(result.isError).toBeFalsy();
      expect(result.content).toEqual([{ type: 'text', text: '{"id":"p1"}' }]);
      expect(seenMethod).toBe('GET');
      expect(seenUrl).toBe('/projects/p1');
      expect(seenContentType).toBeUndefined();
      expect(seenBody).toBe('');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('sends no body for a POST whose keys are all undefined and supports HEAD requests (#186)', async () => {
    const observed: Array<{
      method?: string;
      url?: string;
      contentType?: string;
      body: string;
    }> = [];

    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        observed.push({
          method: req.method,
          url: req.url,
          contentType: req.headers['content-type'],
          body,
        });
        if (req.method === 'HEAD') {
          res.writeHead(200);
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const { port } = server.address() as AddressInfo;
      const config = new OpenAPIToolRuntimeConfig({ url: `http://127.0.0.1:${port}` });

      const postResult = await config.executeToolCall({
        name: 'createTask',
        path: '/tasks',
        method: 'POST',
        input: { title: undefined, description: undefined },
      });
      expect(postResult.isError).toBeFalsy();
      expect(postResult.content).toEqual([{ type: 'text', text: '{"ok":true}' }]);

      const headResult = await config.executeToolCall({
        name: 'checkTask',
        path: '/tasks/{taskId}',
        method: 'HEAD',
        input: { taskId: 't1', extra: null },
        pathParamKeys: ['taskId'],
      });
      expect(headResult.isError).toBeFalsy();
      expect(headResult.content).toEqual([{ type: 'text', text: 'null' }]);

      expect(observed).toEqual([
        { method: 'POST', url: '/tasks', contentType: undefined, body: '' },
        { method: 'HEAD', url: '/tasks/t1', contentType: undefined, body: '' },
      ]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
