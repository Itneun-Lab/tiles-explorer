@echo off
REM Build the installer; logs and timings are saved under release.
cd /d "%~dp0\.."
node scripts\release.mjs %*
set "BUILD_EXIT=%ERRORLEVEL%"
pause
exit /b %BUILD_EXIT%
