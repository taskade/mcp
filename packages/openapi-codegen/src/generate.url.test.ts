import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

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

const extraServers: http.Server[] = [];
afterEach(async () => {
  await Promise.all(
    extraServers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

const startCustomServer = async (
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
) => {
  const requests: string[] = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url ?? '');
    handler(req, res);
  });
  extraServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, requests };
};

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

    const error = await rejection(`${origin}/openapi.json`, file);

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

    const error = await rejection(`${origin}/openapi.json`, file);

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

describe('generateMcpTools URL redirects, size limits, timeout and OpenAPI $ref positions (#186)', () => {
  it('follows redirects across hosts by default and loads YAML as well as JSON', async () => {
    const target = await startCustomServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/yaml' });
      res.end(
        [
          'openapi: 3.0.0',
          'info: { title: Redirected YAML, version: 1.0.0 }',
          'paths:',
          '  /ping:',
          '    get:',
          '      operationId: pingGet',
          '      responses: { "200": { description: ok } }',
          '',
        ].join('\n'),
      );
    });
    const redirector = await startCustomServer((_req, res) => {
      res.writeHead(302, { location: `${target.origin}/spec.yaml?token=secret` });
      res.end();
    });

    const output = await generateMcpTools({ specPath: `${redirector.origin}/start` });

    expect(toolNames(output)).toEqual(['pingGet']);
    expect(target.requests).toEqual(['/spec.yaml?token=secret']);
  });

  it('refuses any redirect when redirects is "refuse" without requesting the target or writing output', async () => {
    const target = await serve(BASE_SPEC);
    const redirector = await startCustomServer((_req, res) => {
      res.writeHead(301, { location: `${target.origin}/openapi.json?sig=secret` });
      res.end();
    });
    const file = outputFile('refused-redirect.ts');

    const error = await rejection(`${redirector.origin}/start?key=topsecret`, file, {
      redirects: 'refuse',
    });

    expect(error.message).toBe(
      `generateMcpTools: refused a redirect from ${redirector.origin}/start (redirects is "refuse").`,
    );
    expect(error.message).not.toContain('secret');
    expect(error.cause).toBeUndefined();
    expect(target.requests).toEqual([]);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('allows same-host redirects and refuses cross-host redirects when redirects is "same-host"', async () => {
    const sameHost = await startCustomServer((req, res) => {
      if (req.url?.startsWith('/old')) {
        res.writeHead(307, { location: '/openapi.json' });
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(BASE_SPEC));
    });

    const allowed = await generateMcpTools({
      specPath: `${sameHost.origin}/old`,
      redirects: 'same-host',
    });
    expect(toolNames(allowed)).toContain('listThings');

    const otherHost = await serve(BASE_SPEC);
    const crossHost = await startCustomServer((_req, res) => {
      res.writeHead(302, { location: `${otherHost.origin}/openapi.json?sig=secret` });
      res.end();
    });
    const file = outputFile('cross-host.ts');

    const error = await rejection(`${crossHost.origin}/start?token=abc`, file, {
      redirects: 'same-host',
    });

    expect(error.message).toBe(
      `generateMcpTools: refused a redirect from ${crossHost.origin}/start to another host (redirects is "same-host").`,
    );
    expect(error.message).not.toContain('secret');
    expect(error.message).not.toContain('abc');
    expect(error.cause).toBeUndefined();
    expect(otherHost.requests).toEqual([]);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('refuses a redirect to a non-http(s) scheme even when redirects is "follow"', async () => {
    const redirector = await startCustomServer((_req, res) => {
      res.writeHead(302, { location: 'file:///etc/hosts' });
      res.end();
    });

    const error = await rejection(`${redirector.origin}/start`, undefined, {
      redirects: 'follow',
    });

    expect(error.message).toBe(
      `generateMcpTools: refused a redirect from ${redirector.origin}/start to a non-http(s) URL.`,
    );
    expect(error.cause).toBeUndefined();
  });

  it('enforces maxBytes on both Content-Length and chunked responses and writes nothing', async () => {
    const payload = JSON.stringify(BASE_SPEC);
    const limit = 64;
    const declared = await startCustomServer((_req, res) => {
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(payload)),
      });
      res.end(payload);
    });
    const fileA = outputFile('too-large-declared.ts');

    const errDeclared = await rejection(`${declared.origin}/openapi.json?token=abc`, fileA, {
      maxBytes: limit,
    });
    expect(errDeclared.message).toBe(
      `generateMcpTools: the OpenAPI spec at ${declared.origin}/openapi.json exceeds the ${limit}-byte limit.`,
    );
    expect(errDeclared.cause).toBeUndefined();
    expect(fs.existsSync(fileA)).toBe(false);

    const chunked = await startCustomServer((_req, res) => {
      res.writeHead(200, {
        'content-type': 'application/json',
        'transfer-encoding': 'chunked',
      });
      res.write(payload.slice(0, 40));
      res.end(payload.slice(40));
    });
    const fileB = outputFile('too-large-chunked.ts');

    const errChunked = await rejection(`${chunked.origin}/openapi.json`, fileB, {
      maxBytes: limit,
    });
    expect(errChunked.message).toBe(
      `generateMcpTools: the OpenAPI spec at ${chunked.origin}/openapi.json exceeds the ${limit}-byte limit.`,
    );
    expect(errChunked.cause).toBeUndefined();
    expect(fs.existsSync(fileB)).toBe(false);
  });

  it('keeps timeoutMs active across the whole body download, not only until headers arrive', async () => {
    const slowBody = await startCustomServer((_req, res) => {
      res.writeHead(200, {
        'content-type': 'application/json',
        'transfer-encoding': 'chunked',
      });
      res.write('{"openapi":"3.0.0",');
      // Stall without ending the response stream so headers succeed immediately while body hangs.
    });
    const file = outputFile('timed-out-body.ts');

    const error = await rejection(`${slowBody.origin}/openapi.json?token=secret`, file, {
      timeoutMs: 60,
    });

    expect(error.message).toBe(
      `generateMcpTools: timed out after 60 ms while loading the OpenAPI spec from ${slowBody.origin}/openapi.json.`,
    );
    expect(error.message).not.toContain('secret');
    expect(error.cause).toBeUndefined();
    expect(fs.existsSync(file)).toBe(false);
  });

  it('allows literal $ref keys inside examples, defaults, extensions and property names while refusing external $refs at OpenAPI reference positions', async () => {
    const specWithLiteralRefs = {
      openapi: '3.0.0',
      info: { title: 'Literal Ref Example API', version: '1.0.0' },
      'x-vendor': { $ref: 'https://other.example/vendor.json' },
      paths: {
        '/pointers': {
          post: {
            operationId: 'resolvePointer',
            parameters: [
              {
                name: 'hint',
                in: 'query',
                schema: { type: 'string', default: { $ref: 'literal-default' } },
                example: { $ref: 'https://other.example/param-example.json' },
                examples: {
                  sample: {
                    summary: 'Literal $ref in example value',
                    value: { $ref: 'file:///etc/hosts' },
                  },
                },
              },
            ],
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  example: { $ref: './relative-example.json' },
                  schema: {
                    type: 'object',
                    properties: {
                      $ref: { type: 'string', description: 'Literal $ref payload field' },
                    },
                    required: ['$ref'],
                    example: { $ref: 'https://example.com/items/1' },
                  },
                },
              },
            },
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: { type: 'object' },
                    example: { $ref: 'some-value' },
                  },
                },
              },
            },
          },
        },
      },
    };

    const { origin } = await serve(specWithLiteralRefs);
    const output = await generateMcpTools({ specPath: `${origin}/openapi.json` });
    expect(toolNames(output)).toEqual(['resolvePointer']);
    expect(output).toContain('$ref: z.string().describe("Literal $ref payload field")');

    // A real ExampleObject ReferenceObject (`examples.sample = { $ref: ... }`) is still refused.
    const specWithExternalExampleRef = structuredClone(BASE_SPEC) as any;
    specWithExternalExampleRef.paths['/things'].get.parameters[0].examples = {
      externalSample: { $ref: './external-example.json' },
    };
    const badExampleRefServer = await serve(specWithExternalExampleRef);
    const err = await rejection(`${badExampleRefServer.origin}/openapi.json`);
    expect(err.message).toContain('has a $ref to another document.');
  });

  it('does not dereference literal internal $ref strings in examples, defaults, enums or extensions', async () => {
    const specWithInternalLiteralRefs = {
      openapi: '3.0.0',
      info: { title: 'Internal Literal Ref API', version: '1.0.0' },
      'x-vendor': { $ref: '#/not-a-real-pointer' },
      components: {
        schemas: {
          RealComponent: { type: 'string', description: 'REAL_COMPONENT_DESC' },
        },
        examples: {
          LiteralExample: {
            summary: 'Example holding a literal pointer',
            value: { $ref: '#/components/schemas/RealComponent' },
          },
        },
      },
      paths: {
        '/pointers': {
          post: {
            operationId: 'inspectPointer',
            parameters: [
              {
                name: 'hint',
                in: 'query',
                schema: {
                  type: 'object',
                  default: { $ref: '#/components/schemas/RealComponent' },
                  enum: [{ $ref: '#/not-a-real-pointer' }],
                },
                example: { $ref: '#/not-a-real-pointer' },
                examples: {
                  viaRef: { $ref: '#/components/examples/LiteralExample' },
                },
              },
              {
                name: 'fallbackPointer',
                in: 'query',
                schema: {
                  type: 'object',
                  default: { $ref: '#/not-a-real-pointer' },
                },
              },
            ],
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  example: { $ref: '#/components/schemas/RealComponent' },
                  schema: {
                    type: 'object',
                    properties: {
                      example: { $ref: '#/components/schemas/RealComponent' },
                    },
                    required: ['example'],
                  },
                },
              },
            },
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: { type: 'object' },
                    example: { $ref: '#/not-a-real-pointer' },
                  },
                },
              },
            },
          },
        },
      },
    };

    const { origin } = await serve(specWithInternalLiteralRefs);
    const output = await generateMcpTools({ specPath: `${origin}/openapi.json` });
    expect(toolNames(output)).toEqual(['inspectPointer']);
    // Real schema ref under properties.example still dereferences.
    expect(output).toContain('REAL_COMPONENT_DESC');
    // Literal default/enum $ref strings survive verbatim without failing or resolving.
    expect(output).toContain('{ $ref: "#/components/schemas/RealComponent" }');
    expect(output).toContain('{ $ref: "#/not-a-real-pointer" }');
  });

  it('masks nested vendor extensions in info, servers, tags and securitySchemes', async () => {
    const specWithNestedExtensions = {
      openapi: '3.0.0',
      info: {
        title: 'Nested Extensions API',
        version: '1.0.0',
        contact: {
          name: 'Support',
          'x-meta': { $ref: '#/missing-contact-ref' },
        },
        license: {
          name: 'MIT',
          'x-license-meta': { $ref: '#/missing-license-ref' },
        },
      },
      servers: [
        {
          url: 'https://api.example.com/{env}',
          variables: {
            env: {
              default: 'v1',
              'x-var-meta': { $ref: '#/missing-server-var-ref' },
            },
          },
        },
      ],
      tags: [
        {
          name: 'items',
          externalDocs: {
            url: 'https://docs.example.com',
            'x-tag-docs': { $ref: '#/missing-tag-docs-ref' },
          },
        },
      ],
      components: {
        securitySchemes: {
          oauth: {
            type: 'oauth2',
            flows: {
              authorizationCode: {
                authorizationUrl: 'https://auth.example.com/authorize',
                tokenUrl: 'https://auth.example.com/token',
                scopes: { read: 'read access' },
                'x-flow-meta': { $ref: '#/missing-flow-ref' },
              },
            },
          },
        },
      },
      paths: {
        '/items': {
          get: {
            operationId: 'listItems',
            responses: { '200': { description: 'ok' } },
          },
        },
      },
    };

    const { origin } = await serve(specWithNestedExtensions);
    const output = await generateMcpTools({ specPath: `${origin}/openapi.json` });
    expect(toolNames(output)).toEqual(['listItems']);
  });

  it('masks literal $ref values in response and component Link objects while preserving Link ReferenceObject $refs', async () => {
    const specWithLinks = {
      openapi: '3.0.0',
      info: { title: 'Links API', version: '1.0.0' },
      components: {
        links: {
          ComponentLink: {
            operationId: 'getItem',
            parameters: { filter: { $ref: '#/missing-component-link-param' } },
            requestBody: { $ref: '#/missing-component-link-body' },
            server: {
              url: 'https://api.example.com/{stage}',
              variables: {
                stage: {
                  default: 'prod',
                  'x-stage-meta': { $ref: '#/missing-link-server-ext' },
                },
              },
            },
            'x-link-ext': { $ref: '#/missing-component-link-ext' },
          },
        },
      },
      paths: {
        '/items': {
          get: {
            operationId: 'getItem',
            responses: {
              '200': {
                description: 'ok',
                links: {
                  inlineLink: {
                    operationId: 'getItem',
                    parameters: { payload: { $ref: '#/missing-inline-link-param' } },
                    requestBody: { $ref: '#/missing-inline-link-body' },
                  },
                  refLink: { $ref: '#/components/links/ComponentLink' },
                },
              },
            },
          },
        },
      },
    };

    const { origin } = await serve(specWithLinks);
    const output = await generateMcpTools({ specPath: `${origin}/openapi.json` });
    expect(toolNames(output)).toEqual(['getItem']);

    // A Link Reference Object pointing to an external document is still refused.
    const specWithExternalLinkRef = structuredClone(specWithLinks) as any;
    specWithExternalLinkRef.paths['/items'].get.responses['200'].links.refLink = {
      $ref: './external-link.json',
    };
    const badLinkServer = await serve(specWithExternalLinkRef);
    const err = await rejection(`${badLinkServer.origin}/openapi.json`);
    expect(err.message).toContain('has a $ref to another document.');
  });

  it('sends Basic auth for userinfo URLs, forwards it on same-origin redirects, and drops it on cross-origin redirects', async () => {
    const authHeaders: Record<string, string | undefined> = {};
    const expectedAuth = `Basic ${Buffer.from('user@example:p:ss word', 'utf8').toString('base64')}`;

    const sameOriginServer = await startCustomServer((req, res) => {
      authHeaders[req.url ?? ''] = req.headers.authorization;
      if (req.url === '/start') {
        res.writeHead(302, { location: '/spec.json' });
        res.end();
        return;
      }
      if (req.headers.authorization !== expectedAuth) {
        res.writeHead(401);
        res.end('Unauthorized');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(BASE_SPEC));
    });

    const authedUrl = sameOriginServer.origin.replace(
      'http://',
      'http://user%40example:p%3Ass%20word@',
    );
    const output = await generateMcpTools({ specPath: `${authedUrl}/start` });
    expect(toolNames(output)).toContain('listThings');
    expect(authHeaders['/start']).toBe(expectedAuth);
    expect(authHeaders['/spec.json']).toBe(expectedAuth);

    let bouncedAuth: string | undefined;
    let crossOriginAuth: string | undefined;
    let initialBounceTarget = '';
    const originA = await startCustomServer((req, res) => {
      if (req.url === '/bounce-start') {
        res.writeHead(302, { location: `${initialBounceTarget}/hop` });
        res.end();
        return;
      }
      bouncedAuth = req.headers.authorization;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(BASE_SPEC));
    });
    const originB = await startCustomServer((req, res) => {
      crossOriginAuth = req.headers.authorization;
      res.writeHead(302, { location: `${originA.origin}/final` });
      res.end();
    });
    initialBounceTarget = originB.origin;

    const bounceUrl = originA.origin.replace('http://', 'http://user:secret@');
    const bouncedOutput = await generateMcpTools({ specPath: `${bounceUrl}/bounce-start` });
    expect(toolNames(bouncedOutput)).toContain('listThings');
    expect(crossOriginAuth).toBeUndefined();
    expect(bouncedAuth).toBeUndefined();
  });

  it('strips userinfo from redirect Location headers before fetching', async () => {
    let targetAuth: string | undefined;
    const target = await startCustomServer((req, res) => {
      targetAuth = req.headers.authorization;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(BASE_SPEC));
    });
    const redirector = await startCustomServer((_req, res) => {
      const targetWithUserinfo = target.origin.replace('http://', 'http://other:pw@');
      res.writeHead(302, { location: `${targetWithUserinfo}/openapi.json` });
      res.end();
    });

    const startUrl = redirector.origin.replace('http://', 'http://user:secret@');
    const output = await generateMcpTools({ specPath: `${startUrl}/start` });
    expect(toolNames(output)).toContain('listThings');
    expect(targetAuth).toBeUndefined();
  });

  it('checks x-prefixed callback and webhook names for external $refs while keeping real extensions masked', async () => {
    const specWithXCallbacks = {
      openapi: '3.1.0',
      info: { title: 'Callbacks and Webhooks API', version: '1.0.0' },
      paths: {
        'x-vendor-ext': { $ref: 'https://other.example/path-ext.json' },
        '/items': {
          post: {
            operationId: 'createItem',
            callbacks: {
              'x-onUpdate': { $ref: './callbacks.yaml' },
            },
            responses: { '200': { description: 'ok' } },
          },
        },
      },
    };
    const badCallbackServer = await serve(specWithXCallbacks);
    const callbackErr = await rejection(`${badCallbackServer.origin}/openapi.json`);
    expect(callbackErr.message).toContain('has a $ref to another document.');

    const specWithXWebhook = {
      openapi: '3.1.0',
      info: { title: 'Callbacks and Webhooks API', version: '1.0.0' },
      webhooks: {
        'x-orderCreated': { $ref: './webhook.yaml' },
      },
      paths: {
        '/items': {
          get: {
            operationId: 'listItems',
            responses: { '200': { description: 'ok' } },
          },
        },
      },
    };
    const badWebhookServer = await serve(specWithXWebhook);
    const webhookErr = await rejection(`${badWebhookServer.origin}/openapi.json`);
    expect(webhookErr.message).toContain('has a $ref to another document.');

    const validSpec = {
      openapi: '3.1.0',
      info: { title: 'Valid x- callbacks and webhooks API', version: '1.0.0' },
      webhooks: {
        'x-orderCreated': {
          post: {
            'x-webhook-meta': { $ref: '#/missing-webhook-ext' },
            requestBody: {
              content: {
                'application/json': {
                  example: { $ref: '#/missing-webhook-example' },
                  schema: { type: 'object' },
                },
              },
            },
            responses: { '200': { description: 'ok' } },
          },
        },
      },
      paths: {
        'x-vendor-ext': { $ref: 'https://other.example/path-ext.json' },
        '/items': {
          post: {
            operationId: 'createItem',
            callbacks: {
              'x-onUpdate': {
                'x-callback-meta': { $ref: '#/missing-callback-ext' },
                '{$request.body#/url}': {
                  post: {
                    requestBody: {
                      content: {
                        'application/json': {
                          example: { $ref: '#/missing-callback-example' },
                          schema: { type: 'object' },
                        },
                      },
                    },
                    responses: { '200': { description: 'ok' } },
                  },
                },
              },
            },
            responses: { '200': { description: 'ok' } },
          },
        },
      },
    };
    const validServer = await serve(validSpec);
    const output = await generateMcpTools({ specPath: `${validServer.origin}/openapi.json` });
    expect(toolNames(output)).toEqual(['createItem']);
  });
});
