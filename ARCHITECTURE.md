# Architecture

DSH Hive Lite is a small, self-hosted control plane for coordinating enrolled devices. The first implementation is a single Node.js process with a browser dashboard, enrollment flow, device polling agent, task queue, and local Harness adapters.

## Components

- `server.js` serves the dashboard and JSON API, authenticates the administrator and enrolled devices, tracks presence, and dispatches tasks.
- `enroll.js` exchanges a short-lived pairing code for a device credential.
- `agent.js` sends heartbeats, polls for assigned work, invokes one configured adapter, and reports the result.
- `adapters/` contains local Codex and OpenCode process adapters. Harnesses execute on the enrolled device.
- `public/` contains the dashboard and browser enrollment page.

`/join` 将浏览器设备凭据保存在当前站点的 `localStorage` 中。刷新或重新打开页面后复用设备身份并自动恢复心跳，显式清除或设备撤销后认证失败时移除凭据。Hive 管理员密钥和 OpenViking API Key 在浏览器侧仅保存在页面内存中，已保存的 OpenViking API Key 由服务端配置文件持久保存。

Devices make outbound HTTP requests to the service. For access outside the host, place it behind a trusted HTTPS reverse proxy or tunnel. A tunnel only exposes the service endpoint. Application credentials and authorization remain the responsibility of this service.

## 本机启动与管理员密钥

`npm run start:local` 通过 `start-local.js` 启动。入口先切换到项目根目录，使相对数据路径按项目目录解析。外部 `HIVE_ADMIN_KEY` 优先。使用文件时，`HIVE_ADMIN_KEY_FILE` 默认指向 `data/admin.key`，已有密钥会持久复用。

首次创建使用 32 字节随机值，先完整写入同目录的独立临时文件并刷新到磁盘，再通过硬链接原子发布密钥文件。并发启动遇到目标已存在时读取已发布的密钥，因此所有启动进程使用相同值。写入流程结束后清理临时文件。密钥目录所在文件系统需支持硬链接，本机 NTFS 已通过并发测试。

入口设置当前进程的 `HIVE_ADMIN_KEY` 后直接 `import server.js`，由同一 Node.js 进程承载服务。启动提示提供密钥文件路径和浏览器地址。管理员从文件取用密钥。Windows PowerShell 5.1 和 PowerShell 7 均可运行 `npm.cmd run start:local`，Windows 也可双击 `Start-Hive.cmd`。

## OpenViking 连接与 Agent Plugin

`/openviking` 提供 Hive 管理员登录、OpenViking URL/API Key 保存、密钥保留与清除、MCP 连接测试和工具列表。三个管理接口均使用 Hive 管理员 bearer 凭据。

- `GET /v1/integrations/openviking` 与 `PUT /v1/integrations/openviking` 返回 `{ url, hasApiKey }`，其中 `hasApiKey` 表示密钥保存状态。
- 保存时省略 `apiKey` 保留已有密钥，传入 `apiKey: ""` 清除密钥，`null` 会被拒绝。页面保存时输入框留空会省略字段，清除按钮显式发送空字符串。
- `POST /v1/integrations/openviking/test` 接受 `{}` 以复用已保存的 URL 和密钥，也可使用 `url`、`apiKey` 覆盖本次测试值。成功响应为 `{ ok: true, toolCount, tools }`。
- 配置存放在 `HIVE_OPENVIKING_CONFIG` 指定的文件中，默认 `data/openviking.json`。API 响应只提供密钥保存状态。

`integrations/openviking/` 是 Agent Plugins 1.0 插件，其 stdio MCP 服务让兼容的外部 Agent 使用 `HIVE_SERVER` 与 `HIVE_ADMIN_KEY` 调用 Hive 的设备和任务接口。设置页配置的是 Hive 连接 OpenViking 所用的 URL 和 API Key。OpenViking 负责记忆、上下文和资源服务，Hive 负责设备状态和任务派发。

## Current persistence and security limits

The service stores its state in a local JSON file. Pairing codes currently contain 32 bits of randomness, enrollment rate limiting is held in process memory, and state updates do not use a transactional database. These limits make the current build an early single-user prototype. Do not expose it to an untrusted network until pairing strength, persistent throttling, atomic state changes, TLS, and authorization behavior have been reviewed and strengthened.

Device credentials are individually issued and stored as hashes by the service. The admin key is supplied through `HIVE_ADMIN_KEY`. The device credential file and service data directory contain sensitive material and must stay private. Do not put credentials in URLs, source control, screenshots, or logs.

## Task lifecycle

The dashboard creates a task for a selected device. The device agent polls for pending work, invokes its configured local adapter, and posts a result. The current implementation has basic task cancellation and device revocation. Durable leases, retry semantics, idempotent requests, and transactional task claims remain future work.

## Multi-client direction

The HTTP API is the client boundary. A native or mobile client can use the same account and device APIs without embedding Harness execution. Browser clients can manage devices and tasks. A phone browser can enroll as a device, but running a Harness task requires an agent on an execution-capable host.

Future modules should keep these concerns separate:

1. User authentication and account ownership.
2. One-time device enrollment and per-device credentials.
3. Presence and capability reporting.
4. Task scheduling, leases, results, and cancellation.
5. Replaceable network transport and Harness adapters.

Start with a small modular service. Add OIDC or another account provider only when multi-user access is required. Do not treat user login as a substitute for device identity or task authorization.
