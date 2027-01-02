import { jsonSchemaToZod } from 'json-schema-to-zod';
import { OpenAPIV3 } from 'openapi-types';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { codegen } from './codegen';
import { convertOpenApiSchemaToJsonSchema, normalizeAllOf } from './openapi';
import { parseOpenApi } from './parser';

const testDocument: OpenAPIV3.Document = {
  openapi: '3.0.0',
  info: { title: 'Synthetic Taskade Test API', version: '1.0.0' },
  paths: {
    '/workspaces/{workspaceId}/tasks': {
      post: {
        operationId: 'createTask',
        summary: 'Create a new task in a workspace',
        parameters: [
          {
            name: 'workspaceId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
            description: 'Target workspace identifier',
          },
          {
            name: 'dryRun',
            in: 'query',
            required: false,
            schema: { type: 'boolean', default: false },
            description: 'Simulate without saving',
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['title', 'priority'],
                properties: {
                  title: { type: 'string', description: 'Task title' },
                  priority: {
                    type: 'string',
                    enum: ['low', 'medium', 'high'],
                    description: 'Priority level',
                  },
                  tags: {
                    type: 'array',
                    items: { type: 'string' },
                    description: 'Optional labels',
                  },
                },
              },
            },
          },
        },
        responses: {
          '200': { description: 'Task created successfully' },
        },
      },
    },
    '/workspaces/{workspaceId}/tasks/{taskId}': {
      get: {
        operationId: 'getTask',
        summary: 'Retrieve a specific task',
        parameters: [
          {
            name: 'workspaceId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
            description: 'Workspace ID',
          },
          {
            name: 'taskId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
            description: 'Task ID',
          },
          {
            name: 'includeArchived',
            in: 'query',
            required: false,
            schema: { type: 'boolean' },
          },
        ],
        responses: {
          '200': { description: 'Task details' },
        },
      },
    },
  },
};

describe('OpenAPI Codegen Schema Validation', () => {
  it('codegen_includesInheritedParametersInSchemasAndDispatchers', async () => {
    const output = await codegen({
      document: {
        ...testDocument,
        paths: {
          '/projects/{projectId}': {
            parameters: [
              {
                name: 'projectId',
                in: 'path',
                required: true,
                description: 'The project to retrieve',
                schema: { type: 'string' },
              },
              { name: 'limit', in: 'query', schema: { type: 'integer' } },
            ],
            get: { operationId: 'projectGet', responses: {} },
          },
        },
      },
    });

    expect(output).toContain('projectId: z.string().describe("The project to retrieve")');
    expect(output).toContain('limit: z.number().int().optional()');
    expect(output).toContain('pathParamKeys: ["projectId"]');
    expect(output).toContain('queryParamKeys: ["limit"]');
  });

  it('correctly maps path, query, and requestBody parameters into tool zod schemas', async () => {
    const output = await codegen({ document: testDocument });

    // Verify tools are generated
    expect(output).toContain('"createTask"');
    expect(output).toContain('"getTask"');

    // Verify path parameter extraction
    expect(output).toContain('workspaceId: z.string()');
    expect(output).toContain('taskId: z.string()');

    // Verify query parameter extraction with defaults/optionals. The description of a
    // parameter sits beside its schema in the spec and reaches the zod schema.
    expect(output).toContain(
      'dryRun: z.boolean().describe("Simulate without saving").default(false)',
    );
    expect(output).toContain('workspaceId: z.string().describe("Target workspace identifier")');
    expect(output).toContain('includeArchived: z.boolean().optional()');

    // Verify request body properties in createTask
    expect(output).toContain('title: z.string().describe("Task title")');
    expect(output).toContain(
      'priority: z.enum(["low", "medium", "high"]).describe("Priority level")',
    );
    expect(output).toContain('tags: z.array(z.string()).describe("Optional labels").optional()');
  });

  it('generates runtime argument dispatchers with correct pathParamKeys and queryParamKeys', async () => {
    const output = await codegen({ document: testDocument });

    // createTask path and query param keys
    expect(output).toContain('pathParamKeys: ["workspaceId"]');
    expect(output).toContain('queryParamKeys: ["dryRun"]');

    // getTask path and query param keys
    expect(output).toContain('pathParamKeys: ["workspaceId", "taskId"]');
    expect(output).toContain('queryParamKeys: ["includeArchived"]');
  });
});

