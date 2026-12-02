# DropX WorkSpaces Lock Alert
# Runs every 5 minutes via Windows Task Scheduler.
# If the WorkSpaces window is gone or shows a lock/sign-in screen,
# sends a WhatsApp text alert to the ops lead so someone can unlock remotely.
#
# Task Scheduler action:
#   powershell.exe -WindowStyle Hidden -ExecutionPolicy Bypass -File "C:\DropX\keepalive\lock-alert.ps1"
#
# Optional manual checks:
#   powershell.exe -ExecutionPolicy Bypass -File "C:\DropX\keepalive\lock-alert.ps1" -CheckEndpoint
#   powershell.exe -ExecutionPolicy Bypass -File "C:\DropX\keepalive\lock-alert.ps1" -Test
#
# CONFIGURE: paste your WA_TOKEN below (copy from config.local.js)
# The live worker URL is fetched automatically from $PORTAL_URL/api/report-bot/worker/endpoint
# so switching between Railway / Render never requires editing this script.

param(
  [switch]$Test,
  [switch]$CheckEndpoint
)

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$PORTAL_URL   = "https://ops.dropxlogistics.com"
$WA_URL       = "https://dropx-report-bot-production.up.railway.app"  # fallback if portal unreachable
$WA_TOKEN     = ""   # <-- paste your token here (same as config.local.js WA_TOKEN)
$ALERT_TO     = "919645881397@s.whatsapp.net"
$COOLDOWN_MIN = 15
$WINDOW_TITLE = "Amazon WorkSpaces"

$stateFile = Join-Path $PSScriptRoot "lock-alert-state.json"
$logFile   = Join-Path $PSScriptRoot "lock-alert.log"

function Write-Log([string]$msg) {
  $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
  Add-Content -Path $logFile -Value "[$ts] $msg" -Encoding UTF8
}

function Normalize-Url([string]$url) {
  if (-not $url) { return "" }
  return $url.Trim().TrimEnd("/")
}

function Resolve-WaUrl {
  $portal   = Normalize-Url $PORTAL_URL
  $fallback = Normalize-Url $WA_URL
  if ($portal) {
    try {
      $headers = @{ "Authorization" = "Bearer $WA_TOKEN" }
      $resp = Invoke-RestMethod -Uri "$portal/api/report-bot/worker/endpoint" -Method GET -Headers $headers -TimeoutSec 8 -ErrorAction Stop
      $resolved = Normalize-Url ([string]$resp.worker_url)
      if ($resolved -match "^https://[^/\s]+") {
        return @{ url = $resolved; source = "portal" }
      }
    } catch {
      Write-Log "WARN: portal worker endpoint lookup failed, using fallback ($($_.Exception.Message))"
    }
  }
  return @{ url = $fallback; source = "fallback" }
}

# Trim log
try {
  if (Test-Path $logFile) {
    $lines = Get-Content $logFile
    if ($lines.Count -gt 300) { $lines | Select-Object -Last 200 | Set-Content $logFile -Encoding UTF8 }
  }
} catch {}

if (-not $WA_TOKEN) {
  Write-Log "ERROR: WA_TOKEN not set - edit lock-alert.ps1 and add your token"
  if ($Test -or $CheckEndpoint) { Write-Error "WA_TOKEN not set - edit lock-alert.ps1 and add your token" }
  exit 1
}

if ($CheckEndpoint) {
  $res = Resolve-WaUrl
  Write-Output ("Resolved worker_url ({0}): {1}" -f $res.source, $res.url)
  exit 0
}

