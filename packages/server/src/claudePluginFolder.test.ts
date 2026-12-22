import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// The Claude plugin directory reads only `plugins/taskade/`. Codex, Cursor, Gemini CLI,
// Copilot CLI, `npx skills add` and the root marketplace read the root files. These tests
// keep the two copies the same, except for the plugin variant, and keep the folder inside the
// rules of the directory check.

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const pluginDir = join(repoRoot, 'plugins/taskade');

const copiedFiles = ['.mcp.json', 'LICENSE', 'assets/logo.png'];

const fixCommands = [
  'skills/, plugins/taskade/skills/, .mcp.json and assets/logo.png are a generated copy of taskade/skills.',
  'Do not edit them here. Make the change in https://github.com/taskade/skills, then run',
  'scripts/sync-mcp.sh of taskade/skills with the path of this checkout.',
  'LICENSE belongs to this repository. Run this command from the repo root to copy it:',
  '  cp LICENSE plugins/taskade/LICENSE',
].join('\n');

const sharedManifestFields = [
  'name',
  'version',
  'author',
  'homepage',
  'repository',
  'license',
  'keywords',
  'documentationUrl',
  'supportUrl',
  'privacyPolicyUrl',
  'termsOfServiceUrl',
];

const allowedExtensions = new Set([
  '.md',
  '.txt',
  '.json',
  '.yaml',
  '.yml',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
]);

const refusedFileNames = new Set(['package.json', 'package-lock.json', 'npm-shrinkwrap.json']);
// The Claude directory reads the listing icon only from one of these paths.
const claudeIconFiles = new Set(['.claude-plugin/icon.png', '.claude-plugin/icon.jpg']);

// Every plugin manifest that carries public description text.
const manifestFiles = [
  'plugin.json',
  'gemini-extension.json',
  '.antigravity-plugin/plugin.json',
  '.claude-plugin/plugin.json',
  '.claude-plugin/marketplace.json',
  '.cursor-plugin/plugin.json',
  '.agents/plugins/marketplace.json',
  'plugins/taskade/.claude-plugin/plugin.json',
];