const compileZodSchema = (schema: OpenAPIV3.SchemaObject): z.ZodTypeAny => {
  const jsonSchema = normalizeAllOf(convertOpenApiSchemaToJsonSchema(schema));
  const expression = jsonSchemaToZod(jsonSchema);
  const jsBody = ts.transpileModule(`return (${expression});`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return new Function('z', jsBody)(z) as z.ZodTypeAny;
};

describe('Nullable branching and enum schemas (#165)', () => {
  const launcherIconSchema: OpenAPIV3.SchemaObject = {
    nullable: true,
    anyOf: [
      {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['emoji'] },
          value: { type: 'string' },
        },
        required: ['type', 'value'],
        additionalProperties: false,
      },
      {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['custom'] },
          url: { type: 'string' },
        },
        required: ['type', 'url'],
        additionalProperties: false,
      },
    ],
  };

  it('adds a null branch to a nullable anyOf without setting a sibling type', () => {
    const converted = normalizeAllOf(convertOpenApiSchemaToJsonSchema(launcherIconSchema));
    expect(converted.type).toBeUndefined();
    expect(converted.anyOf).toHaveLength(3);
    expect(converted.anyOf?.[2]).toEqual({ type: 'null' });

    const validator = compileZodSchema(launcherIconSchema);
    expect(validator.safeParse({ type: 'emoji', value: '🚀' }).success).toBe(true);
    expect(validator.safeParse({ type: 'custom', url: 'https://example.com/i.png' }).success).toBe(
      true,
    );
    expect(validator.safeParse(null)).toEqual({ success: true, data: null });
    expect(validator.safeParse({ type: 'unknown' }).success).toBe(false);
  });

  it('adds a null branch to a nullable oneOf and keeps single-branch exclusivity', () => {
    const schema: OpenAPIV3.SchemaObject = {
      nullable: true,
      oneOf: [
        { type: 'string', minLength: 3 },
        { type: 'number', minimum: 10 },
      ],
    };

    const converted = normalizeAllOf(convertOpenApiSchemaToJsonSchema(schema));
    expect(converted.type).toBeUndefined();
    expect(converted.oneOf).toEqual([
      { type: 'string', minLength: 3 },
      { type: 'number', minimum: 10 },
      { type: 'null' },
    ]);

    const validator = compileZodSchema(schema);
    expect(validator.safeParse('abc').success).toBe(true);
    expect(validator.safeParse(12).success).toBe(true);
    expect(validator.safeParse(null)).toEqual({ success: true, data: null });
    expect(validator.safeParse('a').success).toBe(false);
    expect(validator.safeParse(5).success).toBe(false);
  });

  it('adds no null branch to a nullable oneOf when a branch accepts null already', () => {
    for (const nullBranch of [{ enum: [null] }, {}] as OpenAPIV3.SchemaObject[]) {
      const converted = convertOpenApiSchemaToJsonSchema({
        nullable: true,
        oneOf: [{ type: 'string' }, nullBranch],
      });

      expect(converted.oneOf).toHaveLength(2);
    }
  });

  it('does not duplicate a null branch when anyOf or oneOf already contains one', () => {
    const schema = {
      nullable: true,
      anyOf: [{ type: 'string' }, { type: 'null' }],
    } as unknown as OpenAPIV3.SchemaObject;

    const converted = convertOpenApiSchemaToJsonSchema(schema);
    expect(converted.anyOf).toEqual([{ type: 'string' }, { type: 'null' }]);
  });

  it('appends null to typed and untyped nullable enums so Zod accepts null', () => {
    const typedEnum: OpenAPIV3.SchemaObject = {
      type: 'string',
      enum: ['low', 'medium', 'high'],
      nullable: true,
    };
    const typedConverted = normalizeAllOf(convertOpenApiSchemaToJsonSchema(typedEnum));
    expect(typedConverted).toEqual({
      type: ['string', 'null'],
      enum: ['low', 'medium', 'high', null],
    });

    const typedValidator = compileZodSchema(typedEnum);
    expect(typedValidator.safeParse('low').success).toBe(true);
    expect(typedValidator.safeParse(null)).toEqual({ success: true, data: null });
    expect(typedValidator.safeParse('urgent').success).toBe(false);

    const untypedEnum: OpenAPIV3.SchemaObject = {
      enum: ['draft', 'published'],
      nullable: true,
    };
    const untypedConverted = normalizeAllOf(convertOpenApiSchemaToJsonSchema(untypedEnum));
    expect(untypedConverted).toEqual({
      enum: ['draft', 'published', null],
    });

    const untypedValidator = compileZodSchema(untypedEnum);
    expect(untypedValidator.safeParse('draft').success).toBe(true);
    expect(untypedValidator.safeParse(null)).toEqual({ success: true, data: null });
    expect(untypedValidator.safeParse('archived').success).toBe(false);
  });

  it('emits nullable Zod unions in codegen output for anyOf, oneOf, and enum properties', async () => {
    const output = await codegen({
      document: {
        openapi: '3.0.0',
        info: { title: 'Nullable Test API', version: '1.0.0' },
        paths: {
          '/agents/{agentId}': {
            patch: {
              operationId: 'updateAgentPreferences',
              parameters: [
                { name: 'agentId', in: 'path', required: true, schema: { type: 'string' } },
              ],
              requestBody: {
                required: true,
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: {
                        launcherIcon: launcherIconSchema,
                        mode: {
                          type: 'string',
                          enum: ['auto', 'manual'],
                          nullable: true,
                        },
                        target: {
                          nullable: true,
                          oneOf: [{ type: 'string' }, { type: 'integer' }],
                        },
                      },
                    },
                  },
                },
              },
              responses: { '200': { description: 'Updated' } },
            },
          },
        },
      },
    });

    expect(output).toContain('.union([z.literal("auto"), z.literal("manual"), z.literal(null)])');
    expect(output).toContain('const schemas = [z.string(), z.number().int(), z.null()]');
    expect(output).toContain('z.object({ type: z.literal("emoji"), value: z.string() }).strict()');
    expect(output).toContain('z.null()');
  });
});

