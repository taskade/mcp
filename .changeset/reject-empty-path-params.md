---
'@taskade/mcp-openapi-codegen': patch
'@taskade/mcp-server': patch
---

Reject an empty path parameter (`""`, `null`, or `undefined`). Substituting an empty value drops the segment from the URL (for example `/projects/p1/tasks/` or `/projects//tasks/t1`), so the request can hit a different path than the operation's. `prepareToolCallOperation` now throws for an empty path parameter, and `executeToolCall` returns a failed tool result and sends no request. Non-empty values such as `0` or whitespace strings do not change. Run the codegen again to update a generated tools file.
