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

/**
 * Reads an OpenAPI spec from a file or a URL, dereferences it, and generates the MCP tools.
 * Returns the generated source, and writes it to `outputPath` when one is given.
 */
export const generateMcpTools = async (opts: GenerateMcpToolsOpts): Promise<string> => {
  const isUrl = /^https?:\/\//i.test(opts.specPath);
  // A spec from a URL may only use references inside the same document, so that it cannot
  // pull a local file or another address into the generated code.
  const document = (
    isUrl
      ? await dereference(opts.specPath, { resolve: { file: false, external: false } })
      : await dereference(path.resolve(process.cwd(), opts.specPath))
  ) as OpenApiDocument;

  if (Array.isArray(opts.allowOperations)) {
    const names = new Set(parseOpenApi(document.paths ?? {}).map((tool) => tool.name));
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
