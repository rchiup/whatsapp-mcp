$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { throw 'Falta Docker Desktop: https://docs.docker.com/desktop/' }
docker info | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Abre Docker Desktop y vuelve a intentar' }
if (-not (Test-Path .env)) {
  docker run --rm -i -v "${PWD}:/work" -w /work node:22-bookworm-slim node setup.mjs
  if ($LASTEXITCODE -ne 0) { throw 'No se pudo crear .env' }
}
docker compose up -d --build --wait
if ($LASTEXITCODE -ne 0) { throw 'No se pudo iniciar el servicio' }
