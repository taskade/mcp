# @taskade/mcp-openapi-codegen

Generate MCP tools from any OpenAPI Schema in seconds.


## Usage

- Install `@taskade/mcp-openapi-codegen` and `@readme/openapi-parser` package:

```sh
npm install --save-dev @taskade/mcp-openapi-codegen @readme/openapi-parser
```

- Create a script to run the codegen:

```tsx
// scripts/generate-openapi-tools.ts

import { dereference } from '@readme/openapi-parser';
import { codegen } from '@taskade/mcp-openapi-codegen';


const document = await dereference('taskade-public.yaml');

await codegen({
  path: 'src/tools.generated.ts',
  document,
});
```

Then run `npx tsx scripts/generate-openapi-tools.ts`

> This will generate a new `tools.generated.ts` file in the `src/` folder.

- Link the generated tools with your MCP server:

```tsx
// src/server.ts
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { setupTools } from "./tools.generated.ts";

const server = new McpServer({
    name: 'taskade',
    version: '0.0.1',
    capabilities: {
        resources: {},
        tools: {},
    }
});

setupTools(server, {
    // 1. Base url for the openapi endpoints
    url: 'https://www.taskade.com/api/v1',
    // 2. Additional headers to include in all requests
    headers: {
        'X-HEADER': '123'
    },
    // 3. Override the default fetch method (you most likely need to install `node-fetch` since most MCP clients don't have the Node.js fetch method)
    // fetch: nodeFetch
});
```


That's it - you're all set!

### Normalizing responses

By default, all responses from APIs are returned to the LLM in text. But there may be situations where you might want to specify custom responses for certain endpoints. 

For example, you may want to include an additional text response alongside the JSON response of a specific API endpoint:

```tsx
setupTools(this, {
    // ... 
    normalizeResponse: {
        folderProjectsGet: (response) => {
            return {
                content: [
                    {
                        type: 'text',
                        text: JSON.stringify(response),
                    },
                    {
                        type: 'text',
                        text: 'The url to projects is in the format of: https://www.taskade.com/d/{projectId}. You should link all projects in the response to the user.',
                    },
                ],
            };
        },
    },
});
```

A success response with no body, for example a 204 No Content, reaches the handler as `null`. Without a handler, the tool result is the text `null`.

## Generate from a file or a URL

`generateMcpTools` reads an OpenAPI spec from a file or a URL, resolves its `$ref`s, and writes the tools. You do not need to load the spec yourself.

### Install

```sh
npm install @taskade/mcp-openapi-codegen
```

This installs the generator and its spec parser. The generated file imports `@modelcontextprotocol/sdk` and `zod` (version 3), so a project that runs the generated tools also needs:

```sh
npm install @modelcontextprotocol/sdk zod@3
```

### Generate the tools

```ts
// generate-mcp-tools.ts
import { generateMcpTools } from '@taskade/mcp-openapi-codegen';

await generateMcpTools({
  specPath: './openapi.yaml',
  outputPath: 'tools.generated.ts',
});
```

Run it with `npx tsx generate-mcp-tools.ts`. The snippet uses top-level `await`, so it runs in an ES module project (`"type": "module"` in `package.json`). In a CommonJS project, put the call inside an `async function main()` and call `main()`. `specPath` is a file path or an http(s) URL. A relative `specPath` or `outputPath` is resolved against the working directory. (`__dirname` exists only in a CommonJS project.) The generated setup function is named `registerTools`; set `exportName` to choose another name.

### Choose the operations

`allowOperations` takes a list of operation names:

```ts
await generateMcpTools({
  specPath: './openapi.yaml',
  outputPath: 'tools.generated.ts',
  allowOperations: ['listProjects', 'createProject', 'listTasks'],
});
```

or a function that receives the operation name, the HTTP method (in lower case) and the path:

```ts
await generateMcpTools({
  specPath: './openapi.yaml',
  outputPath: 'tools.generated.ts',
  allowOperations: (operationId, method, path) => method !== 'delete' && !path.startsWith('/admin'),
});
```

A list that names an operation the spec does not have is an error, so a typo does not drop a tool without notice.

The name of an operation is its `operationId`. Without one, it comes from the path: `GET /users/search` is `usersSearch`. `GET /users`, `POST /users` and `DELETE /users/{id}` are all `users`, so a list with `users` allows all three. To pick one of them, use a function and check the method.

Tools need names of their own. If a derived name is also the name of another allowed operation, the tool gets the path parameters and the method as well: `usersGet`, `usersPost` and `usersIdDelete`. `responseNormalizers` takes these names. If such a name is taken too, give the operation an `operationId`.

### Register the tools

```ts
// server.ts
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { registerTools } from './tools.generated.js';

const server = new McpServer({ name: 'my-api', version: '1.0.0' });

registerTools(server, {
  baseUrl: 'https://api.example.com',
  fetchFn: (url, init) =>
    fetch(url, {
      ...init,
      headers: { ...init?.headers, Authorization: `Bearer ${process.env.API_KEY}` },
    }),
});

await server.connect(new StdioServerTransport());
```

`baseUrl` and `fetchFn` are other names for `url` and `fetch`. Setting both names of one option to different values is an error.

### Change the response data

`responseNormalizers` changes the response data of an operation before the model reads it. The tool returns the result as JSON text:

```ts
registerTools(server, {
  baseUrl: 'https://api.example.com',
  responseNormalizers: {
    listProjects: (data) =>
      data.items.map((project) => ({ ...project, url: `https://app.example.com/projects/${project.id}` })),
  },
});
```

`normalizeResponse` (see above) returns a whole tool result instead. One operation can use only one of the two.

### Specs from a URL

A spec loaded from a URL may only use `$ref`s inside the same document. `generateMcpTools` refuses a `$ref` to another file or address before it writes anything, so a spec from a URL cannot pull a local file or another address into the generated code. For a spec split into several files, ask the API provider for a single-file spec. A `specPath` that is a local file resolves its `$ref`s from disk and the network, so use one only for a spec and references you trust.