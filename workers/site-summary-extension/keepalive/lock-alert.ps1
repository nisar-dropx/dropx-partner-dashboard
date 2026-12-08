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
# Live worker URL comes from $PORTAL_URL/api/report-bot/worker/endpoint (Render A/B
# fallbacks included). Static $WA_URLS is only used if the portal is unreachable.

param(
  [switch]$Test,
  [switch]$CheckEndpoint
)

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$PORTAL_URL   = "https://ops.dropxlogistics.com"
# Render account A then B - last resort when portal lookup fails
$WA_URLS      = @(
  "https://dropx-report-bot.onrender.com",
  "https://dropx-report-bot-uald.onrender.com"
)
$WA_URL       = $WA_URLS[0]  # compat alias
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

function Get-StaticFallbacks {
  $out = New-Object System.Collections.Generic.List[string]
  foreach ($raw in (@($WA_URLS) + @($WA_URL))) {
    $clean = Normalize-Url $raw
    if ($clean -match "^https://[^/\s]+" -and -not $out.Contains($clean)) {
      [void]$out.Add($clean)
    }
  }
  return ,$out.ToArray()
}

function Test-WaOpen([string]$url) {
  try {
    $health = Invoke-RestMethod -Uri "$url/health" -Method GET -TimeoutSec 5 -ErrorAction Stop
    return ($health.state -eq "open")
  } catch {
    return $false
  }
}

function Test-IsRailway([string]$url) {
  return ($url -match "\.up\.railway\.app$")
}

function Resolve-WaCandidates {
  $portal = Normalize-Url $PORTAL_URL
  $static = Get-StaticFallbacks
  $raw = New-Object System.Collections.Generic.List[string]
  $source = "fallback"

  # Seed with Render A/B first so a stale Railway portal URL cannot win.
  foreach ($clean in $static) {
    if (-not $raw.Contains($clean)) { [void]$raw.Add($clean) }
  }

  if ($portal) {
    try {
      $headers = @{ "Authorization" = "Bearer $WA_TOKEN" }
      $resp = Invoke-RestMethod -Uri "$portal/api/report-bot/worker/endpoint" -Method GET -Headers $headers -TimeoutSec 8 -ErrorAction Stop
      $source = "portal"
      $primary = Normalize-Url ([string]$resp.worker_url)
      if ($primary -match "^https://[^/\s]+" -and -not $raw.Contains($primary)) { [void]$raw.Add($primary) }
      if ($resp.fallbacks) {
        foreach ($item in @($resp.fallbacks)) {
          $clean = Normalize-Url ([string]$item)
          if ($clean -match "^https://[^/\s]+" -and -not $raw.Contains($clean)) {
            [void]$raw.Add($clean)
          }
        }
      }
    } catch {
      Write-Log "WARN: portal worker endpoint lookup failed, using static Render fallbacks ($($_.Exception.Message))"
    }
  }

  # Reorder: open non-Railway, then other open, then closed Render, then Railway last.
  $openRender = New-Object System.Collections.Generic.List[string]
  $openOther = New-Object System.Collections.Generic.List[string]
  $closedRender = New-Object System.Collections.Generic.List[string]
  $closedRailway = New-Object System.Collections.Generic.List[string]
  foreach ($url in $raw) {
    $isOpen = Test-WaOpen $url
    $isRail = Test-IsRailway $url
    if ($isOpen -and -not $isRail) { [void]$openRender.Add($url) }
    elseif ($isOpen) { [void]$openOther.Add($url) }
    elseif ($isRail) { [void]$closedRailway.Add($url) }
    else { [void]$closedRender.Add($url) }
  }
  $ordered = @($openRender) + @($openOther) + @($closedRender) + @($closedRailway)
  return @{ urls = $ordered; source = $source }
}

function Pick-OpenWaUrl([string[]]$urls) {
  foreach ($url in $urls) {
    if (Test-WaOpen $url) { return $url }
  }
  if ($urls -and $urls.Count -gt 0) { return $urls[0] }
  return ""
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
  $res = Resolve-WaCandidates
  $picked = Pick-OpenWaUrl $res.urls
  Write-Output ("Resolved worker_url ({0}): {1}" -f $res.source, $picked)
  if ($res.urls.Count -gt 1) {
    Write-Output ("Fallbacks: {0}" -f ($res.urls -join ", "))
  }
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
$resolved = Resolve-WaCandidates
$candidates = @($resolved.urls)
$sent = $false
$tried = New-Object 'System.Collections.Generic.HashSet[string]'

foreach ($candidate in $candidates) {
  $url = Pick-OpenWaUrl @($candidates | Where-Object { -not $tried.Contains($_) })
  if (-not $url -or $tried.Contains($url)) { break }
  [void]$tried.Add($url)
  try {
    $resp = Invoke-RestMethod -Uri ("{0}/send" -f $url) -Method POST -Headers $headers -Body $bodyBytes -TimeoutSec 20 -ErrorAction Stop
    Write-Log ("Alert sent OK via {0} ({1}) - {2}" -f $url, $resolved.source, ($resp | ConvertTo-Json -Compress))
    if ($Test) { Write-Output ("Alert sent OK via {0} ({1})" -f $url, $resolved.source) }
    if (-not $Test) {
      @{ lastAlertAt = [DateTime]::UtcNow.ToString("o") } | ConvertTo-Json | Set-Content $stateFile -Encoding UTF8
    }
    $sent = $true
    break
  } catch {
    Write-Log ("WARN: send via {0} failed: {1}" -f $url, $_.Exception.Message)
    # Refresh portal candidates once, then continue through Render A/B with the same client_ref.
    if ($tried.Count -eq 1) {
      $resolved = Resolve-WaCandidates
      foreach ($extra in @($resolved.urls)) {
        if (-not ($candidates -contains $extra)) { $candidates += $extra }
      }
    }
  }
}

if (-not $sent) {
  Write-Log "ERROR: failed to send lock alert after Render A/B fallbacks"
  if ($Test) { exit 1 }
}
