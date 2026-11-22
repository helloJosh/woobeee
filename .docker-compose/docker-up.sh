#!/usr/bin/env bash
#
# 운영 기동(Docker 컨테이너): 인프라(postgres·redis·minio)와 app-mvc·front 이미지를 빌드해 띄운다.
# AI 요청하기(kafka·kafka-ui·ai-worker)는 .env 에 비밀값이 있으면 함께 띄운다(아래 참고).
#
# 비밀값은 이 파일에 적지 않는다. 실행하는 셸에서 먼저 export 한다(없으면 로컬 기본값):
#
#   export GOOGLE_CLIENT_SECRET='...'
#   export GOOGLE_REDIRECT_URI='https://www.woobeee.com/auth/google/callback'
#   export S3_PUBLIC_ENDPOINT='https://image.woobeee.com'
#   .docker-compose/docker-up.sh
#
# AI 요청하기(kafka·kafka-ui·ai-worker, ADR-005)
#   .env(또는 셸)에 AI_WORKER_SECRET 과, CLAUDE_CODE_OAUTH_TOKEN 또는 ANTHROPIC_API_KEY 가 있으면
#   함께 띄운다. 없으면 건너뛴다 — 비밀 없이 워커를 올려 봐야 요청을 처리하지 못한다.
#   AI 를 끄고 싶으면:  SKIP_AI=1 .docker-compose/docker-up.sh
#
# 주의
#  - app-mvc 컨테이너는 실제 `market` DB 에 붙고 부팅할 때 Flyway 가 미적용 마이그레이션을 돌린다.
#  - :3000 · :8000 을 로컬 프로세스(scripts/dev-up.sh)가 쥐고 있으면 포트 충돌이 난다. 먼저 내린다.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# 서비스 이름을 주면 depends_on 으로 postgres·redis·minio 도 함께 뜬다.
docker compose -f .docker-compose/docker-compose.yml up -d --build app-mvc front

# .env 와 셸 export 둘 다에서 값을 본다(셸이 우선 — compose 와 같은 규칙). 값 자체는 출력하지 않는다.
env_has() {
    [ -n "${!1:-}" ] && return 0
    [ -f .docker-compose/.env ] && grep -Eq "^$1=.+" .docker-compose/.env
}

AI_SERVICES=""
if [ "${SKIP_AI:-}" = 1 ]; then
    echo "AI 요청하기: SKIP_AI=1 — 건너뜀"
elif env_has AI_WORKER_SECRET && { env_has CLAUDE_CODE_OAUTH_TOKEN || env_has ANTHROPIC_API_KEY; }; then
    docker compose -f .docker-compose/docker-compose.yml up -d --build kafka kafka-ui ai-worker
    AI_SERVICES="kafka kafka-ui ai-worker"
else
    echo "AI 요청하기: AI_WORKER_SECRET 또는 CLAUDE_CODE_OAUTH_TOKEN/ANTHROPIC_API_KEY 가 없어 kafka·ai-worker 를 건너뜀 (.docker-compose/.env 확인)"
fi

# shellcheck disable=SC2086
docker compose -f .docker-compose/docker-compose.yml ps app-mvc front $AI_SERVICES
echo "  http://localhost:3000   (로그: docker logs -f woobeee-app-mvc)"
[ -n "$AI_SERVICES" ] && echo "  kafka-ui: http://localhost:8090/kafka-ui/   (로그: docker logs -f woobeee-ai-worker)"
true
