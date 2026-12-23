@echo off
setlocal
echo === Building Leagutility Windows EXE ===
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js 22+ is required. Install it from https://nodejs.org/
  pause
  exit /b 1
)

if not exist node_modules (
  echo [1/4] Installing project dependencies...
  call npm install
)

echo [2/4] Ensuring Electron builder packages are installed...
call npm install --no-save electron electron-builder

echo [3/4] Building web UI and local server bundle...
call npm run build
if errorlevel 1 exit /b 1
call npm run build:server
if errorlevel 1 exit /b 1

echo [4/4] Packaging Windows .exe installer and portable app...
call npx electron-builder --win --config electron-builder.json
if errorlevel 1 exit /b 1

echo.
echo Done! Find your Windows EXE files inside the "release" folder.
echo Tip: Put your .env file (with RIOT_API_KEY=...) next to the EXE or in %%APPDATA%%\Leagutility\.env
pause
