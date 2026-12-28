---
'@taskade/mcp-openapi-codegen': patch
---

Generate a working server when an operation without an `operationId` derives the name of another one. `GET /users`, `POST /users` and `DELETE /users/{id}` were all named `users`, and the server stopped at startup with "Tool users is already registered". Their tools are now `usersGet`, `usersPost` and `usersIdDelete`. Every other tool keeps its name.
