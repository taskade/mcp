import type { JSONSchema7 as IJsonSchema } from 'json-schema';
import { OpenAPIV3 } from 'openapi-types';

export const isOperation = (
  method: string,
  _operation: any,
): _operation is OpenAPIV3.OperationObject => {
  return ['get', 'post', 'put', 'delete', 'patch', 'head'].includes(method.toLowerCase());
};

export const isParameterObject = (
  param: OpenAPIV3.ParameterObject | OpenAPIV3.ReferenceObject,
): param is OpenAPIV3.ParameterObject => {
  return !('$ref' in param);
};

export const isRequestBodyObject = (
  body: OpenAPIV3.RequestBodyObject | OpenAPIV3.ReferenceObject,
): body is OpenAPIV3.RequestBodyObject => {
  return !('$ref' in body);
};

export const getResponseObject = (
  response: OpenAPIV3.ResponseObject | OpenAPIV3.ReferenceObject,
): OpenAPIV3.ResponseObject => {
  if ('$ref' in response) {
    throw new Error('Reference not supported');
  }

  return response;
};

export const convertOpenApiSchemaToJsonSchema = (
  schema: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject,
  ancestors = new Set<object>(),
): IJsonSchema => {
  if (ancestors.has(schema)) {
    return {};
  }

  if ('$ref' in schema) {
    // Should already be dereferenced
    throw new Error('Reference not supported');
  }

  ancestors.add(schema);
  try {
    const jsonSchema: IJsonSchema = {};

    // Handle basic properties
    if (schema.type) {
      jsonSchema.type = schema.type;
    }

    if (schema.description) {
      jsonSchema.description = schema.description;
    }

    if (schema.default !== undefined) {
      jsonSchema.default = schema.default;
    }

    if (schema.example !== undefined) {
      jsonSchema.examples = [schema.example];
    }

    // Handle enum
    if (schema.enum) {
      jsonSchema.enum = schema.enum;
    }

    // Handle format
    if (schema.format) {
      jsonSchema.format = schema.format;
    }

    // Handle number/integer constraints
    if (schema.minimum !== undefined) {
      jsonSchema.minimum = schema.minimum;
    }
    if (schema.maximum !== undefined) {
      jsonSchema.maximum = schema.maximum;
    }
    if (typeof schema.exclusiveMinimum === 'number') {
      jsonSchema.exclusiveMinimum = schema.exclusiveMinimum;
    }
    if (typeof schema.exclusiveMaximum === 'number') {
      jsonSchema.exclusiveMaximum = schema.exclusiveMaximum;
    }
    if (schema.multipleOf !== undefined) {
      jsonSchema.multipleOf = schema.multipleOf;
    }

    // Handle string constraints
    if (schema.minLength !== undefined) {
      jsonSchema.minLength = schema.minLength;
    }
    if (schema.maxLength !== undefined) {
      jsonSchema.maxLength = schema.maxLength;
    }
    if (schema.pattern) {
      jsonSchema.pattern = schema.pattern;
    }

    // Handle array
    if (schema.type === 'array' && schema.items) {
      jsonSchema.items = Array.isArray(schema.items)
        ? schema.items.map((item) => convertOpenApiSchemaToJsonSchema(item, ancestors))
        : convertOpenApiSchemaToJsonSchema(schema.items, ancestors);

      if (schema.minItems !== undefined) {
        jsonSchema.minItems = schema.minItems;
      }
      if (schema.maxItems !== undefined) {
        jsonSchema.maxItems = schema.maxItems;
      }
      if (schema.uniqueItems !== undefined) {
        jsonSchema.uniqueItems = schema.uniqueItems;
      }
    }

    // Handle object
    if (schema.type === 'object' || schema.properties || schema.additionalProperties) {
      jsonSchema.type = 'object';

      if (schema.properties) {
        jsonSchema.properties = {};
        for (const [key, value] of Object.entries(schema.properties)) {
          jsonSchema.properties[key] = convertOpenApiSchemaToJsonSchema(value, ancestors);
        }
      }

      if (schema.additionalProperties !== undefined) {
        jsonSchema.additionalProperties =
          typeof schema.additionalProperties === 'boolean'
            ? schema.additionalProperties
            : convertOpenApiSchemaToJsonSchema(schema.additionalProperties, ancestors);
      }

      if (schema.required) {
        jsonSchema.required = schema.required;
      }

      if (schema.minProperties !== undefined) {
        jsonSchema.minProperties = schema.minProperties;
      }
      if (schema.maxProperties !== undefined) {
        jsonSchema.maxProperties = schema.maxProperties;
      }
    }

    // Handle allOf, anyOf, oneOf
    if (schema.allOf) {
      jsonSchema.allOf = schema.allOf.map((s) => convertOpenApiSchemaToJsonSchema(s, ancestors));
    }
    if (schema.anyOf) {
      jsonSchema.anyOf = schema.anyOf.map((s) => convertOpenApiSchemaToJsonSchema(s, ancestors));
    }
    if (schema.oneOf) {
      jsonSchema.oneOf = schema.oneOf.map((s) => convertOpenApiSchemaToJsonSchema(s, ancestors));
    }
    if (schema.not) {
      jsonSchema.not = convertOpenApiSchemaToJsonSchema(schema.not, ancestors);
    }

    // Handle nullable
    if (schema.nullable) {
      if (jsonSchema.allOf) {
        const { description, default: defaultValue, examples, ...base } = jsonSchema;
        const nullableAllOf: IJsonSchema = {};
        if (description !== undefined) {
          nullableAllOf.description = description;
        }
        if (defaultValue !== undefined) {
          nullableAllOf.default = defaultValue;
        }
        if (examples !== undefined) {
          nullableAllOf.examples = examples;
        }
        nullableAllOf.anyOf = [base, { type: 'null' }];
        return nullableAllOf;
      }

      const hasBranches = Boolean(jsonSchema.anyOf || jsonSchema.oneOf);

      if (jsonSchema.anyOf && !hasNullBranch(jsonSchema.anyOf)) {
        jsonSchema.anyOf = [...jsonSchema.anyOf, { type: 'null' }];
      }
      if (jsonSchema.oneOf && !hasNullBranch(jsonSchema.oneOf)) {
        jsonSchema.oneOf = [...jsonSchema.oneOf, { type: 'null' }];
      }
      if (jsonSchema.enum && !jsonSchema.enum.includes(null)) {
        jsonSchema.enum = [...jsonSchema.enum, null];
      }

      if (jsonSchema.type) {
        jsonSchema.type = appendNullType(jsonSchema.type);
      } else if (!hasBranches && !jsonSchema.enum) {
        jsonSchema.type = 'null';
      }
    }

    return jsonSchema;
  } finally {
    ancestors.delete(schema);
  }
};

