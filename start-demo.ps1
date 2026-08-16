# Launches the SentinelHarness backend and dashboard in two terminals.
$root = $PSScriptRoot

if (-not (Test-Path "$root\server\.env")) {
  Copy-Item "$root\server\.env.example" "$root\server\.env"
  Write-Host "Created server\.env — add your GROQ_API_KEY for the LLM scenarios." -ForegroundColor Yellow
}

Start-Process powershell -ArgumentList '-NoExit', '-Command', "Set-Location '$root\server'; npm run dev"
Start-Process powershell -ArgumentList '-NoExit', '-Command', "Set-Location '$root\web'; npm run dev"

Write-Host "Backend  -> http://localhost:8787" -ForegroundColor Cyan
Write-Host "Dashboard-> http://localhost:5173  (open this one)" -ForegroundColor Green
