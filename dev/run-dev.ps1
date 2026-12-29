# Starts LiveKit (dev keys) and the Gerdham API on this PC. Open http://localhost:8080 in two Chrome windows to test a call.
$root = Split-Path $PSScriptRoot
$env:Path += ";$env:USERPROFILE\.cargo\bin"
Start-Process -FilePath "$root\dev\livekit\livekit-server.exe" -ArgumentList "--dev","--bind","127.0.0.1" -WindowStyle Minimized
Set-Location "$root\web"; npm run build
Set-Location "$root\server"
if (-not $env:GERDHAM_OWNER_EMAIL -and -not (Test-Path "$root\server\.env")) { $env:GERDHAM_OWNER_EMAIL = "owner@test.local"; $env:GERDHAM_OWNER_PASSWORD = "ownerpass1" }
$env:GERDHAM_DEV = "1"   # allows the LiveKit dev keys; never set this on a public server
cargo run --bin gerdham-server