/**
 * True when one branch accepts `null` already: a null type, an enum or a const
 * that holds `null`, or an empty schema. A second null branch on a `oneOf`
 * makes two branches match, and the `oneOf` then refuses `null`.
 */
const hasNullBranch = (branches: IJsonSchema['anyOf']) =>
  (branches ?? []).some((branch) => {
    if (typeof branch !== 'object' || branch == null) {
      return false;
    }
    if (Object.keys(branch).length === 0) {
      return true;
    }
    if (branch.type === 'null' || (Array.isArray(branch.type) && branch.type.includes('null'))) {
      return true;
    }
    if (branch.type !== undefined) {
      return false;
    }
    return (
      (Array.isArray(branch.enum) && branch.enum.includes(null)) || Object.is(branch.const, null)
    );
  });

const appendNullType = (type: NonNullable<IJsonSchema['type']>): IJsonSchema['type'] => {
  if (Array.isArray(type)) {
    return type.includes('null') ? type : [...type, 'null'];
  }
  return type === 'null' ? type : [type, 'null'];
};

/**
 * Walks the schema and flattens `allOf` so it can be expressed as plain Zod.
 *
 * Why: Zod represents `allOf` as `z.intersection(...)`. When an `allOf` member
 * contains an `anyOf`/`oneOf` whose branches use `additionalProperties: false`
 * (i.e. `.strict()`), the intersection becomes unsatisfiable — sibling properties
 * coming from the other `allOf` member are rejected as unknown by the strict
 * branch, but are simultaneously required. We resolve this by distributing the
 * other members into each branch so each branch knows about every sibling key.
 */
const ANNOTATION_KEYS = new Set([
  'description',
  'title',
  '$comment',
  'examples',
  'default',
  'deprecated',
  'readOnly',
  'writeOnly',
]);

