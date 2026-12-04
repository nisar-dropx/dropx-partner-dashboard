# Run this ONCE on the WorkSpaces VM (no admin needed) to create the IRT alerter scheduled task.
# The task runs every 5 minutes, hidden, as the current user (it needs your Firefox profile for the Amazon session).
# Each run decides what is due (06:00 / 06:30 / 07:00 daily alerts, hourly stow poll) and exits quickly
# when nothing is due. A full fetch waits 30s between stores, so a busy hour can take longer than 15 minutes.
#
#   powershell -ExecutionPolicy Bypass -File .\schedule-windows.ps1            # create / update the task
#   powershell -ExecutionPolicy Bypass -File .\schedule-windows.ps1 -Remove    # delete it
param([switch]$Remove)

$workerDir = $PSScriptRoot
$taskName  = "DropX-IRT-Alerter"

if ($Remove) {
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
  Write-Host "Removed $taskName"
  return
}

$null = Get-Command node -ErrorAction Stop
$script    = Join-Path $workerDir "irt-alerter.mjs"
$hiddenVbs = Join-Path $workerDir "run-hidden.vbs"
$logFile   = Join-Path $workerDir "irt.log"
$wscript   = Join-Path $env:SystemRoot "System32\wscript.exe"

if (-not (Test-Path $script)) { throw "Missing $script" }
if (-not (Test-Path (Join-Path $workerDir ".env"))) { Write-Warning ".env not found in $workerDir - copy .env.example to .env and fill it in first." }
if (-not (Test-Path (Join-Path $workerDir "node_modules\satori"))) { Write-Warning "node_modules missing - run 'npm install' in $workerDir first." }

# Hidden launcher - the scheduled task runs wscript so no console window flashes every 5 minutes.
@'
' Run a cmd line with no console window.
' Usage: wscript //B //Nologo run-hidden.vbs "cmd /c ..."
If WScript.Arguments.Count < 1 Then WScript.Quit 1
CreateObject("WScript.Shell").Run WScript.Arguments.Item(0), 0, True
'@ | Set-Content -Path $hiddenVbs -Encoding ASCII

# Current-user task only - no admin / AtLogOn elevation needed.
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited

# IgnoreNew: if a run is still going (a slow scrape) the next trigger is skipped, never stacked.
$settings = New-ScheduledTaskSettingsSet `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 45) `
  -MultipleInstances IgnoreNew `
  -StartWhenAvailable `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -Hidden

$cmdLine = "cmd /c node `"$script`" --tick >> `"$logFile`" 2>&1"
$arg     = "//B //Nologo `"$hiddenVbs`" `"$cmdLine`""
$action  = New-ScheduledTaskAction -Execute $wscript -Argument $arg -WorkingDirectory $workerDir
# Align to the next 5-minute clock boundary (:00, :05, ..., :50, :55) so the :50 hourly fetch starts on time.
$now     = Get-Date
$startAt = $now.Date.AddHours($now.Hour).AddMinutes($now.Minute + (5 - ($now.Minute % 5)))
$trigger = New-ScheduledTaskTrigger -RepetitionInterval (New-TimeSpan -Minutes 5) -Once -At $startAt

try {
  Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
  Write-Host "OK  $taskName (every 5 minutes, hidden)"
} catch {
  Write-Host "FAIL $taskName - $($_.Exception.Message)"
  return
}

Write-Host "  Log: $logFile"
Write-Host "  Mode: alerts are only SENT when IRT_MODE=live in .env; otherwise cards are rendered to out\ and nothing is sent."
Write-Host ""
Write-Host "Useful commands:"
Write-Host "  Start-ScheduledTask '$taskName'"
Write-Host "  Get-ScheduledTask '$taskName' | Get-ScheduledTaskInfo"
Write-Host "  Get-Content '$logFile' -Tail 40"
Write-Host "  Stop-ScheduledTask '$taskName'"
Write-Host "  .\schedule-windows.ps1 -Remove"
