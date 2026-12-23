# Leagutility Native Recording Engine (`obs-sidecar`)

`obs-sidecar` is Leagutility's headless recording daemon built on **`libobs`** (from a lightweight fork/configuration of OBS Studio) for Windows 10/11.

## What It Captures
- **Video**: `game_capture` DX11/DX12 hook targeting `League of Legends.exe` (with `monitor_capture` fallback when in the League Client/lobby).
- **Audio**: `wasapi_output_capture` (game + system audio) and optional `wasapi_input_capture` (microphone).
- **Hardware Encoding**: Auto-selects `jim_nvenc` (NVIDIA NVENC) -> `h264_texture_amf` (AMD AMF) -> `obs_qsv11` (Intel QuickSync) -> `obs_x264` fallback.
- **Full Matches + Clips**: Writes fragmented MP4 full-match recordings and keeps a rolling RAM Replay Buffer (`SaveReplayBuffer`) for instant 30s–60s highlight clips.

## Option A: Build Against Your OBS Studio Fork SDK (C++)
```powershell
cmake -S obs-sidecar -B obs-sidecar/build -DLIBOBS_ROOT="C:\path\to\obs-studio-sdk"
cmake --build obs-sidecar/build --config Release
copy obs-sidecar\build\Release\leagutility-obs-sidecar.exe src-tauri\binaries\
```

## Option B: Isolated Headless OBS Engine Setup (Windows)
Run `powershell -ExecutionPolicy Bypass -File scripts\setup-obs-sidecar.ps1` (or click **Install Native Engine** inside `Settings -> Recording & Storage` in the desktop app) to provision an isolated portable `obs-engine` profile in `%AppData%\Leagutility\obs-engine` configured strictly for background headless League capture + WebSocket v5 (`127.0.0.1:4455`) + Replay Buffer + Hardware NVENC/AMF/QSV encoding.
