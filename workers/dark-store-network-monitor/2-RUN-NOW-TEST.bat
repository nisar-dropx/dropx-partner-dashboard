@echo off
title DropX Dark Store Network Monitor - Manual Full Test
cd /d "%~dp0"
node "%~dp0monitor.mjs" --once --full
echo.
pause
