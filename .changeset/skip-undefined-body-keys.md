---
'@taskade/mcp-openapi-codegen': patch
'@taskade/mcp-server': patch
---

Skip building request bodies on `GET`/`HEAD` operations and omit `undefined` input keys from request bodies in `prepareToolCallOperation`. Previously, an `undefined` optional parameter (or any non-path/non-query `null` value on `GET`/`HEAD`) left a key in `body`, causing `GET`/`HEAD` requests to attach `Content-Type: application/json` and a body that `fetch` rejects with `TypeError: Request with GET/HEAD method cannot have body`. Explicit `null` values remain in `POST`/`PUT`/`PATCH`/`DELETE` bodies. In the legacy mode of `@taskade/mcp-server`, JSON-RPC arguments over stdio never carry `undefined`, while direct TypeScript callers of `executeToolCall` or `prepareToolCallOperation` are protected.
