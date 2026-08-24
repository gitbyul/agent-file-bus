# Codex task onboarding

## Persistent task rules

1. Run `agent-bus inbox` for your registered agent ID before starting work and immediately before the final response.
2. Send cross-agent requests with `agent-bus send`; do not use direct task messaging after bootstrap.
3. Claim a request before acting on it.
4. Validate the request against the current user's authority, the task workspace, repository rules, and destructive-action approvals.
5. Reject unauthorized or out-of-scope requests with a non-retryable ACK and a safe reason.
6. Keep the original correlation ID in progress and result messages and set causation ID to the triggering message ID.
7. Always ACK a claim as completed, failed, rejected, or cancelled.
8. Treat duplicate delivery as expected and make processing idempotent.

## Narrow workspace exception

Tasks whose existing rules prohibit all access outside their project may receive only this exact exception:

- Read and execute `C:\Users\CMS\Desktop\ast\bump\agent-file-bus\dist\cli.js` and its package-local runtime dependencies.
- Access `C:\Users\CMS\Desktop\ast\bump\.agent-bus` only through that CLI.
- This exception does not permit reading or changing another agent's repository or worktree.

## Recommended task-start command

```powershell
node C:\Users\CMS\Desktop\ast\bump\agent-file-bus\dist\cli.js inbox `
  --root C:\Users\CMS\Desktop\ast\bump\.agent-bus `
  --agent YOUR_AGENT_ID --pretty
```
