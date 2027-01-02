import { dereference, parse } from '@readme/openapi-parser';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { codegen, IsActionsEnabledOpt, isValidIdentifier } from './codegen.js';
import { parseOpenApi } from './parser.js';

type OpenApiDocument = Parameters<typeof codegen>[0]['document'];

export type AllowOperations = IsActionsEnabledOpt;

export type RedirectPolicy = 'follow' | 'refuse' | 'same-host';

export type GenerateMcpToolsOpts = {
  /** A file path, resolved against the working directory, or an http(s) URL. */
  specPath: string;
  /** Where to write the generated tools. Without it, only the source is returned. */
  outputPath?: string;
  /** The operations to expose: a list of operation names, or a filter function. */
  allowOperations?: AllowOperations;
  /** Name of the generated setup function. Defaults to `registerTools`. */
  exportName?: string;
  /** How a URL load handles HTTP redirects. Defaults to `'follow'`. */
  redirects?: RedirectPolicy;
  /** Maximum size in bytes for a spec loaded from a URL. Defaults to 10 MiB. */
  maxBytes?: number;
  /** Timeout in milliseconds for the whole download of a spec from a URL. Defaults to 5000. */
  timeoutMs?: number;
};

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const PATH_ITEM_METHODS = [
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
  'trace',
] as const;

class UrlPolicyError extends Error {}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value != null && !Array.isArray(value);

// The URL without user name, password, query or fragment, which may hold a token.
const safeUrl = (text: string) => {
  try {
    const url = new URL(text);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return '[unparsable URL]';
  }
};

const SCHEMA_SINGLE_KEYS = [
  'not',
  'additionalProperties',
  'additionalItems',
  'contains',
  'propertyNames',
  'unevaluatedItems',
  'unevaluatedProperties',
  'contentSchema',
  'if',
  'then',
  'else',
] as const;

const SCHEMA_ARRAY_OR_SINGLE_KEYS = ['items', 'allOf', 'anyOf', 'oneOf', 'prefixItems'] as const;

const SCHEMA_MAP_KEYS = [
  'properties',
  'patternProperties',
  'dependentSchemas',
  '$defs',
  'definitions',
] as const;

const SCHEMA_LITERAL_KEYS = new Set(['example', 'default', 'const', 'enum', 'examples']);

const createRefMaskKey = (): string => `__literal_ref_${crypto.randomBytes(16).toString('hex')}__`;

/**
 * Protects literal `$ref` strings inside examples, defaults, const/enum values, and
 * vendor extensions from being resolved or rejected by `$RefParser.dereference`.
 * Returns a copy with literal `$ref` properties renamed to `maskKey`.
 */
