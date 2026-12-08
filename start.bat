@echo off
rem Starts CASNKit (local server) and opens it in the default browser.
cd /d "%~dp0"
where py >nul 2>nul
if %errorlevel%==0 (
  py server.py %*
) else (
  python server.py %*
)
pause
