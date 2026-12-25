import { spawn } from 'node:child_process';
import { createServer, type IncomingHttpHeaders, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ErrorCode, McpError, ResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import hostedSnapshot from './hosted-snapshot.json';
import {
  createProxyServer,
  createSnapshotServer,
  HOSTED_MCP_URL,
  hostedServerTransport,
  hostedServerUrl,
  isLegacyMode,
  LEGACY_NOTE,
  SNAPSHOT_NOTE,
  TokenError,
} from './proxy';

// A fake token. Tests never read TASKADE_API_KEY from the environment.
const TOKEN = 'proxy-test-token-0123456789';
// A key with a line break in it. Node puts a bad header value into its error message.
const KEY_WITH_LINE_BREAK = 'line-break-key-0123456789\nsecond-line-9876543210';
const MOCK_INSTRUCTIONS = 'Mock hosted server. Call list_spaces first.';

const MOCK_TOOLS = [
  {
    name: 'list_spaces',
    title: 'List workspaces',
    description: 'List the workspaces of the account.',
    inputSchema: {
      type: 'object',
      properties: { page: { type: 'integer', description: 'Page number' } },
    },
    outputSchema: { type: 'object', properties: { items: { type: 'array' } } },
    annotations: { title: 'List workspaces', readOnlyHint: true, openWorldHint: false },
    _meta: { 'example.com/extra': 'kept' },
  },
  {
    name: 'delete_task',
    title: 'Delete a task',
    inputSchema: { type: 'object', properties: { taskId: { type: 'string' } } },
    annotations: { destructiveHint: true },
  },
];

// An in-process stand-in for the hosted server, with one tool of each kind, one resource and
// one prompt. It uses the low-level Server, so each field reaches the wire as written here.
function createMockHostedServer() {
  const server = new Server(
    { name: 'mock-hosted', version: '9.9.9' },
    {
      capabilities: { tools: { listChanged: true }, resources: {}, prompts: {} },
      instructions: MOCK_INSTRUCTIONS,
    },
  );
  // The mock answers each method in one handler. A typed handler for each method makes
  // TypeScript fail with "excessively deep" on the zod 3.25 types.
  server.fallbackRequestHandler = async ({ method, params = {} }) => {
    const args = (params.arguments ?? {}) as Record<string, unknown>;
    switch (method) {
      case 'tools/list':
        return { tools: MOCK_TOOLS };
      case 'tools/call':
        return params.name === 'list_spaces'
          ? {
              content: [{ type: 'text', text: `spaces page ${args.page ?? 1}` }],
              structuredContent: { items: [{ id: 's1', name: 'Marketing' }] },
            }
          : {
              isError: true,
              content: [{ type: 'text', text: `Task ${args.taskId} was not found.` }],
            };
      case 'resources/list':
        return { resources: [{ uri: 'taskade://getting-started', name: 'getting-started' }] };
      case 'resources/read':
        if (params.uri !== 'taskade://getting-started') {
          throw new McpError(-32002, `Resource ${params.uri} not found`);
        }
        return { contents: [{ uri: params.uri, text: '# Getting started' }] };
      case 'prompts/list':
        return {
          prompts: [{ name: 'weekly_review', arguments: [{ name: 'project', required: true }] }],
        };
      case 'prompts/get':
        return {
          messages: [{ role: 'user', content: { type: 'text', text: `Review ${args.project}` } }],
        };
      default:
        throw new McpError(-32601, 'Method not found');
    }
  };
  return server;
}

type Mock = {
  url: URL;
  headers: IncomingHttpHeaders[];
  // Answers every request with this HTTP status. `undefined` serves the mock again.
  setStatus: (status: number | undefined) => void;
  // Answers initialize with a protocol version that no client supports.
  setOldProtocol: (value: boolean) => void;
  close: () => Promise<void>;
};

async function startMock(): Promise<Mock> {
  const headers: IncomingHttpHeaders[] = [];
  let forcedStatus: number | undefined;
  let oldProtocol = false;
  const http: HttpServer = createServer(async (req, res) => {
    headers.push(req.headers);
    if (oldProtocol) {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
      }
      const { id } = JSON.parse(body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '1999-01-01',
            capabilities: {},
            serverInfo: { name: 'old', version: '0' },
          },
        }),
      );
      return;
    }
    if (forcedStatus != null && forcedStatus !== 401) {
      res.writeHead(forcedStatus).end('Service Unavailable');
      return;
    }
    if (forcedStatus === 401 || req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid or expired token' }));
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    // Stateless mode: one server and one transport for each request.
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => void transport.close());
    await createMockHostedServer().connect(transport);
    await transport.handleRequest(req, res);
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const { port } = http.address() as AddressInfo;
  return {
    url: new URL(`http://127.0.0.1:${port}/mcp`),
    headers,
    setStatus: (status) => {
      forcedStatus = status;
    },
    setOldProtocol: (value) => {
      oldProtocol = value;
    },
    close: () =>
      new Promise((resolve) => {
        http.closeAllConnections();
        http.close(() => resolve());
      }),
  };
}

