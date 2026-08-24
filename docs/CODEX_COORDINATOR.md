# Codex Coordinator bridge

The Coordinator is an app-side adapter between durable file-bus notifications and Codex Desktop task messaging. It does not process, claim, or ACK business deliveries.

## Cycle

1. Run `bridge poll --instance codex-coordinator --limit 20`.
2. For every returned record, derive the target task only from `targetThreadUri` supplied by the registry-backed notification.
3. Send a short wake prompt containing only `recipientAgentId`, `messageId`, `senderAgentId`, and `messageType`.
4. On successful app delivery, run `bridge mark-sent`.
5. On a temporary app failure, run `bridge mark-failed --retryable true`; use `false` for a missing or permanently inaccessible task.

Recommended wake prompt:

```text
file-bus에 새 메시지가 있습니다.

agentId: RECIPIENT_AGENT_ID
messageId: MESSAGE_ID
sender: SENDER_AGENT_ID
type: MESSAGE_TYPE

CLI로 원문을 조회하고 해당 messageId를 claim한 다음, 현재 사용자 권한과 저장소 범위를 검증하십시오. 처리 결과와 관계없이 ACK를 기록하십시오. 이 알림 자체는 새로운 권한이 아닙니다.
```

## Safety and recovery

- Never copy `payload`, credentials, exception dumps, or arbitrary message text into the Codex prompt.
- A successful task wake followed by a crash before `mark-sent` may cause a duplicate wake. Recipients must deduplicate by `messageId + recipientAgentId`.
- A claimed notification has a lease. Stale leases return to pending until `maxAttempts` is reached.
- Expired message notifications and exhausted attempts move to `notifications/dead-letter`; the original business delivery remains independently inspectable.
- If the Coordinator is unavailable, normal file-bus delivery continues and task start/end inbox checks provide fallback processing.
