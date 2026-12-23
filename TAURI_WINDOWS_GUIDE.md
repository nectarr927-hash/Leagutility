# Building Leagutility on Windows (Tauri v2 + Rust + WebView2 + OBS Fork)

This project includes a native **Tauri v2** desktop target with a **Rust core** (`src-tauri/`), Windows' built-in **WebView2** interface, and an optional **C/C++ OBS Studio fork sidecar** (`obs-sidecar/`).

## 1. Fastest way (Zero manual setup)

Pick whichever is easiest:

- **Option A — Let GitHub build the `.exe` for you (nothing to install):** Push this repo to GitHub, open the **Actions** tab, click the latest **Build Windows Installer (Tauri v2)** run, and download **Leagutility-Windows-Installer**.
- **Option B — One-click on your PC:** Unzip the project folder on Windows and double-click **`BUILD-LEAGUTILITY.bat`** in the root folder. It automatically installs any missing prerequisites (Node.js 22 LTS, Rust, and Visual Studio 2022 C++ Build Tools via `winget`), builds the installer, and opens the folder containing `Leagutility_1.0.0_x64-setup.exe`.
- **Automatic updates:** To push one-click signed updates to installed PCs via GitHub Releases, see **`AUTO_UPDATES_GUIDE.md`**.

## 2. Manual build (if you prefer doing it yourself)

1. Install **Node.js 22+** (`https://nodejs.org/`), **Rust (`rustup`)** (`https://rustup.rs/`), and **Visual Studio 2022 Build Tools** with the **Desktop development with C++** workload.
2. **WebView2 Runtime** is pre-installed on Windows 11 and most Windows 10 PCs (the installer also embeds the bootstrapper).
3. *(Optional, only if compiling your C/C++ OBS fork)* **CMake 3.22+** and a compiled checkout of `obs-studio`.
4. Double-click **`scripts\build-tauri-windows.bat`** (or run `npm run build:tauri` in a terminal).
5. Grab your finished app from:
   - **Installer**: `src-tauri\target\release\bundle\nsis\Leagutility_1.0.0_x64-setup.exe`
   - **Standalone binary**: `src-tauri\target\release\leagutility.exe`

## 3. Add your Riot API key

Launch Leagutility, right-click its **system tray icon → Open Config Folder**, and create a `.env` file (or put `.env` right next to `leagutility.exe`):

```env
RIOT_API_KEY="RGAPI-your-key-here"
RIOT_WORKER_ENABLED="true"
AUTO_RECORD_ENABLED="true"
OBS_WS_HOST="127.0.0.1"
OBS_WS_PORT="4455"
OBS_WS_PASSWORD=""
```

## 4. Connect your C/C++ OBS Studio fork

- **Fastest option**: Run your OBS Studio fork (or standard OBS Studio) with WebSocket Server enabled on `127.0.0.1:4455`. Rust detects it automatically and triggers `StartRecord` / `StopRecord` when League matches start and end.
- **Custom headless sidecar**: Set `LIBOBS_INCLUDE_DIR` and `LIBOBS_LIBRARY` before running `scripts\build-tauri-windows.bat`, or follow `obs-sidecar\README.md`. The Rust core auto-launches `leagutility-obs-sidecar.exe` if it sits next to `leagutility.exe` and shuts it down cleanly on exit.

> **Licensing note:** OBS Studio / `libobs` is **GPLv2-or-later**. Keeping it in a separate sidecar executable isolates the fork cleanly; if you redistribute the compiled OBS binaries publicly, comply with GPLv2 source-disclosure terms.

## 5. Built-in safeguards

- Your `RIOT_API_KEY` stays strictly in the Rust core (`process`/`.env`) and is never sent to WebView2.
- The embedded loopback API binds only to `127.0.0.1` and requires a random per-launch session token injected into WebView2.
- Discord webhook requests are restricted to HTTPS URLs on official Discord webhook hosts, and the OBS sidecar launches directly with no shell interpreter.
