import { dereference } from '@readme/openapi-parser';
import path from 'path';

import { codegen, IsActionsEnabledOpt } from './codegen.js';
import { parseOpenApi } from './parser.js';

type OpenApiDocument = Parameters<typeof codegen>[0]['document'];

export type AllowOperations = IsActionsEnabledOpt;

export type GenerateMcpToolsOpts = {
  /** A file path, resolved against the working directory, or an http(s) URL. */
  specPath: string;
  /** Where to write the generated tools. Without it, only the source is returned. */
  outputPath?: string;
  /** The operations to expose: a list of operation names, or a filter function. */
  allowOperations?: AllowOperations;
  /** Name of the generated setup function. Defaults to `registerTools`. */
  exportName?: string;
};

// The URL without user name, password, query or fragment, which may hold a token.
const safeUrl = (text: string) => {
  try {
    const url = new URL(text);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return '[unparsable URL]';
  }
};

const hasRef = (value: unknown, seen = new Set<object>()): boolean => {
  if (typeof value !== 'object' || value == null || seen.has(value)) {
    return false;
  }
  seen.add(value);
  if (typeof (value as { $ref?: unknown }).$ref === 'string') {
    return true;
  }
  return Object.values(value).some((child) => hasRef(child, seen));
};

const loadSpec = async (specPath: string, isUrl: boolean): Promise<OpenApiDocument> => {
  if (isUrl) {
    // A spec from a URL may only use references inside the same document, so that it cannot
    // pull a local file or another address into the generated code. The parser's message
    // holds the full URL, so the error has a fixed text and no cause.
    try {
      return (await dereference(specPath, {
        resolve: { file: false, external: false },
      })) as OpenApiDocument;
    } catch {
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
  const isUrl = /^https?:\/\//i.test(opts.specPath);
  const otherScheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(opts.specPath);
  if (!isUrl && otherScheme) {
    throw new Error(
      'generateMcpTools: specPath must be a file path or an http(s) URL; ' +
        `got a "${otherScheme[1].toLowerCase()}:" URL.`,
    );
  }

  const document = await loadSpec(opts.specPath, isUrl);

  if (isUrl && hasRef(document)) {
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
    exportName: opts.exportName ?? 'registerTools',
  });
};