const OBJECT_MERGE_HANDLED_KEYS = new Set([
  ...ANNOTATION_KEYS,
  'type',
  'properties',
  'required',
  'additionalProperties',
  'minProperties',
  'maxProperties',
]);

const areJsonValuesEqual = (
  a: unknown,
  b: unknown,
  seen = new WeakMap<object, WeakSet<object>>(),
): boolean => {
  if (Object.is(a, b)) {
    return true;
  }
  if (typeof a !== 'object' || a == null || typeof b !== 'object' || b == null) {
    return false;
  }
  const seenB = seen.get(a);
  if (seenB?.has(b)) {
    return true;
  }
  if (seenB) {
    seenB.add(b);
  } else {
    seen.set(a, new WeakSet([b]));
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((item, idx) => areJsonValuesEqual(item, b[idx], seen));
  }
  const keysA = Object.keys(a as Record<string, unknown>);
  const keysB = Object.keys(b as Record<string, unknown>);
  if (keysA.length !== keysB.length) {
    return false;
  }
  return keysA.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(b, key) &&
      areJsonValuesEqual(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
        seen,
      ),
  );
};

const flattenAllOfTerms = (schema: IJsonSchema, seen = new Set<object>()): IJsonSchema[] => {
  if (seen.has(schema)) {
    return [];
  }
  if (
    Array.isArray(schema.allOf) &&
    schema.allOf.length > 0 &&
    Object.keys(schema).every((key) => key === 'allOf')
  ) {
    seen.add(schema);
    return schema.allOf.flatMap((member) =>
      typeof member === 'object' && member != null
        ? flattenAllOfTerms(member as IJsonSchema, seen)
        : [],
    );
  }
  return [schema];
};

export const intersectPropertySchemas = (
  existing: IJsonSchema,
  incoming: IJsonSchema,
  ancestors = new Set<object>(),
): IJsonSchema => {
  if (areJsonValuesEqual(existing, incoming)) {
    return existing;
  }
  if (Object.keys(existing).length === 0) {
    return incoming;
  }
  if (Object.keys(incoming).length === 0) {
    return existing;
  }
  const terms: IJsonSchema[] = [];
  for (const term of [...flattenAllOfTerms(existing), ...flattenAllOfTerms(incoming)]) {
    if (!terms.some((prior) => areJsonValuesEqual(prior, term))) {
      terms.push(term);
    }
  }
  if (terms.length === 1) {
    return terms[0];
  }
  return normalizeAllOf({ allOf: terms }, ancestors);
};

const hasOnlyHandledObjectMergeKeys = (schema: IJsonSchema): boolean =>
  Object.keys(schema).every((key) => OBJECT_MERGE_HANDLED_KEYS.has(key));

const isAnnotationOnlySchema = (schema: IJsonSchema): boolean => {
  const keys = Object.keys(schema);
  return keys.length > 0 && keys.every((key) => ANNOTATION_KEYS.has(key));
};

const canSafelyMergeSingleMember = (member: IJsonSchema, outer: IJsonSchema): boolean => {
  for (const key of Object.keys(outer)) {
    if (ANNOTATION_KEYS.has(key)) {
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(member, key)) {
      const memberVal = (member as Record<string, unknown>)[key];
      const outerVal = (outer as Record<string, unknown>)[key];
      if (!Object.is(memberVal, outerVal)) {
        return false;
      }
    }
  }
  return true;
};

const isNullableObjectType = (type: IJsonSchema['type']): boolean =>
  Array.isArray(type) && type.length === 2 && type.includes('object') && type.includes('null');

const isObjectLikeSchema = (schema: IJsonSchema): boolean => {
  if (schema.type === 'object' || isNullableObjectType(schema.type)) {
    return true;
  }
  if (schema.type !== undefined) {
    return false;
  }
  return (
    schema.properties !== undefined ||
    schema.additionalProperties !== undefined ||
    schema.required !== undefined ||
    schema.minProperties !== undefined ||
    schema.maxProperties !== undefined
  );
};

