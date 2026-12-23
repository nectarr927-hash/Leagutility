@echo off
setlocal
echo === Building Leagutility (Tauri v2 + Rust Core + WebView2) ===
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js 22+ is required. Install it from https://nodejs.org/
  pause
  exit /b 1
)

where cargo >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Rust (cargo) is required. Install it from https://rustup.rs/
  echo         Also install Visual Studio 2022 C++ Build Tools (Desktop development with C++).
  pause
  exit /b 1
)

if not exist node_modules (
  echo [1/4] Installing frontend dependencies...
  call npm install
  if errorlevel 1 exit /b 1
)

echo [2/4] Checking optional C/C++ OBS Studio fork sidecar build...
if defined LIBOBS_INCLUDE_DIR if defined LIBOBS_LIBRARY (
  where cmake >nul 2>nul
  if not errorlevel 1 (
    echo       Building obs-sidecar against LIBOBS_INCLUDE_DIR...
    cmake -S obs-sidecar -B obs-sidecar\build -DWITH_LIBOBS=ON -DLIBOBS_INCLUDE_DIR="%LIBOBS_INCLUDE_DIR%" -DLIBOBS_LIBRARY="%LIBOBS_LIBRARY%"
    if errorlevel 1 exit /b 1
    cmake --build obs-sidecar\build --config Release
    if errorlevel 1 exit /b 1
  ) else (
    echo       [WARN] CMake not found; skipping obs-sidecar build.
  )
) else (
  echo       LIBOBS_INCLUDE_DIR / LIBOBS_LIBRARY not set; skipping sidecar compile.
  echo       (You can connect to OBS Studio / your OBS fork WebSocket on 127.0.0.1:4455.)
)

echo [3/4] Building React/Vite interface for WebView2...
call npm run build
if errorlevel 1 exit /b 1

echo [4/4] Compiling Rust core and packaging Windows NSIS installer via Tauri v2...
call npx --yes @tauri-apps/cli@2 build
if errorlevel 1 exit /b 1

if exist "obs-sidecar\build\Release\leagutility-obs-sidecar.exe" (
  echo Copying compiled OBS sidecar next to leagutility.exe...
  copy /Y "obs-sidecar\build\Release\leagutility-obs-sidecar.exe" "src-tauri\target\release\" >nul
)

echo.
echo Done! Your lightweight Tauri + WebView2 Windows builds are ready:
echo   Installer: src-tauri\target\release\bundle\nsis\Leagutility_1.0.0_x64-setup.exe
echo   Standalone: src-tauri\target\release\leagutility.exe
echo.
echo Tip: Put your .env file (with RIOT_API_KEY=...) next to leagutility.exe or in %%APPDATA%%\Leagutility\.env
pause
