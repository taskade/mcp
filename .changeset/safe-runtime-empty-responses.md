---
'@taskade/mcp-openapi-codegen': patch
'@taskade/mcp-server': patch
---

Skip `undefined` input keys when building request bodies and handle empty or plain-text 2xx responses without failing JSON parsing.
