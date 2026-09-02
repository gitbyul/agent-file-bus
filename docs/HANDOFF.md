# Agent File Bus 외부 개발자 Handoff

## 1. 공유 목적

이 문서는 `agent-file-bus` 시스템을 다른 개발자의 로컬 환경과 별도 Codex agent 구성에 전달하기 위한 인수인계 문서입니다.

공유 대상은 소스 코드와 공개 계약입니다. 다음 항목은 공유하거나 복사하지 않습니다.

- 현재 개발 환경의 `.agent-bus` 런타임 데이터
- 현재 프로젝트에서 사용하는 agent registry
- inbox, claim, ACK, audit, archive, dead-letter, lock 파일
- 기존 Codex thread URI
- 다른 개발자의 workspace 밖 저장소 접근 권한
- credential, SSH private key, 환경변수 또는 DB 접속정보

새 개발자는 자신의 workspace root, agent ID, Codex thread URI, 역할, 저장소 경로로 독립 runtime을 초기화해야 합니다.

## 2. 전달 대상

| 항목 | 값 |
|---|---|
| 원격 저장소 | `git@github.com:gitbyul/agent-file-bus.git` |
| 기본 브랜치 | `main` |
| 기능 기준 커밋 | `298a88ef5b6b39ee9223e01015b6a315502bab30` |
| 패키지 | `@gitbyul/agent-file-bus` |
| 버전 | `1.2.0` |
| 필요 런타임 | Node.js 20 이상 |
| 언어·모듈 | TypeScript, ESM |
| 스키마 | JSON Schema Draft 2020-12, Ajv |
| 테스트 | Vitest |

현재 운영 모델은 v1.2 `direct handoff`입니다.

- JSON 파일이 업무 원문의 단일 기준입니다.
- 발신 agent는 `send`가 반환한 payload 없는 포인터를 대상 Codex 작업에 직접 전달합니다.
- 수신 agent는 정확한 `messageId`를 inbox에서 조회하고 claim한 후에만 작업합니다.
- 응답도 JSON으로 기록한 뒤 새 포인터를 요청자에게 직접 전달합니다.
- recurring polling Coordinator와 상주 daemon은 사용하지 않습니다.

## 3. 시스템 흐름

```text
Agent A
  ├─ JSON payload 작성
  ├─ agent-bus send
  │    ├─ outbox → routing → Agent B inbox/pending
  │    └─ directHandoffs 반환
  └─ directHandoffs.prompt를 Agent B Codex 작업에 직접 전달
                            │
                            ▼
Agent B
  ├─ inbox에서 messageId 원문 조회
  ├─ exact messageId claim
  ├─ 현재 사용자 권한·workspace·AGENTS 규칙 검증
  ├─ 작업 수행 또는 거절
  ├─ completed/failed/rejected/cancelled ACK
  └─ 응답이 필요하면 JSON send 후 새 handoff를 Agent A에 직접 전달
```

직접 Codex 메시지는 업무 원문이 아니라 JSON 위치를 알리는 포인터입니다.

## 4. 새 개발자 설치 절차

아래 기호를 새 개발자의 실제 경로로 바꿉니다.

- `<TOOLS_ROOT>`: CLI 소스와 빌드를 둘 경로
- `<WORKSPACE_ROOT>`: 참여 agent 저장소들의 공통 workspace root
- `<BUS_ROOT>`: 일반적으로 `<WORKSPACE_ROOT>\.agent-bus`

### 4.1 저장소 준비

```powershell
Set-Location <TOOLS_ROOT>
git clone git@github.com:gitbyul/agent-file-bus.git
Set-Location .\agent-file-bus
npm.cmd ci
npm.cmd run check
npm.cmd run build
```

SSH 접근이 없다면 저장소 관리자가 허용한 HTTPS clone 방식 또는 소스 archive를 사용합니다. private key를 전달하지 않습니다.

### 4.2 독립 runtime 초기화

```powershell
node .\dist\cli.js init `
  --root <BUS_ROOT> `
  --workspace-id <UNIQUE_WORKSPACE_ID> `
  --notifications-enabled false `
  --pretty
```

반드시 새 `<BUS_ROOT>`를 사용합니다. 기존 개발 환경의 `.agent-bus`를 복사해서 시작하지 않습니다.

### 4.3 새 agent 정의

각 agent마다 별도 JSON 파일을 만듭니다.