async function connectClient(server: Server): Promise<Client> {
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

describe('the stdio proxy to the hosted server', () => {
  let mock: Mock;
  let stderr: string[];
  const clients: Client[] = [];

  beforeAll(async () => {
    mock = await startMock();
  });

  afterAll(async () => {
    await mock.close();
  });

  beforeEach(() => {
    mock.headers.length = 0;
    mock.setStatus(undefined);
    stderr = [];
    vi.spyOn(console, 'error').mockImplementation((...args) => {
      stderr.push(args.map(String).join(' '));
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(clients.splice(0).map((client) => client.close()));
    expect(stderr.join('\n')).not.toContain(TOKEN);
  });

  async function startProxy() {
    const proxy = await connectClient(
      await createProxyServer(hostedServerTransport(mock.url, TOKEN)),
    );
    // A client that connects to the mock directly, to compare with the proxy.
    const direct = new Client({ name: 'direct', version: '0.0.0' });
    await direct.connect(
      new StreamableHTTPClientTransport(mock.url, {
        requestInit: { headers: { Authorization: `Bearer ${TOKEN}`, 'User-Agent': 'direct-test' } },
      }),
    );
    // Closing the proxy client also closes the connection of the proxy to the mock.
    clients.push(proxy, direct);
    return { proxy, direct };
  }

  it('passes the instructions and the capabilities of the hosted server through', async () => {
    const { proxy, direct } = await startProxy();

    // The hosted instructions come first and unchanged, then one sentence about legacy mode.
    expect(proxy.getInstructions()).toBe(`${MOCK_INSTRUCTIONS}\n\n${LEGACY_NOTE}`);
    expect(LEGACY_NOTE).toContain('--legacy');
    expect(LEGACY_NOTE).toContain('any plan');
    expect(LEGACY_NOTE).toContain('same daily limit');
    expect(proxy.getServerCapabilities()).toEqual(direct.getServerCapabilities());
    expect(proxy.getServerCapabilities()).toEqual({
      tools: { listChanged: true },
      resources: {},
      prompts: {},
    });
  });

  it('lists the tools of the hosted server unchanged', async () => {
    const { proxy, direct } = await startProxy();

    const viaProxy = await proxy.request({ method: 'tools/list', params: {} }, ResultSchema);
    const viaDirect = await direct.request({ method: 'tools/list', params: {} }, ResultSchema);

    expect(viaProxy).toEqual(viaDirect);
    expect(viaProxy.tools).toEqual(MOCK_TOOLS);
  });

  it('forwards a tool call and returns its result unchanged', async () => {
    const { proxy, direct } = await startProxy();
    const params = { name: 'list_spaces', arguments: { page: 2 } };

    const viaProxy = await proxy.request({ method: 'tools/call', params }, ResultSchema);
    const viaDirect = await direct.request({ method: 'tools/call', params }, ResultSchema);

    expect(viaProxy).toEqual(viaDirect);
    expect(viaProxy).toEqual({
      content: [{ type: 'text', text: 'spaces page 2' }],
      structuredContent: { items: [{ id: 's1', name: 'Marketing' }] },
    });
  });

  it('forwards a tool error result and a protocol error with their text', async () => {
    const { proxy, direct } = await startProxy();

    const toolError = await proxy.callTool({ name: 'delete_task', arguments: { taskId: 't9' } });
    expect(toolError).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'Task t9 was not found.' }],
    });

    const readMissing = (client: Client) =>
      client.readResource({ uri: 'taskade://missing' }).catch((error: unknown) => error);
    const viaProxy = await readMissing(proxy);
    const viaDirect = await readMissing(direct);
    // The hosted code is not the generic internal error, so an equal code proves that the
    // proxy kept it. The SDK serializes the numeric `code` of any error that a handler throws.
    expect((viaDirect as { code: number }).code).not.toBe(ErrorCode.InternalError);
    expect(viaProxy).toMatchObject({ code: (viaDirect as { code: number }).code });
    // The text equals the text of a direct connection. The proxy adds no second prefix.
    expect((viaProxy as Error).message).toBe((viaDirect as Error).message);
    expect((viaProxy as Error).message).toContain('Resource taskade://missing not found');
  });

  it('forwards resources and prompts', async () => {
    const { proxy } = await startProxy();

    const { resources } = await proxy.listResources();
    expect(resources.map((resource) => resource.uri)).toEqual(['taskade://getting-started']);
    const read = await proxy.readResource({ uri: 'taskade://getting-started' });
    expect(read.contents).toEqual([
      { uri: 'taskade://getting-started', text: '# Getting started' },
    ]);

    const { prompts } = await proxy.listPrompts();
    expect(prompts.map((prompt) => prompt.name)).toEqual(['weekly_review']);
    const prompt = await proxy.getPrompt({ name: 'weekly_review', arguments: { project: 'Q4' } });
    expect(prompt.messages).toEqual([
      { role: 'user', content: { type: 'text', text: 'Review Q4' } },
    ]);
  });

  it('forwards a tool list change of the hosted server', async () => {
    // A stateless mock cannot push a notification, so this test links the mock in memory.
    const hostedServer = createMockHostedServer();
    const [toProxy, toHosted] = InMemoryTransport.createLinkedPair();
    await hostedServer.connect(toHosted);
    const proxy = await connectClient(await createProxyServer(toProxy));
    clients.push(proxy);
    const changed = new Promise<string>((resolve) => {
      proxy.fallbackNotificationHandler = async (notification) => resolve(notification.method);
    });

    await hostedServer.sendToolListChanged();

    await expect(changed).resolves.toBe('notifications/tools/list_changed');
  });

  it('sends the token as a Bearer header and names the package on every request', async () => {
    const { proxy } = await startProxy();
    mock.headers.length = 0;

    await proxy.listTools();

    // The direct client of the comparison tests sends its own User-Agent. Skip its requests.
    const fromProxy = mock.headers.filter((header) => header['user-agent'] !== 'direct-test');
    expect(fromProxy.length).toBeGreaterThan(0);
    for (const header of fromProxy) {
      expect(header.authorization).toBe(`Bearer ${TOKEN}`);
      expect(header['user-agent']).toMatch(/^taskade-mcp-server\/\d+\.\d+\.\d+/);
    }
  });

  it('turns a 401 at startup into one clear message without the token', async () => {
    mock.setStatus(401);

    const error = await createProxyServer(hostedServerTransport(mock.url, TOKEN)).catch(
      (e: unknown) => e,
    );

    // A TokenError makes the CLI serve the snapshot lists.
    expect(error).toBeInstanceOf(TokenError);
    const message = (error as Error).message;
    expect(message).toContain('https://www.taskade.com/settings/api');
    expect(message).toContain('The token is wrong or revoked.');
    // A Free account gets no 401, so the message does not send the user to legacy mode.
    expect(message).toContain('The plan does not cause a 401.');
    // The hosted server works on every plan, Free included.
    expect(message.replace(/\s+/g, ' ')).toContain(
      'The hosted server works on every plan, Free included, with a daily call limit set by the plan.',
    );
    expect(message).not.toContain('paid plan');
    expect(message).not.toContain('--legacy');
    expect(message).not.toContain('TASKADE_MCP_LEGACY');
    expect(message).not.toContain(TOKEN);
    expect(mock.headers).toHaveLength(1);
  });

  it.each([
    { cause: 'a 503 answer', status: 503 },
    { cause: 'a closed port', status: undefined },
  ])('turns $cause at startup into one clear message', async ({ status }) => {
    mock.setStatus(status);
    // A loopback port with no server behind it.
    const closed = await startMock();
    await closed.close();
    const url = status == null ? closed.url : mock.url;

    const error = await createProxyServer(hostedServerTransport(url, TOKEN)).catch(
      (e: unknown) => e,
    );

    // Not a token problem, so the CLI does not serve the snapshot lists.
    expect(error).not.toBeInstanceOf(TokenError);
    const message = (error as Error).message;
    expect(message).toMatch(/^ERROR: The local package cannot reach the Taskade MCP server/);
    expect(message).toContain('--legacy');
    expect(message).not.toContain('TypeError');
    expect(message).not.toContain(TOKEN);
  });

  it('refuses a key with a control character, and never shows the key', async () => {
    const error = await Promise.resolve()
      .then(() => createProxyServer(hostedServerTransport(mock.url, KEY_WITH_LINE_BREAK)))
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TokenError);
    const message = (error as Error).message;
    expect(message).toContain('TASKADE_API_KEY');
    expect(message).toContain('control character');
    for (const part of KEY_WITH_LINE_BREAK.split('\n')) {
      expect(message).not.toContain(part);
    }
    expect(mock.headers).toHaveLength(0);
  });

  it.each([
    { where: 'a NUL at the start', key: `\u0000${TOKEN}` },
    { where: 'a NUL at the end', key: `${TOKEN}\u0000` },
    { where: 'a control character at the end', key: `${TOKEN}\u0001` },
  ])('refuses a key with $where, because trimming keeps it', async ({ key }) => {
    // The CLI trims the key first. String.prototype.trim keeps these characters.
    expect(key.trim()).toBe(key);
    expect(() => hostedServerTransport(mock.url, key.trim())).toThrow('control character');
    expect(mock.headers).toHaveLength(0);
  });

  it.each([
    { where: 'an ellipsis at the end', key: `${TOKEN}\u2026` },
    { where: 'smart quotes around it', key: `\u201c${TOKEN}\u201d` },
    { where: 'a non-breaking space inside it', key: `${TOKEN}\u00a0tail` },
  ])('refuses a key with $where as a non-ASCII TokenError without leaking it', async ({ key }) => {
    const error = await Promise.resolve()
      .then(() => createProxyServer(hostedServerTransport(mock.url, key.trim())))
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TokenError);
    const message = (error as Error).message;
    expect(message).toContain('TASKADE_API_KEY');
    expect(message).toContain('non-ASCII');
    expect(message).not.toContain(TOKEN);
    expect(mock.headers).toHaveLength(0);
  });

  it('turns a 401 during a session into the same message', async () => {
    const { proxy } = await startProxy();
    mock.setStatus(401);

    const error = await proxy.listTools().catch((e: unknown) => e);

    expect(String((error as Error).message)).toContain('https://www.taskade.com/settings/api');
    expect(String((error as Error).message)).not.toContain(TOKEN);
    // The message goes to stderr once, and it does not name legacy mode.
    expect(stderr.filter((line) => line.includes('(HTTP 401)'))).toHaveLength(1);
    expect(stderr.join('\n')).not.toContain('--legacy');
  });
});

