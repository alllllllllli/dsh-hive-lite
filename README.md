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

以下 PowerShell 命令生成随机管理员密钥并启动服务。密钥保存在当前终端会话的环境变量中，请自行妥善保管。

```powershell
$bytes = [byte[]]::new(32)
[Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
$env:HIVE_ADMIN_KEY = [Convert]::ToBase64String($bytes)
npm start
```

浏览器打开 `http://127.0.0.1:8790/`，输入管理员密钥连接面板。

- `PORT` 可修改监听端口，默认 `8790`
- `HIVE_DB` 可修改 JSON 状态文件的位置，默认 `./data/hive.json`
- 服务默认只监听 `127.0.0.1`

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
npm run agent
```

使用 OpenCode 时，将适配器改为：

```powershell
$env:HIVE_ADAPTER_MODULE = '.\adapters\opencode.js'
npm run agent
```

`CODEX_BIN` 和 `OPENCODE_BIN` 可指定 CLI 可执行文件路径。`HIVE_TASK_TIMEOUT_MS` 可设置单个任务的执行时限。Codex 适配器使用 `workspace-write` 沙箱参数。

如果服务端和执行设备不在同一台电脑上，`HIVE_SERVER` 应设置为服务端可访问的 HTTPS 地址，不能使用另一台设备自己的 `127.0.0.1` 地址。

## 手机或浏览器加入

在手机浏览器打开服务端地址的 `/join` 页面，输入管理面板生成的配对码和设备名称。浏览器凭据保存在该浏览器的 `localStorage` 中。清理浏览器数据会移除本地凭据，管理员也可以从设备列表撤销该设备。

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

## OpenViking / Agent Plugins 接入

仓库的 [`integrations/openviking/`](./integrations/openviking/) 目录提供 Agent Plugins 1.0 插件，可让兼容插件的 Agent（包括连接 OpenViking 的客户端）调用 Hive Lite 的设备与任务接口。它通过本地 stdio MCP 服务连接 Hive Lite，提供设备列表、任务列表、任务详情、任务派发和排队任务取消工具。

在 Agent 宿主的插件环境中配置：

```text
HIVE_SERVER=https://你的蜂巢服务地址
HIVE_ADMIN_KEY=你的蜂巢管理员密钥
```

然后按该客户端支持的 Agent Plugins 方式安装 `integrations/openviking/`。管理员密钥只应保存在宿主的环境变量或密钥配置中。派发任务会让目标设备上的 Harness 在它配置的工作区执行，因此宿主应保留自身的操作确认策略。

OpenViking 继续负责记忆、上下文和资源检索，Hive Lite 负责跨设备状态和任务派发。两者分别配置，各自的服务地址和凭据不会互相替代。

## 当前限制与安全说明

当前版本适合本机试用和代码评估。它还不适合直接暴露给不受信任的网络。

- 状态保存在 JSON 文件中，尚未使用事务型数据库
- 配对码目前只有 32 位随机性
- 配对失败限流只保存在进程内，服务重启后会清零
- 任务领取没有持久租约、幂等请求和崩溃恢复机制
- 目前是单管理员模式，尚无多用户账号、原生手机应用或组织权限
- 使用远程地址时需要由部署环境提供可信 HTTPS

管理员密钥、设备凭据文件和 `data/` 目录都属于敏感数据。不要把凭据放进 URL、源代码、截图或日志。计划和参考资料见 [ARCHITECTURE.md](./ARCHITECTURE.md) 与 [RESEARCH.md](./RESEARCH.md)。

## 英文文档

英文版使用 [README.en.md](./README.en.md)。
