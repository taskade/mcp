import { readFileSync } from 'node:fs';

import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { describe, expect, it } from 'vitest';

import {
  findPrivateText,
  formatSnapshot,
  type HostedSnapshot,
  readHostedLists,
  snapshotPath,
  sortKeys,
  toPublicSnapshot,
  toSnapshot,
} from './hosted-snapshot';
import { type Snapshot as HostedTools, snapshotPath as hostedToolsPath } from './hosted-tools';

const LISTS = {
  tools: [
    { name: 'list_tasks', description: 'List the tasks.', inputSchema: { type: 'object' } },
    { name: 'delete_task', description: 'Delete a task.', inputSchema: { type: 'object' } },
  ],
  prompts: [{ name: 'get_started' }],
  resources: [{ uri: 'taskade://getting-started', name: 'getting-started' }],
};

// These tests read the committed files. They use no network and no token.
describe('hosted-snapshot.json', () => {
  const text = readFileSync(snapshotPath, 'utf8');
  const snapshot = JSON.parse(text) as HostedSnapshot;

  it('holds the tools of hosted-tools.json, with the same titles and hints', () => {
    const hostedTools = JSON.parse(readFileSync(hostedToolsPath, 'utf8')) as HostedTools;
    const byName = <T extends { name: string }>(a: T, b: T) => (a.name < b.name ? -1 : 1);
    const tools = snapshot.tools.map((tool) => {
      const hints = (tool.annotations ?? {}) as Record<string, unknown>;
      return {
        name: tool.name as string,
        title: tool.title,
        readOnly: hints.readOnlyHint,
        destructive: hints.destructiveHint,
        openWorld: hints.openWorldHint,
      };
    });
    // When this fails after `yarn hosted-tools:sync`, run `yarn hosted-snapshot:sync`.
    expect(tools.sort(byName)).toEqual(hostedTools.tools);
  });

  it('has the format that the sync script writes', () => {
    expect(formatSnapshot(toSnapshot(snapshot))).toBe(text);
  });

  it('holds no text that looks private', () => {
    expect(findPrivateText(snapshot)).toEqual([]);
  });
});

describe('toSnapshot', () => {
  it('keeps the order of each list, and formatSnapshot sorts the keys of each object', () => {
    const snapshot = toSnapshot(LISTS);
    expect(snapshot.tools.map((tool) => tool.name)).toEqual(['list_tasks', 'delete_task']);
    expect(sortKeys({ b: [{ d: 1, c: 2 }], a: null })).toEqual({ a: null, b: [{ c: 2, d: 1 }] });
    expect(formatSnapshot(snapshot)).toMatch(
      /^\{\n {2}"prompts": [^]*"resources": [^]*"server": "https:\/\/www\.taskade\.com\/mcp",\n {2}"tools": [^]*\n\}\n$/,
    );
    expect(Object.keys(JSON.parse(formatSnapshot(snapshot)).tools[0])).toEqual([
      'description',
      'inputSchema',
      'name',
    ]);
  });

  it.each([
    ['a list that is not an array', { ...LISTS, prompts: {} }, '"prompts" list is not an array'],
    ['no tools', { ...LISTS, tools: [] }, 'has no tools'],
    ['a tool with no name', { ...LISTS, tools: [{ title: 'x' }] }, 'has no "name"'],
    ['a resource with no URI', { ...LISTS, resources: [{ name: 'x' }] }, 'has no "uri"'],
    ['a name two times', { ...LISTS, prompts: [{ name: 'a' }, { name: 'a' }] }, 'two times'],
    ['a tool with no description', { ...LISTS, tools: [{ name: 'a' }] }, 'no description'],
    [
      'a tool with no input schema',
      { ...LISTS, tools: [{ name: 'a', description: 'A.', inputSchema: null }] },
      'no input schema',
    ],
  ])('refuses %s', (_name, lists, message) => {
    expect(() => toSnapshot(lists)).toThrow(message);
  });
});

describe('findPrivateText', () => {
  it('accepts the text of a tool list', () => {
    expect(
      findPrivateText({
        description:
          'Open https://www.taskade.com/app/... with `create_project_from_template`. Send "Authorization: Bearer <token>".',
        $schema: 'http://json-schema.org/draft-07/schema#',
        maximum: 9007199254740991,
      }),
    ).toEqual([]);
  });

  it.each([
    ['an email address', { owner: 'person@example.com' }, 'snapshot.owner: an email address.'],
    ['another host', ['See https://staging.example.com/mcp'], 'snapshot[0]: a URL on a host'],
    ['a token', { a: { b: 'Use not-a-real-token-0123456789' } }, 'snapshot.a.b: text in the shape'],
    ['an account id', { spaceId: 'Yufy8LmE4kAbCdEf' }, 'snapshot.spaceId: text in the shape'],
    ['a private key name', { Yufy8LmE4kAbCdEf: 1 }, 'snapshot (a key): text in the shape'],
  ])('finds %s, and does not repeat it', (_name, value, problem) => {
    const problems = findPrivateText(value);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(problem);
    expect(problems[0]).not.toMatch(/example\.com|0123456789|Yufy8/);
  });
});

describe('findPrivateText with a private key name', () => {
  it('does not name the key in the place of a value under it', () => {
    expect(findPrivateText({ Yufy8LmE4kAbCdEf: { owner: 'person@example.com' } })).toEqual([
      'snapshot (a key): text in the shape of a token or of an account id.',
      'snapshot.<key>.owner: an email address.',
    ]);
  });
});

describe('toPublicSnapshot', () => {
  it('returns the snapshot of lists with no private text', () => {
    expect(toPublicSnapshot(LISTS)).toEqual(toSnapshot(LISTS));
  });

  it('scans the lists first, so an error does not name an item with private text', () => {
    const uri = 'taskade://space/Yufy8LmE4kAbCdEf';
    const lists = { ...LISTS, resources: [{ uri }, { uri }] };
    // toSnapshot names the URI that the list holds two times.
    expect(() => toSnapshot(lists)).toThrow(uri);

    const error = (() => {
      try {
        return toPublicSnapshot(lists);
      } catch (e) {
        return e as Error;
      }
    })();
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(
      '- snapshot.resources[0].uri: text in the shape of a token or of an account id.',
    );
    expect((error as Error).message).not.toContain('Yufy8');
  });
});

describe('readHostedLists', () => {
  const serve = async (answer: (method: string) => object) => {
    const methods: string[] = [];
    const server = new Server(
      { name: 'mock-hosted', version: '9.9.9' },
      { capabilities: { tools: {}, prompts: {}, resources: {} } },
    );
    server.fallbackRequestHandler = async ({ method }) => {
      methods.push(method);
      return answer(method);
    };
    const [toClient, toServer] = InMemoryTransport.createLinkedPair();
    await server.connect(toServer);
    return { methods, transport: toClient };
  };

  it('sends one request for each list', async () => {
    const { methods, transport } = await serve((method) => {
      const list = method.split('/')[0] as keyof typeof LISTS;
      return { [list]: LISTS[list] };
    });

    expect(await readHostedLists(transport)).toEqual(LISTS);
    expect(methods).toEqual(['tools/list', 'prompts/list', 'resources/list']);
  });

  it('stops when a list has a second page', async () => {
    const { transport } = await serve(() => ({ tools: LISTS.tools, nextCursor: 'page-2' }));

    await expect(readHostedLists(transport)).rejects.toThrow('"tools" list has a second page');
  });
});
