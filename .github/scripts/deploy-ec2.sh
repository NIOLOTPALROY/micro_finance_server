#!/usr/bin/env bash
set -euo pipefail

app_dir="$HOME/.config/micro-finance-api"
env_file="$app_dir/.env"
container_name=micro-finance-api
production_network=micro-finance-production
database_container=micro-finance-postgres

mkdir -p "$app_dir"
chmod 700 "$app_dir"
if [[ ! -f "$env_file" ]]; then
  echo "Missing $env_file. Upload the production .env file before deploying." >&2
  exit 1
fi
chmod 600 "$env_file"

if ! docker network inspect "$production_network" >/dev/null 2>&1; then
  echo "Missing Docker network $production_network on EC2." >&2
  exit 1
fi

if ! docker container inspect "$database_container" >/dev/null 2>&1; then
  echo "Missing PostgreSQL container $database_container on EC2." >&2
  exit 1
fi

if [[ "$(docker inspect --format '{{.State.Running}}' "$database_container")" != "true" ]]; then
  echo "PostgreSQL container $database_container is not running." >&2
  exit 1
fi

database_networks="$(docker inspect \
  --format '{{range $name, $network := .NetworkSettings.Networks}}{{$name}} {{end}}' \
  "$database_container")"
if [[ " $database_networks " != *" $production_network "* ]]; then
  echo "PostgreSQL container $database_container is not connected to $production_network." >&2
  exit 1
fi

database_ready=false
for attempt in $(seq 1 30); do
  if docker exec "$database_container" sh -c \
    'pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"' >/dev/null 2>&1; then
    database_ready=true
    break
  fi
  sleep 2
done
if [[ "$database_ready" != "true" ]]; then
  echo "PostgreSQL container $database_container did not become ready." >&2
  exit 1
fi

docker pull "$APP_IMAGE"

docker run --rm \
  --network "$production_network" \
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
    --network "$production_network" \
    --restart unless-stopped \
    --publish 3000:3000 \
    --env-file "$env_file" \
    --env HOST=0.0.0.0 \
    --env PORT=3000 \
    "$1"
}

rollback() {
  docker logs "$container_name" || true
  docker rm --force "$container_name" >/dev/null 2>&1 || true

  if [ -n "$previous_image" ]; then
    start_container "$previous_image"
    echo "Rolled back to $previous_image"
  else
    echo "No previous container image was available to restore" >&2
  fi

  exit 1
}

start_container "$APP_IMAGE" || rollback

for attempt in $(seq 1 30); do
  health="$(docker inspect \
    --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}starting{{end}}' \
    "$container_name" 2>/dev/null || true)"

  if [ "$health" = healthy ]; then
    echo "Deployment healthy: $APP_IMAGE"
    exit 0
  fi

  if [ "$health" = unhealthy ]; then
    rollback
  fi

  sleep 2
done

rollback