// The server that the CLI starts when the package has no token that the hosted server accepts.
describe('the snapshot server', () => {
  const MESSAGE = 'ERROR: The test token is not valid.\n\nSet a valid token.\n';
  let client: Client;

  beforeEach(async () => {
    client = await connectClient(createSnapshotServer(MESSAGE));
  });

  afterEach(async () => {
    await client.close();
  });

  it('answers initialize with the token message in the instructions', () => {
    expect(client.getInstructions()).toBe(
      `ERROR: The test token is not valid.\n\nSet a valid token.\n\n${SNAPSHOT_NOTE}`,
    );
    expect(client.getServerCapabilities()).toEqual({ tools: {}, prompts: {}, resources: {} });
    expect(client.getServerVersion()?.name).toBe('taskade');
  });

  it('lists the tools, the prompts and the resources of the snapshot', async () => {
    // The typed client methods also check each list against the schemas of the MCP SDK.
    const { tools, nextCursor } = await client.listTools();
    expect(tools).toEqual(hostedSnapshot.tools);
    expect(nextCursor).toBeUndefined();
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      expect(tool.description, tool.name).toEqual(expect.any(String));
      expect(tool.inputSchema.type, tool.name).toBe('object');
    }

    const { prompts } = await client.listPrompts();
    expect(prompts).toEqual(hostedSnapshot.prompts);
    const { resources } = await client.listResources();
    expect(resources).toEqual(hostedSnapshot.resources);
    const { resourceTemplates } = await client.listResourceTemplates();
    expect(resourceTemplates).toEqual([]);
  });

  it('returns the token message as the tool error of each call', async () => {
    for (const name of [hostedSnapshot.tools[0].name, 'not_a_tool']) {
      expect(await client.callTool({ name, arguments: {} })).toEqual({
        isError: true,
        content: [{ type: 'text', text: MESSAGE }],
      });
    }
  });

  it('fails every other request with the token message', async () => {
    const failure = (request: Promise<unknown>) => request.catch((error: unknown) => error);

    for (const error of [
      await failure(client.getPrompt({ name: hostedSnapshot.prompts[0].name })),
      await failure(client.readResource({ uri: hostedSnapshot.resources[0].uri })),
      await failure(client.request({ method: 'completion/complete', params: {} }, ResultSchema)),
    ]) {
      expect(error).toBeInstanceOf(McpError);
      expect((error as McpError).code).toBe(ErrorCode.InternalError);
      expect((error as McpError).message).toContain('ERROR: The test token is not valid.');
    }
    // The server answers a ping itself, as the proxy does.
    await expect(client.ping()).resolves.toEqual({});
  });
});

