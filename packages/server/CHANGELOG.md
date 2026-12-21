# @taskade/mcp-server

## 1.1.0

### Minor Changes

- [#233](https://github.com/taskade/mcp/pull/233) [`1d64fce`](https://github.com/taskade/mcp/commit/1d64fce2db34f894af8dad9ca237ecf2ceedbb82) Thanks [@johnxie](https://github.com/johnxie)! - In the default mode, a token problem no longer stops the package. A token problem is a missing token, a token under 10 characters, a control character in the token, or a token that the hosted server refuses (HTTP 401). The package writes the same message to stderr one time. Then it answers `initialize`, and lists the tools, the prompts and the resources of the hosted server from a copy that the package holds. Each `tools/call` returns the message as a tool error, and every other request fails with the message. The instructions of the server hold the message too. A directory scanner can thus read the hosted tool list with a placeholder token.

  A valid token changes nothing: the package forwards each request to the hosted server, and does not use the copy. A network failure or an HTTP error other than 401 at the start still stops the package with the same message as before. Legacy mode (`--legacy`) does not change. A tool list in the default mode no longer proves that the token works. To test the token, call a tool such as `list_spaces`.

## 1.0.4

### Patch Changes

- [#218](https://github.com/taskade/mcp/pull/218) [`b00b17f`](https://github.com/taskade/mcp/commit/b00b17f27f4d1ae4adb96de5a83b29457e167a81) Thanks [@deanzaka](https://github.com/deanzaka)! - Say that on a Free workspace the calls of legacy mode (`--legacy`) count in the same daily limit of calls as the hosted server. The Taskade public API counts a call with a personal access token on a Free workspace in that limit. The note that the server adds to the hosted instructions in legacy mode, and both READMEs, now say so. The tools do not change.

- [#224](https://github.com/taskade/mcp/pull/224) [`0177f30`](https://github.com/taskade/mcp/commit/0177f30f9b22bfcc7593f79ee9a241f9cd4259dd) Thanks [@ZackaryLoevseth](https://github.com/ZackaryLoevseth)! - Reject a path parameter whose value is exactly `.` or `..`. `encodeURIComponent` leaves these two values as they are, and a URL parser reads them as dot segments, so the request could go to a path other than the operation's. `prepareToolCallOperation` now throws for such a value, and `executeToolCall` returns a failed tool result and sends no request. Other values that contain dots, such as `...` or `.env`, do not change. Run the codegen again to update a generated tools file.

## 1.0.3

### Patch Changes

- [#211](https://github.com/taskade/mcp/pull/211) [`4cff637`](https://github.com/taskade/mcp/commit/4cff6377855022fb1e8c0205b93ccf94f7bff69c) Thanks [@johnxie](https://github.com/johnxie)! - Publish the npm package text of #207. The description has 250 characters, so npm shows all of it. The description of 1.0.2 had 308 characters, and npm cut it at 255. The package adds the keywords `codex`, `remote-mcp` and `grok-build`, and `repository.directory`, so the npm page links to `packages/server`. The README names Grok Build (formerly Cursor). The code does not change: `bin/cli.mjs` is the same as in 1.0.2.

## 1.0.2

### Patch Changes

- [#193](https://github.com/taskade/mcp/pull/193) [`f44fbeb`](https://github.com/taskade/mcp/commit/f44fbebca6ab45684a662af2757213bf6df746c9) Thanks [@johnxie](https://github.com/johnxie)! - Say that the hosted Taskade MCP server works on every plan, Free included, with a daily call limit set by the plan. The npm description of the package no longer says that it needs a paid plan. The 401 message of the local package no longer says that a workspace tool needs a paid plan. No tool changes.

- [#178](https://github.com/taskade/mcp/pull/178) [`5d80536`](https://github.com/taskade/mcp/commit/5d805369757f87985f48fef30f7445e82e386b33) Thanks [@prodm93](https://github.com/prodm93)! - Add `generateMcpTools`, which reads an OpenAPI spec from a file or an http(s) URL, resolves its `$ref`s, and writes the tools. Its generated setup function is named `registerTools`.

  - `allowOperations` takes a list of operation names, or a function that receives the operation name, the HTTP method and the path. A list that names an operation the spec does not have is an error. The function form of the `isActionsEnabled` option of `codegen` now also receives the method and the path.
  - A spec loaded from a URL may only use `$ref`s inside the same document. A `$ref` to another file or address is an error, and nothing is written.
  - The runtime accepts `baseUrl` and `fetchFn` as other names for `url` and `fetch`, and `responseNormalizers`, which change the response data of an operation and return it as JSON text. Setting both names of one option to different values, or naming one operation in both `normalizeResponse` and `responseNormalizers`, is an error.
  - `@readme/openapi-parser` is now a dependency of the package. The generated file imports `@modelcontextprotocol/sdk` and `zod` (version 3); install them in a project that runs it.

  In `@taskade/mcp-server`, the generated tool files carry the new runtime. No Taskade tool changes.

- [#179](https://github.com/taskade/mcp/pull/179) [`c4e0606`](https://github.com/taskade/mcp/commit/c4e0606a6faa72399b8c47de1338fd593b3f3cd0) Thanks [@khoap1220-hue](https://github.com/khoap1220-hue)! - Preserve `nullable: true` on `anyOf`, `oneOf` and `enum` schemas in `convertOpenApiSchemaToJsonSchema`. Branching schemas now gain a `{ type: 'null' }` branch instead of a sibling `type: 'null'` that `json-schema-to-zod` ignored, and nullable enums append `null` to `enum` so generated Zod schemas accept `null`. Regenerate `tools.generated.ts` so `taskCreate` in legacy mode accepts `taskId: null`.

- [#172](https://github.com/taskade/mcp/pull/172) [`a9bd79b`](https://github.com/taskade/mcp/commit/a9bd79b663ae2b3a44a20f63b4ea0f0ec6b4abb8) Thanks [@ghorhh-coder](https://github.com/ghorhh-coder)! - Skip building request bodies on `GET`/`HEAD` operations and omit `undefined` input keys from request bodies in `prepareToolCallOperation`. Previously, an `undefined` optional parameter (or any non-path/non-query `null` value on `GET`/`HEAD`) left a key in `body`, causing `GET`/`HEAD` requests to attach `Content-Type: application/json` and a body that `fetch` rejects with `TypeError: Request with GET/HEAD method cannot have body`. Explicit `null` values remain in `POST`/`PUT`/`PATCH`/`DELETE` bodies. In the legacy mode of `@taskade/mcp-server`, JSON-RPC arguments over stdio never carry `undefined`, while direct TypeScript callers of `executeToolCall` or `prepareToolCallOperation` are protected.

## 1.0.1

### Patch Changes

- [#173](https://github.com/taskade/mcp/pull/173) [`8b41576`](https://github.com/taskade/mcp/commit/8b415769cb2bffbf93732d3a23095955f7617e37) Thanks [@johnxie](https://github.com/johnxie)! - The npm package now has a plain-text description, so npm and the directories that read npm show it with no Markdown.

## 1.0.0

### Major Changes

- [#155](https://github.com/taskade/mcp/pull/155) [`6348399`](https://github.com/taskade/mcp/commit/6348399bc980b4ddbe57d59b855df57e7f780cc0) Thanks [@johnxie](https://github.com/johnxie)! - The package now forwards to the hosted Taskade MCP server by default. It connects to `https://www.taskade.com/mcp` with `TASKADE_API_KEY` as a Bearer token, and serves the hosted tools with their names, titles, annotations, schemas, results and errors. It also passes through the instructions, resources and prompts of the hosted server, and the notifications that a list changed. It does not pass through progress notifications, log messages, resource subscriptions, or the roots, sampling and elicitation capabilities of the client. The default mode needs a paid Taskade plan, as the hosted server does. At each start, the package writes one line about `--legacy` to stderr, and adds one sentence about it after the hosted instructions.

  A client config with `npx -y @taskade/mcp-server` and no version gets this version at the next start of the client. To keep the behavior of version 0.2.1 with no other change, use `@taskade/mcp-server@0.2.1`.

  This is a breaking change for a prompt, skill or script that names a tool of version 0.2, for example `workspacesGet` (now `list_spaces`) or `promptAgent` (now `prompt_agent`). Start the package with `--legacy`, or set `TASKADE_MCP_LEGACY=1`, to get the 66 tools of version 0.2 with the same names and the same API calls, on any plan. Legacy mode stays for one major version.

  A token that the hosted server refuses (HTTP 401) stops the package with one message. It says that the token is wrong or revoked, and tells how to create a token. The plan does not cause a 401: a token of a Free account signs in, and each workspace tool then answers that the workspace needs a paid plan. A network failure or an HTTP error at the start stops the package with one message that names `--legacy` too. In the default mode, every start failure, also a missing or short token, goes to stderr and is the error of the `initialize` request. Legacy mode writes it only to stderr, as before. The package removes the whitespace around the token, as version 0.2 did. A control character that is still in the token, for example a line break inside it, stops the package before any request. No message holds the token. `TASKADE_MCP_URL` points the package at a mock for a test. It accepts only `https://www.taskade.com`, or `127.0.0.1`, `localhost` and `[::1]`.

### Patch Changes

- [#164](https://github.com/taskade/mcp/pull/164) [`c05aff4`](https://github.com/taskade/mcp/commit/c05aff4614fc7bff5f227ed13913e6078250569c) Thanks [@1yakub](https://github.com/1yakub)! - Return `null` for a 2xx response with no body, for example a 204 No Content, instead of a failed tool result ("Unexpected end of JSON input"). The tool result is the text `null`, and a `normalizeResponse` handler gets `null`. The runtime now reads a 2xx body with `response.text()`, so a custom `fetch` must return a response with `text()`, as the error path already needs. Run the codegen again to update a generated tools file. In the legacy mode of `@taskade/mcp-server`, no Taskade tool result changes, because the v1 and v2 specs declare a JSON body for each enabled operation.

- [#171](https://github.com/taskade/mcp/pull/171) [`7285137`](https://github.com/taskade/mcp/commit/7285137df85b9e63c3cd761b24691812e61ba1dc) Thanks [@johnxie](https://github.com/johnxie)! - The npm package now holds the MIT `LICENSE` file.

## 0.2.1

### Patch Changes

- [#141](https://github.com/taskade/mcp/pull/141) [`dde7275`](https://github.com/taskade/mcp/commit/dde7275bb6f8187b610583c34b4aa92b0795d20f) Thanks [@johnxie](https://github.com/johnxie)! - Send the description of each OpenAPI parameter and a top-level `title` for each tool.

  - The codegen now copies the `description` of an OpenAPI Parameter Object into the tool input schema. Before, it read only the parameter `schema` and dropped the description.
  - The generated code now calls `.update({ title })` on the tool that `server.tool()` returns, so `tools/list` returns the action title as a top-level `title`, as the MCP specification defines it. The title stays in `annotations.title` too. The generated code needs `@modelcontextprotocol/sdk` 1.13.0 or later.
  - A new action option, `parameterDescriptions`, describes the parameters that the spec does not describe. A spec description always wins.
  - The server describes its id, page and limit parameters, and pins the version of `@taskade/mcp-server` in the Dockerfile. `yarn changeset:version` updates the pin for each release.

  No tool name, tool description, input type or required list changes.

## 0.2.0

### Minor Changes

- [#130](https://github.com/taskade/mcp/pull/130) [`fae1a6d`](https://github.com/taskade/mcp/commit/fae1a6d1ce9b674e9a1fb4ce1e2ba7e8e08a5be4) Thanks [@johnxie](https://github.com/johnxie)! - Add four tools from the Taskade API v2: `listTasks`, `createTask`, `setTaskFieldValue` and `renameProject`. The package now serves 66 tools (57 v1 and 9 v2). `setTaskFieldValue` writes text, number, Select and date fields. The v1 `taskFieldValuePut` takes no date. `renameProject` has no v1 tool. Every v1 tool name stays. The v2 snapshot comes from the live spec of 2026-11-13. With it, `getConversation` takes an optional `includeTranscript`, and the descriptions of `subscribeWebhook` and `unsubscribeWebhook` carry the deprecation note of the API.

## 0.1.4

### Patch Changes

- [#107](https://github.com/taskade/mcp/pull/107) [`e52857e`](https://github.com/taskade/mcp/commit/e52857e64f132dd84f86b9f00a4a9c769a8bf58e) Thanks [@johnxie](https://github.com/johnxie)! - Bundle `@modelcontextprotocol/sdk` 1.32.1 (was 1.12.1) with one copy of zod (3.25.28). The server accepts MCP protocol versions up to `2025-11-25`. A tool call with invalid arguments, or with an unknown tool name, now returns a tool result with `isError: true` instead of a JSON-RPC error, so the model can read the message and correct the call. The tool names and their order do not change. The `initialize` response no longer echoes an unused `capabilities` object inside `serverInfo`.

- [#101](https://github.com/taskade/mcp/pull/101) [`2b38849`](https://github.com/taskade/mcp/commit/2b38849ed52ead83c8fffd296f257d60847c4da7) Thanks [@johnxie](https://github.com/johnxie)! - Send `User-Agent: taskade-mcp-server/<version>` on every Taskade API request, v1 and v2. The server identifies itself, so the Taskade team can measure the usage of this package and debug its requests. The header holds no user data. Requests used the generic `node-fetch` value before.

## 0.1.3

### Patch Changes

- [#96](https://github.com/taskade/mcp/pull/96) [`de335b7`](https://github.com/taskade/mcp/commit/de335b76df3e110f30827196aea7fb4441edf893) Thanks [@johnxie](https://github.com/johnxie)! - Install no runtime dependencies. `bin/cli.mjs` already bundles the MCP SDK, `node-fetch` and `zod`, so these packages and `mcp-proxy` move to `devDependencies`. `npx @taskade/mcp-server` now installs 1 package instead of 120. The README no longer documents a `--http` mode, because the package runs over stdio only.

- [#93](https://github.com/taskade/mcp/pull/93) [`f57337c`](https://github.com/taskade/mcp/commit/f57337c6caa08f9b60215a86339eefd2c3c8a888) Thanks [@johnxie](https://github.com/johnxie)! - Correct the MCP tool hints: the v2 conversation reads are read-only, `unsubscribeWebhook` and the PUT/PATCH tools that replace a value are destructive, and `promptAgent` is destructive and open-world. Claude now runs the reads without a confirmation and asks before the overwrites.

## 0.1.2

### Patch Changes

- [#68](https://github.com/taskade/mcp/pull/68) [`cd2a4d7`](https://github.com/taskade/mcp/commit/cd2a4d76aba68a426581ab96ee95db5f68b4aee6) Thanks [@johnxie](https://github.com/johnxie)! - MCP clients now see the real package version (was hardcoded 0.0.3). Releasing also publishes the canonical package README stub (#64) and corrected API-token link (#61) to npm.

- [#66](https://github.com/taskade/mcp/pull/66) [`4294c28`](https://github.com/taskade/mcp/commit/4294c288a771730ae284c6f7a89dd73ab5420969) Thanks [@johnxie](https://github.com/johnxie)! - Task and workspace tool results now include canonical Taskade URL hints (task node deep links, space and subspace URLs).

- [#69](https://github.com/taskade/mcp/pull/69) [`0ea4b4a`](https://github.com/taskade/mcp/commit/0ea4b4a41cd60724e25743b3b9fbd0982bed36dc) Thanks [@johnxie](https://github.com/johnxie)! - Generated tools now carry the full MCP annotation set: derived idempotentHint and openWorldHint:false alongside readOnly/destructive hints; per-action overrides supported.

## 0.1.1

### Patch Changes

- [#58](https://github.com/taskade/mcp/pull/58) [`34e978d`](https://github.com/taskade/mcp/commit/34e978d198da792a7bee98ab53938f16662ed0c4) Thanks [@johnxie](https://github.com/johnxie)! - Surface API errors instead of returning them as successful tool results. The runtime now
  checks `response.ok`: a non-2xx response (401/403/422/5xx) or a network failure comes back
  as an `isError` tool result carrying the status and body, rather than the error payload
  being handed to the model as if the call had succeeded. Applies to all generated tools
  (v1 + v2); the 2xx path and the `normalizeResponse` handlers are unchanged.

## 0.1.0

### Minor Changes

- [#55](https://github.com/taskade/mcp/pull/55) [`f4c9cf5`](https://github.com/taskade/mcp/commit/f4c9cf55c269d5fd5cc1c2d42317e5c84816af95) Thanks [@johnxie](https://github.com/johnxie)! - Add a Taskade API **v2** tool layer alongside the existing v1 tools (additive — v1's
  57 tools are unchanged). Exposes the highest-value capabilities v1 lacks: **agent chat**
  (`promptAgent`, `listConversations`, `getConversation`) and **webhooks**
  (`subscribeWebhook`, `unsubscribeWebhook`). The codegen gains an `exportName` option so
  the second tool set (`setupToolsV2`) can be registered next to the first. v2 is beta;
  the enabled set will grow as it stabilizes.

## 0.0.4

### Patch Changes

- [#44](https://github.com/taskade/mcp/pull/44) [`ff6a9da`](https://github.com/taskade/mcp/commit/ff6a9da911f0879557c74ee594e9f1d9a1d94067) Thanks [@johnxie](https://github.com/johnxie)! - Add MCP tool annotations to every generated tool: a human-friendly `title`
  (from the humanized action map) plus `readOnlyHint`/`destructiveHint` derived
  from each operation's HTTP method (GET/HEAD → read-only, DELETE → destructive).
  Improves client UX/safety display and is a prerequisite for connector directories.

## 0.0.3

### Patch Changes

- [`6b1ba50`](https://github.com/taskade/mcp/commit/6b1ba50acd2a5a2c64c37863432fe1cd1ad08d68) Thanks [@prevwong](https://github.com/prevwong)! - Temporary fix for openapi codegen

## 0.0.2

### Patch Changes

- [#23](https://github.com/taskade/mcp/pull/23) [`f479260`](https://github.com/taskade/mcp/commit/f47926029866f724c7702251d95e9f2f451e4698) Thanks [@johnxie](https://github.com/johnxie)! - Add mcpName field, registry configs, Glama metadata, and n8n examples

## 0.0.1

### Patch Changes

- [`60fed52`](https://github.com/taskade/mcp/commit/60fed52b6b285eae0678ee85c6d91ac308fa195a) Thanks [@prevwong](https://github.com/prevwong)! - Init NPM
