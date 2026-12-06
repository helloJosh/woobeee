# ai PRD — AI 요청하기

## 개요

웹의 "AI 요청하기"에 글과 이미지(예: App Store 상품 목록 스크린샷)를 올리면, 별도 컨테이너(`ai-worker`)의
Claude Code(`claude -p`)가 MCP 도구로 **공동구매 차수 상품**과 **일정(할 일)** 을 *제안*한다. 사용자가
웹에서 제안을 확인·승인하면 그때 등록된다. 설계 근거는
`docs/superpowers/specs/2026-11-06-ai-request-mcp-design.md`, 결정은 `docs/_global/adr/ADR-005-kafka-ai-requests.md`.

- 백엔드: app-mvc `com.woobeee.mvc.ai`, 사용자 API `/api/back/ai`, 워커 전용 내부 API `/internal/ai`
- 워커: `ai-worker/` (Node/TypeScript). Kafka `ai.request.v1` 를 소비하고, MCP 서버(stdio)를 `claude` 의 자식 프로세스로 띄운다
- 전달은 at-least-once, 소비는 멱등이다. 발행 상태는 DB(`ai_outbox`)가 들고 있다
- AI 는 제안만 한다. 반영은 승인 시점에 app-mvc 가 **요청자 권한으로 기존 서비스**를 호출해 한다
- 인증은 구독 로그인 토큰(`CLAUDE_CODE_OAUTH_TOKEN`), 사용자는 본인 1명. 작업은 한 번에 하나(직렬)
- 화면은 별도 페이지가 아니라 **모달**이다: 차수 관리(`/pokemon/{handle}/{sequence}/manage`, 그 차수가 대상)와 일정(`/schedule`)에서 연다. 진행 중 요청은 어느 화면에서 열어도 같은 것이 보인다
- 판단 로직은 `front/lib/ai.ts` 에 두고 `lib/ai.test.ts` 가 고정한다

## 인수 기준 (Acceptance Criteria)

