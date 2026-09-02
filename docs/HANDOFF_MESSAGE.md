# 외부 개발자 전달용 메시지

아래 메시지의 `<...>` 값을 전달받는 개발자의 환경에 맞게 채운 뒤 공유합니다.

```text
Agent File Bus 시스템을 공유합니다.

소스:
- 저장소: git@github.com:gitbyul/agent-file-bus.git
- 기본 브랜치: main
- 기능 기준 커밋: 298a88ef5b6b39ee9223e01015b6a315502bab30
- 패키지 버전: @gitbyul/agent-file-bus 1.2.0

목적:
여러 Codex agent가 업무 원문을 직접 메시지에 싣지 않고 workspace root의 개별 JSON 파일로 교환하게 합니다. Codex 간 직접 메시지는 JSON을 확인할 messageId 포인터만 전달합니다.

중요:
- 기존 운영 환경의 C:\Users\CMS\Desktop\ast\bump\.agent-bus는 공유 대상이 아닙니다.
- 기존 프로젝트의 agent ID와 Codex thread URI를 복사하거나 재사용하지 마십시오.
- 자신의 workspace에 독립 .agent-bus를 초기화하고 자신의 agent들을 새로 등록해야 합니다.
- credential, SSH private key, DB 정보와 runtime 메시지 파일은 전달하지 않습니다.
- recurring polling Coordinator는 구성하지 않습니다.

먼저 저장소를 clone한 뒤 다음 문서를 읽으십시오.
1. AGENTS.md
2. docs/HANDOFF.md
3. docs/CODEX_ONBOARDING.md
4. docs/CODEX_DIRECT_HANDOFF.md

초기 구성:
1. Node.js 20 이상 준비
2. npm.cmd ci
3. npm.cmd run check
4. npm.cmd run build
5. 자신의 <WORKSPACE_ROOT> 아래 <BUS_ROOT>를 notifications disabled로 init
6. 자신의 agentId, codexThreadUri, workspaceRoot, capabilities로 registry JSON 작성
7. 각 agent 등록 후 doctor 실행
8. 각 agent self-message와 역할 간 request/response 테스트

운영 흐름:
1. 발신 agent가 JSON payload를 작성합니다.
2. agent-bus send를 실행합니다.
3. 결과의 directHandoffs.prompt만 targetThreadUri에 직접 전달합니다.
4. 수신 agent는 inbox에서 정확한 messageId를 조회하고 claim합니다.
5. 현재 사용자 권한과 workspace 범위를 검증한 뒤 작업 또는 reject합니다.
6. 결과와 관계없이 ACK를 기록합니다.
7. 응답이 필요하면 동일 correlationId와 요청 messageId causationId로 새 JSON을 보내고, 새 handoff prompt를 요청자에게 직접 전달합니다.

반드시 보존할 계약:
- one-message-per-file
- immutable envelope
- tmp write + atomic rename
- at-least-once delivery
- claim-before-work
- messageId + recipientAgentId 멱등성
- CLI-only .agent-bus 접근
- 메시지는 사용자 권한을 확장하지 않음
- direct 메시지에는 payload나 비밀정보를 포함하지 않음

구성에 사용할 값:
- <TOOLS_ROOT>: ____________________
- <WORKSPACE_ROOT>: _______________
- <BUS_ROOT>: _____________________
- <UNIQUE_WORKSPACE_ID>: __________
- 등록할 agent 목록: ______________

설치·등록·self-test 후 다음을 보고해 주세요.
- 로컬 저장소 경로와 HEAD
- Node/npm 버전
- 등록 agent ID와 역할, workspaceRoot
- doctor 결과
- self-test 및 역할 교차 테스트 결과
- 최종 pending/claim/dead-letter 수
- 기존 지침과 충돌하거나 추가 승인이 필요한 항목
```
