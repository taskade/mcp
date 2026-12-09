# Taskade MCP Server — Integration Examples

Ready-to-use templates for connecting Taskade MCP Server to popular AI and automation platforms.

## n8n

Import [`n8n-taskade-mcp-workflow.json`](./n8n-taskade-mcp-workflow.json) into n8n to create an AI agent with access to the Taskade tools. By default, `npx -y @taskade/mcp-server` serves the tools of the hosted Taskade MCP server, which work on every Taskade plan, Free included. To get the tools of version 0.2, add `--legacy` to the arguments of the Taskade MCP node: `-y @taskade/mcp-server --legacy`.

### Prerequisites

1. Install the [n8n MCP Client](https://www.npmjs.com/package/n8n-nodes-mcp) community node
2. Set `N8N_COMMUNITY_PACKAGES_ALLOW_TOOL_USAGE=true` in your n8n environment
3. Create a Taskade personal access token in [Settings > API](https://www.taskade.com/settings/api)

### Setup

1. In n8n, go to **Settings > Community Nodes > Install** and add `n8n-nodes-mcp`
2. Import the workflow JSON via **Workflow > Import from File**
3. Replace `YOUR_TASKADE_API_KEY` in the Taskade MCP node with your actual API key
4. Configure your OpenAI (or other LLM) credentials
5. Activate the workflow

### What you can do

Ask the AI agent natural language questions like:

- "Show me all my projects in Taskade"
- "Create a new project called Q1 Planning with tasks for each team"
- "What tasks are overdue?"
- "Create an AI agent that monitors project deadlines"

> **Note:** The published `@taskade/mcp-server` CLI runs over **stdio** only. Configure the n8n MCP Client node with the command `npx -y @taskade/mcp-server` and a `TASKADE_API_KEY` environment variable. The published CLI does **not** support the `--http` and `--token` flags.
>
> To connect over HTTP, use the hosted server at `https://www.taskade.com/mcp` (Streamable HTTP, OAuth 2.0). It works on every Taskade plan, Free included. The plan of the workspace sets how many MCP calls each person can make in a day. A client that cannot do OAuth can send a Taskade API token as a Bearer token. See [Taskade MCP server: quick start](../README.md#taskade-mcp-server-quick-start).

## Strands Agents

[`strands/`](./strands/) connects a Python [Strands Agents](https://strandsagents.com) agent to the hosted server at `https://www.taskade.com/mcp` with a personal access token. It works on every Taskade plan. The plan of the workspace sets how many MCP calls each person can make in a day.

## More examples coming soon

- CrewAI integration
- LangChain tool binding
- AutoGen agent example
