---
'@taskade/mcp-server': patch
---

Reject non-ASCII characters in `TASKADE_API_KEY` as a `TokenError` before opening the hosted transport, so keys containing characters such as smart quotes, ellipses, or non-breaking spaces enter snapshot mode instead of failing with a misleading network error.