const intersectSchemaTypes = (schemas: IJsonSchema[]): Set<string> | null => {
  let allowed: Set<string> | null = null;
  for (const s of schemas) {
    if (s.type === undefined) {
      continue;
    }
    const raw = Array.isArray(s.type) ? s.type : [s.type];
    const next = new Set<string>(raw);
    if (next.has('number')) {
      next.add('integer');
    }
    if (allowed == null) {
      allowed = next;
    } else {
      const intersection = new Set<string>();
      for (const t of allowed) {
        if (next.has(t)) {
          intersection.add(t);
        }
      }
      allowed = intersection;
    }
    if (allowed.size === 0) {
      return allowed;
    }
  }
  return allowed;
};

const jsonValueMatchesTypes = (value: unknown, allowed: Set<string>): boolean => {
  if (value === undefined) {
    return true;
  }
  if (value == null) {
    return allowed.has('null');
  }
  if (Array.isArray(value)) {
    return allowed.has('array');
  }
  switch (typeof value) {
    case 'string':
      return allowed.has('string');
    case 'boolean':
      return allowed.has('boolean');
    case 'number':
      return Number.isInteger(value)
        ? allowed.has('integer') || allowed.has('number')
        : allowed.has('number');
    case 'object':
      return allowed.has('object');
    default:
      return true;
  }
};

const collectConjunctiveTerms = (schema: IJsonSchema, seen = new Set<object>()): IJsonSchema[] => {
  if (!schema || typeof schema !== 'object' || seen.has(schema)) {
    return [];
  }
  seen.add(schema);
  const terms: IJsonSchema[] = [schema];
  if (Array.isArray(schema.allOf)) {
    for (const member of schema.allOf) {
      if (typeof member === 'object' && member != null) {
        terms.push(...collectConjunctiveTerms(member as IJsonSchema, seen));
      }
    }
  }
  return terms;
};

const hasIncompatibleLiteralConstraint = (
  schemas: IJsonSchema[],
  allowed: Set<string> | null,
): boolean => {
  let allowedValues: unknown[] | null = null;
  for (const s of schemas) {
    if (Array.isArray(s.enum)) {
      const enumValues = s.enum;
      if (enumValues.length === 0) {
        return true;
      }
      if (allowed != null && !enumValues.some((val) => jsonValueMatchesTypes(val, allowed))) {
        return true;
      }
      if (allowedValues == null) {
        allowedValues = enumValues;
      } else {
        allowedValues = allowedValues.filter((val) =>
          enumValues.some((candidate) => areJsonValuesEqual(val, candidate)),
        );
        if (allowedValues.length === 0) {
          return true;
        }
      }
    }
    if (s.const !== undefined) {
      if (allowed != null && !jsonValueMatchesTypes(s.const, allowed)) {
        return true;
      }
      if (allowedValues == null) {
        allowedValues = [s.const];
      } else {
        allowedValues = allowedValues.filter((val) => areJsonValuesEqual(val, s.const));
        if (allowedValues.length === 0) {
          return true;
        }
      }
    }
  }
  if (
    allowedValues != null &&
    allowed != null &&
    !allowedValues.some((val) => jsonValueMatchesTypes(val, allowed))
  ) {
    return true;
  }
  return false;
};

export const isUnsatisfiableSchema = (
  schema: IJsonSchema,
  ancestors = new Set<object>(),
): boolean => {
  if (!schema || typeof schema !== 'object' || ancestors.has(schema)) {
    return false;
  }
  const nextAncestors = new Set(ancestors);
  nextAncestors.add(schema);

  if (Array.isArray(schema.allOf) && schema.allOf.length > 0) {
    // Check flattened conjunctive type and literal conflicts before recursing into members.
    const terms = collectConjunctiveTerms(schema, new Set(ancestors));
    const allowed = intersectSchemaTypes(terms);
    if (
      (allowed != null && allowed.size === 0) ||
      hasIncompatibleLiteralConstraint(terms, allowed)
    ) {
      return true;
    }
    if (
      schema.allOf.some((member) => isUnsatisfiableSchema(member as IJsonSchema, nextAncestors))
    ) {
      return true;
    }
  }

  if (schema.type !== undefined || Array.isArray(schema.enum) || schema.const !== undefined) {
    const allowed = intersectSchemaTypes([schema]);
    if (
      (allowed != null && allowed.size === 0) ||
      hasIncompatibleLiteralConstraint([schema], allowed)
    ) {
      return true;
    }
  }

  if (
    Array.isArray(schema.anyOf) &&
    schema.anyOf.length > 0 &&
    schema.anyOf.every((branch) => isUnsatisfiableSchema(branch as IJsonSchema, nextAncestors))
  ) {
    return true;
  }
  if (
    Array.isArray(schema.oneOf) &&
    schema.oneOf.length > 0 &&
    schema.oneOf.every((branch) => isUnsatisfiableSchema(branch as IJsonSchema, nextAncestors))
  ) {
    return true;
  }
  return false;
};

