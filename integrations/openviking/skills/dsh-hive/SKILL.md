---
name: dsh-hive
description: Use the DSH Hive Lite MCP tools to inspect enrolled devices, coordinate work across devices, dispatch a task to a selected device, check task results, and cancel queued work.
---

# DSH Hive device coordination

Use DSH Hive Lite when work needs to be assigned to an enrolled computer or when the user asks about the hive's devices or tasks.

1. Call `hive_list_devices` to see enrolled device IDs, capabilities, and online status.
2. Choose an online execution device whose capabilities fit the request. Browser-only devices cannot run a local Harness.
3. Call `hive_dispatch_task` with that device ID and a clear, bounded prompt. The device runs the Harness adapter configured by its owner.
4. Call `hive_list_tasks` or `hive_get_task` to check progress and retrieve the result.
5. Use `hive_cancel_task` only for work that remains queued.

Tell the user which device received the task and report the returned result. Do not claim work is complete while its task is queued or running. Dispatching a task can cause a remote Harness to read or modify files within its configured workspace, so dispatch only work the user requested and respect that device's local Harness permissions.

The OpenViking server continues to provide memory, resources, and other context tools. DSH Hive Lite provides device presence and task dispatch. Use each service for its own role.