// Returns each URL that carries a prompt parameter and is not /create. The parameter is `?prompt=`,
// `&prompt=` or an HTML-escaped `&amp;prompt=` at any depth of escaping, in any letter case. A Markdown link passes when its target is /create: the text up to the last
// bracket, parenthesis, quote or backtick is not part of the URL.
function promptUrlProblems(text: string): string[] {
  return [...text.matchAll(/(\S*?)((?:\?|&(?:amp;)*)prompt=)/gi)]
    .map((match) => ({ url: match[1].replace(/^.*[[\]()<>`"']/, ''), param: match[2] }))
    .filter(
      ({ url }) => !['', 'https://www.taskade.com/create', '/create'].includes(url.toLowerCase()),
    )
    .map(({ url, param }) => `${url}${param}`);
}

type Entry = { path: string; isSymlink: boolean; isDirectory: boolean };

function walk(dir: string, prefix = ''): Entry[] {
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const path = prefix === '' ? name : `${prefix}/${name}`;
      const stat = lstatSync(join(dir, name));
      const entry = { path, isSymlink: stat.isSymbolicLink(), isDirectory: stat.isDirectory() };
      return entry.isDirectory ? [entry, ...walk(join(dir, name), path)] : [entry];
    });
}

function filesIn(dir: string) {
  return walk(dir)
    .filter((entry) => !entry.isDirectory)
    .map((entry) => entry.path);
}

function readManifest(dir: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(dir, '.claude-plugin/plugin.json'), 'utf8'));
}

// The front door of the plugin folder is a variant of the root copy. scripts/plugin-variant.mjs
// of taskade/skills writes it at each sync.
const frontDoor = 'taskade/SKILL.md';
const variantParagraph = 'This plugin holds the Taskade MCP server';

// The skills of the root skills/ folder that the plugin folder does not hold, because the policy
// check of the Claude directory refuses the plugin with them. Keep this list equal to
// LEFT_OUT_SKILLS in scripts/plugin-variant.mjs of taskade/skills.
const leftOutSkills = ['taskade-api'];

// The description of the plugin folder does not promise the job of a skill that is left out. Keep
// these edits equal to the manifest variant in scripts/plugin-variant.mjs of taskade/skills.
const descriptionEdits = [
  [
    ', report on your projects and automations, and write code against the Taskade API.',
    ', and report on your projects and automations.',
  ],
  [
    ' The Markdown and API skills work with no connection.',
    ' The Markdown skill works with no connection.',
  ],
];

const setupText = [
  'npx ',
  'claude mcp add',
  'codex mcp add',
  'plugin install',
  'marketplace add',
  'skills add',
  'curl ',
  'Bearer',
];

describe('plugins/taskade (the Claude directory plugin folder)', () => {
  it('holds the same skills as the root skills/ folder, except the skills that are left out', () => {
    const allRootFiles = filesIn(join(repoRoot, 'skills'));
    const missing = leftOutSkills.filter((skill) => !allRootFiles.includes(`${skill}/SKILL.md`));
    expect(missing, 'The root skills/ folder must hold each skill of leftOutSkills.').toEqual([]);

    const rootFiles = allRootFiles.filter((file) => !leftOutSkills.includes(file.split('/')[0]));
    const pluginFiles = filesIn(join(pluginDir, 'skills'));
    expect(pluginFiles, `The skill file lists differ.\n${fixCommands}\n`).toEqual(rootFiles);

    // The front door is a plugin variant since taskade/skills 0.9.9. The next test checks it.
    const changed = rootFiles.filter(
      (file) =>
        file !== frontDoor &&
        !readFileSync(join(repoRoot, 'skills', file)).equals(
          readFileSync(join(pluginDir, 'skills', file)),
        ),
    );
    expect(changed, `These skill files differ from the root copy.\n${fixCommands}\n`).toEqual([]);
  });

  it('names no skill that is left out', () => {
    const problems = filesIn(pluginDir).flatMap((file) => {
      const text = `${file}\n${readFileSync(join(pluginDir, file), 'utf8')}`;
      return leftOutSkills
        .filter((skill) => text.includes(skill))
        .map((skill) => `${file}: names ${skill}`);
    });
    expect(problems, `The plugin folder does not hold these skills.\n${fixCommands}\n`).toEqual([]);
  });

  it('holds the plugin variant of the front door, with no setup command', () => {
    const root = readFileSync(join(repoRoot, 'skills', frontDoor), 'utf8');
    const variant = readFileSync(join(pluginDir, 'skills', frontDoor), 'utf8');

    // The plugin holds the server and each skill, so its front door names no setup step.
    const found = setupText.filter((text) => variant.includes(text));
    expect(found, `The plugin copy of the front door holds setup text.\n${fixCommands}\n`).toEqual(
      [],
    );

    // Each other line is a line of the root copy, or the start of one (a sentence was removed).
    const rootLines = root.split('\n');
    const added = variant
      .split('\n')
      .filter((line) => line.trim() !== '' && !line.startsWith(variantParagraph))
      .filter((line) => !rootLines.some((rootLine) => rootLine.startsWith(line)));
    expect(added, `The plugin copy of the front door holds new text.\n${fixCommands}\n`).toEqual(
      [],
    );
    expect(variant.split(variantParagraph).length - 1).toBe(1);
  });

  it('holds the same .mcp.json, LICENSE and logo as the repo root', () => {
    const changed = copiedFiles.filter(
      (file) => !readFileSync(join(repoRoot, file)).equals(readFileSync(join(pluginDir, file))),
    );
    expect(changed, `These files differ from the root copy.\n${fixCommands}\n`).toEqual([]);
  });

  it('has the same manifest metadata as the root .claude-plugin/plugin.json', () => {
    const rootManifest = readManifest(repoRoot);
    const pluginManifest = readManifest(pluginDir);
    const changed = sharedManifestFields.filter(
      (field) => JSON.stringify(rootManifest[field]) !== JSON.stringify(pluginManifest[field]),
    );
    expect(
      changed,
      'These fields differ between .claude-plugin/plugin.json and plugins/taskade/.claude-plugin/plugin.json. Edit both files.',
    ).toEqual([]);
  });

  it('has the root description, without the promise of a skill that is left out', () => {
    const want = descriptionEdits.reduce(
      (text, [find, replace]) => text.replace(find, replace),
      String(readManifest(repoRoot).description),
    );
    expect(readManifest(pluginDir).description, `${fixCommands}\n`).toBe(want);
    expect(want).not.toMatch(/Taskade API|API skill/);
  });

  it('holds only file types that the Claude directory accepts', () => {
    const problems = walk(pluginDir).flatMap((entry) => {
      const name = basename(entry.path);
      if (entry.isSymlink) {
        return [`${entry.path}: symbolic link (commit a regular file)`];
      }
      if (entry.isDirectory) {
        const nested = entry.path !== '.claude-plugin' && name === '.claude-plugin';
        return nested || name === '.claude' ? [`${entry.path}: folder is not allowed`] : [];
      }
      if (
        entry.path.startsWith('.claude-plugin/') &&
        entry.path !== '.claude-plugin/plugin.json' &&
        !claudeIconFiles.has(entry.path)
      ) {
        return [`${entry.path}: .claude-plugin/ can hold only plugin.json and the icon`];
      }
      if (refusedFileNames.has(name)) {
        return [`${entry.path}: package manager file is not allowed`];
      }
      const extension = extname(name).toLowerCase();
      if (extension === '' ? name !== 'LICENSE' : !allowedExtensions.has(extension)) {
        return [`${entry.path}: file type is not allowed`];
      }
      return [];
    });
    expect(
      problems,
      'plugins/taskade/ can hold only Markdown, text, JSON, YAML, image files and LICENSE.',
    ).toEqual([]);
  });
});

describe('skills/ (the skill files that every host reads)', () => {
  it('gives each skill a name that matches its folder and a one-line description', () => {
    const skillsDir = join(repoRoot, 'skills');
    const problems = readdirSync(skillsDir)
      .filter((name) => lstatSync(join(skillsDir, name)).isDirectory())
      .sort()
      .flatMap((dir) => {
        const text = readFileSync(join(skillsDir, dir, 'SKILL.md'), 'utf8');
        const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(text);
        if (frontmatter == null) {
          return [`${dir}/SKILL.md: no frontmatter`];
        }
        const fields = new Map<string, string>();
        const lineProblems = frontmatter[1].split('\n').flatMap((line) => {
          const field = /^([a-z-]+): (.+)$/.exec(line);
          if (field == null) {
            return [`${dir}/SKILL.md: frontmatter line is not "key: value": ${line}`];
          }
          fields.set(field[1], field[2]);
          return [];
        });
        const name = fields.get('name');
        const description = fields.get('description') ?? '';
        return [
          ...lineProblems,
          ...(name === dir ? [] : [`${dir}/SKILL.md: name is ${name}, not ${dir}`]),
          ...(description.length >= 1 && description.length <= 1024 && !/^[>|]/.test(description)
            ? []
            : [`${dir}/SKILL.md: description must be one line of 1 to 1,024 characters`]),
        ];
      });
    expect(problems).toEqual([]);
  });

  it('puts ?prompt= only on https://www.taskade.com/create', () => {
    // /create is the only supported entry point for a request link: it fills in the request
    // and starts nothing. The manifests are in scope because their description strings are
    // public listing text.
    const files = [
      ...filesIn(join(repoRoot, 'skills')).map((file) => `skills/${file}`),
      'README.md',
      'plugins/taskade/README.md',
      ...manifestFiles,
    ];
    const problems = files.flatMap((file) =>
      promptUrlProblems(readFileSync(join(repoRoot, file), 'utf8')).map((url) => `${file}: ${url}`),
    );
    expect(problems).toEqual([]);
  });

  it('finds a prompt parameter on any URL other than /create', () => {
    expect(promptUrlProblems('`https://www.taskade.com/create?prompt=<request>`')).toEqual([]);
    expect(
      promptUrlProblems('new build `/create?prompt=`, never put `?prompt=` elsewhere'),
    ).toEqual([]);
    expect(
      promptUrlProblems('[Open the build](https://www.taskade.com/create?prompt=Build%20a%20CRM)'),
    ).toEqual([]);
    expect(promptUrlProblems('https://www.taskade.com/spaces/abc?prompt=hi')).toEqual([
      'https://www.taskade.com/spaces/abc?prompt=',
    ]);
    expect(promptUrlProblems('https://www.taskade.com/spaces/abc?x=1&prompt=hi')).toEqual([
      'https://www.taskade.com/spaces/abc?x=1&prompt=',
    ]);
    expect(promptUrlProblems('https://www.taskade.com/spaces/abc?x=1&amp;prompt=hi')).toEqual([
      'https://www.taskade.com/spaces/abc?x=1&amp;prompt=',
    ]);
    expect(promptUrlProblems('https://www.taskade.com/spaces/abc?x=1&amp;amp;prompt=hi')).toEqual([
      'https://www.taskade.com/spaces/abc?x=1&amp;amp;prompt=',
    ]);
    expect(promptUrlProblems('https://www.taskade.com/spaces/abc?Prompt=hi')).toEqual([
      'https://www.taskade.com/spaces/abc?Prompt=',
    ]);
  });
});
