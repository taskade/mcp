import { describe, expect, it } from 'vitest';

import { deriveToolName, parseOpenApi } from './parser';
import { prepareToolCallOperation } from './runtime';

describe('deriveToolName', () => {
  it('derives a camelCase name from a flat RPC path (API v2)', () => {
    expect(deriveToolName('post', '/promptAgent')).toBe('promptAgent');
    expect(deriveToolName('post', '/subscribeWebhook')).toBe('subscribeWebhook');
    expect(deriveToolName('post', '/listConversations')).toBe('listConversations');
  });

  it('drops path params and camelCases remaining segments', () => {
    expect(deriveToolName('get', '/media/{mediaId}/content')).toBe('mediaContent');
    expect(deriveToolName('get', '/bundles/{spaceId}/export/zip')).toBe('bundlesExportZip');
  });

  it('camelCases hyphen- and underscore-separated segments', () => {
    expect(deriveToolName('post', '/list-conversations')).toBe('listConversations');
    expect(deriveToolName('get', '/user_profile')).toBe('userProfile');
  });

  it('falls back to the HTTP method for a root or param-only path', () => {
    expect(deriveToolName('get', '/')).toBe('get');
    expect(deriveToolName('POST', '/{id}')).toBe('post');
  });
});

describe('parseOpenApi name resolution', () => {
  it('prefers operationId when present (API v1, unchanged behavior)', () => {
    const tools = parseOpenApi({
      '/projects': {
        post: { operationId: 'projectCreate', description: 'Create a project', responses: {} },
      },
    } as never);
    expect(tools).toHaveLength(1);
    expect(tools[0].name).toBe('projectCreate');
    expect(tools[0].description).toBe('Create a project');
  });

  it('derives the name from the path and uses summary as description when operationId is absent (API v2)', () => {
    const tools = parseOpenApi({
      '/promptAgent': { post: { summary: 'Prompt an agent', responses: {} } },
    } as never);
    expect(tools).toHaveLength(1);
    expect(tools[0].name).toBe('promptAgent');
    expect(tools[0].description).toBe('Prompt an agent');
  });

  it('falls back to an empty description when neither description nor summary is present', () => {
    const tools = parseOpenApi({
      '/promptAgent': { post: { responses: {} } },
    } as never);
    expect(tools).toHaveLength(1);
    expect(tools[0].description).toBe('');
  });

  it('keeps request-body params when the body schema is nullable (API v2 promptAgent)', () => {
    const tools = parseOpenApi({
      '/promptAgent': {
        post: {
          summary: 'Prompt an agent',
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  nullable: true,
                  properties: {
                    spaceId: { type: 'string' },
                    agentId: { type: 'string' },
                    prompt: { type: 'string' },
                  },
                  required: ['spaceId', 'agentId', 'prompt'],
                },
              },
            },
          },
          responses: {},
        },
      },
    } as never);
    expect(tools).toHaveLength(1);
    expect(Object.keys(tools[0].inputSchema.properties ?? {})).toEqual([
      'spaceId',
      'agentId',
      'prompt',
    ]);
    expect(tools[0].inputSchema.required).toEqual(['spaceId', 'agentId', 'prompt']);
  });
});

