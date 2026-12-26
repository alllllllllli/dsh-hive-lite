@echo off
setlocal
cd /d "%~dp0"
if errorlevel 1 exit /b 1
node start-local.js
set "hive_exit_code=%errorlevel%"
if not "%hive_exit_code%"=="0" pause
exit /b %hive_exit_code%
