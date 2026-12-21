# Contributing

Thank you for considering to contribute to Taskade's MCP initiative.

If you are interested in proposing a new feature or have found a bug that you'd like to fix, please file a new [issue](https://github.com/taskade/mcp/issues).

# Setup

## Prerequisite

The codebase uses `node >= 20.0.0` and `yarn`. You will need to have these installed on your machine to setup the project correctly.

## Install

Run `yarn install` in the root folder of the project to install all dependencies required by all packages and applications in the monorepo.


## Plugin folders

The Claude plugin directory reads only `plugins/taskade/`. Codex, Cursor, Gemini CLI, Copilot CLI, `npx skills add` and `claude plugin marketplace add taskade/mcp` read the root files (`.claude-plugin/`, `.mcp.json`, `skills/`).

[taskade/skills](https://github.com/taskade/skills) is the one source of the skills. Send every skill change there, as an issue or a pull request. Do not edit `skills/` or `plugins/taskade/skills/` here. These two folders are a generated copy, and the next sync replaces a change in them. For each release, the script `scripts/sync-mcp.sh` of taskade/skills writes these files here, and a pull request brings them in:

- `skills/` and `plugins/taskade/skills/`
- `plugins/taskade/README.md`
- `.mcp.json` and `assets/logo.png`, at the root and in `plugins/taskade/`
- The plugin version in each manifest, and the description of the Claude Code, Cursor and Codex manifests and of the Claude Code marketplace

The other fields of the manifests and `LICENSE` belong to this repository. In each sync pull request, write the release notes of the new version in `publication.release_notes` of `plugin.json`, and update the `interface` text of `plugin.json` when the skills change what the plugin does. The script prints these fields at the end of each run. When you edit `LICENSE` or a field that both `.claude-plugin/plugin.json` files hold, edit both copies. `yarn test` fails when the copies differ.

## Hosted tool table

The section "Hosted tools" of `README.md` lists the tools of the hosted server `https://www.taskade.com/mcp` in a table between the markers `<!-- hosted-tools:start -->` and `<!-- hosted-tools:end -->`. `hosted-tools.json` is a snapshot of the same tool list. It holds each tool name, and the title and the read or write mark when they are known.

- `yarn hosted-tools:check` fails when the table and the snapshot do not hold the same tools, or when a tool is in the wrong column. It uses no network. CI runs it.
- `yarn hosted-tools:sync` fetches the public tool list file `https://www.taskade.com/.well-known/mcp/tools.json`, writes the snapshot, and writes the table from it. The table keeps its rows and its text. A new tool goes to the row "Other". When the file does not answer 200 with the expected shape, the script changes nothing.
- Until that file is available, edit the snapshot and the table by hand, then run `yarn hosted-tools:check`. Keep the tools of the snapshot sorted by name, and set `count` to the number of tools.

## Hosted list snapshot

`packages/server/src/hosted-snapshot.json` is a copy of the `tools/list`, `prompts/list` and `resources/list` answers of the hosted server. The build puts it into `bin/cli.mjs`. In the default mode, the package serves these lists when it has no token that the hosted server accepts. With a valid token, the package does not use the file.

- `yarn hosted-snapshot:sync` reads the three lists from the hosted server and writes the file. It needs a personal access token in `TASKADE_API_KEY`, and sends one request for each list. The lists are the same for every account and every plan. The script writes the token nowhere. It sorts the keys of each object, and it keeps the order of each list.
- The script changes nothing when a list holds an email address, a URL on a host other than `www.taskade.com` and `json-schema.org`, or text in the shape of a token or of an account id. Read the diff before you commit it, because the file goes into the public npm package.
- `yarn test` fails when the tools of the file and of `hosted-tools.json` do not have the same names, titles and hints. It uses no network and no token. When it fails after `yarn hosted-tools:sync`, run `yarn hosted-snapshot:sync`, and add a changeset.

## MCP Registry entry

`packages/server/server.json` is the entry of `io.github.taskade/mcp-server` in the official MCP Registry. The workflow `publish-mcp-registry.yml` publishes it when a release pushes a `@taskade/mcp-server@<version>` tag.

- The `version` in the committed `server.json` is not the published version. The workflow writes the version of `packages/server/package.json` into the file before it publishes. The published version is at `https://registry.modelcontextprotocol.io/v0.1/servers/io.github.taskade%2Fmcp-server/versions/latest`.
- A change to the `title`, the `description` or the `remotes` of `server.json` reaches the registry with the next release of `@taskade/mcp-server`.
- The registry accepts a `description` of 100 characters at most.

## API spec snapshots

`packages/server/taskade-public.yaml` (REST API v1) and `packages/server/taskade-public.v2.json` (Action API v2) are snapshots of the public Taskade API specs. `yarn build` generates the legacy tools from them, in `packages/server/src/tools.generated.ts` and `packages/server/src/tools.v2.generated.ts`. A snapshot can be older than the live spec. For the current API, read the live spec: `https://www.taskade.com/api/documentation/v1/json` or `https://www.taskade.com/api/documentation/v2/json`.

To refresh a snapshot:

1. Run `yarn workspace @taskade/mcp-server fetch:openapi` (v1) or `yarn workspace @taskade/mcp-server fetch:openapi:v2` (v2).
2. Run `yarn build`, then `yarn test`.
3. Read the diff of the generated files. A change there is a change to the legacy tools.
4. Commit the snapshot and the generated files together, and add a changeset.

## Pull requests

We use Changesets to track and publish new releases.

Therefore, when you submit a change that affects functionality (ie: fixes a bug or adds a new feature) to one of the packages (in the `/packages/` folder), then you will need to create a new Changeset by running the following command:

```bash
yarn changeset
```