```json
{
  "agentId": "api-agent-1",
  "role": "backend",
  "codexThreadUri": "codex://threads/REPLACE_WITH_OWN_THREAD_ID",
  "workspaceRoot": "D:\\work\\my-project\\api",
  "capabilities": ["api.inspect", "api.test", "api.contract"],
  "enabled": true,
  "maxConcurrentTasks": 1,
  "wakePolicy": {
    "enabled": false,
    "mode": "codex-thread",
    "debounceMs": 30000,
    "maxAttempts": 5
  }
}
```

규칙:

- `agentId`: 소문자, 숫자, 하이픈만 사용하고 BUS_ROOT 안에서 유일해야 함
- `codexThreadUri`: 새 개발자 자신의 실제 Codex 작업 URI
- `workspaceRoot`: 해당 agent가 사용자에게 허용받은 실제 저장소 경로
- `capabilities`: 요청 routing과 사람이 이해할 수 있는 범위 표현
- `wakePolicy.enabled`: `false` 유지
- 현재 프로젝트의 예제 agent ID와 thread URI를 그대로 사용하지 않음

### 4.4 agent 등록

```powershell
node .\dist\cli.js register `
  --root <BUS_ROOT> `
  --file .\my-agents\api-agent-1.json `
  --pretty
```

모든 agent를 등록한 후 실행합니다.

```powershell
node .\dist\cli.js doctor --root <BUS_ROOT> --pretty
```

## 5. 요청 전달 예시

발신 agent는 자기 workspace 안에 payload 파일을 작성합니다.

```json
{
  "taskId": "api-contract-review-001",
  "summary": "API 응답 계약 검토 요청",
  "requestedChecks": ["schema", "error-codes"]
}
```

```powershell
node <TOOLS_ROOT>\agent-file-bus\dist\cli.js send `
  --root <BUS_ROOT> `
  --from api-agent-1 `
  --to ui-agent-1 `
  --type task.request `
  --payload-file .\agent-request.json `
  --pretty
```

출력의 `result.directHandoffs`마다 `prompt`만 `targetThreadUri`에 직접 전달합니다. payload를 직접 Codex 메시지에 복사하지 않습니다.

## 6. 수신·ACK·응답

```powershell
node <TOOLS_ROOT>\agent-file-bus\dist\cli.js inbox `
  --root <BUS_ROOT> `
  --agent ui-agent-1 `
  --pretty

node <TOOLS_ROOT>\agent-file-bus\dist\cli.js claim `
  --root <BUS_ROOT> `
  --agent ui-agent-1 `
  --instance ui-agent-1-session `
  --message MESSAGE_ID `
  --pretty
```

수신자는 claim 후에도 현재 사용자 허용 범위, workspace, AGENTS 규칙과 파괴적 작업 승인 조건을 검증합니다. 권한 밖 요청은 실행하지 않고 `rejected` ACK를 남깁니다.

```powershell
node <TOOLS_ROOT>\agent-file-bus\dist\cli.js ack `
  --root <BUS_ROOT> `
  --agent ui-agent-1 `
  --instance ui-agent-1-session `
  --message MESSAGE_ID `
  --status completed `
  --pretty