| ID | 시나리오 | 기대 결과 |
| --- | --- | --- |
| AI-AC-01 | 요청 접수 | 로그인 필수(없으면 401 `ai_loginRequired`). 글·이미지 모두 비면 400 `ai_emptyRequest`. 이미지는 ≤ 5장·장당 ≤ 5 MB·png/jpeg/webp 만(위반은 400, 업로드·저장 전에 거절). 요청(`RECEIVED`)과 outbox(`PENDING`)는 **한 트랜잭션**으로 저장된다 |
| AI-AC-02 | 사용자당 진행 중 요청 1건 | 진행 중(`RECEIVED`·`PROCESSING`·`FAILED`)인 요청이 있으면 새 요청은 409 `ai_requestInProgress`(업로드·저장 전에 거절). 동시에 두 번 제출해도 DB 부분 유니크 인덱스가 하나만 허용하고, `DEAD` 재시도도 같은 제한을 받는다. `DRAFTED`·`APPLIED`·`DEAD` 는 진행 중이 아니다 |
| AI-AC-03 | 발행(아웃박스) | 발행기가 `PENDING` 행을 `ai.request.v1`(키 = `requestId`)로 보내고 `PUBLISHED` 로 바꾼다. 실패하면 지수 백오프(`min(2^n × 5초, 10분)`)로 다시 시도하고, 8회를 넘으면 outbox `DEAD`·요청 `DEAD`(`publish_failed`) — `FAILED` 로 두면 진행 중으로 남아 사용자가 막히고 재시도도 안 되므로, 수동 재시도(AI-AC-10)로 되살릴 수 있게 `DEAD` 로 둔다. Kafka 가 죽어 있어도 접수는 성공한다 |
| AI-AC-04 | 발행 중복·동시성 | 같은 이벤트가 두 번 나갈 수 있다(소비 측이 받아낸다). 발행기 둘이 떠도 `FOR UPDATE SKIP LOCKED` 로 같은 행을 잡지 않는다 |
| AI-AC-05 | claim | `RECEIVED`, 또는 리스가 만료된 `PROCESSING`·`FAILED` 만 CAS 로 `PROCESSING` 이 된다(`attempts+1`, 리스 5분). 이미 `DRAFTED`·`APPLIED`·`DEAD` 이거나 리스가 살아 있으면 409 `ai_notClaimable` |
| AI-AC-06 | attempt 펜싱 | complete·fail·제안·읽기 호출은 claim 응답의 `attempt` 가 현재 `attempts` 와 같을 때만 받는다. 리스 만료 뒤 늦게 온 이전 워커의 보고는 409 `ai_staleAttempt` |
| AI-AC-07 | 완료·제안 기록 | 제안은 `ai_request_actions` 에 `PENDING` 으로만 쌓이고(`UNIQUE(request_id, action_key)` 로 중복 제안은 무시) 아무것도 등록되지 않는다. 제안이 0건이어도 complete 하면 `DRAFTED` 다 |
| AI-AC-08 | 실패·재처리 | 워커가 fail 을 보고하면 처리 횟수 3회 미만은 `FAILED`(재시도 가능 시각 = `lease_until`)로 두고 같은 토픽으로 재발행한다. 3회째는 `DEAD` 로 두고 `ai.request.dlq` 에 기록 이벤트를 남긴다(DLQ 발행 실패는 삼킨다) |
| AI-AC-09 | 리스 스위퍼 | 리스가 만료된 `PROCESSING` 은 스위퍼가 `lease_expired` 로 실패 처리하고 AI-AC-08 경로로 재발행한다. 리스가 살아 있는 것은 건드리지 않는다 |
| AI-AC-10 | 수동 재시도 | `DEAD` 만 `POST /retry` 로 다시 돌린다(그 외 409 `ai_notRetryable`). 요청자 본인 또는 전역 운영자만이고, 남에게는 404 다. `attempts` 가 0 으로 리셋되고 새 outbox 가 쌓인다 |
| AI-AC-11 | 승인 멱등 | apply 는 `PENDING → APPLIED` CAS 가 성공한 요청만 실제로 등록한다. 요청이 `DRAFTED` 가 아니면(아직 처리 중이거나 실패) 409 `ai_notReady`. 두 번 눌러도 한 번만 반영되고 두 번째는 409 `ai_actionAlreadyDone`. 모든 제안이 `APPLIED`·`REJECTED` 가 되면 요청은 `APPLIED` 가 된다 |
| AI-AC-12 | 승인 권한 위반 | 기존 서비스가 권한·존재 예외(401/403/404)를 던지면 apply 는 403 `ai_applyForbidden`, 그 밖의 규칙 위반(이미 있는 상품 이름 등)은 400 `ai_applyRejected` 이고 **제안은 `PENDING` 으로 남는다**(CAS 가 함께 롤백). 요청 상태도 그대로다 |
| AI-AC-13 | 내부 API 인증 | `/internal/ai/**` 는 헤더 `X-Ai-Worker-Secret` 이 서버 시크릿과 일치할 때만 통과한다. 틀리거나 없으면 401 `ai_workerUnauthorized`. 서버 시크릿이 비어 있으면 모두 401 이다 |
| AI-AC-14 | 요청자 범위 | 제안·읽기 도구는 요청의 요청자 범위로만 동작한다. 남의 차수에는 제안이 기록되지 않고(`NOT_THE_HOST`), 도구 입력에는 회원 식별자가 없다 |
| AI-AC-15 | 조회·승인은 본인만 | 다른 회원의 요청 조회·승인·거절은 404(존재를 드러내지 않는다). `GET /requests/latest` 는 내 가장 최근 요청을 준다(없으면 `data` 가 null) — 진행 중에 새로고침한 화면이 요청을 다시 찾고, 진행 중이라 새 요청을 못 내는 사용자가 막히지 않게 한다 |
| AI-AC-16 | 워커 소비 | claim 이 409 이면 작업 없이 건너뛰고 오프셋을 커밋한다. 실패는 `api.fail` 로 보고한다. 오프셋은 **처리 뒤**에 커밋하고, app-mvc 에 닿지 못하면 커밋하지 않고 다시 처리한다. 임시 폴더는 항상 정리한다 |
| AI-AC-17 | MCP 도구 | 입력은 zod 스키마로 검증하고(빈 목록·음수 가격·51개 등 거절), 서버 오류는 도구 오류로 돌려준다. 노출 도구는 `list_my_rounds`·`get_round_products`·`list_my_projects`·`propose_round_products`·`propose_task` 다섯 개뿐이다. `claude` 에게는 MCP 서버 `woobeee` 외의 도구(`Read`·`Bash` 등)를 주지 않고, 이미지는 파일 경로가 아니라 stdin 의 base64 블록으로 넘긴다(프롬프트 인젝션이 파일·환경변수를 읽지 못하게) |
| AI-AC-18 | 프런트 화면 로직 | 이미지 사전 검증은 서버와 같은 한도, 폴링은 진행 중 상태에서만, 진행 중이면 제출을 막는다, 제안 0건은 "제안 없음" |
| AI-AC-20 | 대상 차수 | 차수 관리 모달은 글 맨 위에 `[대상 차수 #id · 이름 · 통화]` 한 줄을 붙여 보내고(이미지만 보내도 붙는다), 화면에는 그 줄을 숨겨 보인다. 워커 프롬프트는 이 줄을 대상 차수로 읽되 `list_my_rounds` 로 내 차수인지 먼저 확인하게 한다 — 등록은 여전히 승인 시 요청자 권한으로 검증된다. 일정 모달은 대상 줄이 없다. 승인으로 등록되면 모달 뒤의 화면이 목록을 다시 읽는다 |
| AI-AC-19 | 직렬 처리 | 워커는 이벤트를 한 번에 하나씩 끝까지 처리한다(파티션 1·소비자 1·병렬 없음). 긴 처리 중에도 heartbeat 를 보내 리밸런스가 나지 않는다 |
| AI-AC-21 | 실행 기록 | 워커는 complete·fail 보고에 실행 지표(`metrics`: 걸린 시간·턴 수·입력/출력/캐시 토큰·비용)를 함께 싣고, app-mvc 는 **받아들인 보고마다** `ai_request_runs` 에 한 줄(`COMPLETED`·`FAILED`)을 남긴다. 지표는 전부 선택이다 — 없거나 일부만 와도 보고는 받아들이고 빈 값으로 남긴다(타임아웃은 걸린 시간만 안다). 펜싱에 걸린 보고(AI-AC-06)는 남기지 않는다. 걸린 시간은 워커가 잰 벽시계 시간이고, 리스 만료로 스위퍼가 실패 처리한 실행은 보고가 없으므로 기록도 없다. 기록만 하고 화면·API 로 내보내지 않는다 |

