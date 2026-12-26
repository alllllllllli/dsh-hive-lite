# DSH Hive Lite

一个轻量、自托管的跨设备蜂巢原型，用于配对设备、查看在线状态，并把任务分派给设备上的 Harness Agent。服务端和网页管理面板由一个 Node.js 进程提供。Codex 与 OpenCode 在实际执行任务的设备上运行。

项目目前是单用户早期原型，已从 DSH GO 工作区整理为独立仓库。当前实现没有复制 DSH GO 的应用运行时。

## 当前功能

- 管理员密钥认证
- 创建限时一次性配对码，供设备加入
- 查看设备在线状态、能力与最近心跳
- 撤销已配对设备
- 创建、查看和取消排队中的任务
- 设备 Agent 通过出站 HTTP 轮询任务并提交结果
- Codex CLI 和 OpenCode CLI 执行适配器
- 浏览器加入页面，可将浏览器登记为设备

浏览器登记只完成设备配对。要在设备上执行 Harness 任务，还需要在可运行相应 CLI 的电脑上启动 Agent。

## 环境要求

- Node.js 22 或更新版本
- 要执行任务的设备需要安装 Codex CLI 或 OpenCode CLI

## 启动服务端

在项目目录运行本机启动入口。

```powershell
npm run start:local
```

Windows PowerShell 5.1 和 PowerShell 7 均可使用以下命令，兼容会拦截 `npm.ps1` 的执行策略。

```powershell
npm.cmd run start:local
```

也可以双击项目根目录的 `Start-Hive.cmd`。

首次启动会在 `data/admin.key` 原子创建随机管理员密钥，以后复用该文件。启动提示给出密钥文件路径和浏览器地址。可以用文本编辑器打开文件取用密钥，或在另一个 PowerShell 窗口中直接复制到剪贴板，再粘贴到管理面板登录。

```powershell
Set-Clipboard -Value ((Get-Content -LiteralPath '.\data\admin.key' -Raw).Trim())
```

默认浏览器地址为 `http://127.0.0.1:8790/`。`HIVE_ADMIN_KEY_FILE` 可更改密钥文件位置，相对路径按项目目录解析。复制自定义文件中的密钥时，请使用该文件的实际路径。`.gitignore` 已排除默认的 `data/` 目录。

外部 `HIVE_ADMIN_KEY` 优先，启动入口会直接使用该值并跳过密钥文件处理。去除首尾空白后，密钥至少需要 24 个字符。已有密钥可以从受保护的文件载入环境变量后启动。

```powershell
$env:HIVE_ADMIN_KEY = (Get-Content -LiteralPath 'C:\private\hive-admin.key' -Raw).Trim()
npm.cmd run start:local
```

`C:\private\hive-admin.key` 是示例路径，请替换为已有密钥文件的位置。已设置 `HIVE_ADMIN_KEY` 时，也可以使用 `npm.cmd start` 直接启动服务。空值或过短的环境变量、无效的已有密钥文件都会使本机启动报错，请修正对应值后重试。

运行本机启动的测试。

```powershell
npm.cmd run test:local
```

浏览器打开 `http://127.0.0.1:8790/` 并输入管理员密钥连接面板。OpenViking 设置和连接测试见下方的集成说明。

- `PORT` 可修改监听端口，默认 `8790`，启动提示中的浏览器地址会使用此端口。
- `HIVE_DB` 可修改 Hive JSON 状态文件的位置，默认 `./data/hive.json`。
- `HIVE_ADMIN_KEY_FILE` 可修改管理员密钥文件的位置，默认 `./data/admin.key`。此设置只在没有设置 `HIVE_ADMIN_KEY` 时生效。
- `HIVE_OPENVIKING_CONFIG` 可修改 OpenViking 集成配置文件的位置，默认 `./data/openviking.json`。
- 服务默认只监听 `127.0.0.1`。

其他设备需要访问时，需通过可信 HTTPS 反向代理或隧道提供服务地址。公网部署前请先阅读下方的安全限制。

## 配对执行设备

先在管理面板创建配对码。然后在要执行任务的设备上进入项目目录，配置服务地址并兑换配对码：

```powershell
$env:HIVE_SERVER = 'http://127.0.0.1:8790'
node .\enroll.js ABCD1234 '我的电脑' windows
```

配对成功后，凭据默认保存在当前目录的 `device-credential.json`。该文件包含设备访问凭据，请勿提交到代码仓库或发送给他人。

启动 Codex Agent：

```powershell
$env:HIVE_CREDENTIAL_FILE = '.\device-credential.json'
$env:HIVE_ADAPTER_MODULE = '.\adapters\codex.js'
$env:HIVE_WORKSPACE = 'C:\path\to\your\project'
npm.cmd run agent
```

使用 OpenCode 时，将适配器改为：

```powershell
$env:HIVE_ADAPTER_MODULE = '.\adapters\opencode.js'
npm.cmd run agent
```

`CODEX_BIN` 和 `OPENCODE_BIN` 可指定 CLI 可执行文件路径。`HIVE_TASK_TIMEOUT_MS` 可设置单个任务的执行时限。Codex 适配器使用 `workspace-write` 沙箱参数。

如果服务端和执行设备不在同一台电脑上，`HIVE_SERVER` 应设置为服务端可访问的 HTTPS 地址，不能使用另一台设备自己的 `127.0.0.1` 地址。

## 手机或浏览器加入

