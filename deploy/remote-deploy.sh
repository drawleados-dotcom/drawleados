#!/usr/bin/env bash
#
# Runs ON the VPS. .github/workflows/deploy.yml pipes it over SSH with these
# variables exported in front of it:
#   GIT_SHA, BACKEND_IMAGE, FRONTEND_IMAGE, GHCR_USER, GHCR_TOKEN
#   optional: RESEND_API_KEY, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_CLAIMS_EMAIL
#
# Images are built in CI and pushed to GHCR, so nothing is compiled here:
# sync the repo, pull the two images, swap the containers, wait for health.

set -euo pipefail
: "${GIT_SHA:?}" "${BACKEND_IMAGE:?}" "${FRONTEND_IMAGE:?}" "${GHCR_USER:?}" "${GHCR_TOKEN:?}"

APP_DIR=/opt/drawlead
LABEL_SRC="org.opencontainers.image.source=https://github.com/drawleados-dotcom/drawleados"
T0=$(date +%s)
step() { echo ">> [$(( $(date +%s) - T0 ))s] $*"; }

cd "$APP_DIR"

echo "$GHCR_TOKEN" | docker login ghcr.io -u "$GHCR_USER" --password-stdin >/dev/null 2>&1
trap 'docker logout ghcr.io >/dev/null 2>&1 || true' EXIT

# Repo sync and both image pulls run in parallel; each must succeed.
step "Sync repo to ${GIT_SHA:0:7} + pull images"
( git fetch --quiet origin main && git reset --quiet --hard "$GIT_SHA" ) & p_git=$!
docker pull -q "$BACKEND_IMAGE"  >/dev/null & p_be=$!
docker pull -q "$FRONTEND_IMAGE" >/dev/null & p_fe=$!
wait $p_git
wait $p_be
wait $p_fe

upsert_env() {  # file key value
  if grep -q "^$2=" "$1" 2>/dev/null; then
    sed -i "s|^$2=.*|$2=$3|" "$1"
  else
    echo "$2=$3" >> "$1"
  fi
}
if [ -n "${RESEND_API_KEY:-}" ]; then
  upsert_env backend/.env RESEND_API_KEY "$RESEND_API_KEY"
fi
if [ -n "${VAPID_PUBLIC_KEY:-}" ] && [ -n "${VAPID_PRIVATE_KEY:-}" ]; then
  upsert_env backend/.env VAPID_PUBLIC_KEY  "$VAPID_PUBLIC_KEY"
  upsert_env backend/.env VAPID_PRIVATE_KEY "$VAPID_PRIVATE_KEY"
  upsert_env backend/.env VAPID_CLAIMS_EMAIL "${VAPID_CLAIMS_EMAIL:-admin@drawlead.com}"
fi
# AI keys (WhatsApp voice-note transcription, AI assistant) and the LinkedIn app, from GitHub secrets.
# They go in deploy/.env: that is the backend container's env_file
# (backend/.env is not part of the image). A changed key restarts the backend.
ai_env_changed=0
for k in EMERGENT_LLM_KEY OPENAI_API_KEY ANTHROPIC_API_KEY LINKEDIN_CLIENT_ID LINKEDIN_CLIENT_SECRET INSTAGRAM_APP_ID INSTAGRAM_APP_SECRET INSTAGRAM_CONFIG_ID YOUTUBE_CLIENT_ID YOUTUBE_CLIENT_SECRET EMAIL_AGENT_ADDRESS EMAIL_AGENT_PASSWORD; do
  # Google shows app passwords with spaces, which an env file can't hold safely.
  [ "$k" = EMAIL_AGENT_PASSWORD ] && EMAIL_AGENT_PASSWORD="${EMAIL_AGENT_PASSWORD//[[:space:]]/}"
  if [ -n "${!k:-}" ] && ! grep -qxF "$k=${!k}" deploy/.env 2>/dev/null; then
    upsert_env deploy/.env "$k" "${!k}"
    ai_env_changed=1
  fi
done

cd deploy
export BACKEND_IMAGE FRONTEND_IMAGE
step "Start containers"
# Only services whose image changed are recreated.
docker compose --env-file .env up -d --no-build backend frontend
if [ "$ai_env_changed" = 1 ]; then
  echo "AI or LinkedIn key changed in deploy/.env: recreating backend to load it"
  docker compose --env-file .env up -d --no-build --force-recreate backend
fi

step "Wait for /api/health"
ok=0
for _ in $(seq 1 90); do
  if curl -fs -o /dev/null --max-time 2 http://127.0.0.1:8080/api/health; then ok=1; break; fi
  sleep 1
done
if [ "$ok" != 1 ]; then
  echo "!! Backend did not become healthy within 90s. Last backend logs:" >&2
  docker compose --env-file .env logs --tail 60 backend >&2 || true
  exit 1
fi

step "Clean up old CI images"
docker image prune -af --filter "label=$LABEL_SRC" >/dev/null || true
docker image prune -f >/dev/null || true

docker compose --env-file .env ps
step "Deployment completed"
