#!/bin/sh
# Installs one customer: creates .env if needed and starts the services.
set -eu
cd "$(dirname "$0")"
docker compose version >/dev/null 2>&1 || { echo 'Falta Docker con Compose: https://docs.docker.com/engine/install/'; exit 1; }
[ -f .env ] || docker run --rm -i --user "$(id -u):$(id -g)" -v "$PWD":/work -w /work node:22-bookworm-slim node setup.mjs
docker compose up -d --build --wait
