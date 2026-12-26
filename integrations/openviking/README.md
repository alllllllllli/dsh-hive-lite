# DSH Hive Agent Plugin

本目录提供 Agent Plugins 1.0 插件。兼容插件的外部 Agent 通过本地 stdio MCP 服务调用 DSH Hive Lite 的设备和任务接口。

Hive 的 `/openviking` 设置页负责配置 Hive 连接 OpenViking 所需的 URL 和 API Key。本插件通过 `HIVE_SERVER` 与 `HIVE_ADMIN_KEY` 让外部 Agent 连接 Hive。OpenViking 提供记忆、上下文和资源服务，Hive 提供设备状态与任务派发。

## 配置插件

运行环境需要 Node.js 22 或更新版本，以及可访问的 DSH Hive Lite 服务。在 Agent 宿主的插件环境中设置以下变量。

- `HIVE_SERVER` 为 Hive 服务地址，例如 `https://hive.example.com`。
- `HIVE_ADMIN_KEY` 为 Hive 管理员密钥。

通过客户端支持的 Agent Plugins 安装方式安装本目录。`plugin.json` 声明插件，`mcp.json` 声明名为 `dsh-hive` 的 stdio MCP 服务，`skills/dsh-hive/` 提供设备协调操作说明。

管理员密钥应保存在宿主的密钥管理或环境配置中。MCP 进程使用 `Authorization: Bearer` 请求头向配置的 Hive 服务提交凭据。请妥善保管密钥，避免放入 URL、提交到仓库的文件或日志。

Windows 用户可在项目根目录运行 `npm.cmd run start:local`，或双击 `Start-Hive.cmd` 启动 Hive。外部 `HIVE_ADMIN_KEY` 优先。使用文件时，默认复用 `data/admin.key`，首次启动会生成该文件，也可由 `HIVE_ADMIN_KEY_FILE` 指定路径。启动提示提供文件路径，请打开文件取用密钥并配置宿主。跨设备访问时，`HIVE_SERVER` 应填写服务端可访问的 HTTPS 地址。

## 工具

- `hive_list_devices` 列出已配对设备和在线状态。
- `hive_list_tasks` 列出最近的任务状态和结果。
- `hive_get_task` 按 ID 查询任务详情。
- `hive_dispatch_task` 向选定执行设备派发任务提示词。
- `hive_cancel_task` 取消仍在排队的任务。

派发任务会让目标设备上的 Harness 在其配置的工作区执行。宿主应沿用自身的操作确认策略。

## OpenViking 设置页

在 Hive 服务地址的 `/openviking` 页面使用 Hive 管理员密钥登录，然后保存 OpenViking URL 和 API Key、测试 MCP 连接并查看工具列表。两种密钥在浏览器侧仅保存在页面内存中。已保存的 OpenViking 配置由服务端写入 `data/openviking.json`，可由 `HIVE_OPENVIKING_CONFIG` 指定其他文件。

接口、密钥保留与清除约定见[主 README](../../README.md#http-api)。

## 本地协议检查

在本目录运行以下 PowerShell 命令，检查 MCP 初始化和工具列表。

```powershell
@(
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"check","version":"1"}}}'
  '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'
) | node .\server.mjs
```

初始化和列举工具可在离线状态完成。实际调用 Hive 工具时，插件使用配置的服务地址和管理员密钥进行认证。