const maskLiteralRefs = (document: unknown, maskKey: string): unknown => {
  if (!isRecord(document)) {
    return document;
  }

  const maskedLiterals = new Map<object, unknown>();
  const maskLiteralValue = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      const existing = maskedLiterals.get(value);
      if (existing !== undefined) {
        return existing;
      }
      const copy: unknown[] = [];
      maskedLiterals.set(value, copy);
      for (const item of value) {
        copy.push(maskLiteralValue(item));
      }
      return copy;
    }
    if (!isRecord(value)) {
      return value;
    }
    const existing = maskedLiterals.get(value);
    if (existing !== undefined) {
      return existing;
    }
    const copy: Record<string, unknown> = {};
    maskedLiterals.set(value, copy);
    for (const [key, entry] of Object.entries(value)) {
      if (key === '$ref' && typeof entry === 'string') {
        copy[maskKey] = entry;
      } else {
        copy[key] = maskLiteralValue(entry);
      }
    }
    return copy;
  };

  const mapObject = (
    value: unknown,
    memo: Map<object, Record<string, unknown>>,
    transform: (key: string, entry: unknown) => unknown,
  ): unknown => {
    if (!isRecord(value)) {
      return value;
    }
    const existing = memo.get(value);
    if (existing !== undefined) {
      return existing;
    }
    const copy: Record<string, unknown> = {};
    memo.set(value, copy);
    for (const [key, entry] of Object.entries(value)) {
      copy[key] = transform(key, entry);
    }
    return copy;
  };

  const schemaMemo = new Map<object, Record<string, unknown>>();
  const mapMemos = new Map<string, Map<object, Record<string, unknown>>>();
  const exampleMemo = new Map<object, Record<string, unknown>>();
  const mediaMemo = new Map<object, Record<string, unknown>>();
  const encodingMemo = new Map<object, Record<string, unknown>>();
  const paramMemo = new Map<object, Record<string, unknown>>();
  const bodyMemo = new Map<object, Record<string, unknown>>();
  const responseMemo = new Map<object, Record<string, unknown>>();
  const callbackMemo = new Map<object, Record<string, unknown>>();
  const operationMemo = new Map<object, Record<string, unknown>>();
  const pathItemMemo = new Map<object, Record<string, unknown>>();
  const componentsMemo = new Map<object, Record<string, unknown>>();
  const linkMemo = new Map<object, Record<string, unknown>>();
  const genericExtMemo = new Map<object, Record<string, unknown>>();
  const genericExtArrayMemo = new Map<object, unknown[]>();
  const rootMemo = new Map<object, Record<string, unknown>>();

  const getMapMemo = (role: string): Map<object, Record<string, unknown>> => {
    let memo = mapMemos.get(role);
    if (!memo) {
      memo = new Map();
      mapMemos.set(role, memo);
    }
    return memo;
  };

  const maskExtensionsOnly = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      const existing = genericExtArrayMemo.get(value);
      if (existing !== undefined) {
        return existing;
      }
      const copy: unknown[] = [];
      genericExtArrayMemo.set(value, copy);
      for (const item of value) {
        copy.push(maskExtensionsOnly(item));
      }
      return copy;
    }
    return mapObject(value, genericExtMemo, (key, entry) =>
      key.startsWith('x-') ? maskLiteralValue(entry) : maskExtensionsOnly(entry),
    );
  };

  const maskLinkObject = (value: unknown): unknown => {
    const isRefObject = isRecord(value) && typeof value.$ref === 'string';
    return mapObject(value, linkMemo, (key, entry) => {
      if (key.startsWith('x-')) {
        return maskLiteralValue(entry);
      }
      if (!isRefObject && (key === 'parameters' || key === 'requestBody')) {
        return maskLiteralValue(entry);
      }
      if (!isRefObject && key === 'server') {
        return maskExtensionsOnly(entry);
      }
      return entry;
    });
  };

  const maskRecordValues = (
    value: unknown,
    role: string,
    mapper: (entry: unknown) => unknown,
  ): unknown => mapObject(value, getMapMemo(role), (_key, entry) => mapper(entry));

  const maskNonExtRecordValues = (
    value: unknown,
    role: string,
    mapper: (entry: unknown) => unknown,
  ): unknown =>
    mapObject(value, getMapMemo(role), (key, entry) =>
      key.startsWith('x-') ? maskLiteralValue(entry) : mapper(entry),
    );

  const maskExampleObject = (value: unknown): unknown =>
    mapObject(value, exampleMemo, (key, entry) => {
      if (
        key.startsWith('x-') ||
        (key === 'value' &&
          typeof value === 'object' &&
          value != null &&
          typeof (value as Record<string, unknown>).$ref !== 'string')
      ) {
        return maskLiteralValue(entry);
      }
      return entry;
    });

  const maskSchema = (value: unknown): unknown =>
    mapObject(value, schemaMemo, (key, entry) => {
      if (key.startsWith('x-') || SCHEMA_LITERAL_KEYS.has(key)) {
        return maskLiteralValue(entry);
      }
      if ((SCHEMA_SINGLE_KEYS as readonly string[]).includes(key)) {
        return maskSchema(entry);
      }
      if ((SCHEMA_ARRAY_OR_SINGLE_KEYS as readonly string[]).includes(key)) {
        return Array.isArray(entry) ? entry.map(maskSchema) : maskSchema(entry);
      }
      if ((SCHEMA_MAP_KEYS as readonly string[]).includes(key)) {
        return maskRecordValues(entry, `schema-map:${key}`, maskSchema);
      }
      if (key === 'dependencies' && isRecord(entry)) {
        return maskRecordValues(entry, 'schema-dependencies', (dep) =>
          Array.isArray(dep) ? dep : maskSchema(dep),
        );
      }
      return entry;
    });

  const maskMediaType = (value: unknown): unknown =>
    mapObject(value, mediaMemo, (key, entry) => {
      if (key.startsWith('x-') || key === 'example') {
        return maskLiteralValue(entry);
      }
      if (key === 'schema') {
        return maskSchema(entry);
      }
      if (key === 'examples') {
        return maskRecordValues(entry, 'examples', maskExampleObject);
      }
      if (key === 'encoding') {
        return maskRecordValues(entry, 'encoding', (enc) =>
          mapObject(enc, encodingMemo, (encKey, encVal) => {
            if (encKey.startsWith('x-')) {
              return maskLiteralValue(encVal);
            }
            if (encKey === 'headers') {
              return maskRecordValues(encVal, 'headers', maskParameterOrHeader);
            }
            return encVal;
          }),
        );
      }
      return entry;
    });

  function maskParameterOrHeader(value: unknown): unknown {
    return mapObject(value, paramMemo, (key, entry) => {
      if (key.startsWith('x-') || key === 'example') {
        return maskLiteralValue(entry);
      }
      if (key === 'schema' || key === 'items') {
        return maskSchema(entry);
      }
      if (key === 'examples') {
        return maskRecordValues(entry, 'examples', maskExampleObject);
      }
      if (key === 'content') {
        return maskRecordValues(entry, 'content', maskMediaType);
      }
      return entry;
    });
  }

  const maskRequestBody = (value: unknown): unknown =>
    mapObject(value, bodyMemo, (key, entry) => {
      if (key.startsWith('x-')) {
        return maskLiteralValue(entry);
      }
      if (key === 'content') {
        return maskRecordValues(entry, 'content', maskMediaType);
      }
      return entry;
    });

  const maskResponse = (value: unknown): unknown =>
    mapObject(value, responseMemo, (key, entry) => {
      if (key.startsWith('x-') || key === 'examples') {
        return maskLiteralValue(entry);
      }
      if (key === 'schema') {
        return maskSchema(entry);
      }
      if (key === 'headers') {
        return maskRecordValues(entry, 'headers', maskParameterOrHeader);
      }
      if (key === 'content') {
        return maskRecordValues(entry, 'content', maskMediaType);
      }
      if (key === 'links') {
        return maskRecordValues(entry, 'links', maskLinkObject);
      }
      return entry;
    });

  const maskCallback = (value: unknown): unknown =>
    mapObject(value, callbackMemo, (key, entry) => {
      if (key.startsWith('x-')) {
        return maskLiteralValue(entry);
      }
      return key === '$ref' ? entry : maskPathItem(entry);
    });

  const maskOperation = (value: unknown): unknown =>
    mapObject(value, operationMemo, (key, entry) => {
      if (key.startsWith('x-')) {
        return maskLiteralValue(entry);
      }
      if (key === 'parameters') {
        return Array.isArray(entry) ? entry.map(maskParameterOrHeader) : entry;
      }
      if (key === 'requestBody') {
        return maskRequestBody(entry);
      }
      if (key === 'responses') {
        return maskNonExtRecordValues(entry, 'responses', maskResponse);
      }
      if (key === 'callbacks') {
        return maskRecordValues(entry, 'callbacks', maskCallback);
      }
      if (key === 'servers') {
        return Array.isArray(entry) ? entry.map(maskExtensionsOnly) : entry;
      }
      if (key === 'externalDocs') {
        return maskExtensionsOnly(entry);
      }
      return entry;
    });

  function maskPathItem(value: unknown): unknown {
    return mapObject(value, pathItemMemo, (key, entry) => {
      if (key.startsWith('x-')) {
        return maskLiteralValue(entry);
      }
      if (key === 'parameters') {
        return Array.isArray(entry) ? entry.map(maskParameterOrHeader) : entry;
      }
      if (key === 'servers') {
        return Array.isArray(entry) ? entry.map(maskExtensionsOnly) : entry;
      }
      if ((PATH_ITEM_METHODS as readonly string[]).includes(key)) {
        return maskOperation(entry);
      }
      return entry;
    });
  }

  return mapObject(document, rootMemo, (key, entry) => {
    if (key.startsWith('x-')) {
      return maskLiteralValue(entry);
    }
    if (key === 'paths') {
      return maskNonExtRecordValues(entry, key, maskPathItem);
    }
    if (key === 'webhooks') {
      return maskRecordValues(entry, key, maskPathItem);
    }
    if (key === 'components') {
      return mapObject(entry, componentsMemo, (compKey, compVal) => {
        if (compKey.startsWith('x-')) {
          return maskLiteralValue(compVal);
        }
        switch (compKey) {
          case 'schemas':
            return maskRecordValues(compVal, 'comp-schemas', maskSchema);
          case 'responses':
            return maskRecordValues(compVal, 'comp-responses', maskResponse);
          case 'parameters':
          case 'headers':
            return maskRecordValues(compVal, `comp-${compKey}`, maskParameterOrHeader);
          case 'examples':
            return maskRecordValues(compVal, 'comp-examples', maskExampleObject);
          case 'requestBodies':
            return maskRecordValues(compVal, 'comp-requestBodies', maskRequestBody);
          case 'links':
            return maskRecordValues(compVal, 'comp-links', maskLinkObject);
          case 'securitySchemes':
            return maskRecordValues(compVal, 'comp-securitySchemes', maskExtensionsOnly);
          case 'callbacks':
            return maskRecordValues(compVal, 'comp-callbacks', maskCallback);
          case 'pathItems':
            return maskRecordValues(compVal, 'comp-pathItems', maskPathItem);
          default:
            return compVal;
        }
      });
    }
    if (key === 'definitions') {
      return maskRecordValues(entry, 'definitions', maskSchema);
    }
    if (key === 'parameters') {
      return maskRecordValues(entry, 'root-parameters', maskParameterOrHeader);
    }
    if (key === 'responses') {
      return maskRecordValues(entry, 'root-responses', maskResponse);
    }
    if (key === 'securityDefinitions') {
      return maskRecordValues(entry, 'root-securityDefinitions', maskExtensionsOnly);
    }
    if (key === 'info' || key === 'externalDocs') {
      return maskExtensionsOnly(entry);
    }
    if (key === 'servers' || key === 'tags') {
      return Array.isArray(entry) ? entry.map(maskExtensionsOnly) : entry;
    }
    return entry;
  });
};

