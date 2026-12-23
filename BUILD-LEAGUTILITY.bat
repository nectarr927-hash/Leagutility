@echo off
setlocal
title Leagutility - One-Click Tauri v2 Windows Builder
cd /d "%~dp0"

echo ========================================================
echo   Leagutility - One-Click Windows Installer Builder
echo ========================================================
echo.
echo Starting automatic setup and build...
echo (If Windows asks for permission to install Build Tools,
echo  click "Yes" so the compiler can finish.)
echo.

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup-and-build-tauri.ps1"
set "EXIT_CODE=%ERRORLEVEL%"

echo.
if not "%EXIT_CODE%"=="0" (
  echo [FAILED] Build exited with code %EXIT_CODE%. Scroll up to see why.
)
pause
exit /b %EXIT_CODE%
