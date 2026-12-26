# 跨设备 mesh、设备配对与轻量账号服务参考

研究日期：2026-12-25。范围是适合一个新仓库借鉴的公开实现与协议边界，重点放在控制面、设备授权和小型服务的演进路径。仓库链接指向上游官方项目，规范链接指向维护方的原始文档。

## 结论

跨设备协作至少有四个不同问题，应该保留清晰边界：用户如何登录，设备如何获准加入，设备如何建立加密连接，以及业务任务如何排队、租用和回执。OIDC 或 WebAuthn 不能替代设备凭据，WireGuard 或 iroh 也不能替代任务授权。

当前 Hive Lite 是 Node.js 单管理员服务，已有 5 分钟一次性配对码、每设备独立的随机 bearer 凭据、凭据哈希存储、设备撤销入口、出站轮询 agent 和 Harness adapter。服务目前将完整状态写入 JSON 文件，配对码只有 32 bit 随机性，配对失败限流只存在进程内。HTTP 服务只绑定回环地址，远程使用需要外部可信 HTTPS 入口。它适合作为小型单用户起点，当前实现与架构文档对“已有模块”的描述不一致，文档计划需要按代码重新校准。

## 最多五个参考

| 参考 | 可借鉴模式 | 安全边界与取舍 | 适用位置 |
| --- | --- | --- | --- |
| [Headscale](https://github.com/juanfont/headscale) 与 [OIDC 文档](https://github.com/juanfont/headscale/blob/main/docs/ref/oidc.md) | 控制服务管理用户/设备注册、策略与节点状态，数据路径负责实际连接。OIDC 登录可用 discovery 和 PKCE，并按身份声明做授权。 | 自托管控制面并不自动提供安全数据面。OIDC 只认证用户，设备仍需独立登记和撤销。项目实现面广，不宜整体移植。 | 借它的控制面/数据面分界和 OIDC 接入边界。首版若只有一个可信管理员，保留本地管理凭据即可。 |
| [Tailscale/wireguard-go](https://github.com/tailscale/wireguard-go) 与 [WireGuard 协议](https://www.wireguard.com/protocol/) | WireGuard 用密钥标识 peer，提供认证加密隧道。控制服务分发配置，隧道加密由数据面协议负责。 | WireGuard 是 L3 VPN，不提供业务任务队列、账号界面或配对工作流。不要自创握手或密码算法，也不要把允许连入隧道视作业务授权。 | 只有确实需要三层网络互通时才采用完整 WireGuard 生态。普通 HTTP/WebSocket 应用可继续经 HTTPS 或现有 iroh transport 连接。 |
| [n0-computer/iroh](https://github.com/n0-computer/iroh) | 身份密钥、QUIC/TLS、打洞和 relay 的连接抽象，允许在直连失败时通过 relay 通信。和应用协议保持可替换边界。 | peer 身份与应用用户/设备角色不是同一层。ticket、节点地址和密钥需按 bearer/引导秘密管理，不能进入日志或截图。relay 可观察流量元数据，应用层仍需认证授权。 | 复用已有 iroh-link 实验做传输，不在新应用里复制一套 NAT 穿透或 relay 实现。 |
| [WebAuthn](https://github.com/w3c/webauthn) 与 [WebAuthn Level 3](https://www.w3.org/TR/webauthn-3/) | 浏览器用 origin 绑定的公钥凭证完成注册和认证，私钥留在认证器，可用来替代密码式管理员登录。 | WebAuthn 解决用户认证，不能直接给后台 agent 做设备身份。需要 challenge 一次性校验、origin/RP ID 校验、凭证撤销和恢复路径。 | 轻量单管理员网页先维持本地管理密钥。出现多用户和远程管理需要后，再加 WebAuthn。 |
| [RFC 8628 OAuth 2.0 Device Authorization Grant](https://www.rfc-editor.org/rfc/rfc8628) 与 [RFC 9700 OAuth 安全最佳实践](https://www.rfc-editor.org/rfc/rfc9700) | 设备码流程让无键盘/受限设备通过另一台浏览器完成用户批准，明确区分 user code 与设备访问令牌。RFC 9700 给出当前 OAuth 安全基线。 | 这是标准流程，不是要求自建 OAuth 授权服务器。不要将短 user code 当长期 bearer token；需要限速、过期、轮询间隔、用户明确批准和 scope 限权。 | 如果要做手机/CLI 为工作站 agent 配对，可借鉴设备码 UX。首版也可先将现有一次性配对码升级成高熵、限时、单次兑换凭据。 |

## 建议架构

保持小型模块化单体，一个进程即可承载 HTTP API、静态管理页和任务调度。先不引入独立账号微服务、Kubernetes、完整 VPN 控制面或 Matrix homeserver。

```text
管理浏览器
  └─ 管理认证与显式操作
       ├─ 创建一次性配对授权
       ├─ 查看/撤销设备
       └─ 创建和查看任务

设备 agent
  └─ HTTPS 出站连接 / 可选 WebSocket
       ├─ 设备凭据认证
       ├─ heartbeat 与能力声明
       └─ acquire / lease / result
            │
            ▼
单体服务
  ├─ Auth：管理员、用户、device credential
  ├─ Pairing：有时限、单次使用、可撤销的授权记录
  ├─ Devices：设备状态、最后在线时间、能力
  ├─ Tasks：队列、租约、幂等键、状态转换
  └─ Persistence：SQLite 起步，后续按负载替换
            │
            └─ Harness adapter：每个 agent 本机执行，明确工作目录与权限

可选网络承载：可信 HTTPS 反向代理或现有 iroh-link。承载层只转发加密连接，不授予业务权限。
```

### 可执行的首轮数据模型

- `users`：若仍是单管理员，可先不建用户表；多用户启用时再加入稳定 subject、状态与创建时间。
- `devices`：`id`、`owner_id`（单用户阶段可为空或固定主体）、`name`、`platform`、`capabilities`、`created_at`、`last_seen_at`、`revoked_at`。
- `device_credentials`：每设备独立随机秘密，只保存带用途域分隔的 SHA-256/HMAC 哈希、`device_id`、`created_at`、`last_used_at`、`expires_at`、`revoked_at`。不要复用管理员秘密或跨设备共享 token。
- `pairing_grants`：保存配对码哈希、创建者、目标权限/设备类型、过期时间、使用时间、失败计数。兑换与插入设备/凭据应在同一事务内完成。
- `tasks`：`id`、`owner_id`、`device_id`、`state`、`payload`、`idempotency_key`、`lease_owner`、`lease_expires_at`、时间戳和有界结果。设备只能读取/提交自己租约内的任务。

### 配对与认证流程

1. 管理员通过本机私密密钥登录，或在明确需要多用户时使用 OIDC/WebAuthn。服务端 API 与浏览器 UI 使用不同 scope。
2. 管理员创建一个一次性 grant。使用至少 128 bit 随机秘密，短期过期，只在创建响应中显示原码，服务端只存哈希。若采用短人工输入码，至少配合严格持久限流、失败退避和明确的授权确认。
3. 新设备通过 HTTPS 提交 grant 和设备公钥/能力。服务端以事务消费 grant，并签发仅属于该设备的凭据。agent 将秘密写入操作系统凭据库；做不到时写入权限受限的私有配置文件，并避免同步到仓库。
4. 撤销设备时立即令所有该设备凭据失效，并使其租约内任务失效或进入可审查状态。支持轮换凭据，轮换成功后再吊销旧凭据。
5. 每个 API 请求校验主体、设备归属、scope、状态和任务租约。不要只校验“token 有效”。拒绝未授权重定向，公网使用 TLS，日志只记录 credential ID/指纹而不记录秘密、任务正文或带 token 的 URL。

### 适合当前仓库的落地顺序

**P0，先修凭据与一致性。** 将配对码由 4 随机字节提升为至少 16 随机字节；持久化配对失败计数；原子消费 grant；尽早用 SQLite 事务替换全量 JSON 状态覆盖；为每条路由明确要求管理员或对应设备身份，并校验设备归属；设备撤销要阻止后续轮询、回执和旧租约续期。移动浏览器控制器若必须保存设备凭据，应限制该凭据权限并提供清除/撤销入口，避免将它用于管理凭据。不要将凭据放在 URL 或日志。

**P1，完成 agent 任务语义。** 用原子 acquire + 有期限租约 + heartbeat 续租，定义超时/断线重派规则；结果提交要求匹配设备、任务状态和租约；支持幂等 request ID；限制请求体/结果大小；对轮询、配对和登录分别限速。明确正在执行的任务被撤销时的终态和重试规则。

**P2，补连接 UX。** 在现有出站 HTTPS 轮询稳定后再评估 WebSocket。WebSocket 只改善唤醒延迟，授权和租约仍由同一任务 API 检查。手机浏览器可作为管理/查看客户端，不应默认被视为能运行本机 Harness 的 agent。

**P3，按用户需求加账号。** 多人共享或远程管理成为硬需求时，优先接 OIDC Provider，验证 `issuer`、`audience`、签名和允许的 claims，并用 `(issuer, subject)` 作为稳定用户键。用显式 owner/role 把用户限制在自己的设备和任务。管理员恢复流程独立设计。没有组织协作需求时不建组织/多租户抽象。

**P4，按网络需求选传输。** 先由 HTTPS 反向代理承担公网 TLS。需要 NAT 穿透时继续评估 iroh，记录 relay 元数据和 ticket 生命周期。只有应用确实需要任意 IP 层访问时才考虑 WireGuard。mesh transport、设备配对和任务 API 各自有独立版本和健康状态。

## 当前实现需要同步修正的事实

`work/mesh/dsh-hive-lite/server.js` 已有设备撤销、一次性 5 分钟配对码、每设备随机 bearer token 的哈希存储、基础请求体上限和按 IP 内存限流。`agent.js` 使用每设备凭据轮询并报告结果。README 已描述管理面板、手机浏览器配对及 Codex/OpenCode adapter。`ARCHITECTURE.md` 仍称没有浏览器 UI、撤销和 Harness adapter，且把多个已完成能力列为下一步，需在下一次实现改动时同步，不应将旧文档当成代码现状。

源码中有几项应先处理的边界：配对码当前为 4 字节随机量，配对失败限流在重启后清空；配对码写入和兑换为普通 JSON 文件读改写，没有事务/并发原子性；全局 token 查找允许有效设备 bearer 进入后续路由分支，虽管理路由另有 admin 检查，仍需持续审查每条路由的角色与归属；设备撤销会取消非 done 任务，但正在运行的 agent 仍可能执行完毕尝试回执；结果路由未验证 task 当前状态/租约；手机浏览器配对后将 device credential 放在 localStorage 中，若该凭据只用于受限的设备/控制器操作，应明确其 scope 并提供清除/撤销；本地 HTTP 仅绑定 loopback，远端 HTTPS 依赖外部入口配置。

建议先做 P0 和 P1，再扩展账号登录。是否把轻量服务部署成多人互联网服务，是决定 OIDC/WebAuthn 与单管理员模式取舍的主要产品条件。

## 官方来源

- [Headscale repository](https://github.com/juanfont/headscale)
- [Headscale OIDC reference](https://github.com/juanfont/headscale/blob/main/docs/ref/oidc.md)
- [Headscale feature compatibility](https://github.com/juanfont/headscale/blob/main/docs/about/features.md)
- [Tailscale WireGuard Go implementation](https://github.com/tailscale/wireguard-go)
- [WireGuard protocol](https://www.wireguard.com/protocol/)
- [iroh repository](https://github.com/n0-computer/iroh)
- [W3C WebAuthn Level 3](https://www.w3.org/TR/webauthn-3/)
- [W3C WebAuthn repository](https://github.com/w3c/webauthn)
- [RFC 8628](https://www.rfc-editor.org/rfc/rfc8628)
- [RFC 9700](https://www.rfc-editor.org/rfc/rfc9700)
