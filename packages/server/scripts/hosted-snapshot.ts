import { writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ResultSchema } from '@modelcontextprotocol/sdk/types.js';

import { HOSTED_MCP_URL, hostedServerTransport } from '../src/proxy';

// packages/server/src/hosted-snapshot.json is a copy of the tool, prompt and resource lists of the
// hosted server. The package serves it when it has no token that the hosted server accepts.
//
//   yarn hosted-snapshot:sync  reads the three lists from the hosted server with TASKADE_API_KEY
//                              and writes the file. It writes the token nowhere.
//
// The lists are the same for every account and every plan. `yarn test` fails when the tools of
// the file and of hosted-tools.json differ, or when the file holds text that looks private.

export const snapshotPath = fileURLToPath(new URL('../src/hosted-snapshot.json', import.meta.url));

const LISTS = ['tools', 'prompts', 'resources'] as const;
type ListName = (typeof LISTS)[number];
type Item = Record<string, unknown>;

export type HostedSnapshot = { server: string } & Record<ListName, Item[]>;

// Returns a copy with the keys of each object in code unit order. An array keeps its order.
export const sortKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  if (value != null && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(object)
        .sort()
        .map((key) => [key, sortKeys(object[key])]),
    );
  }
  return value;
};

// Reads the three lists and returns the snapshot. Each list keeps the order of the hosted server.
// Throws with the reason when a list does not have the expected shape.
export const toSnapshot = (lists: Record<ListName, unknown>): HostedSnapshot => {
  const snapshot: HostedSnapshot = {
    server: HOSTED_MCP_URL,
    tools: [],
    prompts: [],
    resources: [],
  };
  for (const list of LISTS) {
    const items = lists[list];
    if (!Array.isArray(items)) {
      throw new Error(`The "${list}" list is not an array.`);
    }
    // A resource has a name too, but its URI is the value that a client reads it by.
    const id = list === 'resources' ? 'uri' : 'name';
    const seen = new Set<string>();
    for (const [index, item] of items.entries()) {
      const value = (item as Item | null)?.[id];
      if (typeof value !== 'string' || value === '') {
        throw new Error(`Item ${index} of the "${list}" list has no "${id}".`);
      }
      if (seen.has(value)) {
        throw new Error(`The "${list}" list holds ${value} two times.`);
      }
      seen.add(value);
    }
    snapshot[list] = items as Item[];
  }
  if (snapshot.tools.length === 0) {
    throw new Error('The "tools" list has no tools.');
  }
  for (const tool of snapshot.tools) {
    const schema = tool.inputSchema;
    if (typeof tool.description !== 'string' || schema == null || typeof schema !== 'object') {
      throw new Error(`The tool ${String(tool.name)} has no description or no input schema.`);
    }
  }
  return snapshot;
};

export const formatSnapshot = (snapshot: HostedSnapshot): string =>
  `${JSON.stringify(sortKeys(snapshot), null, 2)}\n`;

// The file goes into a public package. These checks find text that does not belong there. Each
// problem names the place and the kind of the text, and never the text.
const PUBLIC_HOSTS = ['www.taskade.com', 'json-schema.org'];
const EMAIL = /[\w.%+-]+@[\w-]+(\.[\w-]+)+/;
const URL_HOST = /https?:\/\/([^\s/"'`)>\]]+)/g;
// A token or an id of an account: 16 or more letters, digits, "_" or "-" with a digit in it.
// No tool name, field name or word of the lists has this shape.
const OPAQUE = /[A-Za-z0-9_-]{16,}/g;

export const findPrivateText = (value: unknown, place = 'snapshot'): string[] => {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => findPrivateText(item, `${place}[${index}]`));
  }
  if (value != null && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, item]) => {
      const problems = findPrivateText(key, `${place} (a key)`);
      // A key with a problem does not go into the place of its value.
      const name = problems.length > 0 ? '<key>' : key;
      return [...problems, ...findPrivateText(item, `${place}.${name}`)];
    });
  }
  if (typeof value !== 'string') {
    return [];
  }
  const problems: string[] = [];
  if (EMAIL.test(value)) {
    problems.push(`${place}: an email address.`);
  }
  const hosts = [...value.matchAll(URL_HOST)].map((match) => match[1]);
  if (hosts.some((host) => !PUBLIC_HOSTS.includes(host))) {
    problems.push(`${place}: a URL on a host other than ${PUBLIC_HOSTS.join(' and ')}.`);
  }
  if ((value.match(OPAQUE) ?? []).some((run) => /\d/.test(run))) {
    problems.push(`${place}: text in the shape of a token or of an account id.`);
  }
  return problems;
};

// Returns the snapshot of lists that hold no private text. The scan comes before toSnapshot,
// because an error of toSnapshot can name an item.
export const toPublicSnapshot = (lists: Record<ListName, unknown>): HostedSnapshot => {
  const problems = findPrivateText(lists);
  if (problems.length > 0) {
    throw new Error(
      `The lists hold text that is not for a public package:\n${problems.map((problem) => `- ${problem}`).join('\n')}`,
    );
  }
  return toSnapshot(lists);
};

// Sends one request for each list. A list with a second page stops the script, because the
// snapshot must hold each list in full.
export const readHostedLists = async (transport: Transport): Promise<Record<ListName, unknown>> => {
  const client = new Client({ name: 'taskade-mcp-snapshot', version: '0.0.0' });
  await client.connect(transport);
  try {
    const lists = {} as Record<ListName, unknown>;
    for (const list of LISTS) {
      const result = await client.request({ method: `${list}/list`, params: {} }, ResultSchema);
      if (result.nextCursor != null) {
        throw new Error(`The "${list}" list has a second page. The script reads one page.`);
      }
      lists[list] = result[list];
    }
    return lists;
  } finally {
    await client.close();
  }
};

const sync = async () => {
  const token = process.env.TASKADE_API_KEY?.trim() ?? '';
  const fail = (reason: string): never => {
    // The token is cut out of the reason, so no error of another module can show it.
    const text = token === '' ? reason : reason.split(token).join('<TASKADE_API_KEY>');
    console.error(`${text}\nhosted-snapshot.json did not change.`);
    process.exit(1);
  };
  if (token === '') {
    fail('Set TASKADE_API_KEY to a personal access token. The script reads the lists with it.');
  }
  let text: string;
  try {
    const transport = hostedServerTransport(new URL(HOSTED_MCP_URL), token);
    text = formatSnapshot(toPublicSnapshot(await readHostedLists(transport)));
    if (text.includes(token)) {
      throw new Error('The lists hold the token.');
    }
  } catch (error) {
    return fail(`Could not read the lists of ${HOSTED_MCP_URL}: ${(error as Error).message}`);
  }
  writeFileSync(snapshotPath, text);
  const { tools, prompts, resources } = JSON.parse(text) as HostedSnapshot;
  console.log(
    `Wrote hosted-snapshot.json (${tools.length} tools, ${prompts.length} prompts, ${resources.length} resources).`,
  );
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === 'sync') {
    sync().catch((error) => {
      console.error(error);
      process.exit(1);
    });
  } else {
    console.error('Usage: tsx packages/server/scripts/hosted-snapshot.ts sync');
    process.exit(1);
  }
}
