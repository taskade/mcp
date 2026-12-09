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


def pages(client: MCPClient, name: str, arguments: dict):
    """Yield each page of a tool that returns pageInfo. A page can be empty while more pages remain."""
    cursor = None
    while True:
        page = call(client, name, {**arguments, "after": cursor} if cursor else arguments)
        yield page
        page_info = page.get("pageInfo") or {}
        if not page_info.get("hasNextPage"):
            return
        cursor = page_info["endCursor"]


def main() -> None:
    with taskade_client() as client:
        tools = sorted(tool.tool_name for tool in client.list_tools_sync())
        print(f"Connected tools: {', '.join(tools)}")

        spaces, hint = [], None
        for page in pages(client, "list_spaces", {}):
            spaces += page["spaces"]
            hint = page.get("hint")
            if spaces:
                break
        if not spaces:
            # The server adds a hint when it hides a workspace because its plan has no MCP access.
            raise SystemExit(hint or "No workspace found.")
        space = spaces[0]
        print(f"\nWorkspace: {space['name']}")

        projects = []
        for page in pages(client, "list_projects", {"spaceId": space["id"]}):
            projects += page["projects"]
            if len(projects) >= 10:
                break
        for project in projects[:10]:
            print(f"- {project['name']}")


if __name__ == "__main__":
    main()
