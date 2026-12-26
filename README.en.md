# DSH Hive Lite

A lightweight, self-hosted device hive for pairing devices, tracking presence, and dispatching tasks to local Harness agents. The service and browser dashboard run as one Node.js process. Codex and OpenCode adapters run on the device that executes each task.

This repository is an early single-user prototype. It is organized separately from DSH GO and currently uses a small standalone implementation rather than importing DSH GO's application runtime.

## Requirements

- Node.js 22 or newer
- Codex CLI or OpenCode CLI on any device that will execute tasks

## Start the service

Create a private administrator key and start the service.

```powershell
$bytes = [byte[]]::new(32)
[Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
$env:HIVE_ADMIN_KEY = [Convert]::ToBase64String($bytes)
npm start
```

Open `http://127.0.0.1:8790/` and enter the administrator key. `PORT` changes the listening port and `HIVE_DB` changes the JSON state file path. The service binds to loopback by default.

## Enroll and run an execution device

Create a pairing code in the dashboard. On the device that will run tasks, configure the service address and enroll it.

```powershell
$env:HIVE_SERVER = 'http://127.0.0.1:8790'
node .\enroll.js ABCD1234 'My PC' windows
$env:HIVE_CREDENTIAL_FILE = '.\device-credential.json'
$env:HIVE_ADAPTER_MODULE = '.\adapters\codex.js'
$env:HIVE_WORKSPACE = 'C:\path\to\your\project'
npm run agent
```

For OpenCode, set `HIVE_ADAPTER_MODULE` to `./adapters/opencode.js`. `CODEX_BIN` and `OPENCODE_BIN` select alternate executable paths. `HIVE_TASK_TIMEOUT_MS` sets the task time limit. Adapters launch the configured executable without a shell and Codex uses workspace-write sandboxing.

The `/join` page can enroll a browser as a device. Its device credential is stored in browser local storage. A browser enrollment does not provide a local Harness execution process.

## API overview

- `GET /healthz`
- `POST /v1/pairing-codes` with the administrator bearer credential
- `POST /v1/devices/enroll` with a pairing code
- `GET /v1/devices` and `DELETE /v1/devices/{id}` with the administrator credential
- `POST /v1/heartbeat` and `GET /v1/tasks/next` with a device credential
- `POST /v1/tasks`, `GET /v1/tasks`, and `GET /v1/tasks/{id}` with the administrator credential
- `POST /v1/tasks/{id}` cancels a queued task
- `POST /v1/tasks/{id}/result` with the assigned device credential

## Known limits

State is stored in a JSON file, pairing codes currently have 32 bits of randomness, and enrollment throttling is process-local. State changes are not transactional. This build is for local evaluation. Do not expose it to untrusted networks until these limits and the deployment's HTTPS and access controls are addressed. See [ARCHITECTURE.md](./ARCHITECTURE.md) and [RESEARCH.md](./RESEARCH.md) for the current design and hardening priorities.

## Project status

The repository contains the first server, browser UI, enrollment flow, agent, and Codex/OpenCode adapters. It does not yet provide a multi-user account system, native mobile app, SQLite persistence, or durable task leases. The network API is intended as the boundary for future clients.
