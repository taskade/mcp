import type { JSONSchema7 as IJsonSchema } from 'json-schema';
import { OpenAPIV2, OpenAPIV3, OpenAPIV3_1 } from 'openapi-types';

import {
  convertOpenApiSchemaToJsonSchema,
  getResponseObject,
  isOperation,
  isParameterObject,
  isRequestBodyObject,
  isUnsatisfiableSchema,
  normalizeAllOf,
} from './openapi.js';

export type ParsedTool = {
  name: string;
  description: string;
  method: string;
  path: string;
  pathParamsSchema: IJsonSchema | null;
  queryParamsSchema: IJsonSchema | null;
  inputSchema: IJsonSchema;
  outputSchema: IJsonSchema;
};

/**
 * Derive a stable camelCase tool name from an operation's path when the spec omits
 * `operationId` — e.g. Taskade API v2's flat RPC routes (`POST /promptAgent`). Path
 * params (`{id}`) are dropped and remaining segments are camelCased
 * (`/media/{mediaId}/content` → `mediaContent`). Falls back to the HTTP method for a
 * root or param-only path (`/`, `/{id}`). Specs that DO provide `operationId` (e.g.
 * Taskade v1) are unaffected.
 */
const derivePathWords = (path: string): string[] =>
  path
    .split('/')
    .filter((segment) => segment && !segment.startsWith('{'))
    .join('-')
    .split(/[-_]/)
    .filter(Boolean);

export const deriveToolName = (method: string, path: string): string => {
  const words = derivePathWords(path);

  if (words.length === 0) {
    return method.toLowerCase();
  }

  return words
    .map((word, index) =>
      index === 0
        ? word.charAt(0).toLowerCase() + word.slice(1)
        : word.charAt(0).toUpperCase() + word.slice(1),
    )
    .join('');
};

const deriveToolNameWithMethod = (method: string, path: string): string => {
  const base = deriveToolName(method, path);
  if (derivePathWords(path).length === 0) {
    return base;
  }
  return `${method.toLowerCase()}${base.charAt(0).toUpperCase()}${base.slice(1)}`;
};

const isObjectSchema = (schema: IJsonSchema): boolean =>
  Array.isArray(schema.type) ? schema.type.includes('object') : schema.type === 'object';

const isNullOnlyBranch = (branch: unknown): branch is IJsonSchema =>
  typeof branch === 'object' &&
  branch != null &&
  (branch as IJsonSchema).type === 'null' &&
  Object.keys(branch as Record<string, unknown>).every(
    (key) => key === 'type' || key === 'description' || key === 'title',
  );

const unwrapNullableBranch = (schema: IJsonSchema): IJsonSchema | undefined => {
  let current: IJsonSchema | undefined = schema;
  const seen = new Set<object>();
  while (current && !seen.has(current)) {
    seen.add(current);
    if (!Array.isArray(current.anyOf)) {
      return isUnsatisfiableSchema(current) ? undefined : current;
    }
    const satisfiable: IJsonSchema[] = current.anyOf.filter(
      (branch): branch is IJsonSchema =>
        typeof branch === 'object' && branch != null && !isUnsatisfiableSchema(branch),
    );
    const nullBranches = satisfiable.filter(isNullOnlyBranch);
    const nonNullBranches: IJsonSchema[] = satisfiable.filter(
      (branch) => !isNullOnlyBranch(branch),
    );
    if ((nullBranches.length === 1 || nullBranches.length === 0) && nonNullBranches.length === 1) {
      current = nonNullBranches[0];
      continue;
    }
    return undefined;
  }
  return undefined;
};

const collectObjectBodyFields = (
  schema: IJsonSchema,
  ancestors = new Set<object>(),
): { properties: Record<string, IJsonSchema>; required: string[] } | undefined => {
  if (!schema || typeof schema !== 'object' || ancestors.has(schema)) {
    return undefined;
  }
  const unwrapped = unwrapNullableBranch(schema);
  if (!unwrapped || ancestors.has(unwrapped)) {
    return undefined;
  }

  const nextAncestors = new Set(ancestors);
  nextAncestors.add(schema);
  nextAncestors.add(unwrapped);

  const properties: Record<string, IJsonSchema> = {};
  const required = new Set<string>();
  let foundObject = false;

  if (isObjectSchema(unwrapped)) {
    foundObject = true;
    if (unwrapped.properties) {
      for (const [propName, propSchema] of Object.entries(unwrapped.properties)) {
        properties[propName] = propSchema as IJsonSchema;
      }
    }
    if (Array.isArray(unwrapped.required)) {
      for (const key of unwrapped.required) {
        required.add(key);
      }
    }
  }

  if (Array.isArray(unwrapped.allOf)) {
    for (const member of unwrapped.allOf) {
      if (typeof member !== 'object' || member == null) {
        continue;
      }
      const extracted = collectObjectBodyFields(member as IJsonSchema, nextAncestors);
      if (!extracted) {
        continue;
      }
      foundObject = true;
      Object.assign(properties, extracted.properties);
      for (const key of extracted.required) {
        required.add(key);
      }
    }
  }

  return foundObject ? { properties, required: Array.from(required) } : undefined;
};

