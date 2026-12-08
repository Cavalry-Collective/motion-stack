#!/usr/bin/env bash
# Start-or-run the one fixed-name local Postgres container, shared across worktrees
# (stacks/vercel-csr/db.md "Local databases"). Reuse it — never start a second copy.
set -euo pipefail

CONTAINER_NAME="lora-studio-postgres"
DB_NAME="${POSTGRES_DB:-lora_studio}"
DB_USER="${POSTGRES_USER:-postgres}"
DB_PASSWORD="${POSTGRES_PASSWORD:-postgres}"
DB_PORT="${POSTGRES_PORT:-5432}"

if [ "$(docker ps -q -f "name=^${CONTAINER_NAME}$")" ]; then
  echo "Postgres container '${CONTAINER_NAME}' already running."
elif [ "$(docker ps -aq -f "name=^${CONTAINER_NAME}$")" ]; then
  echo "Starting existing Postgres container '${CONTAINER_NAME}'."
  docker start "${CONTAINER_NAME}" >/dev/null
else
  echo "Creating Postgres container '${CONTAINER_NAME}'."
  docker run -d \
    --name "${CONTAINER_NAME}" \
    -e POSTGRES_USER="${DB_USER}" \
    -e POSTGRES_PASSWORD="${DB_PASSWORD}" \
    -e POSTGRES_DB="${DB_NAME}" \
    -p "${DB_PORT}:5432" \
    postgres:16 >/dev/null
fi

echo -n "Waiting for Postgres to accept connections"
until docker exec "${CONTAINER_NAME}" pg_isready -U "${DB_USER}" >/dev/null 2>&1; do
  echo -n "."
  sleep 1
done
echo " ready."
