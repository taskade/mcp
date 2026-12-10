---
'@taskade/mcp-openapi-codegen': patch
'@taskade/mcp-server': patch
---

Stop the generator from overflowing the stack on a self-referential or mutually recursive schema. `convertOpenApiSchemaToJsonSchema` now tracks the schemas on the current traversal path and emits an unconstrained schema (generated as `z.any()`) at a back edge, while a shared schema used in sibling positions still expands in full at each position. The server tool files were regenerated and are unchanged; no Taskade tool changes.