describe('parseOpenApi parameter inheritance', () => {
  it('parseOpenApi_inheritsPathAndQueryParametersForEachOperation', () => {
    const tools = parseOpenApi({
      '/projects/{projectId}': {
        parameters: [
          {
            name: 'projectId',
            in: 'path',
            required: true,
            description: 'The project to retrieve',
            schema: { type: 'string' },
          },
          {
            name: 'limit',
            in: 'query',
            description: 'The maximum number of results',
            schema: { type: 'integer' },
          },
        ],
        get: { operationId: 'projectGet', responses: {} },
        delete: { operationId: 'projectDelete', responses: {} },
      },
    });

    for (const tool of tools) {
      expect(tool.pathParamsSchema?.required).toEqual(['projectId']);
      expect(tool.pathParamsSchema?.properties).toEqual({
        projectId: { type: 'string', description: 'The project to retrieve' },
      });
      expect(tool.queryParamsSchema?.properties).toEqual({
        limit: { type: 'integer', description: 'The maximum number of results' },
      });

      const request = prepareToolCallOperation({
        name: tool.name,
        path: tool.path,
        method: 'GET',
        input: { projectId: 'project/one', limit: 10 },
        pathParamKeys: Object.keys(tool.pathParamsSchema?.properties ?? {}),
        queryParamKeys: Object.keys(tool.queryParamsSchema?.properties ?? {}),
      });
      expect(request.url).toBe('/projects/project%2Fone?limit=10');
      expect(request.body).toBeUndefined();
    }
  });

  it('parseOpenApi_operationParametersOverrideOnlyTheMatchingNameAndLocation', () => {
    const tools = parseOpenApi({
      '/projects/{id}': {
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          {
            name: 'id',
            in: 'query',
            required: true,
            description: 'The shared id',
            schema: { type: 'integer' },
          },
        ],
        get: {
          operationId: 'projectGet',
          parameters: [
            {
              name: 'id',
              in: 'query',
              description: 'The operation id',
              schema: { type: 'string' },
            },
          ],
          responses: {},
        },
        delete: { operationId: 'projectDelete', responses: {} },
      },
    });

    expect(tools[0].pathParamsSchema?.properties).toEqual({ id: { type: 'string' } });
    expect(tools[0].pathParamsSchema?.required).toEqual(['id']);
    expect(tools[0].queryParamsSchema?.properties).toEqual({
      id: { type: 'string', description: 'The operation id' },
    });
    expect(tools[0].queryParamsSchema?.required).toEqual([]);
    expect(tools[1].queryParamsSchema?.properties).toEqual({
      id: { type: 'integer', description: 'The shared id' },
    });
    expect(tools[1].queryParamsSchema?.required).toEqual(['id']);
  });
});

