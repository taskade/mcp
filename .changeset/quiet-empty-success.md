---
'@taskade/mcp-openapi-codegen': patch
'@taskade/mcp-server': patch
---

Return `null` for a 2xx response with no body, for example a 204 No Content, instead of a failed tool result ("Unexpected end of JSON input"). The tool result is the text `null`, and a `normalizeResponse` handler gets `null`. The runtime now reads a 2xx body with `response.text()`, so a custom `fetch` must return a response with `text()`, as the error path already needs. Run the codegen again to update a generated tools file. In the legacy mode of `@taskade/mcp-server`, no Taskade tool result changes, because the v1 and v2 specs declare a JSON body for each enabled operation.