describe('the mode and the address of the server', () => {
  it('starts legacy mode only with --legacy or TASKADE_MCP_LEGACY', () => {
    expect(isLegacyMode([], {})).toBe(false);
    expect(isLegacyMode(['--legacy'], {})).toBe(true);
    expect(isLegacyMode([], { TASKADE_MCP_LEGACY: '1' })).toBe(true);
    expect(isLegacyMode([], { TASKADE_MCP_LEGACY: 'true' })).toBe(true);
    expect(isLegacyMode([], { TASKADE_MCP_LEGACY: '0' })).toBe(false);
    expect(isLegacyMode([], { TASKADE_MCP_LEGACY: '' })).toBe(false);
  });

  it('uses the hosted server, or a loopback address for a test', () => {
    expect(hostedServerUrl(undefined).href).toBe(HOSTED_MCP_URL);
    expect(hostedServerUrl('').href).toBe(HOSTED_MCP_URL);
    expect(hostedServerUrl('https://www.taskade.com/mcp').href).toBe(HOSTED_MCP_URL);
    expect(hostedServerUrl('http://127.0.0.1:4000/mcp').href).toBe('http://127.0.0.1:4000/mcp');
    expect(hostedServerUrl('http://localhost:4000/mcp').href).toBe('http://localhost:4000/mcp');
    expect(hostedServerUrl('http://[::1]:4000/mcp').href).toBe('http://[::1]:4000/mcp');
  });

  // The key goes to this address, and a project config file can set it. So no other host.
  it('refuses every other address, and does not echo it', () => {
    for (const value of [
      'https://example.com/mcp',
      'https://www.taskade.com.example.com/mcp',
      'https://taskade.com/mcp',
      'http://www.taskade.com/mcp',
      'https://www.taskade.com:8443/mcp',
      'https://user:pass@www.taskade.com/mcp',
      'https://www.taskade.com@example.com/mcp',
      'http://127.0.0.1@example.com/mcp',
      'http://localhost.example.com/mcp',
      'ftp://127.0.0.1/mcp',
      'not a url',
    ]) {
      expect(() => hostedServerUrl(value), value).toThrow('TASKADE_MCP_URL');
    }
    // The message does not echo the address, so it shows no user name or password.
    expect(() => hostedServerUrl('https://user:secret-pass@www.taskade.com/mcp')).toThrow(
      /^(?!.*secret-pass)/s,
    );
  });
});

