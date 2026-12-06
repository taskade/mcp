---
'@taskade/mcp-openapi-codegen': patch
'@taskade/mcp-server': patch
---

Add `generateMcpTools`, which reads an OpenAPI spec from a file or an http(s) URL, resolves its `$ref`s, and writes the tools. Its generated setup function is named `registerTools`.

- `allowOperations` takes a list of operation names, or a function that receives the operation name, the HTTP method and the path. A list that names an operation the spec does not have is an error. The function form of the `isActionsEnabled` option of `codegen` now also receives the method and the path.
- A spec loaded from a URL may only use `$ref`s inside the same document. A `$ref` to another file or address is an error, and nothing is written.
- The runtime accepts `baseUrl` and `fetchFn` as other names for `url` and `fetch`, and `responseNormalizers`, which change the response data of an operation and return it as JSON text. Setting both names of one option to different values, or naming one operation in both `normalizeResponse` and `responseNormalizers`, is an error.
- `@readme/openapi-parser` is now a dependency of the package. The generated file imports `@modelcontextprotocol/sdk` and `zod` (version 3); install them in a project that runs it.

In `@taskade/mcp-server`, the generated tool files carry the new runtime. No Taskade tool changes.