export const parseOpenApi = (
  paths: OpenAPIV3_1.PathsObject | OpenAPIV3.PathsObject | OpenAPIV2.PathsObject,
): ParsedTool[] => {
  const tools: ParsedTool[] = [];

  Object.entries(paths).forEach(([path, value]) => {
    if (!value) {
      return;
    }

    const operations = Object.entries(value).filter(
      (entry): entry is [string, OpenAPIV3.OperationObject] => isOperation(entry[0], entry[1]),
    );
    const hasMultipleOperations = operations.length > 1;

    operations.forEach(([method, operation]) => {
      const inputSchema: IJsonSchema = {
        type: 'object',
        properties: {},
        required: [],
      };

      const pathParamsSchema: IJsonSchema = {
        type: 'object',
        properties: {},
        required: [],
      };

      const queryParamsSchema: IJsonSchema = {
        type: 'object',
        properties: {},
        required: [],
      };

      // Handle parameters (path, query, header, cookie)
      const parameters = mergeParameters(value.parameters ?? [], operation.parameters ?? []);
      if (parameters.length > 0) {
        for (const param of parameters) {
          if (isParameterObject(param) && param.schema) {
            let obj: IJsonSchema = inputSchema;

            if (param.in === 'path') {
              obj = pathParamsSchema;
            } else if (param.in === 'query') {
              obj = queryParamsSchema;
            }

            const propertySchema = normalizeAllOf(convertOpenApiSchemaToJsonSchema(param.schema));

            // An OpenAPI Parameter Object keeps its description beside `schema`, not
            // inside it. Copy it into the property schema so that the tool input schema
            // carries it. A description inside the schema stays as it is.
            if (param.description && !propertySchema.description) {
              propertySchema.description = param.description;
            }

            obj.properties![param.name] = propertySchema;

            if (param.required) {
              obj.required!.push(param.name);
            }
          }
        }
      }

      if (operation.requestBody) {
        if (isRequestBodyObject(operation.requestBody)) {
          if (
            operation.requestBody.content &&
            operation.requestBody.content['application/json'] &&
            operation.requestBody.content['application/json'].schema
          ) {
            const bodySchema = normalizeAllOf(
              convertOpenApiSchemaToJsonSchema(
                operation.requestBody.content['application/json'].schema,
              ),
            );

            // A request body marked `nullable: true` is rewritten by
            // convertOpenApiSchemaToJsonSchema to `type: ['object', 'null']` (or
            // `anyOf: [objectSchema, { type: 'null' }]` when combined with `allOf`).
            // Resolve object fields through nullable wrappers and retained `allOf`
            // compositions after discarding unsatisfiable branches, while leaving
            // genuine multi-object `anyOf` unions untouched.
            const resolvedObjectBody = collectObjectBodyFields(bodySchema);

            if (resolvedObjectBody) {
              for (const [name, propSchema] of Object.entries(resolvedObjectBody.properties)) {
                inputSchema.properties![name] = propSchema;
              }

              if (resolvedObjectBody.required.length > 0) {
                const merged = new Set([
                  ...(inputSchema.required ?? []),
                  ...resolvedObjectBody.required,
                ]);
                inputSchema.required = Array.from(merged);
              }
            }
          }
        }
      }

      let responseSchema: IJsonSchema = {
        type: 'object',
        properties: {},
        required: [],
      };

      if (operation.responses) {
        for (const [status, response] of Object.entries(operation.responses)) {
          if (!status.startsWith('2')) {
            continue;
          }

          const responseObject = getResponseObject(response);

          const content = responseObject.content;

          if (content && content['application/json'] && content['application/json'].schema) {
            responseSchema = convertOpenApiSchemaToJsonSchema(content['application/json'].schema);
          }

          break;
        }
      }

      tools.push({
        name:
          operation.operationId ??
          (hasMultipleOperations
            ? deriveToolNameWithMethod(method, path)
            : deriveToolName(method, path)),
        method: method,
        path: path,
        description: operation.description ?? operation.summary ?? '',
        inputSchema,
        queryParamsSchema,
        pathParamsSchema,
        outputSchema: responseSchema,
      });
    });
  });

  return tools;
};

const mergeParameters = (
  pathParameters: Array<OpenAPIV3.ParameterObject | OpenAPIV3.ReferenceObject>,
  operationParameters: Array<OpenAPIV3.ParameterObject | OpenAPIV3.ReferenceObject>,
): OpenAPIV3.ParameterObject[] => {
  const parameters = new Map<string, OpenAPIV3.ParameterObject>();

  for (const parameter of [...pathParameters, ...operationParameters]) {
    if (isParameterObject(parameter)) {
      parameters.set(`${parameter.in}:${parameter.name}`, parameter);
    }
  }

  return Array.from(parameters.values());
};
