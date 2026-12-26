# Architecture

DSH Hive Lite is a small, self-hosted control plane for coordinating enrolled devices. The first implementation is a single Node.js process with a browser dashboard, enrollment flow, device polling agent, task queue, and local Harness adapters.

## Components

- `server.js` serves the dashboard and JSON API, authenticates the administrator and enrolled devices, tracks presence, and dispatches tasks.
- `enroll.js` exchanges a short-lived pairing code for a device credential.
- `agent.js` sends heartbeats, polls for assigned work, invokes one configured adapter, and reports the result.
- `adapters/` contains local Codex and OpenCode process adapters. Harnesses execute on the enrolled device.
- `public/` contains the dashboard and browser enrollment page.

Devices make outbound HTTP requests to the service. For access outside the host, place it behind a trusted HTTPS reverse proxy or tunnel. A tunnel only exposes the service endpoint. Application credentials and authorization remain the responsibility of this service.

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