## 테스트 매핑

| AC | 테스트 |
| --- | --- |
| AI-AC-01·02 | `AiRequestServiceTest`, `AiRequestRepositoryTest`(`AI_AC_19_*`, `AI_AC_02_*`), `AiPipelineIntegrationTest`(`AI_AC_19_*`) |
| AI-AC-03 | `AiOutboxPublisherTest`, `AiRequestRepositoryTest`(`AI_AC_03_markPublishFailed_*`), `AiPipelineIntegrationTest`(`AI_AC_03_intake*`), `AiKafkaRoundTripTest`(실 브로커가 있을 때만) |
| AI-AC-04 | `AiOutboxRepositoryTest`(`AI_AC_04_*`), `AiOutboxPublisherTest`(`AI_AC_04_*`) |
| AI-AC-05·06 | `AiRequestRepositoryTest`, `AiWorkerServiceTest`, `AiToolServiceTest` |
| AI-AC-07 | `AiToolServiceTest`, `AiRequestRepositoryTest`(`AI_AC_07_*`) |
| AI-AC-08·09 | `AiFailureHandlerTest`, `AiLeaseSweeperTest`, `AiRequestRepositoryTest` |
| AI-AC-10 | `AiRequestServiceTest`(`AI_AC_10_*`), `AiRequestRepositoryTest`(`AI_AC_10_*`) |
| AI-AC-11·12 | `AiRequestApplyTest`, `AiActionApplierTest`, `AiPipelineIntegrationTest`(롤백·멱등을 실 DB 에서) |
| AI-AC-13 | `AiWorkerSecretFilterTest` |
| AI-AC-14·15 | `AiRequesterScopeTest`, `AiToolServiceTest`, `AiRequestServiceTest`(`AI_AC_15_*`) |
| AI-AC-16·19 | `ai-worker/test/handler.test.ts`, `consumer.test.ts`, `claudeRunner.test.ts`, `internalApi.test.ts` |
| AI-AC-17 | `ai-worker/test/mcpTools.test.ts`, `mcpConfig.test.ts`, `prompt.test.ts`, `scripts/smoke-mcp.mjs` |
| AI-AC-18·20 | `front/lib/ai.test.ts` (대상 줄은 `ai-worker/test/prompt.test.ts` 도) |
| AI-AC-21 | `AiWorkerServiceTest`(`AI_AC_21_*`), `ai-worker/test/claudeRunner.test.ts`·`handler.test.ts`·`internalApi.test.ts`(`AI_AC_21 …`), 스키마는 `SchemaValidationTest` |

