import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterAll } from 'vitest';

import { generateMcpTools } from './index';

const PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url));

const OK = { '200': { description: 'ok' } };

export const BASE_SPEC = {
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

/** The base spec with the `filter` parameter schema replaced by a $ref to `ref`. */
export const specWithFilterRef = (ref: string) => {
  const spec = structuredClone(BASE_SPEC);
  spec.paths['/things'].get.parameters[0].schema = { $ref: ref };
  return spec;
};

/** The tool names in generated source, in order. */
export const toolNames = (output: string) =>
  [...output.matchAll(/server\.tool\(\s*"(\w+)"/g)].map((match) => match[1]);

export type FetchCall = { url: string; init: { headers?: Record<string, string> } };

/** A fetch function that records each call and answers 200 with `body` as JSON. */
export const recordingFetch =
  (calls: FetchCall[], body: unknown) => async (url: string, init: any) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status: 200 });
  };

/** Links a client to the server over an in-memory transport. */
export const connect = async (server: McpServer) => {
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
};

/** A loopback port with no server behind it. */
export const closedPort = async () => {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
};

/** The fixed error for a spec URL that cannot be loaded. */
export const loadFailure = (shownUrl: string) =>
  `generateMcpTools: could not load the OpenAPI spec from ${shownUrl}. ` +
  'Check that the URL answers with an OpenAPI document in JSON or YAML.';

/** The error that `generateMcpTools` rejects with; fails if it resolves or rejects with a non-Error. */
export const rejection = (
  specPath: string,
  outputPath?: string,
  extraOpts: Omit<Parameters<typeof generateMcpTools>[0], 'specPath' | 'outputPath'> = {},
) =>
  generateMcpTools({ specPath, outputPath, ...extraOpts }).then(
    (): Error => {
      throw new Error('expected generateMcpTools to reject');
    },
    (e: unknown): Error => {
      if (!(e instanceof Error)) {
        throw new Error(`expected an Error, got ${String(e)}`);
      }
      return e;
    },
  );

/**
 * Temp folders and local HTTP servers for one test file, removed after its tests. Spec files go
 * to the system temp folder. Generated files that a test imports go under the package's .cache
 * folder, so that zod and the MCP SDK resolve from the workspace.
 */
export const createWorkspace = () => {
  const specDir = fs.mkdtempSync(path.join(os.tmpdir(), 'generate-mcp-tools-'));
  fs.mkdirSync(path.join(PACKAGE_DIR, '.cache'), { recursive: true });
  const outDir = fs.mkdtempSync(path.join(PACKAGE_DIR, '.cache', 'generate-flow-'));
  const servers: http.Server[] = [];

  afterAll(async () => {
    fs.rmSync(specDir, { recursive: true, force: true });
    fs.rmSync(outDir, { recursive: true, force: true });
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

  const specFile = (name: string) => path.join(specDir, name);

  const writeSpec = (name: string, content: unknown) => {
    const file = specFile(name);
    fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
    return file;
  };

  const outputFile = (name: string) => path.join(outDir, name);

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

  return { specFile, writeSpec, outputFile, serve };
};