在手机浏览器打开服务端地址的 `/join` 页面，输入管理面板生成的配对码和设备名称。浏览器设备凭据保存在当前站点的 `localStorage` 中，刷新或重新打开页面后会复用同一设备身份并自动恢复心跳。显式清除凭据后需要重新配对。管理员撤销设备后，页面会在心跳认证失败时清除失效凭据。

Hive 管理员密钥和 OpenViking API Key 在浏览器侧仅保存在页面内存中，重新打开页面后需要重新输入管理员密钥。已保存的 OpenViking API Key 由服务端配置文件持久保存。

## HTTP API

管理接口使用管理员 bearer 凭据，设备接口使用配对时签发的独立设备凭据。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| `GET` | `/healthz` | 服务健康检查 |
| `POST` | `/v1/pairing-codes` | 创建配对码，需管理员凭据 |
| `POST` | `/v1/devices/enroll` | 使用配对码登记设备 |
| `GET` | `/v1/devices` | 查看设备，需管理员凭据 |
| `DELETE` | `/v1/devices/{id}` | 撤销设备，需管理员凭据 |
| `POST` | `/v1/heartbeat` | 设备更新在线状态 |
| `GET` | `/v1/tasks/next` | 设备领取一个排队任务 |
| `POST` | `/v1/tasks` | 创建任务，需管理员凭据 |
| `GET` | `/v1/tasks` | 查看任务，需管理员凭据 |
| `GET` | `/v1/tasks/{id}` | 查看单个任务，需管理员凭据 |
| `POST` | `/v1/tasks/{id}` | 取消尚未执行的任务，需管理员凭据 |
| `POST` | `/v1/tasks/{id}/result` | 执行设备提交任务结果 |
| `GET` | `/v1/integrations/openviking` | 查看 OpenViking URL 与是否已保存 API Key，需管理员凭据 |
| `PUT` | `/v1/integrations/openviking` | 保存 OpenViking URL 和 API Key，需管理员凭据 |
| `POST` | `/v1/integrations/openviking/test` | 测试 MCP 连接并获取工具列表，需管理员凭据 |

OpenViking 的三个接口均要求 Hive 管理员 bearer 凭据。`GET` 和 `PUT` 返回 `{ "url": "…", "hasApiKey": true }`，其中 `hasApiKey` 表示是否保存了 API Key。`PUT` 请求使用 `{ "url": "…", "apiKey": "…" }`。省略 `apiKey` 会保留已有密钥，传入空字符串 `""` 会清除密钥，传入 `null` 会被拒绝。页面保存时，留空的 API Key 输入框会省略该字段。明确的清除按钮发送 `apiKey: ""`。

连接测试可发送空 JSON 对象 `{}`，复用已保存的 URL 和密钥。请求中的 `url`、`apiKey` 可覆盖本次测试使用的值，`apiKey` 省略时复用已保存密钥，空字符串表示本次使用空密钥，`null` 会被拒绝。测试成功返回 `{ "ok": true, "toolCount": 0, "tools": [] }`，工具数量与列表以 OpenViking MCP 端点的实际响应为准。配置保存在 `data/openviking.json`，可通过 `HIVE_OPENVIKING_CONFIG` 指定其他文件。

## OpenViking / Agent Plugins 接入

Hive → OpenViking。在 `/openviking` 页面使用 Hive 管理员密钥登录，保存 OpenViking URL/API Key，测试 MCP 连接并查看工具列表。可填写 `http://127.0.0.1:1933` 或部署的 HTTP(S) 地址，服务会补全 `/mcp` 后缀。密钥管理与接口约定见上表。

外部 Agent → Hive。[`integrations/openviking/`](./integrations/openviking/) 提供 Agent Plugins 1.0 插件，通过本地 stdio MCP 服务查询 Hive 设备和任务、派发任务及取消排队任务。

在 Agent 宿主的插件环境中配置以下变量。

```text
HIVE_SERVER=https://你的蜂巢服务地址
HIVE_ADMIN_KEY=你的蜂巢管理员密钥
```

然后按该客户端支持的 Agent Plugins 方式安装 `integrations/openviking/`。管理员密钥只应保存在宿主的环境变量或密钥配置中。派发任务会让目标设备上的 Harness 在它配置的工作区执行，因此宿主应保留自身的操作确认策略。

OpenViking 提供记忆、上下文和资源服务，Hive Lite 提供设备状态和任务派发。

## 当前限制与安全说明

当前版本适合本机试用和代码评估。它还不适合直接暴露给不受信任的网络。

- 状态保存在 JSON 文件中，尚未使用事务型数据库
- 配对码目前只有 32 位随机性
- 配对失败限流只保存在进程内，服务重启后会清零
- 任务领取没有持久租约、幂等请求和崩溃恢复机制
- 目前是单管理员模式，尚无多用户账号、原生手机应用或组织权限
- 使用远程地址时需要由部署环境提供可信 HTTPS

管理员密钥、OpenViking API Key、设备凭据文件和 `data/` 目录都属于敏感数据。请从密钥文件取用管理员密钥，并妥善保管自定义路径中的凭据文件。不要把凭据放进 URL、源代码、截图或日志。计划和参考资料见 [ARCHITECTURE.md](./ARCHITECTURE.md) 与 [RESEARCH.md](./RESEARCH.md)。

## 英文文档

英文版使用 [README.en.md](./README.en.md)。
