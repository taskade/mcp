import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  BASE_SPEC,
  closedPort,
  createWorkspace,
  loadFailure,
  rejection,
  specWithFilterRef,
  toolNames,
} from './_generate.fixtures';
import { generateMcpTools } from './index';

const { specFile, writeSpec, outputFile, serve } = createWorkspace();

describe('generateMcpTools from a URL', () => {
  it('loads a spec over http and resolves its internal $ref', async () => {
    const { origin } = await serve(BASE_SPEC);

    const output = await generateMcpTools({ specPath: `${origin}/openapi.json` });

    expect(output).toContain('FROM-COMPONENT');
    expect(toolNames(output)).toEqual(['listThings', 'createThing', 'deleteThing', 'adminStats']);
  });

  it('refuses a $ref to a local file and writes nothing', async () => {
    const secret = writeSpec('secret.yaml', 'type: string\ndescription: LOCAL-SECRET\n');
    const { origin } = await serve(specWithFilterRef(pathToFileURL(secret).href));
    const file = outputFile('file-ref.ts');

    const error = await generateMcpTools({
      specPath: `${origin}/openapi.json`,
      outputPath: file,
    }).catch((e: unknown) => e as Error);

    expect(error.message).toBe(
      `generateMcpTools: the spec at ${origin}/openapi.json has a $ref to another document. ` +
        'A spec loaded from a URL may only use $refs inside the same document. ' +
        'Ask the API provider for a single-file spec. ' +
        'A local specPath resolves $refs from disk and the network, so use one only for a spec ' +
        'and references you trust.',
    );
    expect(error.message).not.toContain('LOCAL-SECRET');
    expect(fs.existsSync(file)).toBe(false);
  });

  it('refuses a $ref to another address without requesting it, and writes nothing', async () => {
    const other = await serve({ type: 'string', description: 'OTHER-ADDRESS' });
    const { origin } = await serve(specWithFilterRef(`${other.origin}/meta.json`));
    const file = outputFile('http-ref.ts');

    const error = await generateMcpTools({
      specPath: `${origin}/openapi.json`,
      outputPath: file,
    }).catch((e: unknown) => e as Error);

    expect(error.message).toMatch(
      `generateMcpTools: the spec at ${origin}/openapi.json has a $ref to another document.`,
    );
    expect(other.requests).toEqual([]);
    expect(fs.existsSync(file)).toBe(false);
  });
});

describe('generateMcpTools errors', () => {
  it('names the missing file and keeps the cause', async () => {
    const missing = specFile('missing.yaml');

    const error = await rejection(missing);

    expect(error.message).toMatch(
      `generateMcpTools: could not load the OpenAPI spec from ${missing}: `,
    );
    expect(error.cause).toBeDefined();
  });

  it('gives a fixed message for a URL that answers 404, without the query', async () => {
    const { origin } = await serve('Not found', 404);

    const error = await rejection(`${origin}/spec.json?token=abc`);

    expect(error.message).toBe(loadFailure(`${origin}/spec.json`));
    expect(error.cause).toBeUndefined();
  });

  it('never shows the user name, password or query of a URL', async () => {
    const { origin } = await serve('Not found', 404);
    const withCredentials = origin.replace('http://', 'http://user:secret@');

    const error = await rejection(`${withCredentials}/spec.json?token=abc`);

    expect(error.message).toBe(loadFailure(`${origin}/spec.json`));
    expect(error.cause).toBeUndefined();
  });

  it('gives the same fixed message when the connection fails before any response', async () => {
    const port = await closedPort();

    const error = await rejection(`http://127.0.0.1:${port}/spec.json?token=abc`);

    expect(error.message).toBe(loadFailure(`http://127.0.0.1:${port}/spec.json`));
    expect(error.cause).toBeUndefined();
  });

  it('refuses a URL scheme other than http(s) and shows only the scheme', async () => {
    const error = await rejection('ftp://user:pw@example.com/spec.yaml');

    expect(error.message).toBe(
      'generateMcpTools: specPath must be a file path or an http(s) URL; got a "ftp:" URL.',
    );
  });

  it.each([
    ['an absolute $ref', (origin: string) => `${origin}/meta.json?key=zzz`],
    ['a relative $ref', () => './other.json?key=zzz'],
  ])('does not repeat %s with a query in its message', async (_label, ref) => {
    const { origin } = await serve('{}');
    const spec = await serve(specWithFilterRef(ref(origin)));

    const error = await rejection(`${spec.origin}/openapi.json`);

    expect(error.message).toContain('Ask the API provider for a single-file spec.');
    expect(error.message).not.toContain('zzz');
    expect(error.message).not.toContain('meta.json');
    expect(error.message).not.toContain('other.json');
    expect(error.cause).toBeUndefined();
  });
});