const restoreLiteralRefs = (document: unknown, maskKey: string): unknown => {
  const seen = new Map<object, unknown>();
  const restore = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      const existing = seen.get(value);
      if (existing !== undefined) {
        return existing;
      }
      const copy: unknown[] = [];
      seen.set(value, copy);
      for (const item of value) {
        copy.push(restore(item));
      }
      return copy;
    }
    if (!isRecord(value)) {
      return value;
    }
    const existing = seen.get(value);
    if (existing !== undefined) {
      return existing;
    }
    const copy: Record<string, unknown> = {};
    seen.set(value, copy);
    for (const [key, entry] of Object.entries(value)) {
      if (key === maskKey) {
        copy.$ref = entry;
      } else {
        copy[key] = restore(entry);
      }
    }
    return copy;
  };
  return restore(document);
};

/**
 * Checks only the reference-bearing positions of OpenAPI 2.0 / 3.0 / 3.1 so that literal
 * `$ref` keys inside examples, defaults, const/enum values, vendor extensions, or object
 * property maps (`properties: { $ref: { type: 'string' } }`) are not mistaken for `$ref`s.
 */
const hasOpenApiRef = (document: unknown): boolean => {
  if (!isRecord(document)) {
    return false;
  }

  const seen = new Set<object>();
  const hasRefProp = (node: Record<string, unknown>): boolean =>
    typeof node.$ref === 'string' && node.$ref !== '#' && !node.$ref.startsWith('#/');

  const enter = (node: unknown): node is Record<string, unknown> => {
    if (!isRecord(node) || seen.has(node)) {
      return false;
    }
    seen.add(node);
    return true;
  };

  const inSchema = (node: unknown): boolean => {
    if (!enter(node)) {
      return false;
    }
    if (hasRefProp(node)) {
      return true;
    }
    for (const key of SCHEMA_SINGLE_KEYS) {
      if (inSchema(node[key])) {
        return true;
      }
    }
    for (const key of SCHEMA_ARRAY_OR_SINGLE_KEYS) {
      const value = node[key];
      if (Array.isArray(value) ? value.some(inSchema) : inSchema(value)) {
        return true;
      }
    }
    for (const key of SCHEMA_MAP_KEYS) {
      const map = node[key];
      if (isRecord(map) && Object.values(map).some(inSchema)) {
        return true;
      }
    }
    if (
      isRecord(node.dependencies) &&
      Object.values(node.dependencies).some((dep) => !Array.isArray(dep) && inSchema(dep))
    ) {
      return true;
    }
    return false;
  };

  const inRefOnly = (node: unknown): boolean => isRecord(node) && hasRefProp(node);

  const inMediaType = (node: unknown): boolean => {
    if (!enter(node)) {
      return false;
    }
    if (inSchema(node.schema)) {
      return true;
    }
    if (isRecord(node.examples) && Object.values(node.examples).some(inRefOnly)) {
      return true;
    }
    if (
      isRecord(node.encoding) &&
      Object.values(node.encoding).some(
        (enc) =>
          isRecord(enc) &&
          isRecord(enc.headers) &&
          Object.values(enc.headers).some(inParameterOrHeader),
      )
    ) {
      return true;
    }
    return false;
  };

  function inParameterOrHeader(node: unknown): boolean {
    if (!enter(node)) {
      return false;
    }
    if (hasRefProp(node) || inSchema(node.schema) || inSchema(node.items)) {
      return true;
    }
    if (isRecord(node.examples) && Object.values(node.examples).some(inRefOnly)) {
      return true;
    }
    return isRecord(node.content) && Object.values(node.content).some(inMediaType);
  }

  const inRequestBody = (node: unknown): boolean => {
    if (!enter(node)) {
      return false;
    }
    return (
      hasRefProp(node) || (isRecord(node.content) && Object.values(node.content).some(inMediaType))
    );
  };

  const inResponse = (node: unknown): boolean => {
    if (!enter(node)) {
      return false;
    }
    if (hasRefProp(node) || inSchema(node.schema)) {
      return true;
    }
    if (isRecord(node.headers) && Object.values(node.headers).some(inParameterOrHeader)) {
      return true;
    }
    if (isRecord(node.content) && Object.values(node.content).some(inMediaType)) {
      return true;
    }
    return isRecord(node.links) && Object.values(node.links).some(inRefOnly);
  };

  const inCallback = (node: unknown): boolean => {
    if (!enter(node)) {
      return false;
    }
    if (hasRefProp(node)) {
      return true;
    }
    return Object.entries(node).some(([key, item]) => !key.startsWith('x-') && inPathItem(item));
  };

  const inOperation = (node: unknown): boolean => {
    if (!enter(node)) {
      return false;
    }
    if (Array.isArray(node.parameters) && node.parameters.some(inParameterOrHeader)) {
      return true;
    }
    if (inRequestBody(node.requestBody)) {
      return true;
    }
    if (
      isRecord(node.responses) &&
      Object.entries(node.responses).some(([key, res]) => !key.startsWith('x-') && inResponse(res))
    ) {
      return true;
    }
    return isRecord(node.callbacks) && Object.values(node.callbacks).some(inCallback);
  };

  function inPathItem(node: unknown): boolean {
    if (!enter(node)) {
      return false;
    }
    if (hasRefProp(node)) {
      return true;
    }
    if (Array.isArray(node.parameters) && node.parameters.some(inParameterOrHeader)) {
      return true;
    }
    return PATH_ITEM_METHODS.some((method) => inOperation(node[method]));
  }

  const checkMap = (map: unknown, predicate: (entry: unknown) => boolean) =>
    isRecord(map) &&
    Object.entries(map).some(([key, entry]) => !key.startsWith('x-') && predicate(entry));

  if (
    checkMap(document.paths, inPathItem) ||
    (isRecord(document.webhooks) && Object.values(document.webhooks).some(inPathItem))
  ) {
    return true;
  }

  if (isRecord(document.components)) {
    const { components } = document;
    if (
      (isRecord(components.schemas) && Object.values(components.schemas).some(inSchema)) ||
      (isRecord(components.responses) && Object.values(components.responses).some(inResponse)) ||
      (isRecord(components.parameters) &&
        Object.values(components.parameters).some(inParameterOrHeader)) ||
      (isRecord(components.headers) &&
        Object.values(components.headers).some(inParameterOrHeader)) ||
      (isRecord(components.examples) && Object.values(components.examples).some(inRefOnly)) ||
      (isRecord(components.requestBodies) &&
        Object.values(components.requestBodies).some(inRequestBody)) ||
      (isRecord(components.links) && Object.values(components.links).some(inRefOnly)) ||
      (isRecord(components.securitySchemes) &&
        Object.values(components.securitySchemes).some(inRefOnly)) ||
      (isRecord(components.callbacks) && Object.values(components.callbacks).some(inCallback)) ||
      (isRecord(components.pathItems) && Object.values(components.pathItems).some(inPathItem))
    ) {
      return true;
    }
  }

  return (
    (isRecord(document.definitions) && Object.values(document.definitions).some(inSchema)) ||
    (isRecord(document.parameters) &&
      Object.values(document.parameters).some(inParameterOrHeader)) ||
    (isRecord(document.responses) && Object.values(document.responses).some(inResponse)) ||
    (isRecord(document.securityDefinitions) &&
      Object.values(document.securityDefinitions).some(inRefOnly))
  );
};

