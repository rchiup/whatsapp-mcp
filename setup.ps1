$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
foreach ($cmd in @('git','docker')) { if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { throw "Install $cmd first" } }
docker info | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Start Docker Desktop first' }
if (-not (Test-Path upstream)) { git clone https://github.com/finereli/whatsapp-mcp.git upstream; if ($LASTEXITCODE -ne 0) { throw 'Clone failed' } }
Set-Location upstream
if (-not (Test-Path .env)) {
  $hostName = Read-Host 'Public HTTPS hostname (without https://), configured in your Cloudflare Tunnel'
  if ($hostName -notmatch '^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$') { throw 'Invalid hostname' }
  $secret = Read-Host 'Choose a unique password (at least 16 characters; letters/numbers recommended)' -AsSecureString
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
  try { $password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr); if ($password -notmatch '^[a-zA-Z0-9]{16,}$') { throw 'Use at least 16 letters/numbers' }; @("PUBLIC_HOST=$hostName", "OWNER_PASSWORD=$password", 'BIND=127.0.0.1', 'PORT=8787') | Set-Content -Encoding ascii .env } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr); Remove-Variable password -ErrorAction SilentlyContinue }
}
docker compose up -d --build
if ($LASTEXITCODE -ne 0) { throw 'Docker build failed' }
Write-Host 'Configure HTTPS tunnel to http://127.0.0.1:8787, then open your public hostname and link WhatsApp.'
