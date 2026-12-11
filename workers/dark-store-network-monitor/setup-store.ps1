# Interactive One-Click Store Setup for DropX Dark Store Network Monitor
# Run via 1-SETUP-STORE.bat (or powershell -ExecutionPolicy Bypass -File .\setup-store.ps1)

$ErrorActionPreference = "Stop"
$workerDir = $PSScriptRoot
Set-Location $workerDir

Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host "   DropX Dark Store Load Balancer & Network Monitor Setup" -ForegroundColor Cyan
Write-Host "=================================================================" -ForegroundColor Cyan
Write-Host ""

# 1. Verify Node.js >= 18
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Host "[ERROR] Node.js is not installed on this PC." -ForegroundColor Red
  Write-Host "        Install Node.js 20 LTS from https://nodejs.org (or run: winget install OpenJS.NodeJS.LTS)" -ForegroundColor Yellow
  Write-Host "        Then double-click 1-SETUP-STORE.bat again."
  exit 1
}
$nodeVer = & node -v
Write-Host "[OK] Node.js found: $nodeVer" -ForegroundColor Green

# 2. Check .env (shared portal config)
$envPath = Join-Path $workerDir ".env"
if (-not (Test-Path $envPath)) {
  Write-Host "[WARN] .env file not found in $workerDir. Creating from .env.example..." -ForegroundColor Yellow
  Copy-Item (Join-Path $workerDir ".env.example") $envPath
}

# 3. Ask for Store Code
Write-Host ""
Write-Host "Known Dark Stores: TCC3, TCD4, TTB3, TTA5, TZC4, TTG9, TFB7 (or type any DropX station code)" -ForegroundColor Gray
$storeCode = ""
while ([string]::IsNullOrWhiteSpace($storeCode)) {
  $raw = Read-Host "Enter THIS Dark Store Code (e.g. TCC3)"
  $storeCode = ($raw.Trim()).ToUpper()
}

# 4. Ask for PC Name / Agent ID (supports 2-3 redundant PCs per store)
$defaultAgent = $env:COMPUTERNAME
$agentInput = Read-Host "Enter PC label / Agent ID [Press Enter for '$defaultAgent']"
$agentId = if ([string]::IsNullOrWhiteSpace($agentInput)) { $defaultAgent } else { $agentInput.Trim() }

# 5. Auto-detect default gateway (usually NJ1600G at 192.168.100.1)
$detectedGw = "192.168.100.1"
try {
  $route = Get-NetRoute -DestinationPrefix "0.0.0.0/0" -ErrorAction SilentlyContinue | Sort-Object RouteMetric | Select-Object -First 1
  if ($route -and $route.NextHop -and $route.NextHop -ne "0.0.0.0") {
    $detectedGw = $route.NextHop
  }
} catch {}

$defaultRouterUrl = "http://$detectedGw"
$routerUrl = ""
while (-not $routerUrl) {
  $routerUrlInput = Read-Host "Load Balancer / Gateway URL [Press Enter for '$defaultRouterUrl']"
  $candidate = if ([string]::IsNullOrWhiteSpace($routerUrlInput)) { $defaultRouterUrl } else { $routerUrlInput.Trim() }
  if ($candidate -match '^\d{1,3}(\.\d{1,3}){3}(:\d+)?$') { $candidate = "http://$candidate" }
  if ($candidate -match '^https?://[A-Za-z0-9.\-]+(:\d+)?(/.*)?$') {
    $routerUrl = $candidate
  } else {
    Write-Host "  [INVALID] '$candidate' is not a valid URL or IP (press Enter to use $defaultRouterUrl)." -ForegroundColor Yellow
  }
}

Write-Host "  (Default credentials from .env will be used automatically if you press Enter)" -ForegroundColor Gray
$routerUserInput = Read-Host "Router Username [Press Enter to use default from .env]"
$routerUser = $routerUserInput.Trim()

$secPass = Read-Host "Router Password (hidden) [Press Enter to use default from .env]" -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secPass)
try {
  $routerPass = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
}

# 6. Write .env.local (store + PC specific overrides; keeps .env defaults intact)
$envLocalPath = Join-Path $workerDir ".env.local"
$lines = @(
  "# Store-specific settings created by 1-SETUP-STORE.bat on $(Get-Date -Format "yyyy-MM-dd HH:mm:ss")",
  "STORE_CODE=$storeCode",
  "AGENT_ID=$agentId",
  "ROUTER_URL=$routerUrl"
)
if (-not [string]::IsNullOrWhiteSpace($routerUser)) { $lines += "ROUTER_USER=$routerUser" }
if (-not [string]::IsNullOrWhiteSpace($routerPass)) { $lines += "ROUTER_PASS=$routerPass" }
Set-Content -Path $envLocalPath -Value ($lines -join "`r`n") -Encoding UTF8
Write-Host ""
Write-Host "[OK] Saved store config to $envLocalPath" -ForegroundColor Green

# 7. Run immediate live test + full speed/load test to verify router & portal
Write-Host ""
Write-Host "Running live verification check against $routerUrl and DropX Portal..." -ForegroundColor Cyan
Write-Host "(This takes ~20-35 seconds because it runs the first speed & load test)" -ForegroundColor Gray
Write-Host ""
& node (Join-Path $workerDir "monitor.mjs") --once --full
if ($LASTEXITCODE -ne 0) {
  Write-Host ""
  Write-Host "[WARN] The live test reported an error above. Check ROUTER_PASS / internet / portal secret, then re-run 2-RUN-NOW-TEST.bat." -ForegroundColor Yellow
} else {
  Write-Host "[OK] Live verification succeeded! Data is now visible in OpsPulse -> Operations -> Load Balancer." -ForegroundColor Green
}

# 8. Install Always-On Windows Task Scheduler + Startup Watchdog
Write-Host ""
Write-Host "Installing always-on Windows background scheduler (every 5 minutes)..." -ForegroundColor Cyan
& (Join-Path $workerDir "schedule-windows.ps1")

Write-Host "=================================================================" -ForegroundColor Green
Write-Host "   SETUP COMPLETE FOR $storeCode ($agentId)" -ForegroundColor Green
Write-Host "   You can close this window. The monitor will run forever." -ForegroundColor Green
Write-Host "=================================================================" -ForegroundColor Green