type UrlDownloadOpts = {
  redirects: RedirectPolicy;
  maxBytes: number;
  timeoutMs: number;
};

const buildBasicAuthHeader = (url: URL): string | undefined => {
  if (url.username === '' && url.password === '') {
    return undefined;
  }
  const username = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);
  const token = Buffer.from(`${username}:${password}`, 'utf8').toString('base64');
  return `Basic ${token}`;
};

const stripUrlUserinfo = (url: URL): URL => {
  if (url.username === '' && url.password === '') {
    return url;
  }
  const sanitized = new URL(url.href);
  sanitized.username = '';
  sanitized.password = '';
  return sanitized;
};

const downloadSpecText = async (specPath: string, opts: UrlDownloadOpts): Promise<string> => {
  const shown = safeUrl(specPath);
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, opts.timeoutMs);

  try {
    const initialUrl = new URL(specPath);
    const initialAuth = buildBasicAuthHeader(initialUrl);
    let sendInitialAuth = initialAuth !== undefined;
    let currentUrl = stripUrlUserinfo(initialUrl);

    for (let hop = 0; ; hop += 1) {
      const headers =
        sendInitialAuth && initialAuth !== undefined && currentUrl.origin === initialUrl.origin
          ? { authorization: initialAuth }
          : undefined;
      const response = await fetch(currentUrl.href, {
        method: 'GET',
        redirect: 'manual',
        ...(headers ? { headers } : {}),
        signal: controller.signal,
      });

      if (REDIRECT_STATUSES.has(response.status)) {
        await response.body?.cancel().catch(() => {});
        const location = response.headers.get('location');
        if (!location) {
          throw new Error('Redirect without Location header');
        }
        if (opts.redirects === 'refuse') {
          throw new UrlPolicyError(
            `generateMcpTools: refused a redirect from ${shown} (redirects is "refuse").`,
          );
        }
        if (hop >= MAX_REDIRECTS) {
          throw new UrlPolicyError(
            `generateMcpTools: too many redirects while loading the OpenAPI spec from ${shown}.`,
          );
        }
        const nextUrl = new URL(location, currentUrl);
        if (nextUrl.protocol !== 'http:' && nextUrl.protocol !== 'https:') {
          throw new UrlPolicyError(
            `generateMcpTools: refused a redirect from ${shown} to a non-http(s) URL.`,
          );
        }
        if (opts.redirects === 'same-host' && nextUrl.host !== initialUrl.host) {
          throw new UrlPolicyError(
            `generateMcpTools: refused a redirect from ${shown} to another host (redirects is "same-host").`,
          );
        }
        if (nextUrl.origin !== initialUrl.origin) {
          sendInitialAuth = false;
        }
        currentUrl = stripUrlUserinfo(nextUrl);
        continue;
      }

      if (response.status < 200 || response.status >= 300) {
        await response.body?.cancel().catch(() => {});
        throw new Error(`HTTP ${response.status}`);
      }

      const contentLengthHeader = response.headers.get('content-length');
      if (contentLengthHeader != null && contentLengthHeader.trim() !== '') {
        const contentLength = Number(contentLengthHeader);
        if (Number.isFinite(contentLength) && contentLength > opts.maxBytes) {
          await response.body?.cancel().catch(() => {});
          throw new UrlPolicyError(
            `generateMcpTools: the OpenAPI spec at ${shown} exceeds the ${opts.maxBytes}-byte limit.`,
          );
        }
      }

      if (!response.body) {
        return '';
      }

      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;

      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        totalBytes += value.byteLength;
        if (totalBytes > opts.maxBytes) {
          await reader.cancel().catch(() => {});
          throw new UrlPolicyError(
            `generateMcpTools: the OpenAPI spec at ${shown} exceeds the ${opts.maxBytes}-byte limit.`,
          );
        }
        chunks.push(value);
      }

      return Buffer.concat(chunks, totalBytes).toString('utf8');
    }
  } catch (error) {
    if (timedOut) {
      throw new UrlPolicyError(
        `generateMcpTools: timed out after ${opts.timeoutMs} ms while loading the OpenAPI spec from ${shown}.`,
      );
    }
    if (error instanceof UrlPolicyError) {
      throw error;
    }
    throw new Error('Could not download OpenAPI spec');
  } finally {
    clearTimeout(timer);
  }
};

