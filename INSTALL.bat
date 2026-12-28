@echo off
chcp 65001 >nul
title F_ckCensorSpotify - installation
setlocal DisableDelayedExpansion
set "PSModulePath="
if not exist "%~dp0install.ps1" (
  echo install.ps1 not found next to INSTALL.bat
  pause
  exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo.
  echo Installation failed with code %RC%.
  pause
)
exit /b %RC%
