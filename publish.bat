@echo off
rem Build the static site locally and publish it to the gh-pages branch (see publish_local.py).
cd /d "%~dp0"
where py >nul 2>nul && (py publish_local.py %* & goto :done)
python publish_local.py %*
:done
pause
