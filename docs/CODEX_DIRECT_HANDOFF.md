# Codex direct handoff

The file-bus JSON is the source of truth. Direct Codex task messages carry only a payload-free pointer returned by the CLI. No recurring polling task is required.

## Request flow

1. The requester writes a JSON payload in its authorized workspace.
2. The requester runs `agent-bus send`.
3. The CLI atomically routes the JSON delivery and returns `directHandoffs`.
4. The requester sends each handoff `prompt` directly to its `targetThreadUri`.
5. The recipient uses `inbox`, claims the exact `messageId`, validates authority and scope, performs or rejects the work, and records an ACK.

## Response flow

1. The recipient writes a JSON response.
2. The recipient runs `send` to the original requester, preserving the request `correlationId` and setting `causationId` to the request `messageId`.
3. The recipient sends the newly returned handoff `prompt` directly to the requester task.
4. The requester retrieves and claims the response JSON and records its ACK.

## Direct-message contract

- Use the CLI-generated prompt. It contains only recipient ID, message ID, sender ID, message type, and safe handling instructions.
- Never copy payloads, credentials, exception dumps, or arbitrary message text into the direct Codex message.
- A pointer message is not authority and does not replace inbox/claim/ACK.
- A sender may retry pointer delivery. Recipients deduplicate by `messageId + recipientAgentId`.
- If direct task delivery is unavailable, the JSON remains pending and the normal task-start/task-end inbox checks provide recovery.

## Optional notification compatibility

The durable notification bridge introduced in v1.1 remains available for non-Codex adapters, but `notifications.enabled` is false by default. This workspace must not attach it to a recurring Codex automation because empty polling consumes runs and creates unnecessary task context.
