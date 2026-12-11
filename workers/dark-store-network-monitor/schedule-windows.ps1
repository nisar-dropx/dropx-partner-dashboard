# Always-On Windows Scheduler Installer for DropX Dark Store Network Monitor
# Works WITHOUT Admin rights. Runs hidden (no console popup), survives reboots, sleep/wake,
# and battery/UPS power, and installs a Startup folder watchdog fallback.
#
#   powershell -ExecutionPolicy Bypass -File .\schedule-windows.ps1            # install / repair
#   powershell -ExecutionPolicy Bypass -File .\schedule-windows.ps1 -Remove    # uninstall
param([switch]$Remove)

$ErrorActionPreference = "Stop"
$workerDir    = $PSScriptRoot
$taskName     = "DropX-DarkStore-Network-Monitor"
$startupDir   = [Environment]::GetFolderPath("Startup")
$watchdogVbs  = Join-Path $startupDir "DropX-Network-Monitor-Watchdog.vbs"
$hiddenVbs    = Join-Path $workerDir "run-hidden.vbs"
$script       = Join-Path $workerDir "monitor.mjs"
$logFile      = Join-Path $workerDir "network-monitor.log"
$wscript      = Join-Path $env:SystemRoot "System32\wscript.exe"

if ($Remove) {
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
  if (Test-Path $watchdogVbs) { Remove-Item $watchdogVbs -Force -ErrorAction SilentlyContinue }
  Write-Host "Removed scheduled task '$taskName' and Startup watchdog." -ForegroundColor Yellow
  return
}

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  throw "Node.js is not installed or not in PATH. Install Node.js 20 LTS from https://nodejs.org and re-run."
}
if (-not (Test-Path $script)) { throw "Missing $script" }
if (-not (Test-Path (Join-Path $workerDir ".env.local"))) {
  Write-Warning ".env.local not found in $workerDir - run 1-SETUP-STORE.bat first so STORE_CODE and ROUTER_PASS are configured."
}

# 1. Dedicated scheduled batch runner (avoids nested-quote bugs when folder path has spaces, e.g. "C:\Dropx Tech\...")
$nodeExe    = $nodeCmd.Source
$schedBat   = Join-Path $workerDir "run-scheduled.bat"
$batContent = @"
@echo off
cd /d "%~dp0"
"$nodeExe" "%~dp0monitor.mjs" --scheduled >> "%~dp0network-monitor.log" 2>&1
"@
Set-Content -Path $schedBat -Value $batContent -Encoding ASCII

# 2. Hidden launcher VBS (invokes run-scheduled.bat directly with zero console flash and zero nested quotes)
@'
' Run run-scheduled.bat completely hidden with no console window flash.
Dim fso, dir, sh
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
Set sh = CreateObject("WScript.Shell")
sh.Run """" & dir & "\run-scheduled.bat""", 0, True
'@ | Set-Content -Path $hiddenVbs -Encoding ASCII

# 3. Scheduled Task: TWO resilient triggers (AtLogOn + 5-min infinite repetition) + RestartOnFailure
$arg     = "//B //Nologo `"$hiddenVbs`""
$action  = New-ScheduledTaskAction -Execute $wscript -Argument $arg -WorkingDirectory $workerDir

$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited

$settings = New-ScheduledTaskSettingsSet `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 8) `
  -MultipleInstances IgnoreNew `
  -StartWhenAvailable `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -Hidden

$now = Get-Date
$startAt = $now.AddMinutes(1)

# Trigger A: Every 5 minutes indefinitely (survives long sessions without reboot)
$timeTrigger = New-ScheduledTaskTrigger -Once -At $startAt -RepetitionInterval (New-TimeSpan -Minutes 5)
# Ensure indefinite repetition (no expiry, never stop at duration end)
$timeTrigger.Repetition.Duration = ""
$timeTrigger.Repetition.StopAtDurationEnd = $false

# Trigger B: Automatically start on every Windows logon AND repeat every 5 minutes indefinitely
$logonTrigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$logonTrigger.Delay = "PT1M"
$logonTrigger.Repetition = $timeTrigger.Repetition.Clone()

Register-ScheduledTask `
  -TaskName $taskName `
  -Action $action `
  -Trigger @($timeTrigger, $logonTrigger) `
  -Settings $settings `
  -Principal $principal `
  -Description "DropX Dark Store Load Balancer & Network Monitor (every 5 minutes, always-on)." `
  -Force | Out-Null

# 3. Startup folder watchdog fallback: on every logon, verifies the task is enabled and fires a check
$watchdogContent = @"
' DropX Network Monitor Startup Watchdog (ensures Task Scheduler runs after every reboot)
On Error Resume Next
Dim sh: Set sh = CreateObject("WScript.Shell")
sh.Run "schtasks /Change /TN ""$taskName"" /ENABLE", 0, True
sh.Run "schtasks /Run /TN ""$taskName""", 0, False
"@
Set-Content -Path $watchdogVbs -Value $watchdogContent -Encoding ASCII

Write-Host ""
Write-Host "OK  Installed always-on task: $taskName" -ForegroundColor Green
Write-Host "    - Runs every 5 minutes (hidden, zero popups)"
Write-Host "    - Auto-starts after reboot / logon + Startup watchdog"
Write-Host "    - Works on battery / UPS and auto-retries on failure"
Write-Host "    - Log file: $logFile"
Write-Host ""

# Kick off one immediate background run right now
try {
  Start-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  Write-Host "OK  Triggered initial scheduled check." -ForegroundColor Cyan
} catch {
  # ignore
}
