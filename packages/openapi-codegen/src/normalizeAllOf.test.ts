import { describe, expect, it } from 'vitest';

import { convertOpenApiSchemaToJsonSchema, isUnsatisfiableSchema, normalizeAllOf } from './openapi';

describe('normalizeAllOf', () => {
  it('merges plain allOf object members into a single object schema', () => {
    const out = normalizeAllOf({
      allOf: [
        { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
        { type: 'object', properties: { b: { type: 'number' } }, required: ['b'] },
      ],
    } as never) as Record<string, never>;

    expect((out as Record<string, unknown>).allOf).toBeUndefined();
    expect(out.properties).toHaveProperty('a');
    expect(out.properties).toHaveProperty('b');
    expect(((out as Record<string, string[]>).required ?? []).sort()).toEqual(['a', 'b']);
  });

  // Regression for #34: taskCreate combined an allOf base ({content, contentType})
  // with an anyOf whose branches used additionalProperties:false (.strict()). The
  // strict branch rejected the sibling content/contentType, causing -32602.
  // normalizeAllOf must distribute the siblings into every branch.
  it('distributes sibling properties into strict anyOf branches (#34)', () => {
    const out = normalizeAllOf({
      allOf: [
        {
          type: 'object',
          properties: { content: { type: 'string' }, contentType: { type: 'string' } },
          required: ['content', 'contentType'],
        },
        {
          anyOf: [
            {
              type: 'object',
              properties: { placement: { type: 'string' } },
              additionalProperties: false,
            },
          ],
        },
      ],
    } as never) as Record<string, unknown>;

    expect(out.allOf).toBeUndefined();
    expect(Array.isArray(out.anyOf)).toBe(true);

    const branch = (out.anyOf as Array<{ properties: Record<string, unknown> }>)[0];
    // The strict branch now also knows about the sibling keys, so a payload
    // carrying content + contentType + placement validates instead of being rejected.
    expect(branch.properties).toHaveProperty('content');
    expect(branch.properties).toHaveProperty('contentType');
    expect(branch.properties).toHaveProperty('placement');
  });

  it('returns non-allOf schemas unchanged', () => {
    const schema = { type: 'object', properties: { x: { type: 'string' } } };
    expect(normalizeAllOf(schema as never)).toEqual(schema);
  });

  it('terminates on a cyclic schema without overflowing the stack (#186)', () => {
    const cyclic: Record<string, unknown> = {
      type: 'object',
      properties: { name: { type: 'string' } },
    };
    (cyclic.properties as Record<string, unknown>).self = cyclic;

    const out = normalizeAllOf(cyclic as never);
    expect((out.properties as Record<string, unknown>).self).toEqual({});
  });

  it('wraps nullable allOf schema in anyOf even when an allOf member is empty', () => {
    const converted = convertOpenApiSchemaToJsonSchema({
      type: 'string',
      enum: ['ok'],
      nullable: true,
      allOf: [{}],
    } as never);
    const out = normalizeAllOf(converted);

    expect(out).toEqual({
      anyOf: [{ type: 'string', enum: ['ok'] }, { type: 'null' }],
    });
  });

  it('flattens nullable and non-nullable object allOf members with intersected nullability', () => {
    const mixed = normalizeAllOf({
      allOf: [
        { type: ['object', 'null'], properties: { a: { type: 'string' } }, required: ['a'] },
        { type: 'object', properties: { b: { type: 'number' } }, required: ['b'] },
      ],
    } as never);

    expect(mixed.allOf).toBeUndefined();
    expect(mixed.type).toBe('object');
    expect(mixed.properties).toHaveProperty('a');
    expect(mixed.properties).toHaveProperty('b');
    expect((mixed.required ?? []).sort()).toEqual(['a', 'b']);

    const bothNullable = normalizeAllOf({
      allOf: [
        { type: ['object', 'null'], properties: { a: { type: 'string' } } },
        { type: ['object', 'null'], properties: { b: { type: 'number' } } },
      ],
    } as never);

    expect(bothNullable.allOf).toBeUndefined();
    expect(bothNullable.type).toEqual(['object', 'null']);
    expect(bothNullable.properties).toHaveProperty('a');
    expect(bothNullable.properties).toHaveProperty('b');
  });

  it('preserves allOf when single non-object member and outer schema share a conflicting keyword', () => {
    const out = normalizeAllOf({
      minLength: 1,
      allOf: [{ type: 'string', minLength: 5 }],
    } as never);

    expect(out.minLength).toBe(1);
    expect(out.allOf).toEqual([{ type: 'string', minLength: 5 }]);
  });

  it('collapses single non-object allOf member when outer only adds non-conflicting fields', () => {
    const out = normalizeAllOf({
      description: 'Short label',
      maxLength: 10,
      allOf: [{ type: 'string', minLength: 5 }],
    } as never);

    expect(out).toEqual({
      type: 'string',
      minLength: 5,
      maxLength: 10,
      description: 'Short label',
    });
  });

  it('treats annotation-only allOf members as neutral while preserving metadata', () => {
    const out = normalizeAllOf({
      allOf: [
        { description: 'Payload' },
        { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      ],
    } as never);

    expect(out).toEqual({
      description: 'Payload',
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    });
  });

  it('discards impossible object/null branches when distributing nested nullable allOf', () => {
    const converted = convertOpenApiSchemaToJsonSchema({
      allOf: [
        {
          nullable: true,
          allOf: [{ type: 'object', properties: { a: { type: 'string' } }, required: ['a'] }],
        },
        {
          type: 'object',
          properties: { b: { type: 'number' } },
          required: ['b'],
        },
      ],
    } as never);

    const out = normalizeAllOf(converted);
    expect(out).toEqual({
      type: 'object',
      properties: { b: { type: 'number' }, a: { type: 'string' } },
      required: ['b', 'a'],
    });
  });

  it('discards impossible enum/null branches when distributing nullable allOf', () => {
    const converted = convertOpenApiSchemaToJsonSchema({
      allOf: [
        {
          nullable: true,
          allOf: [
            { type: 'object', properties: { status: { type: 'string' } }, required: ['status'] },
          ],
        },
        { enum: [{ status: 'ok' }] },
      ],
    } as never);

    const out = normalizeAllOf(converted);
    expect(out.anyOf).toBeUndefined();
    expect(out.allOf).toEqual([
      { enum: [{ status: 'ok' }] },
      { type: 'object', properties: { status: { type: 'string' } }, required: ['status'] },
    ]);
  });

  it('detects unsatisfiable type and literal intersections while allowing integer within number', () => {
    expect(
      isUnsatisfiableSchema({
        allOf: [{ type: 'object' }, { type: 'null' }],
      } as never),
    ).toBe(true);
    expect(
      isUnsatisfiableSchema({
        allOf: [{ type: 'null' }, { enum: [{ status: 'ok' }] }],
      } as never),
    ).toBe(true);
    expect(
      isUnsatisfiableSchema({
        allOf: [{ type: 'number' }, { type: 'integer' }],
      } as never),
    ).toBe(false);
    expect(
      isUnsatisfiableSchema({
        allOf: [{ type: 'string' }, { const: 'ok' }],
      } as never),
    ).toBe(false);
    expect(
      isUnsatisfiableSchema({
        allOf: [{ type: 'null' }, { const: 'ok' }],
      } as never),
    ).toBe(true);
  });

  it('distributes outer object constraints into nested nullable allOf branches before pruning', () => {
    const converted = convertOpenApiSchemaToJsonSchema({
      type: 'object',
      description: 'Outer payload',
      properties: { b: { type: 'number' } },
      required: ['b'],
      additionalProperties: false,
      allOf: [
        {
          nullable: true,
          allOf: [{ type: 'object', properties: { a: { type: 'string' } }, required: ['a'] }],
        },
      ],
    } as never);

    const out = normalizeAllOf(converted);
    expect(out).toEqual({
      description: 'Outer payload',
      type: 'object',
      properties: { b: { type: 'number' }, a: { type: 'string' } },
      required: ['b', 'a'],
      additionalProperties: false,
    });
  });

  it('distributes outer object constraints into every satisfiable anyOf branch', () => {
    const out = normalizeAllOf({
      type: 'object',
      properties: { b: { type: 'number' } },
      required: ['b'],
      allOf: [
        {
          anyOf: [
            { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
            { type: 'object', properties: { c: { type: 'boolean' } }, required: ['c'] },
          ],
        },
      ],
    } as never);

    expect(out).toEqual({
      anyOf: [
        {
          type: 'object',
          properties: { b: { type: 'number' }, a: { type: 'string' } },
          required: ['b', 'a'],
        },
        {
          type: 'object',
          properties: { b: { type: 'number' }, c: { type: 'boolean' } },
          required: ['b', 'c'],
        },
      ],
    });
  });

  it('intersects overlapping property schemas when merging allOf objects', () => {
    const out = normalizeAllOf({
      allOf: [
        {
          type: 'object',
          properties: { status: { type: 'string', enum: ['ok'] } },
          required: ['status'],
        },
        {
          type: 'object',
          properties: { status: { type: 'string' }, note: { type: 'string' } },
        },
      ],
    } as never);

    expect(out).toEqual({
      type: 'object',
      properties: {
        status: { allOf: [{ type: 'string', enum: ['ok'] }, { type: 'string' }] },
        note: { type: 'string' },
      },
      required: ['status'],
    });
  });

  it('prunes impossible branches before recursing for N nullable object allOf members', () => {
    const count = 16;
    const expectedProperties: Record<string, { type: 'string' }> = {};
    const expectedRequired: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const key = `p${i}`;
      expectedProperties[key] = { type: 'string' };
      expectedRequired.push(key);
    }

    const converted = convertOpenApiSchemaToJsonSchema({
      allOf: Array.from({ length: count }, (_, i) => ({
        nullable: true,
        allOf: [
          {
            type: 'object',
            properties: { [`p${i}`]: { type: 'string' } },
            required: [`p${i}`],
          },
        ],
      })),
    } as never);

    const start = performance.now();
    const out = normalizeAllOf(converted);
    const elapsedMs = performance.now() - start;

    expect(elapsedMs).toBeLessThan(500);
    expect(out).toEqual({
      anyOf: [
        {
          type: 'object',
          properties: expectedProperties,
          required: expectedRequired,
        },
        {
          allOf: Array.from({ length: count }, () => ({ type: 'null' })),
        },
      ],
    });
  });

  it('detects disjoint enum/const and nested allOf conflicts in isUnsatisfiableSchema', () => {
    expect(
      isUnsatisfiableSchema({
        allOf: [{ enum: ['a', 'b'] }, { enum: ['c', 'd'] }],
      } as never),
    ).toBe(true);
    expect(
      isUnsatisfiableSchema({
        allOf: [{ const: 'a' }, { const: 'b' }],
      } as never),
    ).toBe(true);
    expect(
      isUnsatisfiableSchema({
        allOf: [{ enum: ['a', 'b'] }, { const: 'b' }],
      } as never),
    ).toBe(false);
    expect(
      isUnsatisfiableSchema({
        allOf: [{ enum: [{ a: 1, b: 2 }] }, { const: { b: 2, a: 1 } }],
      } as never),
    ).toBe(false);
    expect(
      isUnsatisfiableSchema({
        allOf: [{ enum: [] }],
      } as never),
    ).toBe(true);
    expect(
      isUnsatisfiableSchema({
        allOf: [
          {
            allOf: [
              { enum: [{ status: 'ok' }] },
              { type: 'object', properties: { status: { type: 'string' } } },
            ],
          },
          { type: 'null' },
        ],
      } as never),
    ).toBe(true);
    expect(
      isUnsatisfiableSchema({
        allOf: [{ type: 'number' }, { enum: [1, 'a'] }, { enum: ['a', 2] }],
      } as never),
    ).toBe(true);
    expect(
      isUnsatisfiableSchema({
        allOf: [{ type: 'number' }, { enum: [1, 2] }, { enum: [2, 3] }],
      } as never),
    ).toBe(false);
  });

  it('short-circuits when an outer type conflicts with N nullable object allOf members', () => {
    const count = 16;
    const converted = convertOpenApiSchemaToJsonSchema({
      type: 'string',
      allOf: Array.from({ length: count }, (_, i) => ({
        nullable: true,
        allOf: [
          {
            type: 'object',
            properties: { [`p${i}`]: { type: 'string' } },
          },
        ],
      })),
    } as never);

    const start = performance.now();
    const out = normalizeAllOf(converted);
    const elapsedMs = performance.now() - start;

    expect(elapsedMs).toBeLessThan(500);
    expect(isUnsatisfiableSchema(out)).toBe(true);
  });
});
