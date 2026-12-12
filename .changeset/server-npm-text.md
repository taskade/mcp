---
'@taskade/mcp-server': patch
---

Publish the npm package text of #207. The description has 250 characters, so npm shows all of it. The description of 1.0.2 had 308 characters, and npm cut it at 255. The package adds the keywords `codex`, `remote-mcp` and `grok-build`, and `repository.directory`, so the npm page links to `packages/server`. The README names Grok Build (formerly Cursor). The code does not change: `bin/cli.mjs` is the same as in 1.0.2.