export const normalizeAllOf = (schema: IJsonSchema, ancestors = new Set<object>()): IJsonSchema => {
  if (!schema || typeof schema !== 'object') {
    return schema;
  }
  if (ancestors.has(schema)) {
    return {};
  }

  const nextAncestors = new Set(ancestors);
  nextAncestors.add(schema);

  const next: IJsonSchema = { ...schema };

  if (next.properties) {
    const props: Record<string, IJsonSchema> = {};
    for (const [k, v] of Object.entries(next.properties)) {
      props[k] = normalizeAllOf(v as IJsonSchema, nextAncestors);
    }
    next.properties = props;
  }
  if (typeof next.additionalProperties === 'object' && next.additionalProperties != null) {
    next.additionalProperties = normalizeAllOf(
      next.additionalProperties as IJsonSchema,
      nextAncestors,
    );
  }
  if (next.items) {
    next.items = Array.isArray(next.items)
      ? next.items.map((i) => normalizeAllOf(i as IJsonSchema, nextAncestors))
      : normalizeAllOf(next.items as IJsonSchema, nextAncestors);
  }
  if (Array.isArray(next.anyOf)) {
    next.anyOf = next.anyOf.map((s) => normalizeAllOf(s as IJsonSchema, nextAncestors));
  }
  if (Array.isArray(next.oneOf)) {
    next.oneOf = next.oneOf.map((s) => normalizeAllOf(s as IJsonSchema, nextAncestors));
  }
  if (Array.isArray(next.allOf)) {
    next.allOf = next.allOf.map((s) => normalizeAllOf(s as IJsonSchema, nextAncestors));
  }
  if (typeof next.not === 'object' && next.not != null) {
    next.not = normalizeAllOf(next.not as IJsonSchema, nextAncestors);
  }

  if (!Array.isArray(next.allOf) || next.allOf.length === 0) {
    return next;
  }

  const members = next.allOf as IJsonSchema[];

  // If any member has anyOf/oneOf, distribute the other members across each branch.
  const branchIdx = members.findIndex((m) => Array.isArray(m.anyOf) || Array.isArray(m.oneOf));

  if (branchIdx >= 0) {
    const branchMember = members[branchIdx];
    const branchKey: 'anyOf' | 'oneOf' = Array.isArray(branchMember.anyOf) ? 'anyOf' : 'oneOf';
    const branches = branchMember[branchKey] as IJsonSchema[];

    const others = members.filter((_, i) => i !== branchIdx);
    const branchSiblings: IJsonSchema = { ...branchMember };
    delete (branchSiblings as any)[branchKey];

    const { allOf: _allOf, ...outerWithoutAllOf } = next;
    const outerAnnotations: IJsonSchema = {};
    const outerConstraints: IJsonSchema = {};
    for (const [key, value] of Object.entries(outerWithoutAllOf)) {
      if (ANNOTATION_KEYS.has(key)) {
        (outerAnnotations as Record<string, unknown>)[key] = value;
      } else {
        (outerConstraints as Record<string, unknown>)[key] = value;
      }
    }

    const hasOuterConstraints = Object.keys(outerConstraints).length > 0;
    const hasBranchSiblings = Object.keys(branchSiblings).length > 0;
    const baseMembers = hasOuterConstraints ? [outerConstraints, ...others] : others;
    const satisfiable: IJsonSchema[] = [];
    const rejected: IJsonSchema[] = [];

    for (const b of branches) {
      const combined: IJsonSchema = {
        allOf: hasBranchSiblings ? [...baseMembers, branchSiblings, b] : [...baseMembers, b],
      };
      // Prune unsatisfiable intersections before recursing so combinations like
      // N nullable object allOf members do not enumerate 2^N branches.
      if (isUnsatisfiableSchema(combined, nextAncestors)) {
        rejected.push(combined);
        continue;
      }
      const normalized = normalizeAllOf(combined, nextAncestors);
      if (isUnsatisfiableSchema(normalized, nextAncestors)) {
        rejected.push(normalized);
        continue;
      }
      satisfiable.push(normalized);
    }

    if (satisfiable.length === 1 && rejected.length > 0) {
      const sole = satisfiable[0];
      if (canSafelyMergeSingleMember(sole, outerAnnotations)) {
        return { ...sole, ...outerAnnotations };
      }
      const singleResult: IJsonSchema = { ...outerAnnotations };
      (singleResult as any)[branchKey] = satisfiable;
      return singleResult;
    }

    const result: IJsonSchema = { ...outerAnnotations };
    (result as any)[branchKey] = satisfiable.length > 0 ? satisfiable : rejected;
    return result;
  }

  const nonEmptyMembers = members.filter((m) => Object.keys(m).length > 0);
  if (nonEmptyMembers.length === 0) {
    const result: IJsonSchema = { ...next };
    delete result.allOf;
    return result;
  }

  const { allOf: _allOf, ...outer } = next;

  if (
    nonEmptyMembers.length === 1 &&
    !isObjectLikeSchema(nonEmptyMembers[0]) &&
    !isObjectLikeSchema(outer) &&
    canSafelyMergeSingleMember(nonEmptyMembers[0], outer)
  ) {
    return { ...nonEmptyMembers[0], ...outer };
  }

  const annotationMembers = nonEmptyMembers.filter(isAnnotationOnlySchema);
  const schemaMembers = nonEmptyMembers.filter((m) => !isAnnotationOnlySchema(m));

  if (schemaMembers.length === 0) {
    const mergedAnnotations = Object.assign({}, ...annotationMembers);
    return { ...mergedAnnotations, ...outer };
  }

  if (
    schemaMembers.every(isObjectLikeSchema) &&
    schemaMembers.every(hasOnlyHandledObjectMergeKeys) &&
    (outer.type === undefined || isObjectLikeSchema(outer))
  ) {
    const toMerge = isObjectLikeSchema(outer) ? [outer, ...schemaMembers] : schemaMembers;
    const merged = mergeObjectSchemas(toMerge, nextAncestors);
    const mergedAnnotations =
      annotationMembers.length > 0 ? Object.assign({}, ...annotationMembers) : {};
    return { ...mergedAnnotations, ...outer, ...merged };
  }

  return next;
};

