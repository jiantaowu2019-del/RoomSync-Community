param(
  [string]$Python = '.\.venv\Scripts\python.exe',
  [string]$PostgresBin = 'C:\Program Files\PostgreSQL\18\bin',
  [int]$Port = 8894
)

$ErrorActionPreference = 'Stop'
$root = (Get-Location).Path
if (-not (Test-Path -LiteralPath 'api/waitlist.sql')) {
  throw 'Run this from the Community waitlist worktree root.'
}
$pythonPath = (Resolve-Path -LiteralPath $Python).Path
if (Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue) {
  throw "Port $Port already has a listener. Start the isolated candidate on a free port."
}

New-Item -ItemType Directory -Force work | Out-Null
npm.cmd --prefix web run build
if ($LASTEXITCODE -ne 0) { throw 'The Community build failed.' }
$database = 'roomsync_waitlist_browser_' + (Get-Date -Format yyyyMMddHHmmss)
& (Join-Path $PostgresBin 'createdb.exe') -h 127.0.0.1 -p 55436 -U roomsync $database
if ($LASTEXITCODE -ne 0) { throw 'Creating the isolated database failed.' }
$env:ROOMSYNC_DATABASE_URL = "postgresql://roomsync@127.0.0.1:55436/$database"
$env:ROOMSYNC_LEDGER_ORIGIN = 'http://localhost:8000'
& $pythonPath -m api.setup --fixtures
if ($LASTEXITCODE -ne 0) { throw 'Loading synthetic fixtures failed.' }

$origin = "http://127.0.0.1:$Port"
$stdoutPath = Join-Path $root "work/candidate-$Port.out.log"
$stderrPath = Join-Path $root "work/candidate-$Port.err.log"
Start-Process -FilePath $pythonPath -WorkingDirectory $root -WindowStyle Hidden `
  -ArgumentList '-m','uvicorn','api.main:app','--app-dir','.','--host','127.0.0.1','--port',"$Port" `
  -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath
$ready = $false
for ($attempt = 0; $attempt -lt 16 -and -not $ready; $attempt++) {
  try { $ready = (Invoke-WebRequest "$origin/api/auth/options" -TimeoutSec 2).StatusCode -eq 200 }
  catch { Start-Sleep -Milliseconds 500 }
}
if (-not $ready) { throw "The candidate did not start. See $stderrPath." }
@{ origin = $origin; database = $database } | ConvertTo-Json |
  Set-Content -LiteralPath 'work/waitlist-ready.json' -Encoding utf8
"Community waitlist candidate at $origin using $database"
