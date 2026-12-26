# DSH Hive plugin for OpenViking clients

This folder is an Agent Plugins 1.0 package. It adds DSH Hive Lite device and task coordination to compatible coding agents, including clients connected to OpenViking. OpenViking remains the context and memory service. DSH Hive Lite remains the device and task service.

## Configure

The package needs Node.js 22 or newer and a reachable DSH Hive Lite service. Set these environment variables in the agent application's plugin environment:

- `HIVE_SERVER` to the DSH Hive Lite service URL, for example `https://hive.example.com`
- `HIVE_ADMIN_KEY` to the DSH Hive Lite administrator key

Keep the administrator key in the host's secret or environment configuration. Do not put it in `mcp.json`, a checked-in file, or a URL. The MCP process sends it only as the `Authorization: Bearer` header to the configured Hive service.

Install this directory using the Agent Plugins installation method supported by the client. The package declares one stdio MCP server named `dsh-hive` and one `dsh-hive` skill.

## Tools

- `hive_list_devices` lists enrolled devices and presence.
- `hive_list_tasks` lists recent task states and results.
- `hive_get_task` retrieves one task by ID.
- `hive_dispatch_task` queues a prompt for a selected execution device.
- `hive_cancel_task` cancels a queued task.

Dispatching work can make a remote Harness operate in its configured workspace. The host should require its usual user approval for consequential tasks.

## Local check

Run the MCP server directly to check the protocol handshake and tool catalog:

```powershell
'{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"check","version":"1"}}}' | node .\server.mjs
```

The service key is not needed for the initialization handshake. It is required when a tool calls DSH Hive Lite.