describe('Self-referential schemas and nullable allOf (#186)', () => {
  it('converts self-referential and mutually-recursive schemas without overflowing the stack while keeping shared non-circular siblings intact', async () => {
    const sharedTag: OpenAPIV3.SchemaObject = {
      type: 'object',
      properties: { label: { type: 'string' } },
      required: ['label'],
    };
    const nodeSchema: OpenAPIV3.SchemaObject = {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string' },
        primaryTag: sharedTag,
        secondaryTag: sharedTag,
      },
    };
    nodeSchema.properties!.parent = nodeSchema;
    nodeSchema.properties!.children = { type: 'array', items: nodeSchema };

    const groupSchema: OpenAPIV3.SchemaObject = { type: 'object', properties: {} };
    const memberSchema: OpenAPIV3.SchemaObject = {
      type: 'object',
      properties: { name: { type: 'string' }, group: groupSchema },
    };
    groupSchema.properties = { title: { type: 'string' }, lead: memberSchema };

    const validator = compileZodSchema(nodeSchema);
    expect(
      validator.safeParse({
        id: 'root',
        primaryTag: { label: 'a' },
        secondaryTag: { label: 'b' },
        parent: { id: 'p0' },
        children: [{ id: 'c1', children: [{ id: 'c2' }] }],
      }).success,
    ).toBe(true);
    // Both shared sibling references keep their full schema rather than collapsing the second one.
    expect(
      validator.safeParse({
        id: 'root',
        primaryTag: { label: 'a' },
        secondaryTag: {},
      }).success,
    ).toBe(false);

    const output = await codegen({
      document: {
        openapi: '3.0.0',
        info: { title: 'Recursive API', version: '1.0.0' },
        paths: {
          '/nodes': {
            post: {
              operationId: 'upsertNode',
              requestBody: {
                required: true,
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: { node: nodeSchema, group: groupSchema },
                    },
                  },
                },
              },
              responses: {
                '200': {
                  description: 'ok',
                  content: { 'application/json': { schema: nodeSchema } },
                },
              },
            },
          },
        },
      },
    });

    expect(output).toContain('"upsertNode"');
    expect(output).toContain('primaryTag: z.object({ label: z.string() })');
    expect(output).toContain('secondaryTag: z.object({ label: z.string() })');
  });

  it('preserves null when nullable: true is combined with allOf across objects, enums and strict branching', () => {
    const singleRefAllOf: OpenAPIV3.SchemaObject = {
      nullable: true,
      description: 'Optional owner',
      allOf: [
        {
          type: 'object',
          properties: { id: { type: 'string' }, role: { type: 'string' } },
          required: ['id'],
        },
      ],
    };
    const singleValidator = compileZodSchema(singleRefAllOf);
    expect(singleValidator.safeParse({ id: 'u1' }).success).toBe(true);
    expect(singleValidator.safeParse(null)).toEqual({ success: true, data: null });
    expect(singleValidator.safeParse({}).success).toBe(false);

    const multiMemberAllOf: OpenAPIV3.SchemaObject = {
      nullable: true,
      allOf: [
        { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
        { type: 'object', properties: { b: { type: 'number' } }, required: ['b'] },
      ],
    };
    const multiValidator = compileZodSchema(multiMemberAllOf);
    expect(multiValidator.safeParse({ a: 'x', b: 1 }).success).toBe(true);
    expect(multiValidator.safeParse(null)).toEqual({ success: true, data: null });
    expect(multiValidator.safeParse({ a: 'x' }).success).toBe(false);

    const enumAllOf: OpenAPIV3.SchemaObject = {
      nullable: true,
      allOf: [{ type: 'string', enum: ['open', 'closed'] }],
    };
    const enumValidator = compileZodSchema(enumAllOf);
    expect(enumValidator.safeParse('open').success).toBe(true);
    expect(enumValidator.safeParse(null)).toEqual({ success: true, data: null });
    expect(enumValidator.safeParse('other').success).toBe(false);

    const distributedStrictAllOf: OpenAPIV3.SchemaObject = {
      nullable: true,
      allOf: [
        { type: 'object', properties: { kind: { type: 'string' } }, required: ['kind'] },
        {
          anyOf: [
            {
              type: 'object',
              properties: { text: { type: 'string' } },
              required: ['text'],
              additionalProperties: false,
            },
            {
              type: 'object',
              properties: { count: { type: 'number' } },
              required: ['count'],
              additionalProperties: false,
            },
          ],
        },
      ],
    };
    const strictValidator = compileZodSchema(distributedStrictAllOf);
    expect(strictValidator.safeParse({ kind: 'note', text: 'hi' }).success).toBe(true);
    expect(strictValidator.safeParse({ kind: 'metric', count: 3 }).success).toBe(true);
    expect(strictValidator.safeParse(null)).toEqual({ success: true, data: null });
    expect(strictValidator.safeParse({ kind: 'note', text: 'hi', extra: true }).success).toBe(
      false,
    );
  });

  it('preserves outer required constraints and rejects null for an outer object with nullable allOf', () => {
    const schema: OpenAPIV3.SchemaObject = {
      type: 'object',
      properties: { b: { type: 'number' } },
      required: ['b'],
      allOf: [
        {
          nullable: true,
          allOf: [{ type: 'object', properties: { a: { type: 'string' } }, required: ['a'] }],
        },
      ],
    };
    const validator = compileZodSchema(schema);
    expect(validator.safeParse({ a: 'ok', b: 42 }).success).toBe(true);
    expect(validator.safeParse(null).success).toBe(false);
    expect(validator.safeParse({ a: 'ok' }).success).toBe(false);
    expect(validator.safeParse({ b: 42 }).success).toBe(false);
  });

  it('preserves outer property enum constraints when intersecting with a sole non-null anyOf branch', () => {
    const tools = parseOpenApi({
      '/status-update': {
        post: {
          operationId: 'updateStatus',
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    status: { type: 'string', enum: ['ok'] },
                  },
                  required: ['status'],
                  anyOf: [
                    {
                      type: 'object',
                      properties: {
                        status: { type: 'string' },
                        detail: { type: 'string' },
                      },
                      required: ['detail'],
                    },
                    { type: 'null' },
                  ],
                },
              },
            },
          },
          responses: {},
        },
      },
    } as never);

    const expression = jsonSchemaToZod(tools[0].inputSchema);
    const jsBody = ts.transpileModule(`return (${expression});`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const validator = new Function('z', jsBody)(z) as z.ZodTypeAny;

    expect(validator.safeParse({ status: 'ok', detail: 'done' }).success).toBe(true);
    expect(validator.safeParse({ status: 'invalid', detail: 'done' }).success).toBe(false);
    expect(validator.safeParse({ status: 'ok' }).success).toBe(false);
  });
});
