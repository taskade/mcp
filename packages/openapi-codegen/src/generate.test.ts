import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterAll, describe, expect, it } from 'vitest';

import { generateMcpTools } from './index';

const PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url));

// Spec files go to the system temp folder. Generated files that a test imports go under the
// package's .cache folder, so that zod and the MCP SDK resolve from the workspace.
const SPEC_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'generate-mcp-tools-'));
fs.mkdirSync(path.join(PACKAGE_DIR, '.cache'), { recursive: true });
const OUT_DIR = fs.mkdtempSync(path.join(PACKAGE_DIR, '.cache', 'blog-flow-'));

const servers: http.Server[] = [];

afterAll(async () => {
  fs.rmSync(SPEC_DIR, { recursive: true, force: true });
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  await Promise.all(
    servers.map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

// A local HTTP server that answers every request with the same status and body.
const serve = async (body: unknown, status = 200) => {
  const requests: string[] = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url ?? '');
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, requests };
};

const OK = { '200': { description: 'ok' } };

const BASE_SPEC = {
  openapi: '3.0.0',
  info: { title: 'Things API', version: '1.0.0' },
  paths: {
    '/things': {
      get: {
        operationId: 'listThings',
        description: 'List things',
        parameters: [
          { name: 'filter', in: 'query', schema: { $ref: '#/components/schemas/Filter' } },
        ],
        responses: OK,
      },
      post: { operationId: 'createThing', description: 'Create a thing', responses: OK },
    },
    '/things/{thingId}': {
      delete: {
        operationId: 'deleteThing',
        description: 'Delete a thing',
        parameters: [{ name: 'thingId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: OK,
      },
    },
    '/admin/stats': {
      get: { operationId: 'adminStats', description: 'Read admin stats', responses: OK },
    },
  },
  components: {
    schemas: { Filter: { type: 'string', description: 'FROM-COMPONENT' } },
  },
};

// The base spec with the `filter` parameter schema replaced by a $ref to `ref`.
const specWithFilterRef = (ref: string) => {
  const spec = structuredClone(BASE_SPEC);
  spec.paths['/things'].get.parameters[0].schema = { $ref: ref };
  return spec;
};

const writeSpec = (name: string, content: unknown) => {
  const file = path.join(SPEC_DIR, name);
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  return file;
};

const outputFile = (name: string) => path.join(OUT_DIR, name);

type FetchCall = { url: string; init: { headers?: Record<string, string> } };

const recordingFetch = (calls: FetchCall[], body: unknown) => async (url: string, init: any) => {
  calls.push({ url, init });
  return new Response(JSON.stringify(body), { status: 200 });
};

const connect = async (server: McpServer) => {
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
};

describe('generateMcpTools blog flow', () => {
  it('generates tools from a spec file, registers them and calls one', async () => {
    const file = outputFile('tools.generated.ts');
    await generateMcpTools({ specPath: writeSpec('flow.json', BASE_SPEC), outputPath: file });

    const { registerTools } = await import(pathToFileURL(file).href);
    const server = new McpServer({ name: 'blog', version: '1.0.0' });
    const calls: FetchCall[] = [];
    registerTools(server, {
      url: 'https://api.example.com',
      fetch: recordingFetch(calls, { items: [{ id: 'p1' }] }),
    });
    const client = await connect(server);

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toContain('listThings');

    const result = await client.callTool({ name: 'listThings', arguments: {} });
    expect(result.content).toEqual([{ type: 'text', text: '{"items":[{"id":"p1"}]}' }]);
    expect(calls.map((call) => call.url)).toEqual(['https://api.example.com/things']);
    await client.close();
  });
});

const toolNames = (output: string) =>
  [...output.matchAll(/server\.tool\(\s*"(\w+)"/g)].map((match) => match[1]);

describe('generateMcpTools allowOperations', () => {
  it('generates only the operations in the list', async () => {
    const output = await generateMcpTools({
      specPath: writeSpec('allow-list.json', BASE_SPEC),
      allowOperations: ['listThings', 'createThing'],
    });

    expect(toolNames(output)).toEqual(['listThings', 'createThing']);
  });

  it('filters with a predicate on the operation name, method and path', async () => {
    const output = await generateMcpTools({
      specPath: writeSpec('allow-predicate.json', BASE_SPEC),
      allowOperations: (_name: string, method: string, operationPath: string) =>
        method !== 'delete' && !operationPath.startsWith('/admin'),
    });

    expect(toolNames(output)).toEqual(['listThings', 'createThing']);
  });

  it('rejects a list that names an operation the spec does not have, and writes nothing', async () => {
    const file = outputFile('unknown-name.ts');

    await expect(
      generateMcpTools({
        specPath: writeSpec('unknown-name.json', BASE_SPEC),
        outputPath: file,
        allowOperations: ['listThings', 'nope'],
      }),
    ).rejects.toThrow(
      'generateMcpTools: allowOperations names operations that are not in the spec: nope.',
    );
    expect(fs.existsSync(file)).toBe(false);
  });
});

describe('generateMcpTools from a URL', () => {
  it('loads a spec over http and resolves its internal $ref', async () => {
    const { origin } = await serve(BASE_SPEC);

    const output = await generateMcpTools({ specPath: `${origin}/openapi.json` });

    expect(output).toContain('FROM-COMPONENT');
    expect(toolNames(output)).toEqual(['listThings', 'createThing', 'deleteThing', 'adminStats']);
  });

  it('refuses a $ref to a local file and writes nothing', async () => {
    const secret = writeSpec('secret.yaml', 'type: string\ndescription: LOCAL-SECRET\n');
    const { origin } = await serve(specWithFilterRef(pathToFileURL(secret).href));
    const file = outputFile('file-ref.ts');

    const error = await generateMcpTools({
      specPath: `${origin}/openapi.json`,
      outputPath: file,
    }).catch((e: unknown) => e as Error);

    expect(error.message).toMatch(
      `generateMcpTools: the spec at ${origin}/openapi.json has a $ref to another document.`,
    );
    expect(error.message).not.toContain('LOCAL-SECRET');
    expect(fs.existsSync(file)).toBe(false);
  });

  it('refuses a $ref to another address without requesting it, and writes nothing', async () => {
    const other = await serve({ type: 'string', description: 'OTHER-ADDRESS' });
    const { origin } = await serve(specWithFilterRef(`${other.origin}/meta.json`));
    const file = outputFile('http-ref.ts');

    const error = await generateMcpTools({
      specPath: `${origin}/openapi.json`,
      outputPath: file,
    }).catch((e: unknown) => e as Error);

    expect(error.message).toMatch(
      `generateMcpTools: the spec at ${origin}/openapi.json has a $ref to another document.`,
    );
    expect(other.requests).toEqual([]);
    expect(fs.existsSync(file)).toBe(false);
  });
});

describe('generateMcpTools from a file', () => {
  it('reads a YAML spec and resolves a $ref to a sibling file', async () => {
    writeSpec('shared.yaml', 'type: string\ndescription: FROM-SIBLING\n');
    const specPath = writeSpec(
      'spec.yaml',
      [
        'openapi: 3.0.0',
        'info: { title: Yaml API, version: 1.0.0 }',
        'paths:',
        '  /things:',
        '    get:',
        '      operationId: listThings',
        '      parameters:',
        '        - name: filter',
        '          in: query',
        "          schema: { $ref: './shared.yaml' }",
        '      responses: { "200": { description: ok } }',
        '',
      ].join('\n'),
    );

    const output = await generateMcpTools({ specPath });

    expect(output).toContain('FROM-SIBLING');
    expect(output).toContain('"listThings"');
  });

  it('uses a custom export name and writes the returned source to outputPath', async () => {
    const file = outputFile('custom-name.ts');

    const output = await generateMcpTools({
      specPath: writeSpec('custom-name.json', BASE_SPEC),
      outputPath: file,
      exportName: 'setupMyTools',
    });

    expect(output).toContain('export const setupMyTools');
    expect(fs.readFileSync(file, 'utf8')).toBe(output);
  });
});
