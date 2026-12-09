# Taskade MCP with Strands Agents

Connect a Python [Strands Agents](https://strandsagents.com) agent to the hosted Taskade MCP server at `https://www.taskade.com/mcp`. The example lists your Taskade workspaces and the projects in the first one.

The hosted server works on every Taskade plan, Free included. The plan of the workspace sets how many MCP calls each person can make in a day.

## Quick start

1. Create a personal access token in [Taskade Settings > API](https://www.taskade.com/settings/api).
2. Run these commands from the root of a cloned `taskade/mcp`:

```sh
cd examples/strands
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
TASKADE_API_KEY=<your token> .venv/bin/python taskade_strands.py
```

You see the connected tools, the name of your first workspace, and up to 10 of its projects. This run calls the tools directly. It needs no model credentials.

## Let a Strands agent call the tools

If your AWS credentials and Region are set for the [default Amazon Bedrock provider of Strands](https://strandsagents.com/docs/user-guide/sdk/model-providers/amazon-bedrock/), run this from the same folder. This step calls your model and can incur model charges.

```sh
TASKADE_API_KEY=<your token> .venv/bin/python - <<'PY'
from strands import Agent
from taskade_strands import taskade_client

agent = Agent(tools=[taskade_client()])
agent("List my Taskade workspaces. Then list the projects in the first one and summarize them.")
PY
```

## How it works

- `MCPClient` connects to `https://www.taskade.com/mcp` over Streamable HTTP. It sends the token in the `Authorization: Bearer` header.
- The tool filter gives the agent 4 read-only tools: `list_spaces`, `list_projects`, `list_tasks` and `read_project`. To let the agent change data, add tool names to `ALLOWED_TOOLS`. The [hosted tools](../../README.md#hosted-tools) table lists every tool and marks the ones that change data.
- A personal access token can do everything that your account can do. Keep it secret.

The [Strands MCP tools guide](https://strandsagents.com/docs/user-guide/sdk/tools/mcp-tools/) has more client options.