describe('parseOpenApi parameter descriptions', () => {
  it('copies the description of a path or query parameter into its property schema', () => {
    const tools = parseOpenApi({
      '/projects/{projectId}/tasks': {
        get: {
          operationId: 'projectTasksGet',
          parameters: [
            {
              name: 'projectId',
              in: 'path',
              required: true,
              description: 'The id of the project',
              schema: { type: 'string' },
            },
            {
              name: 'after',
              in: 'query',
              description: 'Return the tasks after this task id',
              schema: { type: 'string' },
            },
          ],
          responses: {},
        },
      },
    } as never);

    expect(tools[0].pathParamsSchema?.properties?.projectId).toEqual({
      type: 'string',
      description: 'The id of the project',
    });
    expect(tools[0].queryParamsSchema?.properties?.after).toEqual({
      type: 'string',
      description: 'Return the tasks after this task id',
    });
    expect(tools[0].pathParamsSchema?.required).toEqual(['projectId']);
  });

  it('keeps the schema description when the parameter and its schema both have one', () => {
    const tools = parseOpenApi({
      '/projects': {
        get: {
          operationId: 'projectsGet',
          parameters: [
            {
              name: 'limit',
              in: 'query',
              description: 'The parameter text',
              schema: { type: 'number', description: 'The schema text' },
            },
          ],
          responses: {},
        },
      },
    } as never);

    expect(tools[0].queryParamsSchema?.properties?.limit).toEqual({
      type: 'number',
      description: 'The schema text',
    });
  });

  it('parses HEAD operations and unwraps nullable allOf object request bodies (#186)', () => {
    const tools = parseOpenApi({
      '/things/{id}': {
        head: {
          operationId: 'thingHead',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'exists' } },
        },
      },
      '/wrapped': {
        post: {
          operationId: 'wrappedCreate',
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  nullable: true,
                  allOf: [
                    {
                      type: 'object',
                      properties: { title: { type: 'string' } },
                      required: ['title'],
                    },
                  ],
                },
              },
            },
          },
          responses: {},
        },
      },
    } as never);

    expect(tools.map((t) => [t.name, t.method])).toEqual([
      ['thingHead', 'head'],
      ['wrappedCreate', 'post'],
    ]);
    expect(tools[1].inputSchema.properties).toHaveProperty('title');
    expect(tools[1].inputSchema.required).toEqual(['title']);
  });

  it('does not flatten non-nullable two-branch anyOf object unions into the first branch', () => {
    const tools = parseOpenApi({
      '/union': {
        post: {
          operationId: 'unionCreate',
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  anyOf: [
                    {
                      type: 'object',
                      properties: { a: { type: 'string' } },
                      required: ['a'],
                    },
                    {
                      type: 'object',
                      properties: { b: { type: 'number' } },
                      required: ['b'],
                    },
                  ],
                },
              },
            },
          },
          responses: {},
        },
      },
    } as never);

    expect(tools[0].inputSchema.properties).toEqual({});
    expect(tools[0].inputSchema.required).toEqual([]);
  });

  it('flattens allOf request bodies with annotation-only and nullable object members', () => {
    const tools = parseOpenApi({
      '/annotated-nullable': {
        post: {
          operationId: 'annotatedNullableCreate',
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  allOf: [
                    { description: 'Payload' },
                    {
                      nullable: true,
                      type: 'object',
                      properties: { a: { type: 'string' } },
                      required: ['a'],
                    },
                    {
                      type: 'object',
                      properties: { b: { type: 'number' } },
                      required: ['b'],
                    },
                  ],
                },
              },
            },
          },
          responses: {},
        },
      },
    } as never);

    expect(tools[0].inputSchema.properties).toHaveProperty('a');
    expect(tools[0].inputSchema.properties).toHaveProperty('b');
    expect((tools[0].inputSchema.required ?? []).sort()).toEqual(['a', 'b']);
  });

  it('disambiguates fallback names by method when multiple operations share a path without operationIds', () => {
    const tools = parseOpenApi({
      '/things/{id}': {
        get: { responses: { '200': { description: 'ok' } } },
        head: { responses: { '200': { description: 'exists' } } },
      },
      '/onlyHead/{id}': {
        head: { responses: { '200': { description: 'exists' } } },
      },
      '/': {
        get: { responses: { '200': { description: 'root get' } } },
        head: { responses: { '200': { description: 'root head' } } },
      },
      '/collision': {
        get: { operationId: 'collision', responses: {} },
        head: { responses: {} },
      },
    } as never);

    expect(tools.map((t) => [t.method, t.path, t.name])).toEqual([
      ['get', '/things/{id}', 'getThings'],
      ['head', '/things/{id}', 'headThings'],
      ['head', '/onlyHead/{id}', 'onlyHead'],
      ['get', '/', 'get'],
      ['head', '/', 'head'],
      ['get', '/collision', 'collision'],
      ['head', '/collision', 'headCollision'],
    ]);
  });

  it('extracts fields from nullable allOf bodies that retain enum constraints', () => {
    const tools = parseOpenApi({
      '/status': {
        post: {
          operationId: 'setStatus',
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  nullable: true,
                  allOf: [
                    {
                      type: 'object',
                      properties: { status: { type: 'string' } },
                      required: ['status'],
                    },
                    { enum: [{ status: 'ok' }] },
                  ],
                },
              },
            },
          },
          responses: {},
        },
      },
    } as never);

    expect(tools[0].inputSchema.properties).toEqual({ status: { type: 'string' } });
    expect(tools[0].inputSchema.required).toEqual(['status']);
  });

  it('extracts fields from nested nullable allOf bodies with or without outer nullable', () => {
    const tools = parseOpenApi({
      '/nested': {
        post: {
          operationId: 'nestedCreate',
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  allOf: [
                    {
                      nullable: true,
                      allOf: [
                        { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
                      ],
                    },
                    {
                      type: 'object',
                      properties: { b: { type: 'number' } },
                      required: ['b'],
                    },
                  ],
                },
              },
            },
          },
          responses: {},
        },
      },
      '/nested-outer-nullable': {
        post: {
          operationId: 'nestedNullableCreate',
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  nullable: true,
                  allOf: [
                    {
                      nullable: true,
                      allOf: [
                        { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
                      ],
                    },
                    {
                      type: 'object',
                      properties: { b: { type: 'number' } },
                      required: ['b'],
                    },
                  ],
                },
              },
            },
          },
          responses: {},
        },
      },
    } as never);

    for (const tool of tools) {
      expect(tool.inputSchema.properties).toEqual({
        b: { type: 'number' },
        a: { type: 'string' },
      });
      expect((tool.inputSchema.required ?? []).sort()).toEqual(['a', 'b']);
    }
  });

  it('preserves outer object properties and required alongside unwrappable or multi-branch anyOf', () => {
    const tools = parseOpenApi({
      '/with-union': {
        post: {
          operationId: 'updateWithUnion',
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { common: { type: 'string' } },
                  required: ['common'],
                  anyOf: [
                    {
                      type: 'object',
                      properties: { a: { type: 'string' } },
                      required: ['a'],
                    },
                    {
                      type: 'object',
                      properties: { b: { type: 'number' } },
                      required: ['b'],
                    },
                  ],
                },
              },
            },
          },
          responses: {},
        },
      },
      '/with-nullable-branch': {
        post: {
          operationId: 'updateWithNullableBranch',
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { common: { type: 'string' } },
                  required: ['common'],
                  anyOf: [
                    {
                      type: 'object',
                      properties: { detail: { type: 'number' } },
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

    expect(tools[0].inputSchema.properties).toEqual({ common: { type: 'string' } });
    expect(tools[0].inputSchema.required).toEqual(['common']);
    expect(tools[1].inputSchema.properties).toEqual({
      common: { type: 'string' },
      detail: { type: 'number' },
    });
    expect((tools[1].inputSchema.required ?? []).sort()).toEqual(['common', 'detail']);
  });

  it('prefixes only colliding fallback names and avoids colliding with explicit operationIds', () => {
    const tools = parseOpenApi({
      '/things': {
        get: { responses: { '200': { description: 'ok' } } },
        post: { operationId: 'getThings', responses: { '200': { description: 'created' } } },
      },
      '/items': {
        get: { responses: { '200': { description: 'ok' } } },
        head: { responses: { '200': { description: 'exists' } } },
        post: { operationId: 'getItems', responses: { '200': { description: 'created' } } },
      },
      '/widgets': {
        get: { responses: { '200': { description: 'ok' } } },
      },
      '/other': {
        post: { operationId: 'widgets', responses: { '200': { description: 'created' } } },
      },
    } as never);

    expect(tools.map((t) => [t.method, t.path, t.name])).toEqual([
      ['get', '/things', 'things'],
      ['post', '/things', 'getThings'],
      ['get', '/items', 'getItems2'],
      ['head', '/items', 'headItems'],
      ['post', '/items', 'getItems'],
      ['get', '/widgets', 'getWidgets'],
      ['post', '/other', 'widgets'],
    ]);
  });

  it('intersects overlapping property schemas between outer object and sole non-null anyOf branch', () => {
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

    expect(tools[0].inputSchema.properties).toEqual({
      status: { allOf: [{ type: 'string', enum: ['ok'] }, { type: 'string' }] },
      detail: { type: 'string' },
    });
    expect((tools[0].inputSchema.required ?? []).sort()).toEqual(['detail', 'status']);
  });
});