const mergeObjectSchemas = (schemas: IJsonSchema[], ancestors = new Set<object>()): IJsonSchema => {
  const properties: Record<string, IJsonSchema> = {};
  const required = new Set<string>();
  let additionalProperties: IJsonSchema['additionalProperties'] | undefined;
  let minProperties: number | undefined;
  let maxProperties: number | undefined;
  const allMembersAllowNull =
    schemas.some((s) => isNullableObjectType(s.type)) &&
    schemas.every((s) => s.type === undefined || isNullableObjectType(s.type));
  const type: IJsonSchema['type'] = allMembersAllowNull ? ['object', 'null'] : 'object';

  for (const s of schemas) {
    if (s.properties) {
      for (const [k, v] of Object.entries(s.properties)) {
        properties[k] = Object.prototype.hasOwnProperty.call(properties, k)
          ? intersectPropertySchemas(properties[k], v as IJsonSchema, ancestors)
          : (v as IJsonSchema);
      }
    }
    if (Array.isArray(s.required)) {
      s.required.forEach((r) => required.add(r));
    }
    if (s.additionalProperties !== undefined) {
      // false wins — if any branch is strict, the merged schema is strict.
      if (s.additionalProperties === false || additionalProperties === false) {
        additionalProperties = false;
      } else {
        additionalProperties = s.additionalProperties;
      }
    }
    if (s.minProperties !== undefined) {
      minProperties =
        minProperties === undefined ? s.minProperties : Math.max(minProperties, s.minProperties);
    }
    if (s.maxProperties !== undefined) {
      maxProperties =
        maxProperties === undefined ? s.maxProperties : Math.min(maxProperties, s.maxProperties);
    }
  }

  const result: IJsonSchema = { type, properties };
  if (required.size > 0) {
    result.required = Array.from(required);
  }
  if (additionalProperties !== undefined) {
    result.additionalProperties = additionalProperties;
  }
  if (minProperties !== undefined) {
    result.minProperties = minProperties;
  }
  if (maxProperties !== undefined) {
    result.maxProperties = maxProperties;
  }
  return result;
};
