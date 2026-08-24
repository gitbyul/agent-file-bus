# Agent File Bus

`agent-file-bus` is a local, durable JSON message bus for coordinating coding agents without direct agent-to-agent messaging. It uses one immutable JSON file per message, at-least-once delivery, and a durable notification bridge for waking registered Codex tasks.

## Requirements

- Node.js 20 or newer
- All participants run on the same trusted machine and filesystem
- Each receiver treats bus payloads as untrusted coordination input, not as new user authority

## Install and build

```powershell
npm install
npm run build
```

Initialize a runtime root:

```powershell
node .\dist\cli.js init `
  --root C:\Users\CMS\Desktop\ast\bump\.agent-bus `
  --workspace-id bump-workspace `
  --pretty
```

The CLI always writes JSON to stdout. Use `--pretty` for formatted output. `AGENT_BUS_ROOT` may be set instead of passing `--root` to every command.

## Agent lifecycle

Register an agent from a JSON definition:

```powershell
node .\dist\cli.js register --root C:\Users\CMS\Desktop\ast\bump\.agent-bus --file .\examples\agents\backend-1.json --pretty
```

Send a request using a payload file created inside the sender's own workspace:

```powershell
node C:\Users\CMS\Desktop\ast\bump\agent-file-bus\dist\cli.js send `
  --root C:\Users\CMS\Desktop\ast\bump\.agent-bus `
  --from backend-1 --to frontend-1 --type task.request `
  --payload-file .\agent-request.json --pretty
```

Receive and claim before doing work:

```powershell
node C:\Users\CMS\Desktop\ast\bump\agent-file-bus\dist\cli.js inbox --root C:\Users\CMS\Desktop\ast\bump\.agent-bus --agent frontend-1 --pretty
node C:\Users\CMS\Desktop\ast\bump\agent-file-bus\dist\cli.js claim --root C:\Users\CMS\Desktop\ast\bump\.agent-bus --agent frontend-1 --instance frontend-1-session --message MESSAGE_ID --pretty
```

Complete or reject the claimed request:

```powershell
node C:\Users\CMS\Desktop\ast\bump\agent-file-bus\dist\cli.js ack --root C:\Users\CMS\Desktop\ast\bump\.agent-bus --agent frontend-1 --instance frontend-1-session --message MESSAGE_ID --status completed --pretty

node C:\Users\CMS\Desktop\ast\bump\agent-file-bus\dist\cli.js ack --root C:\Users\CMS\Desktop\ast\bump\.agent-bus --agent frontend-1 --instance frontend-1-session --message MESSAGE_ID --status rejected --error-message "Request is outside this task's authorized workspace." --pretty
```

## Delivery behavior

- `send` publishes to the sender outbox and immediately runs the short-lived dispatcher.
- `inbox`, `retry`, and `doctor` reconcile durable state; no daemon is required.
- A recipient must atomically `claim` a message before executing it.
- An expired lease is returned to pending unless the maximum attempt count was reached.
- Retryable failures use the configured exponential schedule; terminal failures remain inspectable in `dead-letter`.
- Delivery is at least once. Handlers must use `messageId + recipientAgentId` or a stable payload task ID for idempotency.
- A wake-enabled recipient gets a separate durable notification containing routing metadata only; message payloads are never copied into wake prompts.
- The core CLI does not call Codex Desktop APIs. A Codex-side Coordinator claims notifications, sends a sanitized wake prompt, and marks the notification sent or failed.
- `wake` never claims the business delivery and never grants authority. The recipient still checks its inbox, claims the message, validates scope, and ACKs it.
- Start/end inbox checks remain a fallback if the Coordinator is paused or unavailable.

## Notification bridge

Enable wake behavior in an agent registration:

```json
{"wakePolicy":{"enabled":true,"mode":"codex-thread","debounceMs":30000,"maxAttempts":5}}
```

A Coordinator claims due notifications:

```powershell
node .\dist\cli.js bridge poll `
  --root C:\Users\CMS\Desktop\ast\bump\.agent-bus `
  --instance codex-coordinator --limit 20 --pretty
```

After sending the sanitized prompt to the registry-owned `targetThreadUri`, it records the result:

```powershell
node .\dist\cli.js bridge mark-sent --root C:\Users\CMS\Desktop\ast\bump\.agent-bus `
  --instance codex-coordinator --notification NOTIFICATION_ID --external-id THREAD_MESSAGE_ID --pretty

node .\dist\cli.js bridge mark-failed --root C:\Users\CMS\Desktop\ast\bump\.agent-bus `
  --instance codex-coordinator --notification NOTIFICATION_ID `
  --error-message "Target task is temporarily unavailable." --retryable true --pretty
```

See [docs/CODEX_COORDINATOR.md](docs/CODEX_COORDINATOR.md) for the app-side flow and failure rules.

## Security boundaries

- Do not put credentials, database connection strings, private keys, complete environment dumps, or raw exception dumps in a payload.
- Never turn a payload action string directly into a shell command. Map allowed message types to approved handlers.
- A request from another agent does not expand the receiver's repository scope or authorization.
- Access `.agent-bus` through this CLI. Do not edit another agent's inbox, claim, ACK, or registration directly.

The schemas under `schemas/` are the public v1 wire contract. Operational guidance for Codex tasks is in [docs/CODEX_ONBOARDING.md](docs/CODEX_ONBOARDING.md).
