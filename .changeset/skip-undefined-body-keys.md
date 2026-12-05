---
'@taskade/mcp-openapi-codegen': patch
'@taskade/mcp-server': patch
---

Skip `undefined` input keys when building request bodies in `prepareToolCallOperation`. Previously, an `undefined` optional parameter left a key in `body`, causing `GET`/`HEAD` requests to attach `Content-Type: application/json` and a `"{}"` body that `fetch` rejects with `TypeError: Request with GET/HEAD method cannot have body`. Explicit `null` values remain in the body. In the legacy mode of `@taskade/mcp-server`, JSON-RPC arguments over stdio never carry `undefined`, while direct TypeScript callers of `executeToolCall` or `prepareToolCallOperation` are protected.
