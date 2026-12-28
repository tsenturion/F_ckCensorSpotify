@echo off
chcp 65001 >nul
title F_ckCensorSpotify - uninstall
setlocal DisableDelayedExpansion
set "PSModulePath="
if not exist "%~dp0uninstall.ps1" (
  echo uninstall.ps1 not found next to UNINSTALL.bat
  pause
  exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0uninstall.ps1" %*
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo.
  echo Uninstall failed with code %RC%.
  pause
)
exit /b %RC%