// These tests start the command line entry point in a child process, the way an MCP client does.
describe('the command line entry point', () => {
  const cli = fileURLToPath(new URL('./cli.ts', import.meta.url));
  let mock: Mock;

  beforeAll(async () => {
    mock = await startMock();
  });

  afterAll(async () => {
    await mock.close();
  });

  // Sends initialize, tools/list and each request of `more` over stdin, with the ids 1, 2, 3 and
  // up. Closes stdin after the last answer, and waits for the exit.
  function runCli(
    args: string[],
    env: NodeJS.ProcessEnv,
    more: { method: string; params: object }[] = [],
  ) {
    return new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolve, reject) => {
        const child = spawn(process.execPath, ['--import', 'tsx', cli, ...args], {
          env: { PATH: process.env.PATH ?? '', ...env },
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        // The answers can come in another order than the requests, so stdin stays open until
        // each request has its answer. A result holds the id at its end, and an error holds it
        // before the error.
        const answers = Array.from(
          { length: 2 + more.length },
          (_, index) => new RegExp(`"id":${index + 1}[,}]`),
        );
        child.stdout.on('data', (chunk) => {
          stdout += chunk;
          if (answers.every((pattern) => pattern.test(stdout))) {
            child.stdin.end();
          }
        });
        child.stderr.on('data', (chunk) => (stderr += chunk));
        child.on('error', reject);
        child.on('exit', (code) => resolve({ code, stdout, stderr }));
        const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
        send({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-06-18',
            capabilities: {},
            clientInfo: { name: 'cli-test', version: '0.0.0' },
          },
        });
        send({ jsonrpc: '2.0', method: 'notifications/initialized' });
        send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
        more.forEach((request, index) => send({ jsonrpc: '2.0', id: 3 + index, ...request }));
      },
    );
  }

  // The answer to the request with this id.
  function answer(stdout: string, id: number) {
    return stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .find((message) => message.id === id);
  }

  function toolNames(stdout: string): string[] {
    return answer(stdout, 2).result.tools.map((tool: { name: string }) => tool.name);
  }

  const SNAPSHOT_TOOL_NAMES = hostedSnapshot.tools.map((tool) => tool.name);
  const CALL = { method: 'tools/call', params: { name: 'list_spaces', arguments: {} } };
  const GET_PROMPT = { method: 'prompts/get', params: { name: 'get_started' } };

  // The package has no token that the hosted server accepts. It stays up, lists the hosted tools
  // from the snapshot, and returns `text` in the instructions and in each call.
  function expectSnapshotSession(run: { code: number | null; stdout: string }, text: string) {
    expect(answer(run.stdout, 1).result.serverInfo.name).toBe('taskade');
    expect(answer(run.stdout, 1).result.instructions).toContain(text);
    expect(answer(run.stdout, 1).result.instructions).toContain(SNAPSHOT_NOTE);
    expect(toolNames(run.stdout)).toEqual(SNAPSHOT_TOOL_NAMES);
    const call = answer(run.stdout, 3);
    expect(call.result.isError).toBe(true);
    expect(call.result.content).toHaveLength(1);
    expect(call.result.content[0].text).toContain(text);
    expect(answer(run.stdout, 4).error.code).toBe(ErrorCode.InternalError);
    expect(answer(run.stdout, 4).error.message).toContain(text);
    expect(run.code).toBe(0);
  }

  it('serves the tools of the hosted server by default, and exits when stdin closes', async () => {
    const { code, stdout, stderr } = await runCli(
      [],
      { TASKADE_API_KEY: TOKEN, TASKADE_MCP_URL: mock.url.href },
      [CALL, { method: 'prompts/get', params: { name: 'weekly_review', arguments: {} } }],
    );

    // The mock holds two tools, and the snapshot holds other tools. So the list is the list of
    // the hosted server, and the calls go there too.
    expect(toolNames(stdout)).toEqual(['list_spaces', 'delete_task']);
    expect(answer(stdout, 1).result.instructions).toBe(`${MOCK_INSTRUCTIONS}\n\n${LEGACY_NOTE}`);
    expect(answer(stdout, 3).result.content).toEqual([{ type: 'text', text: 'spaces page 1' }]);
    expect(answer(stdout, 4).result.messages).toHaveLength(1);
    expect(code).toBe(0);
    // Every start in the default mode names the legacy switch, on one line.
    expect(stderr.split('\n')).toContain(LEGACY_NOTE);
    expect(stderr).not.toContain('without a valid token');
    expect(stderr).not.toContain(TOKEN);
  }, 30_000);

  it('serves the snapshot lists when the hosted server answers 401, and each call returns the clear message', async () => {
    mock.headers.length = 0;
    const run = await runCli(
      [],
      { TASKADE_API_KEY: 'wrong-token-0123456789', TASKADE_MCP_URL: mock.url.href },
      [CALL, GET_PROMPT],
    );
    const { stdout, stderr } = run;

    expectSnapshotSession(run, 'The Taskade MCP server refused TASKADE_API_KEY (HTTP 401).');
    // The message goes to stderr one time, at the start.
    expect(stderr.split('(HTTP 401)')).toHaveLength(2);
    expect(stderr).toContain('https://www.taskade.com/settings/api');
    expect(stderr).toContain('The plan does not cause a 401.');
    expect(stderr).not.toContain('paid plan');
    expect(stderr).toContain('running on stdio without a valid token');
    // The model gets the whole message from a call, with the way to correct the token. A Free
    // account gets no 401, so the message does not send the user to legacy mode.
    const { text } = answer(stdout, 3).result.content[0];
    expect(text).toContain('The token is wrong or revoked.');
    expect(text).toContain('https://www.taskade.com/settings/api');
    expect(text).not.toContain('--legacy');
    expect(`${stdout}${stderr}`).not.toContain('wrong-token-0123456789');
    // The package sends one request, and no request after the 401.
    expect(mock.headers).toHaveLength(1);
  }, 30_000);

  it('exits with a clear message when the hosted server cannot be reached', async () => {
    const closed = await startMock();
    await closed.close();

    const { code, stdout, stderr } = await runCli([], {
      TASKADE_API_KEY: TOKEN,
      TASKADE_MCP_URL: closed.url.href,
    });

    expect(code).toBe(1);
    expect(stderr).toContain('cannot reach the Taskade MCP server');
    expect(stderr).not.toContain('TypeError');
    expect(JSON.parse(stdout.trim().split('\n')[0]).error.message).toContain('--legacy');
  }, 30_000);

  it('exits with a clear message, and serves no snapshot list, when the hosted server answers 503', async () => {
    mock.setStatus(503);
    try {
      const { code, stdout, stderr } = await runCli([], {
        TASKADE_API_KEY: TOKEN,
        TASKADE_MCP_URL: mock.url.href,
      });

      expect(code).toBe(1);
      expect(stderr).toContain('cannot reach the Taskade MCP server (HTTP 503)');
      expect(stderr).not.toContain('without a valid token');
      // Each answer is the error. No answer holds a list.
      for (const line of stdout.trim().split('\n')) {
        expect(JSON.parse(line)).not.toHaveProperty('result');
      }
      expect(initializeError(stdout)).toContain('cannot reach the Taskade MCP server (HTTP 503)');
      expect(initializeError(stdout)).toContain('--legacy');
    } finally {
      mock.setStatus(undefined);
    }
  }, 30_000);

  it('never prints a key that holds a line break', async () => {
    const run = await runCli(
      [],
      { TASKADE_API_KEY: KEY_WITH_LINE_BREAK, TASKADE_MCP_URL: mock.url.href },
      [CALL, GET_PROMPT],
    );

    expectSnapshotSession(run, 'control character');
    expect(run.stderr).toContain('control character');
    for (const part of KEY_WITH_LINE_BREAK.split('\n')) {
      expect(`${run.stdout}${run.stderr}`).not.toContain(part);
    }
  }, 30_000);

  function initializeError(stdout: string): string {
    const first = JSON.parse(stdout.trim().split('\n')[0]);
    expect(first).toMatchObject({ jsonrpc: '2.0', id: 1, error: { code: -32603 } });
    return first.error.message;
  }

  it('removes the whitespace around the key', async () => {
    const { code, stdout } = await runCli([], {
      TASKADE_API_KEY: ` \t${TOKEN}\r\n`,
      TASKADE_MCP_URL: mock.url.href,
    });

    expect(code).toBe(0);
    expect(toolNames(stdout)).toEqual(['list_spaces', 'delete_task']);
  }, 30_000);

  it('refuses a control character at the end of the key that is not whitespace', async () => {
    mock.headers.length = 0;
    const run = await runCli(
      [],
      { TASKADE_API_KEY: `${TOKEN}\u0001`, TASKADE_MCP_URL: mock.url.href },
      [CALL, GET_PROMPT],
    );

    expectSnapshotSession(run, 'control character');
    expect(`${run.stdout}${run.stderr}`).not.toContain(TOKEN);
    // The key goes nowhere.
    expect(mock.headers).toHaveLength(0);
  }, 30_000);

  it('serves the snapshot lists for a non-ASCII key without leaking it', async () => {
    mock.headers.length = 0;
    const run = await runCli(
      [],
      { TASKADE_API_KEY: `\u201c${TOKEN}\u201d`, TASKADE_MCP_URL: mock.url.href },
      [CALL, GET_PROMPT],
    );

    expectSnapshotSession(run, 'non-ASCII');
    expect(run.stderr).toContain('non-ASCII');
    expect(`${run.stdout}${run.stderr}`).not.toContain(TOKEN);
    expect(mock.headers).toHaveLength(0);
  }, 30_000);

  it.each([
    { problem: 'no key', key: undefined, text: 'TASKADE_API_KEY environment variable is not set' },
    { problem: 'a key of spaces', key: '   ', text: 'TASKADE_API_KEY is empty' },
    { problem: 'a short key', key: 'short', text: 'too short' },
  ])(
    'serves the snapshot lists for $problem in the default mode, and each call returns the error',
    async ({ key, text }) => {
      mock.headers.length = 0;
      const run = await runCli(
        [],
        { ...(key == null ? {} : { TASKADE_API_KEY: key }), TASKADE_MCP_URL: mock.url.href },
        [CALL, GET_PROMPT],
      );

      expectSnapshotSession(run, text);
      // The message goes to stderr one time, at the start.
      expect(run.stderr.split(text)).toHaveLength(2);
      expect(mock.headers).toHaveLength(0);
    },
    30_000,
  );

  it.each([
    { token: 'no key', key: undefined },
    { token: 'a key that the hosted server refuses', key: 'wrong-token-0123456789' },
  ])(
    'stops for an address that is not permitted, and serves no snapshot list, with $token',
    async ({ key }) => {
      mock.headers.length = 0;
      const { code, stdout, stderr } = await runCli([], {
        ...(key == null ? {} : { TASKADE_API_KEY: key }),
        TASKADE_MCP_URL: 'https://example.com/mcp',
      });

      expect(code).toBe(1);
      expect(initializeError(stdout)).toContain('TASKADE_MCP_URL must be on');
      expect(stderr).toContain('TASKADE_MCP_URL must be on');
      expect(stderr).not.toContain('without a valid token');
      for (const line of stdout.trim().split('\n')) {
        expect(JSON.parse(line)).not.toHaveProperty('result');
      }
      expect(mock.headers).toHaveLength(0);
    },
    30_000,
  );

  it('answers initialize with an unexpected start error, without the key', async () => {
    mock.setOldProtocol(true);
    try {
      const { code, stdout, stderr } = await runCli([], {
        TASKADE_API_KEY: TOKEN,
        TASKADE_MCP_URL: mock.url.href,
      });

      expect(code).toBe(1);
      expect(initializeError(stdout)).toMatch(
        /^ERROR: The local package could not start: .*1999-01-01/,
      );
      expect(`${stdout}${stderr}`).not.toContain(TOKEN);
    } finally {
      mock.setOldProtocol(false);
    }
  }, 30_000);

  it('keeps the start of version 0.2.1 for a missing key in legacy mode', async () => {
    const { code, stdout, stderr } = await runCli(['--legacy'], {});

    expect(code).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toBe(
      'ERROR: TASKADE_API_KEY environment variable is not set.\n\n' +
        'To fix this:\n' +
        '1. Generate a Personal Access Token at: https://www.taskade.com/settings/api\n' +
        '2. Set the environment variable:\n' +
        '   export TASKADE_API_KEY="your_token_here"\n\n',
    );
  }, 30_000);

  it.each([
    { mode: '--legacy', args: ['--legacy'], env: {} },
    { mode: 'TASKADE_MCP_LEGACY=1', args: [], env: { TASKADE_MCP_LEGACY: '1' } },
  ])(
    'serves the same 66 generated tools as version 0.2.1 with $mode',
    async ({ args, env }) => {
      // The URL points at the mock: legacy mode must not call it.
      mock.headers.length = 0;
      const { code, stdout } = await runCli(args, {
        TASKADE_API_KEY: TOKEN,
        TASKADE_MCP_URL: mock.url.href,
        ...env,
      });

      expect(code).toBe(0);
      // Legacy mode sends no instructions, as version 0.2.1 did.
      const initialize = stdout
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .find((message) => message.id === 1);
      expect(initialize.result.serverInfo.name).toBe('taskade');
      expect(initialize.result).not.toHaveProperty('instructions');
      // The file holds the tool list of version 0.2.1, in order. Legacy mode must not change it.
      await expect(`${JSON.stringify(toolNames(stdout), null, 2)}\n`).toMatchFileSnapshot(
        './__snapshots__/legacy-tool-names.json',
      );
      expect(mock.headers).toHaveLength(0);
    },
    30_000,
  );
});
