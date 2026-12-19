---
'@taskade/mcp-openapi-codegen': patch
'@taskade/mcp-server': patch
---

Reject a path parameter whose value is exactly `.` or `..`. `encodeURIComponent` leaves these two values as they are, and a URL parser reads them as dot segments, so the request could go to a path other than the operation's. `prepareToolCallOperation` now throws for such a value, and `executeToolCall` returns a failed tool result and sends no request. Other values that contain dots, such as `...` or `.env`, do not change. Run the codegen again to update a generated tools file.