`AiPipelineIntegrationTest` 는 테스트 트랜잭션으로 감싸지 않고 `market_test` 에 실제로 쓰고 지운다 — 서비스가 던진 예외가
서비스의 트랜잭션을 되돌리는지가 핵심이라 감싸면 증명이 되지 않는다. 시작 전에 DB 이름이 `market_test` 인지 확인한다.

## 운영 지표 (기록만 한다)

결과 품질·응답시간·비용·실패 사례를 **기록**한다. 집계 화면이나 API 는 없고, 아래 쿼리로 직접 본다. 이 수치로 프롬프트나
모델을 바꾸는 개선은 아직 하지 않았다.

| 지표 | 어디에 남나 |
| --- | --- |
| 결과 품질(승인율) | `ai_request_actions.status` — 제안마다 `PENDING`·`APPLIED`(승인)·`REJECTED`(거절) |
| 응답시간 | `ai_request_runs.duration_ms`(claude 실행 한 번), 접수부터 제안까지는 `ai_request_runs.created_at − ai_requests.created_at` |
| 비용 | `ai_request_runs` 의 토큰 네 종류와 `cost_usd`. `cost_usd` 는 claude 가 알려 주는 **API 요금 기준 환산값**이다 — 구독 로그인(`CLAUDE_CODE_OAUTH_TOKEN`)으로 돌면 실제 청구액이 아니다 |
| 실패 사례 | `ai_request_runs.outcome = 'FAILED'` 와 `ai_requests.last_error`·`attempts`, 재시도 소진은 `ai.request.dlq` |

```sql
-- 승인율: 결정이 난 제안 중 승인된 비율
SELECT type,
       count(*) FILTER (WHERE status = 'APPLIED')  AS applied,
       count(*) FILTER (WHERE status = 'REJECTED') AS rejected,
       count(*) FILTER (WHERE status = 'PENDING')  AS pending,
       round(100.0 * count(*) FILTER (WHERE status = 'APPLIED')
             / NULLIF(count(*) FILTER (WHERE status IN ('APPLIED', 'REJECTED')), 0), 1) AS approval_pct
  FROM ai_request_actions
 GROUP BY type;

-- 응답시간(실행 한 번)과 비용
SELECT outcome,
       count(*)                                                          AS runs,
       percentile_cont(0.5)  WITHIN GROUP (ORDER BY duration_ms)         AS p50_ms,
       percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)         AS p95_ms,
       round(avg(input_tokens + cache_read_tokens + cache_creation_tokens)) AS avg_input_tokens,
       round(avg(output_tokens))                                         AS avg_output_tokens,
       sum(cost_usd)                                                     AS total_cost_usd
  FROM ai_request_runs
 GROUP BY outcome;
```
