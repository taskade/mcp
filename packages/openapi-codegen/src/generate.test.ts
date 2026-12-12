import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { describe, expect, it } from 'vitest';

import {
  BASE_SPEC,
  connect,
  createWorkspace,
  FetchCall,
  recordingFetch,
  toolNames,
} from './_generate.fixtures';
import { generateMcpTools } from './index';

const { writeSpec, outputFile } = createWorkspace();

describe('generateMcpTools end-to-end flow', () => {
  it('generates tools from a spec file, registers them and calls one', async () => {
    const file = outputFile('tools.generated.ts');
    await generateMcpTools({ specPath: writeSpec('flow.json', BASE_SPEC), outputPath: file });

    const { registerTools } = await import(pathToFileURL(file).href);
    const server = new McpServer({ name: 'things', version: '1.0.0' });
    const calls: FetchCall[] = [];
    const record = recordingFetch(calls, { items: [{ id: 'p1' }] });
    registerTools(server, {
      baseUrl: 'https://api.example.com',
      fetchFn: async (url: string, init: any) =>
        record(url, { ...init, headers: { ...init?.headers, Authorization: 'Bearer test' } }),
      responseNormalizers: {
        listThings: (data: { items: Array<{ id: string }> }) =>
          data.items.map((p) => ({ ...p, url: `https://app.example.com/projects/${p.id}` })),
      },
    });
    const client = await connect(server);

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toContain('listThings');

    const result = await client.callTool({ name: 'listThings', arguments: {} });
    expect(result.content).toEqual([
      { type: 'text', text: '[{"id":"p1","url":"https://app.example.com/projects/p1"}]' },
    ]);
    expect(calls.map((call) => call.url)).toEqual(['https://api.example.com/things']);
    expect(calls[0].init.headers?.Authorization).toBe('Bearer test');
    await client.close();
  });
});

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

describe('generateMcpTools paths check', () => {
  it('rejects a spec whose paths is an array, and writes nothing', async () => {
    const specPath = writeSpec('paths-array.json', { ...BASE_SPEC, paths: [] });
    const file = outputFile('paths-array.ts');

    await expect(generateMcpTools({ specPath, outputPath: file })).rejects.toThrow(
      `generateMcpTools: the spec at ${specPath} has no paths object.`,
    );
    expect(fs.existsSync(file)).toBe(false);
  });

  it('accepts an empty paths object and generates no tools', async () => {
    const specPath = writeSpec('paths-empty.json', { ...BASE_SPEC, paths: {} });

    const output = await generateMcpTools({ specPath });

    expect(output).toContain('export const registerTools');
    expect(toolNames(output)).toEqual([]);
  });
});

describe('generateMcpTools from a file', () => {
  it('generates from a self-referential $ref but expands a shared $ref at each use', async () => {
    const specPath = writeSpec('recursive.json', {
      openapi: '3.0.0',
      info: { title: 'Recursive API', version: '1.0.0' },
      paths: {
        '/nodes': {
          post: {
            operationId: 'createNode',
            requestBody: {
              content: { 'application/json': { schema: { $ref: '#/components/schemas/Node' } } },
            },
            responses: { '200': { description: 'ok' } },
          },
        },
      },
      components: {
        schemas: {
          Node: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              child: { $ref: '#/components/schemas/Node' },
              left: { $ref: '#/components/schemas/Label' },
              right: { $ref: '#/components/schemas/Label' },
            },
          },
          Label: { type: 'string', description: 'A shared label' },
        },
      },
    });

    const output = await generateMcpTools({ specPath });

    expect(output).toContain('"createNode"');
    expect(output).toContain('name: z.string()');
    expect(output).toContain('child: z.any()');
    // The shared Label appears in two sibling properties, not on one traversal path,
    // so both positions keep the full dereferenced schema.
    expect(output.match(/z\.string\(\)\.describe\("A shared label"\)/g)).toHaveLength(2);
  });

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
