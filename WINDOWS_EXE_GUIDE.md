# Running Leagutility as a Standalone Windows `.exe`

Leagutility includes a ready-to-build Electron desktop wrapper so it runs as a normal Windows program—with a system tray icon, automatic League of Legends match detection, and **silent auto-recording** (no browser popup).

## Build the `.exe` on Windows

1. Export/download this project to your Windows PC (and make sure [Node.js 22+](https://nodejs.org/) is installed).
2. Double-click `scripts\build-windows.bat` (or run `npm install`, `npm run build`, `npm run build:server`, then `npx electron-builder --win --config electron-builder.json`).
3. Grab your finished program from the `release\` folder:
   - `Leagutility Setup 1.0.0.exe` (standard installer with Desktop shortcut)
   - `Leagutility 1.0.0.exe` (portable—no install required)

## Adding your Riot API Key (and optional OBS password)

Create a `.env` file **next to the `.exe`** (or inside `%APPDATA%\Leagutility\.env`—accessible from the tray menu → *Open Config Folder*):

```env
RIOT_API_KEY="RGAPI-your-key-here"
RIOT_WORKER_ENABLED="true"
AUTO_RECORD_ENABLED="true"
OBS_WS_PASSWORD=""
```

## How Auto-Recording Works

- **Windows `.exe` (no OBS needed)**: When you load into a League match, the background worker detects `127.0.0.1:2999`, automatically captures the `"League of Legends"` window silently, and saves the WebM video to your library when the match ends.
- **With OBS Studio**: Enable OBS WebSocket Server (*Tools → WebSocket Server Settings*, default port `4455`). If a password is set, add it to `OBS_WS_PASSWORD` in `.env`. Leagutility automatically sends `StartRecord` / `StopRecord` when a match starts and ends.

## What Works Offline

- Auto-recording and manual `F8` capture
- Replaying, scrubbing, trimming, and downloading local recordings
- Viewing previously imported matches, champion icons (cached after first load), notes, and builds
- Deleting matches and recordings

*Only fetching new matches from Riot's API and posting to Discord webhooks require an internet connection.*
