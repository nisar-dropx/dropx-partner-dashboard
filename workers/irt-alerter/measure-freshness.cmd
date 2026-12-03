@echo off
rem Read-only measurement loop. Every GAP seconds it runs a dry run (nothing is sent anywhere) so that
rem state\freshness.jsonl records WHEN the IRT data (refresh batch, shipment stow totals, login cookie) changes.
rem
rem   measure-freshness.cmd [RUNS] [GAP_SECONDS]      default: 18 runs, 1200 s  (= 6 hours)
rem
rem Output is appended to measure.log. Press Ctrl+C to stop. Close nothing else; keep Firefox signed in to IRT.
setlocal enabledelayedexpansion
cd /d "%~dp0"
set RUNS=%1
if "%RUNS%"=="" set RUNS=18
set GAP=%2
if "%GAP%"=="" set GAP=1200

for /L %%i in (1,1,%RUNS%) do (
  echo ===== !date! !time! run %%i of %RUNS% >> measure.log
  node irt-alerter.mjs --once --dry-run --parts stow --days today --timing >> measure.log 2>&1
  if %%i LSS %RUNS% timeout /t %GAP% /nobreak >nul
)
echo done. See measure.log and state\freshness.jsonl