# -- Cooldown check ----------------------------------------------------------
if (-not $Test) {
  $lastAlertAt = [DateTime]::MinValue
  try {
    if (Test-Path $stateFile) {
      $state = Get-Content $stateFile -Raw | ConvertFrom-Json
      if ($state.lastAlertAt) { $lastAlertAt = [DateTime]::Parse($state.lastAlertAt) }
    }
  } catch {}

  $minutesSinceLast = ([DateTime]::UtcNow - $lastAlertAt).TotalMinutes
  if ($minutesSinceLast -lt $COOLDOWN_MIN) {
    Write-Log ("Cooldown active ({0:F1} min since last alert) - skipping" -f $minutesSinceLast)
    exit 0
  }
}

# -- Check WorkSpaces window -------------------------------------------------
$locked = $false
$reason = ""

if ($Test) {
  $locked = $true
  $reason = "Manual test (-Test)"
} else {
  $wsProcs = Get-Process | Where-Object {
    ($_.MainWindowTitle -like "*$WINDOW_TITLE*" -or $_.ProcessName -like "*workspaces*") -and
    $_.MainWindowHandle -ne [IntPtr]::Zero
  }

  if (-not $wsProcs) {
    $locked = $true
    $reason = "WorkSpaces process not found (crashed or closed)"
  } else {
    foreach ($p in $wsProcs) {
      $title = $p.MainWindowTitle
      if ($title -match "(?i)(sign.?in|locked|lock screen|reconnect|disconnected|session expired)") {
        $locked = $true
        $reason = "WorkSpaces showing lock/sign-in screen: '$title'"
        break
      }
    }
  }
}

if (-not $locked) {
  Write-Log "WorkSpaces OK - no alert needed"
  exit 0
}

# -- Send WhatsApp alert -----------------------------------------------------
Write-Log "LOCKED - sending alert: $reason"

$nowIST  = (Get-Date).ToUniversalTime().AddHours(5.5)
$timeStr = $nowIST.ToString("HH:mm") + " IST"
$prefix  = if ($Test) { "[TEST] " } else { "" }
$text    = "${prefix}WorkSpaces VM appears locked at $timeStr`n$reason`nPlease unlock or reconnect."

$clientRef = "wslock_" + [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$bodyJson = @{
  client_ref = $clientRef
  to         = $ALERT_TO
  text       = $text
} | ConvertTo-Json -Compress
$bodyBytes = [System.Text.Encoding]::UTF8.GetBytes($bodyJson)

$headers = @{ "Authorization" = "Bearer $WA_TOKEN"; "Content-Type" = "application/json; charset=utf-8" }
$target  = Resolve-WaUrl
$sent    = $false

for ($attempt = 1; $attempt -le 2; $attempt++) {
  try {
    $resp = Invoke-RestMethod -Uri ("{0}/send" -f $target.url) -Method POST -Headers $headers -Body $bodyBytes -TimeoutSec 20 -ErrorAction Stop
    Write-Log ("Alert sent OK via {0} ({1}) - {2}" -f $target.url, $target.source, ($resp | ConvertTo-Json -Compress))
    if ($Test) { Write-Output ("Alert sent OK via {0} ({1})" -f $target.url, $target.source) }
    if (-not $Test) {
      @{ lastAlertAt = [DateTime]::UtcNow.ToString("o") } | ConvertTo-Json | Set-Content $stateFile -Encoding UTF8
    }
    $sent = $true
    break
  } catch {
    Write-Log ("WARN: send attempt {0} via {1} failed: {2}" -f $attempt, $target.url, $_.Exception.Message)
    if ($attempt -eq 1) {
      # Worker may have just switched hosts; re-query portal once with the same client_ref.
      $next = Resolve-WaUrl
      if ($next.url -and $next.url -ne $target.url) {
        $target = $next
      } elseif ($target.source -eq "portal") {
        $fallback = Normalize-Url $WA_URL
        if ($fallback -and $fallback -ne $target.url) {
          $target = @{ url = $fallback; source = "fallback" }
        } else {
          break
        }
      } else {
        break
      }
    }
  }
}

if (-not $sent) {
  Write-Log "ERROR: failed to send lock alert after retry"
  if ($Test) { exit 1 }
}
