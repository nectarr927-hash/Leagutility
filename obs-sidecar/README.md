# Leagutility C/C++ OBS Studio Fork Sidecar

This folder provides a minimal **GPLv2** C++17 sidecar template (`leagutility-obs-sidecar.exe`) that connects to the Tauri + Rust core in `src-tauri/`.

## How it integrates

1. On launch, the Rust core checks if `127.0.0.1:4455` is already serving OBS WebSocket v5 (for example, regular OBS Studio or your custom OBS fork with `obs-websocket` enabled).
2. If nothing is listening, it automatically launches `leagutility-obs-sidecar.exe` placed next to `leagutility.exe` (with zero shell invocation) and shuts it down cleanly on exit.
3. When League's local client (`127.0.0.1:2999`) enters a match, Rust sends `StartRecord` over loopback WebSocket v5, and `StopRecord` when the match finishes.

## Compiling against your `obs-studio` fork on Windows

Prerequisites: **Visual Studio 2022 C++ Build Tools**, **CMake 3.22+**, and a compiled checkout of your open-source `obs-studio` fork (e.g., `C:\src\obs-studio`).

```bat
cmake -S obs-sidecar -B obs-sidecar\build ^
  -DWITH_LIBOBS=ON ^
  -DLIBOBS_INCLUDE_DIR=C:\src\obs-studio\libobs ^
  -DLIBOBS_LIBRARY=C:\src\obs-studio\build_x64\libobs\Release\obs.lib
cmake --build obs-sidecar\build --config Release
```

Copy `obs-sidecar\build\Release\leagutility-obs-sidecar.exe` (along with the required `libobs` DLLs/plugins from your fork build) next to `leagutility.exe`.

> **Alternative (fastest start):** Any standard or forked **OBS Studio** desktop build with `obs-websocket` enabled (*Tools → WebSocket Server Settings*, port `4455`) works out of the box with no extra compilation required.

## Licensing

OBS Studio / `libobs` is licensed under **GPLv2-or-later**. Keeping the recorder in a separate sidecar process isolates the C/C++ fork cleanly; if you redistribute the compiled OBS fork binaries, be sure to comply with the GPLv2 source-disclosure terms.
