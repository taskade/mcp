# @taskade/mcp-openapi-codegen

## 0.0.12

### Patch Changes

- [#224](https://github.com/taskade/mcp/pull/224) [`0177f30`](https://github.com/taskade/mcp/commit/0177f30f9b22bfcc7593f79ee9a241f9cd4259dd) Thanks [@ZackaryLoevseth](https://github.com/ZackaryLoevseth)! - Reject a path parameter whose value is exactly `.` or `..`. `encodeURIComponent` leaves these two values as they are, and a URL parser reads them as dot segments, so the request could go to a path other than the operation's. `prepareToolCallOperation` now throws for such a value, and `executeToolCall` returns a failed tool result and sends no request. Other values that contain dots, such as `...` or `.env`, do not change. Run the codegen again to update a generated tools file.

## 0.0.11

### Patch Changes

- [#211](https://github.com/taskade/mcp/pull/211) [`4cff637`](https://github.com/taskade/mcp/commit/4cff6377855022fb1e8c0205b93ccf94f7bff69c) Thanks [@johnxie](https://github.com/johnxie)! - Publish the npm package text of #207. The package has a description and keywords. Version 0.0.10 had neither, so npm showed the first line of the README. `repository.directory` makes the npm page link to `packages/openapi-codegen`. The code does not change: the files in `dist/` and `src/runtime.ts` are the same as in 0.0.10.

## 0.0.10

### Patch Changes

- [#178](https://github.com/taskade/mcp/pull/178) [`5d80536`](https://github.com/taskade/mcp/commit/5d805369757f87985f48fef30f7445e82e386b33) Thanks [@prodm93](https://github.com/prodm93)! - Add `generateMcpTools`, which reads an OpenAPI spec from a file or an http(s) URL, resolves its `$ref`s, and writes the tools. Its generated setup function is named `registerTools`.

  - `allowOperations` takes a list of operation names, or a function that receives the operation name, the HTTP method and the path. A list that names an operation the spec does not have is an error. The function form of the `isActionsEnabled` option of `codegen` now also receives the method and the path.
  - A spec loaded from a URL may only use `$ref`s inside the same document. A `$ref` to another file or address is an error, and nothing is written.
  - The runtime accepts `baseUrl` and `fetchFn` as other names for `url` and `fetch`, and `responseNormalizers`, which change the response data of an operation and return it as JSON text. Setting both names of one option to different values, or naming one operation in both `normalizeResponse` and `responseNormalizers`, is an error.
  - `@readme/openapi-parser` is now a dependency of the package. The generated file imports `@modelcontextprotocol/sdk` and `zod` (version 3); install them in a project that runs it.

  In `@taskade/mcp-server`, the generated tool files carry the new runtime. No Taskade tool changes.

- [#179](https://github.com/taskade/mcp/pull/179) [`c4e0606`](https://github.com/taskade/mcp/commit/c4e0606a6faa72399b8c47de1338fd593b3f3cd0) Thanks [@khoap1220-hue](https://github.com/khoap1220-hue)! - Preserve `nullable: true` on `anyOf`, `oneOf` and `enum` schemas in `convertOpenApiSchemaToJsonSchema`. Branching schemas now gain a `{ type: 'null' }` branch instead of a sibling `type: 'null'` that `json-schema-to-zod` ignored, and nullable enums append `null` to `enum` so generated Zod schemas accept `null`. Regenerate `tools.generated.ts` so `taskCreate` in legacy mode accepts `taskId: null`.

- [#172](https://github.com/taskade/mcp/pull/172) [`a9bd79b`](https://github.com/taskade/mcp/commit/a9bd79b663ae2b3a44a20f63b4ea0f0ec6b4abb8) Thanks [@ghorhh-coder](https://github.com/ghorhh-coder)! - Skip building request bodies on `GET`/`HEAD` operations and omit `undefined` input keys from request bodies in `prepareToolCallOperation`. Previously, an `undefined` optional parameter (or any non-path/non-query `null` value on `GET`/`HEAD`) left a key in `body`, causing `GET`/`HEAD` requests to attach `Content-Type: application/json` and a body that `fetch` rejects with `TypeError: Request with GET/HEAD method cannot have body`. Explicit `null` values remain in `POST`/`PUT`/`PATCH`/`DELETE` bodies. In the legacy mode of `@taskade/mcp-server`, JSON-RPC arguments over stdio never carry `undefined`, while direct TypeScript callers of `executeToolCall` or `prepareToolCallOperation` are protected.

## 0.0.9

### Patch Changes

- [#164](https://github.com/taskade/mcp/pull/164) [`c05aff4`](https://github.com/taskade/mcp/commit/c05aff4614fc7bff5f227ed13913e6078250569c) Thanks [@1yakub](https://github.com/1yakub)! - Return `null` for a 2xx response with no body, for example a 204 No Content, instead of a failed tool result ("Unexpected end of JSON input"). The tool result is the text `null`, and a `normalizeResponse` handler gets `null`. The runtime now reads a 2xx body with `response.text()`, so a custom `fetch` must return a response with `text()`, as the error path already needs. Run the codegen again to update a generated tools file. In the legacy mode of `@taskade/mcp-server`, no Taskade tool result changes, because the v1 and v2 specs declare a JSON body for each enabled operation.

## 0.0.8

### Patch Changes

- [#137](https://github.com/taskade/mcp/pull/137) [`ccefa6f`](https://github.com/taskade/mcp/commit/ccefa6f9e5384e2acfaa7267c9189174bc45a505) Thanks [@iyuzhang](https://github.com/iyuzhang)! - Escape tool descriptions when generating TypeScript so quotes, newlines and backslashes preserve their original values.

- [#140](https://github.com/taskade/mcp/pull/140) [`68afb53`](https://github.com/taskade/mcp/commit/68afb53ca3ef2316d3b2bccf38261b25caa71fab) Thanks [@iyuzhang](https://github.com/iyuzhang)! - Inherit path-level OpenAPI parameters and let operation-level parameters override matching names and locations.

- [#141](https://github.com/taskade/mcp/pull/141) [`dde7275`](https://github.com/taskade/mcp/commit/dde7275bb6f8187b610583c34b4aa92b0795d20f) Thanks [@johnxie](https://github.com/johnxie)! - Send the description of each OpenAPI parameter and a top-level `title` for each tool.

  - The codegen now copies the `description` of an OpenAPI Parameter Object into the tool input schema. Before, it read only the parameter `schema` and dropped the description.
  - The generated code now calls `.update({ title })` on the tool that `server.tool()` returns, so `tools/list` returns the action title as a top-level `title`, as the MCP specification defines it. The title stays in `annotations.title` too. The generated code needs `@modelcontextprotocol/sdk` 1.13.0 or later.
  - A new action option, `parameterDescriptions`, describes the parameters that the spec does not describe. A spec description always wins.
  - The server describes its id, page and limit parameters, and pins the version of `@taskade/mcp-server` in the Dockerfile. `yarn changeset:version` updates the pin for each release.

  No tool name, tool description, input type or required list changes.

## 0.0.7

### Patch Changes

- [#97](https://github.com/taskade/mcp/pull/97) [`b3e161f`](https://github.com/taskade/mcp/commit/b3e161f104bc761634b7c209bcb29326ff542006) Thanks [@johnxie](https://github.com/johnxie)! - Publish built JavaScript and type declarations from `dist/`, and list the runtime imports (`json-schema-to-zod`, `prettier`, `openapi-types`) in `dependencies`. `import { codegen } from '@taskade/mcp-openapi-codegen'` now works after `npm install`. The package no longer ships its test files or `tsconfig.json`.

## 0.0.6

### Patch Changes

- [#69](https://github.com/taskade/mcp/pull/69) [`0ea4b4a`](https://github.com/taskade/mcp/commit/0ea4b4a41cd60724e25743b3b9fbd0982bed36dc) Thanks [@johnxie](https://github.com/johnxie)! - Generated tools now carry the full MCP annotation set: derived idempotentHint and openWorldHint:false alongside readOnly/destructive hints; per-action overrides supported.

## 0.0.5

### Patch Changes

- [#58](https://github.com/taskade/mcp/pull/58) [`34e978d`](https://github.com/taskade/mcp/commit/34e978d198da792a7bee98ab53938f16662ed0c4) Thanks [@johnxie](https://github.com/johnxie)! - Surface API errors instead of returning them as successful tool results. The runtime now
  checks `response.ok`: a non-2xx response (401/403/422/5xx) or a network failure comes back
  as an `isError` tool result carrying the status and body, rather than the error payload
  being handed to the model as if the call had succeeded. Applies to all generated tools
  (v1 + v2); the 2xx path and the `normalizeResponse` handlers are unchanged.

## 0.0.4

### Patch Changes

- [#53](https://github.com/taskade/mcp/pull/53) [`93017a7`](https://github.com/taskade/mcp/commit/93017a77cca91b57b7518648f2dd21010ef9ca7d) Thanks [@johnxie](https://github.com/johnxie)! - Derive a camelCase tool name from an operation's path when the OpenAPI spec omits
  `operationId` (and fall back to `summary` for the description). Enables generating
  tools from specs like Taskade API v2's flat RPC routes (`POST /promptAgent`). Specs
  that provide `operationId` (e.g. Taskade v1) are unaffected.

- [#55](https://github.com/taskade/mcp/pull/55) [`f4c9cf5`](https://github.com/taskade/mcp/commit/f4c9cf55c269d5fd5cc1c2d42317e5c84816af95) Thanks [@johnxie](https://github.com/johnxie)! - Add a Taskade API **v2** tool layer alongside the existing v1 tools (additive — v1's
  57 tools are unchanged). Exposes the highest-value capabilities v1 lacks: **agent chat**
  (`promptAgent`, `listConversations`, `getConversation`) and **webhooks**
  (`subscribeWebhook`, `unsubscribeWebhook`). The codegen gains an `exportName` option so
  the second tool set (`setupToolsV2`) can be registered next to the first. v2 is beta;
  the enabled set will grow as it stabilizes.

## 0.0.3

### Patch Changes

- [#44](https://github.com/taskade/mcp/pull/44) [`ff6a9da`](https://github.com/taskade/mcp/commit/ff6a9da911f0879557c74ee594e9f1d9a1d94067) Thanks [@johnxie](https://github.com/johnxie)! - Add MCP tool annotations to every generated tool: a human-friendly `title`
  (from the humanized action map) plus `readOnlyHint`/`destructiveHint` derived
  from each operation's HTTP method (GET/HEAD → read-only, DELETE → destructive).
  Improves client UX/safety display and is a prerequisite for connector directories.

## 0.0.2

### Patch Changes

- [`6b1ba50`](https://github.com/taskade/mcp/commit/6b1ba50acd2a5a2c64c37863432fe1cd1ad08d68) Thanks [@prevwong](https://github.com/prevwong)! - Temporary fix for openapi codegen

## 0.0.1

### Patch Changes

- [`60fed52`](https://github.com/taskade/mcp/commit/60fed52b6b285eae0678ee85c6d91ac308fa195a) Thanks [@prevwong](https://github.com/prevwong)! - Init NPM
