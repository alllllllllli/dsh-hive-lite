# DSH Hive Lite

A lightweight, self-hosted device hive for pairing devices, tracking presence, and dispatching tasks to local Harness agents. The service and browser dashboard run as one Node.js process. Codex and OpenCode adapters run on the device that executes each task.

This repository is an early single-user prototype. It is organized separately from DSH GO and currently uses a small standalone implementation rather than importing DSH GO's application runtime.

## Requirements

- Node.js 22 or newer
- Codex CLI or OpenCode CLI on any device that will execute tasks

## Start the service

Run the local launcher from the project directory.

```powershell
npm run start:local
```

The following command works in Windows PowerShell 5.1 and PowerShell 7, including environments whose execution policy blocks `npm.ps1`.

```powershell
npm.cmd run start:local
```

You can also double-click `Start-Hive.cmd` in the project root.

On first launch, Hive atomically creates a random administrator key in `data/admin.key` and reuses it on subsequent launches. Startup messages give the key file path and browser address. Open the file in a text editor or copy the key directly to the clipboard from another PowerShell window, then paste it into the dashboard to sign in.

```powershell
Set-Clipboard -Value ((Get-Content -LiteralPath '.\data\admin.key' -Raw).Trim())
```

The default browser address is `http://127.0.0.1:8790/`. Set `HIVE_ADMIN_KEY_FILE` to use a different key file. Relative paths are resolved from the project directory. Use the actual key file path when copying a custom key. `.gitignore` excludes the default `data/` directory.

An external `HIVE_ADMIN_KEY` takes precedence and bypasses key file handling. Its value must have at least 24 characters after trimming leading and trailing whitespace. Load an existing key from a private file before starting the service.

```powershell
$env:HIVE_ADMIN_KEY = (Get-Content -LiteralPath 'C:\private\hive-admin.key' -Raw).Trim()
npm.cmd run start:local
```

Replace the example path `C:\private\hive-admin.key` with your existing private key file. With `HIVE_ADMIN_KEY` set, `npm.cmd start` can also start the service directly. Empty or short environment values and invalid existing key files cause local startup to fail so that the configured value can be corrected.

Run the local-launch tests.

```powershell
npm.cmd run test:local
```

Open `http://127.0.0.1:8790/` and enter the administrator key to connect the dashboard. OpenViking configuration and connection testing are described below.

- `PORT` changes the listening port, defaults to `8790`, and updates the browser address printed at startup.
- `HIVE_DB` changes the Hive JSON state file, defaulting to `./data/hive.json`.
- `HIVE_ADMIN_KEY_FILE` changes the administrator key file, defaulting to `./data/admin.key`. It is used only when `HIVE_ADMIN_KEY` is not set.
- `HIVE_OPENVIKING_CONFIG` changes the OpenViking configuration file, defaulting to `./data/openviking.json`.
- The service listens on `127.0.0.1` by default.

## Enroll and run an execution device

Create a pairing code in the dashboard. On the device that will run tasks, configure the service address and enroll it.

```powershell
$env:HIVE_SERVER = 'http://127.0.0.1:8790'
node .\enroll.js ABCD1234 'My PC' windows
$env:HIVE_CREDENTIAL_FILE = '.\device-credential.json'
$env:HIVE_ADAPTER_MODULE = '.\adapters\codex.js'
$env:HIVE_WORKSPACE = 'C:\path\to\your\project'
npm.cmd run agent
```

For OpenCode, set `HIVE_ADAPTER_MODULE` to `./adapters/opencode.js`. `CODEX_BIN` and `OPENCODE_BIN` select alternate executable paths. `HIVE_TASK_TIMEOUT_MS` sets the task time limit. Adapters launch the configured executable without a shell and Codex uses workspace-write sandboxing.

The `/join` page enrolls a browser as a device. Its credential is persisted in the site's `localStorage`. Refreshing or reopening the page reuses the same device identity and automatically resumes heartbeats. Explicitly clearing the credential requires pairing again. After an administrator revokes a device, a failed heartbeat authentication clears its invalid credential. Harness tasks require an execution-device agent.

The Hive administrator key and OpenViking API key stay in page memory on the browser side. Reopening a page requires entering the administrator key again. A saved OpenViking API key persists in the server-side configuration file.

## API overview

- `GET /healthz`
- `POST /v1/pairing-codes` with the administrator bearer credential
- `POST /v1/devices/enroll` with a pairing code
- `GET /v1/devices` and `DELETE /v1/devices/{id}` with the administrator credential
- `POST /v1/heartbeat` and `GET /v1/tasks/next` with a device credential
- `POST /v1/tasks`, `GET /v1/tasks`, and `GET /v1/tasks/{id}` with the administrator credential
- `POST /v1/tasks/{id}` cancels a queued task
- `POST /v1/tasks/{id}/result` with the assigned device credential
- `GET /v1/integrations/openviking` returns the configured URL and whether an API key is saved
- `PUT /v1/integrations/openviking` saves the OpenViking URL and API key
- `POST /v1/integrations/openviking/test` tests the MCP connection and returns its tools

All three OpenViking endpoints require a Hive administrator bearer credential. `GET` and `PUT` return `{ "url": "…", "hasApiKey": true }`, where `hasApiKey` reports whether a key is saved. A `PUT` body uses `{ "url": "…", "apiKey": "…" }`. Omitting `apiKey` retains the saved key, an empty string `""` clears it, and `null` is rejected. When saving with the API key input left blank, the page omits that field. The explicit clear button sends `apiKey: ""`.

Connection tests accept an empty JSON object `{}` to reuse the saved URL and key. Optional `url` and `apiKey` fields override those values for the test. Omitting `apiKey` reuses the saved key, an empty string uses an empty key for that test, and `null` is rejected. A successful response has `{ "ok": true, "toolCount": 0, "tools": [] }`, with the actual count and list populated by the MCP endpoint. Settings are saved in `data/openviking.json`, or the file specified by `HIVE_OPENVIKING_CONFIG`.

## OpenViking integration and Agent Plugin

Hive → OpenViking. Sign in at `/openviking` with the Hive administrator key, save the OpenViking URL/API key, test the MCP connection, and view its tools. Enter `http://127.0.0.1:1933` or a deployed HTTP(S) address. The service appends `/mcp` when needed. Key handling and API contracts are described above.

External agent → Hive. The [`integrations/openviking/`](./integrations/openviking/) Agent Plugins 1.0 package uses a local stdio MCP server to inspect Hive devices and tasks, dispatch work, and cancel queued tasks. Configure the plugin with `HIVE_SERVER` and `HIVE_ADMIN_KEY`.

OpenViking provides memory, context, and resource services. Hive Lite provides device status and task dispatch. See [`integrations/openviking/README.md`](./integrations/openviking/README.md) for plugin setup details.

## Known limits

State is stored in a JSON file, pairing codes currently have 32 bits of randomness, and enrollment throttling is process-local. State changes are not transactional. The default `data/` directory contains the administrator key file and the OpenViking configuration, which can include its API key. Protect these files, including any custom paths, and take the administrator key from its file when signing in. This build is for local evaluation. Do not expose it to untrusted networks until these limits and the deployment's HTTPS and access controls are addressed. See [ARCHITECTURE.md](./ARCHITECTURE.md) and [RESEARCH.md](./RESEARCH.md) for the current design and hardening priorities.

## Project status

The repository contains the first server, browser UI, enrollment flow, agent, and Codex/OpenCode adapters. It does not yet provide a multi-user account system, native mobile app, SQLite persistence, or durable task leases. The network API is intended as the boundary for future clients.