```

응답이 필요하면 새 JSON을 발행합니다.

- `correlationId`: 최초 요청과 동일
- `causationId`: 처리한 요청의 `messageId`
- `conversationId`: 동일 대화 흐름 유지
- `sequence`: 같은 conversation 안에서 증가
- 성공 type: `task.completed` 또는 `query.response`
- 실패 type: `task.failed`

응답 `send`가 반환한 새 `directHandoffs.prompt`를 원 요청자의 Codex 작업에 직접 전달합니다.

## 7. 보존해야 할 시스템 계약

1. one-message-per-file
2. immutable message envelope
3. tmp 완전 쓰기 후 atomic rename
4. at-least-once delivery
5. claim-before-work
6. `messageId + recipientAgentId` 멱등성
7. 수신자별 delivery fan-out
8. `.agent-bus` CLI-only 접근
9. 메시지가 사용자 권한을 확장하지 않음
10. payload 문자열을 shell 명령으로 직접 실행하지 않음
11. direct handoff에 payload·credential·원본 예외를 포함하지 않음
12. recurring Codex polling 자동화를 기본 경로로 사용하지 않음

## 8. 기본 정책

| 정책 | 기본값 |
|---|---|
| 메시지 최대 크기 | 1 MiB |
| 기본 TTL | 24시간 |
| 최대 전달 시도 | 5회 |
| delivery retry | 1초 / 5초 / 30초 / 2분 / 10분 |
| claim lease | 5분 |
| 완료 보관 | 14일 |
| 실패·감사 보관 | 30일 |
| 전달 보장 | at-least-once |
| 전역 순서 | 보장하지 않음 |
| conversation 순서 | `sequence`로 검사 |

## 9. 소스 구조

| 경로 | 책임 |
|---|---|
| `src/cli.ts` | CLI 인자 파싱, JSON 출력, exit code |
| `src/message.ts` | envelope 생성, outbox 발행, direct handoff 생성 |
| `src/dispatcher.ts` | routing, fan-out, lease·TTL 복구 |
| `src/operations.ts` | inbox, claim, ACK, retry, dead-letter |
| `src/io.ts` | 안전한 JSON 읽기, atomic write |
| `src/registry.ts` | agent 등록 및 조회 |
| `src/validation.ts` | Ajv schema 검증 |
| `src/notifications.ts` | v1.1 호환 bridge, 기본 비활성 |
| `schemas/` | 공개 JSON 계약 |
| `tests/` | 단위·통합·동시성 검증 |

## 10. 검증 및 도입 완료 조건

```powershell
npm.cmd run check
npm.cmd pack --dry-run
git diff --check
git status --short --branch
node .\dist\cli.js doctor --root <BUS_ROOT> --pretty
```

도입 완료 조건:

- 모든 새 agent가 자신의 정보로 registry에 등록됨
- doctor 성공
- 각 agent self-message send → direct handoff → claim → ACK 성공
- 역할 간 요청·응답 1회 성공
- 최종 pending/claim/dead-letter 상태 확인
- recurring Coordinator automation이 없음

## 11. 알려진 제한

- 같은 머신과 공유 filesystem에서만 동작합니다.
- 다른 머신 간 통신과 네트워크 분산 lock은 지원하지 않습니다.
- exactly-once를 보장하지 않습니다.
- file-bus 자체는 Codex direct prompt 전달 성공을 추적하지 않습니다.
- 휴면 Codex 작업을 polling으로 자동 활성화하지 않습니다.
- 웹 대시보드와 상주 daemon은 없습니다.
- agent role enum은 현재 `backend`, `scheduler`, `frontend`, `routing`입니다. 다른 역할이 필요하면 schema와 TypeScript type을 함께 확장해야 합니다.
- v1.1 notification bridge는 호환 목적으로 남아 있지만 기본 운영 경로가 아닙니다.

## 12. 공유 시 권장·금지 사항

권장:

1. Git 저장소 접근 권한을 부여하고 clone하도록 함
2. 특정 release commit 또는 tag를 고정해 검증
3. 새 개발자가 자기 runtime과 registry를 구성
4. self-test와 역할 교차 테스트 완료 후 실제 업무 사용

금지:

- 현재 `.agent-bus` 디렉터리를 압축해 전달
- 현재 프로젝트의 agent JSON을 다른 환경의 실제 설정으로 복사
- 기존 thread URI 재사용
- SSH private key나 credential 공유
- 공용 네트워크 드라이브에서 lock semantics 검증 없이 사용

## 13. 새 개발자 체크리스트

- [ ] 저장소 clone 및 기능 기준 commit 확인
- [ ] Node.js 20 이상 확인
- [ ] `npm.cmd ci`, `npm.cmd run check`, build 통과
- [ ] 독립 `<BUS_ROOT>` 초기화
- [ ] notifications disabled 확인
- [ ] 자신의 agent ID와 thread URI로 registry 작성
- [ ] workspaceRoot가 각 agent의 승인 범위와 일치하는지 확인
- [ ] doctor 통과
- [ ] agent별 self-test와 ACK 완료
- [ ] 역할 간 request/response direct handoff 테스트 완료
- [ ] pending/claim/dead-letter 상태 확인
- [ ] recurring polling 자동화가 없는지 확인
- [ ] 각 agent의 AGENTS.md 또는 지속 지침에 onboarding 규칙 반영

## 14. 관련 문서

- [README](../README.md)
- [Codex agent 온보딩](CODEX_ONBOARDING.md)
- [Direct handoff 프로토콜](CODEX_DIRECT_HANDOFF.md)
- [전달용 메시지](HANDOFF_MESSAGE.md)
