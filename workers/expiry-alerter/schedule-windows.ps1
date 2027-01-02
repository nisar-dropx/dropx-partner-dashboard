# Run ONCE on the WorkSpaces VM (no admin). Hidden task every 5 minutes.
# Sends only inside 06:00-10:00 IST, and only when EXPIRY_MODE=live.
param([switch]$Remove)

$workerDir = $PSScriptRoot
$taskName  = "DropX-Expiry-Alerter"

if ($Remove) {
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
  Write-Host "Removed $taskName"
  return
}

$null = Get-Command node -ErrorAction Stop
$script    = Join-Path $workerDir "expiry-alerter.mjs"
$hiddenVbs = Join-Path $workerDir "run-hidden.vbs"
$logFile   = Join-Path $workerDir "expiry.log"
$wscript   = Join-Path $env:SystemRoot "System32\wscript.exe"

if (-not (Test-Path $script)) { throw "Missing $script" }
if (-not (Test-Path (Join-Path $workerDir "node_modules\satori"))) { Write-Warning "node_modules missing - run 'npm install' in $workerDir first." }

@'
If WScript.Arguments.Count < 1 Then WScript.Quit 1
CreateObject("WScript.Shell").Run WScript.Arguments.Item(0), 0, True
'@ | Set-Content -Path $hiddenVbs -Encoding ASCII

$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 20) `
  -MultipleInstances IgnoreNew `
  -StartWhenAvailable `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -Hidden

$cmdLine = "cmd /c node `"$script`" --tick >> `"$logFile`" 2>&1"
$arg     = "//B //Nologo `"$hiddenVbs`" `"$cmdLine`""
$action  = New-ScheduledTaskAction -Execute $wscript -Argument $arg -WorkingDirectory $workerDir
$now     = Get-Date
$startAt = $now.Date.AddHours($now.Hour).AddMinutes($now.Minute + (5 - ($now.Minute % 5)))
$trigger = New-ScheduledTaskTrigger -RepetitionInterval (New-TimeSpan -Minutes 5) -Once -At $startAt

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Write-Host "OK  $taskName (every 5 minutes, hidden)"
Write-Host "  Log: $logFile"
Write-Host "  Preview: node expiry-alerter.mjs --preview --store TFB7"
Write-Host "  Test send: node expiry-alerter.mjs --job flash --store TFB7 --group 120363429732355530@g.us"
