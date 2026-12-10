@echo off
title DropX Dark Store Network Monitor - Uninstall Scheduler
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0schedule-windows.ps1" -Remove
echo.
pause
