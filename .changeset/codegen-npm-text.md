---
'@taskade/mcp-openapi-codegen': patch
---

Publish the npm package text of #207. The package has a description and keywords. Version 0.0.10 had neither, so npm showed the first line of the README. `repository.directory` makes the npm page link to `packages/openapi-codegen`. The code does not change: the files in `dist/` and `src/runtime.ts` are the same as in 0.0.10.
