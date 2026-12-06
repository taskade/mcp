---
'@taskade/mcp-openapi-codegen': patch
'@taskade/mcp-server': patch
---

Preserve `nullable: true` on `anyOf`, `oneOf` and `enum` schemas in `convertOpenApiSchemaToJsonSchema`. Branching schemas now gain a `{ type: 'null' }` branch instead of a sibling `type: 'null'` that `json-schema-to-zod` ignored, and nullable enums append `null` to `enum` so generated Zod schemas accept `null`. Regenerate `tools.generated.ts` so `taskCreate` in legacy mode accepts `taskId: null`.
