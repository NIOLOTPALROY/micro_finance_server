#!/usr/bin/env bash
set -euo pipefail

app_dir="$HOME/.config/micro-finance-api-development"
env_file="$app_dir/.env"
container_name=micro-finance-api-development
api_port=3000

if [[ -z "${APP_IMAGE:-}" ]]; then
  echo "APP_IMAGE is required." >&2
  exit 1
fi

if [[ ! -f "$env_file" ]]; then
  echo "Missing $env_file. Create a development-only environment file before deploying." >&2
  exit 1
fi
chmod 600 "$env_file"

docker info --format '{{.ServerVersion}}' >/dev/null
docker pull "$APP_IMAGE"

docker run --rm \
  --env-file "$env_file" \
  --env HOST=0.0.0.0 \
  --env PORT=3000 \
  "$APP_IMAGE" npm run db:migrate

previous_image=""
if docker container inspect "$container_name" >/dev/null 2>&1; then
  previous_image="$(docker inspect --format '{{.Config.Image}}' "$container_name")"
  docker rm --force "$container_name"
fi

start_container() {
  docker run --detach \
    --name "$container_name" \
    --restart unless-stopped \
    --publish "${api_port}:3000" \
    --env-file "$env_file" \
    --env HOST=0.0.0.0 \
    --env PORT=3000 \
    "$1"
}

rollback() {
  docker logs "$container_name" || true
  docker rm --force "$container_name" >/dev/null 2>&1 || true

  if [[ -n "$previous_image" ]]; then
    start_container "$previous_image"
    echo "Rolled back development container to $previous_image"
  else
    echo "No previous development image was available to restore." >&2
  fi

  exit 1
}

if ! start_container "$APP_IMAGE"; then
  rollback
fi

for attempt in $(seq 1 45); do
  health="$(docker inspect \
    --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}starting{{end}}' \
    "$container_name" 2>/dev/null || true)"

  if [[ "$health" == healthy ]]; then
    echo "Development deployment healthy: $APP_IMAGE on port $api_port"
    exit 0
  fi

  if [[ "$health" == unhealthy ]]; then
    rollback
  fi

  sleep 2
done

rollback