const parseSpecText = async (text: string): Promise<OpenApiDocument> => {
  if (text.trim() === '') {
    throw new Error('OpenAPI document is empty');
  }

  let parsedJson: unknown;
  let isJson = false;
  try {
    parsedJson = JSON.parse(text);
    isJson = true;
  } catch {
    // Not JSON; fall through to YAML parsing.
  }

  if (isJson) {
    if (!isRecord(parsedJson)) {
      throw new Error('OpenAPI document root must be an object');
    }
    return parsedJson as OpenApiDocument;
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskade-openapi-spec-'));
  const tempFile = path.join(tempDir, 'spec.yaml');
  try {
    fs.writeFileSync(tempFile, text, 'utf8');
    const parsedYaml = await parse(tempFile);
    if (!isRecord(parsedYaml)) {
      throw new Error('OpenAPI document root must be an object');
    }
    return parsedYaml as OpenApiDocument;
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
};

const loadSpec = async (
  specPath: string,
  isUrl: boolean,
  urlOpts: UrlDownloadOpts,
): Promise<OpenApiDocument> => {
  if (isUrl) {
    // A spec from a URL may only use references inside the same document, so that it cannot
    // pull a local file or another address into the generated code. Errors show the safe URL
    // and carry no cause, so credentials or query tokens never leak.
    try {
      const text = await downloadSpecText(specPath, urlOpts);
      const rawDocument = await parseSpecText(text);
      const maskKey = createRefMaskKey();
      const maskedDocument = maskLiteralRefs(rawDocument, maskKey) as OpenApiDocument;
      const dereferenced = await dereference(maskedDocument, {
        resolve: { file: false, external: false },
      });
      return restoreLiteralRefs(dereferenced, maskKey) as OpenApiDocument;
    } catch (error) {
      if (error instanceof UrlPolicyError) {
        throw new Error(error.message);
      }
      throw new Error(
        `generateMcpTools: could not load the OpenAPI spec from ${safeUrl(specPath)}. ` +
          'Check that the URL answers with an OpenAPI document in JSON or YAML.',
      );
    }
  }
  const file = path.resolve(process.cwd(), specPath);
  try {
    return (await dereference(file)) as OpenApiDocument;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`generateMcpTools: could not load the OpenAPI spec from ${file}: ${reason}`, {
      cause: error,
    });
  }
};

/**
 * Reads an OpenAPI spec from a file or a URL, dereferences it, and generates the MCP tools.
 * Returns the generated source, and writes it to `outputPath` when one is given.
 */
export const generateMcpTools = async (opts: GenerateMcpToolsOpts): Promise<string> => {
  const exportName = opts.exportName ?? 'registerTools';
  if (!isValidIdentifier(exportName)) {
    throw new Error(
      `generateMcpTools: exportName must be a valid JavaScript identifier; got ${JSON.stringify(exportName)}.`,
    );
  }

  const redirects = opts.redirects ?? 'follow';
  if (redirects !== 'follow' && redirects !== 'refuse' && redirects !== 'same-host') {
    throw new Error(
      `generateMcpTools: redirects must be "follow", "refuse", or "same-host"; got ${JSON.stringify(redirects)}.`,
    );
  }

  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) {
    throw new Error(
      `generateMcpTools: maxBytes must be a positive integer; got ${String(opts.maxBytes)}.`,
    );
  }

  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(
      `generateMcpTools: timeoutMs must be a positive finite number; got ${String(opts.timeoutMs)}.`,
    );
  }

  const isUrl = /^https?:\/\//i.test(opts.specPath);
  const otherScheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(opts.specPath);
  if (!isUrl && otherScheme) {
    throw new Error(
      'generateMcpTools: specPath must be a file path or an http(s) URL; ' +
        `got a "${otherScheme[1].toLowerCase()}:" URL.`,
    );
  }

  const document = await loadSpec(opts.specPath, isUrl, { redirects, maxBytes, timeoutMs });

  if (isUrl && hasOpenApiRef(document)) {
    throw new Error(
      `generateMcpTools: the spec at ${safeUrl(opts.specPath)} has a $ref to another document. ` +
        'A spec loaded from a URL may only use $refs inside the same document. ' +
        'Ask the API provider for a single-file spec. ' +
        'A local specPath resolves $refs from disk and the network, so use one only for a spec ' +
        'and references you trust.',
    );
  }

  const { paths } = document;
  if (typeof paths !== 'object' || paths == null || Array.isArray(paths)) {
    const shown = isUrl ? safeUrl(opts.specPath) : path.resolve(process.cwd(), opts.specPath);
    throw new Error(`generateMcpTools: the spec at ${shown} has no paths object.`);
  }

  if (Array.isArray(opts.allowOperations)) {
    const names = new Set(parseOpenApi(paths).map((tool) => tool.name));
    const unknown = opts.allowOperations.filter((name) => !names.has(name));
    if (unknown.length > 0) {
      throw new Error(
        `generateMcpTools: allowOperations names operations that are not in the spec: ${unknown.join(', ')}.`,
      );
    }
  }

  return codegen({
    document,
    path: opts.outputPath,
    isActionsEnabled: opts.allowOperations,
    exportName,
  });
};
