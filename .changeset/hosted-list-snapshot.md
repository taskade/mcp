---
'@taskade/mcp-server': minor
---

In the default mode, a token problem no longer stops the package. A token problem is a missing token, a token under 10 characters, a control character in the token, or a token that the hosted server refuses (HTTP 401). The package writes the same message to stderr one time. Then it answers `initialize`, and lists the tools, the prompts and the resources of the hosted server from a copy that the package holds. Each `tools/call` returns the message as a tool error, and every other request fails with the message. The instructions of the server hold the message too. A directory scanner can thus read the hosted tool list with a placeholder token.

A valid token changes nothing: the package forwards each request to the hosted server, and does not use the copy. A network failure or an HTTP error other than 401 at the start still stops the package with the same message as before. Legacy mode (`--legacy`) does not change. A tool list in the default mode no longer proves that the token works. To test the token, call a tool such as `list_spaces`.
