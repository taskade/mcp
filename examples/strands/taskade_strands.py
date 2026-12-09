import json
import os

from strands.tools.mcp import MCPClient

TASKADE_MCP_URL = "https://www.taskade.com/mcp"
ALLOWED_TOOLS = ["list_spaces", "list_projects", "list_tasks", "read_project"]


def taskade_client() -> MCPClient:
    token = os.environ.get("TASKADE_API_KEY")
    if not token:
        raise SystemExit("Set TASKADE_API_KEY to a personal access token from https://www.taskade.com/settings/api")
    return MCPClient(
        url=TASKADE_MCP_URL,
        headers={"Authorization": f"Bearer {token}"},
        tool_filters={"allowed": ALLOWED_TOOLS},
    )


def call(client: MCPClient, name: str, arguments: dict) -> dict:
    result = client.call_tool_sync(tool_use_id=name, name=name, arguments=arguments)
    text = next((block["text"] for block in result["content"] if "text" in block), "")
    if result["status"] != "success":
        raise SystemExit(f"{name} failed: {text}")
    payload = result.get("structuredContent")
    return payload if payload is not None else json.loads(text)


def main() -> None:
    with taskade_client() as client:
        tools = sorted(tool.tool_name for tool in client.list_tools_sync())
        print(f"Connected tools: {', '.join(tools)}")

        result = call(client, "list_spaces", {})
        if not result["spaces"]:
            raise SystemExit(result.get("hint") or "No workspace found. The hosted server needs a paid Taskade plan.")
        space = result["spaces"][0]
        print(f"\nWorkspace: {space['name']}")

        projects = call(client, "list_projects", {"spaceId": space["id"]})["projects"]
        for project in projects[:10]:
            print(f"- {project['name']}")


if __name__ == "__main__":
    main()
