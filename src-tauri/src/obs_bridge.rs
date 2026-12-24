use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use futures_util::{SinkExt, StreamExt};
use reqwest::Client;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::net::TcpStream;
use tokio::process::{Child, Command};
use tokio::sync::Mutex;
use tokio::time::timeout;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;

use crate::models::{
    ObsBridgeStatus, ObsCaptureDiagnostics, ParsedRiotMatch, ParsedTimelineEvent,
    RecorderEngineSettingsBody, RecordingMatchManifest,
};

const DEFAULT_OBS_HOST: &str = "127.0.0.1";
const DEFAULT_OBS_PORT: u16 = 4455;
const PROBE_TIMEOUT_MS: u64 = 750;
const WS_OP_TIMEOUT_MS: u64 = 4500;

struct ObsInner {
    recording: bool,
    replay_buffer_active: bool,
    auto_record: bool,
    auto_clip_kills: bool,
    engine_installing: bool,
    sidecar_child: Option<Child>,
    sidecar_name: Option<String>,
    last_output_path: Option<String>,
    last_clip_path: Option<String>,
    recording_started_at_ms: Option<i64>,
    width: u32,
    height: u32,
    fps: u32,
    encoder: String,
    capture_mic: bool,
    replay_buffer_sec: u32,
    output_dir: Option<PathBuf>,
}

#[derive(Clone)]
pub struct ObsBridge {
    host: String,
    port: u16,
    password: String,
    req_counter: Arc<AtomicU64>,
    inner: Arc<Mutex<ObsInner>>,
}

impl ObsBridge {
    pub fn from_env() -> Self {
        let host = std::env::var("OBS_WS_HOST")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| s == "127.0.0.1" || s == "localhost")
            .unwrap_or_else(|| DEFAULT_OBS_HOST.to_string());

        let port = std::env::var("OBS_WS_PORT")
            .ok()
            .and_then(|s| s.trim().parse::<u16>().ok())
            .unwrap_or(DEFAULT_OBS_PORT);

        let password = std::env::var("OBS_WS_PASSWORD")
            .unwrap_or_default()
            .trim()
            .to_string();

        let auto_record = std::env::var("AUTO_RECORD_ENABLED")
            .map(|v| v.trim().to_ascii_lowercase() != "false")
            .unwrap_or(true);

        let output_dir = std::env::var("OBS_OUTPUT_DIR")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .or_else(|| dirs::video_dir().map(|v| v.join("Leagutility")));

        Self {
            host,
            port,
            password,
            req_counter: Arc::new(AtomicU64::new(1)),
            inner: Arc::new(Mutex::new(ObsInner {
                recording: false,
                replay_buffer_active: false,
                auto_record,
                auto_clip_kills: false,
                engine_installing: false,
                sidecar_child: None,
                sidecar_name: None,
                last_output_path: None,
                last_clip_path: None,
                recording_started_at_ms: None,
                width: 1920,
                height: 1080,
                fps: 60,
                encoder: "auto".to_string(),
                capture_mic: true,
                replay_buffer_sec: 30,
                output_dir,
            })),
        }
    }

    fn obs_engine_dir() -> Option<PathBuf> {
        dirs::config_dir().map(|d| d.join("Leagutility").join("obs-engine"))
    }

    fn find_engine_executable() -> Option<(PathBuf, &'static str)> {
        if let Ok(exe) = std::env::current_exe() {
            if let Some(exe_dir) = exe.parent() {
                for p in [
                    exe_dir.join("leagutility-obs-sidecar.exe"),
                    exe_dir.join("binaries").join("leagutility-obs-sidecar.exe"),
                    exe_dir.join("leagutility-obs-sidecar"),
                ] {
                    if p.is_file() {
                        return Some((p, "Leagutility OBS Fork Sidecar"));
                    }
                }
            }
        }

        if let Some(engine_dir) = Self::obs_engine_dir() {
            for rel in [
                "bin/64bit/obs64.exe",
                "obs-studio/bin/64bit/obs64.exe",
                "leagutility-obs-sidecar.exe",
            ] {
                let candidate = engine_dir.join(rel);
                if candidate.is_file() {
                    return Some((candidate, "Leagutility Headless OBS Engine"));
                }
            }
        }

        for sys_path in [
            PathBuf::from(r"C:\Program Files\obs-studio\bin\64bit\obs64.exe"),
            PathBuf::from(r"C:\Program Files (x86)\obs-studio\bin\64bit\obs64.exe"),
        ] {
            if sys_path.is_file() {
                return Some((sys_path, "OBS Studio Local Engine"));
            }
        }

        None
    }

    pub fn find_ffmpeg_executable() -> Option<PathBuf> {
        if let Ok(exe) = std::env::current_exe() {
            if let Some(exe_dir) = exe.parent() {
                let p = exe_dir.join("ffmpeg.exe");
                if p.is_file() {
                    return Some(p);
                }
            }
        }
        if let Some(engine_dir) = Self::obs_engine_dir() {
            for rel in [
                "bin/64bit/ffmpeg.exe",
                "ffmpeg.exe",
                "obs-plugins/64bit/ffmpeg.exe",
            ] {
                let candidate = engine_dir.join(rel);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
        // Fallback: rely on PATH resolution if ffmpeg is installed system-wide
        Some(PathBuf::from("ffmpeg"))
    }

    async fn resolve_output_dir(&self) -> PathBuf {
        let guard = self.inner.lock().await;
        if let Some(dir) = &guard.output_dir {
            return dir.clone();
        }
        dirs::video_dir()
            .map(|v| v.join("Leagutility"))
            .unwrap_or_else(|| PathBuf::from("."))
    }

    fn portable_root_for_exe(exe_path: &Path) -> Option<PathBuf> {
        let engine_dir = Self::obs_engine_dir()?;
        if !exe_path.starts_with(&engine_dir) {
            return None;
        }
        // obs64.exe lives at <root>/bin/64bit/obs64.exe; ../../ resolves to <root>
        exe_path
            .parent()
            .and_then(|p| p.parent())
            .and_then(|p| p.parent())
            .map(Path::to_path_buf)
            .or(Some(engine_dir))
    }

    fn resolve_obs_config_root(exe_path: &Path) -> Option<(PathBuf, Option<PathBuf>)> {
        if let Some(portable_root) = Self::portable_root_for_exe(exe_path) {
            let obs_cfg = portable_root.join("config").join("obs-studio");
            return Some((obs_cfg, Some(portable_root)));
        }
        dirs::config_dir().map(|d| (d.join("obs-studio"), None))
    }

    fn detect_auto_rec_encoder() -> &'static str {
        static DETECTED: OnceLock<&'static str> = OnceLock::new();
        *DETECTED.get_or_init(|| {
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                if let Ok(output) = std::process::Command::new("powershell")
                    .args([
                        "-NoProfile",
                        "-NonInteractive",
                        "-Command",
                        "(Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name) -join ';'",
                    ])
                    .creation_flags(CREATE_NO_WINDOW)
                    .output()
                {
                    let adapters = String::from_utf8_lossy(&output.stdout).to_ascii_lowercase();
                    if adapters.contains("nvidia") || adapters.contains("geforce") || adapters.contains("rtx") || adapters.contains("gtx") {
                        return "nvenc";
                    }
                    if adapters.contains("amd") || adapters.contains("radeon") {
                        return "amd";
                    }
                    if adapters.contains("intel") {
                        return "qsv";
                    }
                }
            }
            "x264"
        })
    }

    fn resolve_rec_encoder(encoder: &str) -> &'static str {
        match encoder {
            "nvenc" => "nvenc",
            "amf" | "amd" => "amd",
            "qsv" => "qsv",
            "x264" => "x264",
            _ => Self::detect_auto_rec_encoder(),
        }
    }

    /// Writes Leagutility's OBS profile, League Game Capture scene collection, and WebSocket config.
    /// In isolated portable mode (`preserve_existing == false`), owns global.ini & cleans `.sentinel`.
    /// When targeting a user's system OBS install (`preserve_existing == true`), avoids clobbering existing profiles.
    fn write_obs_config(
        obs_cfg: &Path,
        output_dir: &Path,
        width: u32,
        height: u32,
        fps: u32,
        encoder: &str,
        capture_mic: bool,
        replay_sec: u32,
        port: u16,
        preserve_existing: bool,
    ) {
        let _ = std::fs::create_dir_all(output_dir);
        let _ = std::fs::create_dir_all(output_dir.join("Clips"));

        let profile_dir = obs_cfg.join("basic").join("profiles").join("Leagutility");
        let scenes_dir = obs_cfg.join("basic").join("scenes");
        let ws_dir = obs_cfg.join("plugin_config").join("obs-websocket");

        let _ = std::fs::create_dir_all(&profile_dir);
        let _ = std::fs::create_dir_all(&scenes_dir);
        let _ = std::fs::create_dir_all(&ws_dir);

        if !preserve_existing {
            let sentinel = obs_cfg.join(".sentinel");
            if sentinel.exists() {
                let _ = std::fs::remove_dir_all(sentinel);
            }
        }

        let global_ini_path = obs_cfg.join("global.ini");
        if !preserve_existing || !global_ini_path.exists() {
            let global_ini = concat!(
                "[General]\n",
                "ConfirmOnExit=false\n",
                "EnableAutoRemux=false\n",
                "PreDistribute=false\n",
                "FirstRun=false\n",
                "\n",
                "[BasicWindow]\n",
                "SysTrayEnabled=false\n",
                "SysTrayWhenStarted=false\n",
                "MinimizeToTray=false\n",
                "WarnBeforeStartingStream=false\n",
                "WarnBeforeStoppingStream=false\n",
                "WarnBeforeStoppingRecord=false\n",
                "ReplayBufferWhileStreaming=false\n"
            );
            let _ = std::fs::write(&global_ini_path, global_ini);
        }

        let rec_encoder = Self::resolve_rec_encoder(encoder);
        let out_str = output_dir.to_string_lossy().replace('\\', "/");
        let basic_ini = format!(
            "[General]\nName=Leagutility\n\n\
             [Video]\nBaseCX={width}\nBaseCY={height}\nOutputCX={width}\nOutputCY={height}\nFPSType=0\nFPSCommon={fps}\n\n\
             [Output]\nMode=Simple\n\n\
             [SimpleOutput]\nFilePath={out_str}\nRecFormat2=hybrid_mp4\nRecEncoder={rec_encoder}\nRecQuality=Small\n\
             VBitrate=8000\nABitrate=192\nRecRB=true\nRecRBTime={replay_sec}\nRecRBSize=512\n\n\
             [Audio]\nSampleRate=48000\nChannelSetup=Stereo\n"
        );
        let _ = std::fs::write(profile_dir.join("basic.ini"), basic_ini);

        let ws_cfg_path = ws_dir.join("config.json");
        if !preserve_existing || !ws_cfg_path.exists() {
            let ws_cfg = json!({
                "server_enabled": true,
                "server_port": port,
                "auth_required": false,
                "alerts_enabled": false,
                "first_load": false
            });
            let _ = std::fs::write(
                &ws_cfg_path,
                serde_json::to_string_pretty(&ws_cfg).unwrap_or_default(),
            );
        } else if let Ok(raw) = std::fs::read_to_string(&ws_cfg_path) {
            if let Ok(mut existing) = serde_json::from_str::<Value>(&raw) {
                if let Some(obj) = existing.as_object_mut() {
                    obj.insert("server_enabled".to_string(), Value::Bool(true));
                    obj.insert("server_port".to_string(), Value::Number(port.into()));
                    obj.insert("first_load".to_string(), Value::Bool(false));
                    if let Ok(updated) = serde_json::to_string_pretty(&existing) {
                        let _ = std::fs::write(&ws_cfg_path, updated);
                    }
                }
            }
        }

        let canvas_w = width as f64;
        let canvas_h = height as f64;
        let mut scene_items = vec![
            json!({
                "id": 1,
                "name": "Desktop Fallback",
                "visible": true,
                "locked": false,
                "pos": { "x": 0.0, "y": 0.0 },
                "scale": { "x": 1.0, "y": 1.0 },
                "rot": 0.0,
                "align": 5,
                "bounds_type": 2,
                "bounds_align": 0,
                "bounds": { "x": canvas_w, "y": canvas_h },
                "crop_left": 0,
                "crop_top": 0,
                "crop_right": 0,
                "crop_bottom": 0
            }),
            json!({
                "id": 2,
                "name": "League of Legends Capture",
                "visible": true,
                "locked": false,
                "pos": { "x": 0.0, "y": 0.0 },
                "scale": { "x": 1.0, "y": 1.0 },
                "rot": 0.0,
                "align": 5,
                "bounds_type": 2,
                "bounds_align": 0,
                "bounds": { "x": canvas_w, "y": canvas_h },
                "crop_left": 0,
                "crop_top": 0,
                "crop_right": 0,
                "crop_bottom": 0
            }),
            json!({
                "id": 3,
                "name": "Game Audio",
                "visible": true,
                "locked": false
            }),
        ];

        let mut sources = vec![
            json!({
                "id": "monitor_capture",
                "versioned_id": "monitor_capture",
                "name": "Desktop Fallback",
                "settings": {
                    "method": 2,
                    "capture_cursor": true,
                    "force_sdr": true
                }
            }),
            json!({
                "id": "game_capture",
                "versioned_id": "game_capture",
                "name": "League of Legends Capture",
                "settings": {
                    "capture_mode": "window",
                    "window": "League of Legends (TM) Client:RiotWindowClass:League of Legends.exe",
                    "priority": 2,
                    "capture_cursor": true,
                    "allow_transparency": false,
                    "anti_cheat_hook": true,
                    "hook_rate": 2,
                    "srgb_color_space": false
                }
            }),
            json!({
                "id": "wasapi_output_capture",
                "versioned_id": "wasapi_output_capture",
                "name": "Game Audio",
                "mixers": 255,
                "volume": 1.0,
                "muted": false,
                "settings": { "device_id": "default" }
            }),
        ];
        if capture_mic {
            scene_items.push(json!({
                "id": 4,
                "name": "Microphone",
                "visible": true,
                "locked": false
            }));
            sources.push(json!({
                "id": "wasapi_input_capture",
                "versioned_id": "wasapi_input_capture",
                "name": "Microphone",
                "mixers": 255,
                "volume": 1.0,
                "muted": false,
                "settings": { "device_id": "default" }
            }));
        }

        sources.push(json!({
            "id": "scene",
            "versioned_id": "scene",
            "name": "League Match",
            "settings": {
                "id_counter": 5,
                "custom_size": false,
                "items": scene_items
            }
        }));

        let scene_json = json!({
            "current_scene": "League Match",
            "current_program_scene": "League Match",
            "scene_order": [{ "name": "League Match" }],
            "name": "Leagutility",
            "sources": sources
        });
        let _ = std::fs::write(
            scenes_dir.join("Leagutility.json"),
            serde_json::to_string_pretty(&scene_json).unwrap_or_default(),
        );
    }

    pub async fn try_launch_sidecar(&self) {
        if self.probe_ws().await {
            return;
        }
        let Some((path, label)) = Self::find_engine_executable() else {
            return;
        };

        let (out_dir, width, height, fps, encoder, capture_mic, replay_sec) = {
            let guard = self.inner.lock().await;
            let dir = guard.output_dir.clone().unwrap_or_else(|| {
                dirs::video_dir()
                    .map(|v| v.join("Leagutility"))
                    .unwrap_or_else(|| PathBuf::from("."))
            });
            (
                dir,
                guard.width,
                guard.height,
                guard.fps,
                guard.encoder.clone(),
                guard.capture_mic,
                guard.replay_buffer_sec,
            )
        };

        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();

        let mut cmd = Command::new(&path);
        if file_name.contains("leagutility-obs-sidecar") {
            cmd.arg("--host")
                .arg(&self.host)
                .arg("--port")
                .arg(self.port.to_string())
                .arg("--output-dir")
                .arg(&out_dir)
                .arg("--width")
                .arg(width.to_string())
                .arg("--height")
                .arg(height.to_string())
                .arg("--fps")
                .arg(fps.to_string())
                .arg("--replay-sec")
                .arg(replay_sec.to_string())
                .arg("--encoder")
                .arg(&encoder)
                .arg("--headless");
            if !capture_mic {
                cmd.arg("--no-mic");
            }
        } else {
            // Configure OBS without passing --portable on Program Files system installs
            let is_portable = match Self::resolve_obs_config_root(&path) {
                Some((obs_cfg, Some(portable_root))) => {
                    Self::write_obs_config(
                        &obs_cfg,
                        &out_dir,
                        width,
                        height,
                        fps,
                        &encoder,
                        capture_mic,
                        replay_sec,
                        self.port,
                        false,
                    );
                    let _ = std::fs::write(portable_root.join("portable_mode"), b"");
                    true
                }
                Some((obs_cfg, None)) => {
                    Self::write_obs_config(
                        &obs_cfg,
                        &out_dir,
                        width,
                        height,
                        fps,
                        &encoder,
                        capture_mic,
                        replay_sec,
                        self.port,
                        true,
                    );
                    false
                }
                None => false,
            };

            if let Some(bin_dir) = path.parent() {
                cmd.current_dir(bin_dir);
            }
            if is_portable {
                cmd.arg("--portable");
            }
            cmd.arg("--multi")
                .arg("--disable-shutdown-check")
                .arg("--disable-updater")
                .arg("--profile")
                .arg("Leagutility")
                .arg("--collection")
                .arg("Leagutility")
                .arg("--startreplaybuffer");
        }

        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        if let Ok(child) = cmd.spawn() {
            let child_pid = child.id();
            {
                let mut guard = self.inner.lock().await;
                guard.sidecar_name = Some(label.to_string());
                guard.sidecar_child = Some(child);
            }
            #[cfg(target_os = "windows")]
            if let Some(pid) = child_pid {
                tokio::spawn(async move {
                    // Poll briefly so Qt's main window & any startup splash are hidden immediately
                    // with zero taskbar button and zero system tray icon.
                    let mut hidden_seen = 0u32;
                    for attempt in 0..160u32 {
                        tokio::time::sleep(std::time::Duration::from_millis(if attempt < 40 { 75 } else { 150 })).await;
                        if hide_windows_for_pid(pid) > 0 {
                            hidden_seen += 1;
                            if hidden_seen >= 8 && attempt >= 45 {
                                break;
                            }
                        }
                    }
                });
            }
        }
    }

    pub async fn bootstrap_engine(&self, http: &Client) -> Result<(), String> {
        {
            let mut guard = self.inner.lock().await;
            if guard.engine_installing {
                return Err("Native recording engine installation already in progress.".to_string());
            }
            guard.engine_installing = true;
        }

        let result = self.do_bootstrap_engine(http).await;

        {
            let mut guard = self.inner.lock().await;
            guard.engine_installing = false;
        }

        if result.is_ok() {
            self.try_launch_sidecar().await;
        }
        result
    }

    async fn do_bootstrap_engine(&self, http: &Client) -> Result<(), String> {
        let has_isolated = Self::obs_engine_dir().is_some_and(|ed| {
            ["bin/64bit/obs64.exe", "obs-studio/bin/64bit/obs64.exe", "leagutility-obs-sidecar.exe"]
                .iter()
                .any(|rel| ed.join(rel).is_file())
        });
        if has_isolated {
            return Ok(());
        }

        let Some(engine_dir) = Self::obs_engine_dir() else {
            return Err("Could not locate local AppData directory for OBS engine.".to_string());
        };
        tokio::task::spawn_blocking({
            let dir = engine_dir.clone();
            move || std::fs::create_dir_all(&dir)
        })
        .await
        .map_err(|_| "Engine directory creation task failed.".to_string())?
        .map_err(|e| format!("Could not create OBS engine folder: {e}"))?;

        let rel_resp = http
            .get("https://api.github.com/repos/obsproject/obs-studio/releases/latest")
            .header("User-Agent", "Leagutility-Engine-Setup")
            .timeout(Duration::from_secs(20))
            .send()
            .await
            .map_err(|_| "Could not fetch latest OBS engine release metadata.".to_string())?;

        if !rel_resp.status().is_success() {
            return Err(format!(
                "Release lookup returned HTTP {}.",
                rel_resp.status().as_u16()
            ));
        }

        let release_json = rel_resp
            .json::<Value>()
            .await
            .map_err(|_| "Invalid release metadata JSON.".to_string())?;

        let assets = release_json
            .get("assets")
            .and_then(Value::as_array)
            .ok_or_else(|| "No release assets found in OBS Studio release.".to_string())?;

        let download_url = assets
            .iter()
            .filter_map(|a| a.get("browser_download_url").and_then(Value::as_str))
            .find(|u| {
                let low = u.to_ascii_lowercase();
                low.ends_with(".zip") && low.contains("windows") && low.contains("x64")
            })
            .or_else(|| {
                assets
                    .iter()
                    .filter_map(|a| a.get("browser_download_url").and_then(Value::as_str))
                    .find(|u| {
                        let low = u.to_ascii_lowercase();
                        low.ends_with(".zip") && low.contains("windows")
                    })
            })
            .ok_or_else(|| "Could not find Windows x64 portable archive in release.".to_string())?
            .to_string();

        let archive_bytes = http
            .get(&download_url)
            .header("User-Agent", "Leagutility-Engine-Setup")
            .timeout(Duration::from_secs(240))
            .send()
            .await
            .map_err(|_| "Failed to download OBS engine archive.".to_string())?
            .bytes()
            .await
            .map_err(|_| "Failed while streaming OBS engine archive bytes.".to_string())?;

        let zip_path = engine_dir.join("obs-engine.zip");
        tokio::task::spawn_blocking({
            let zp = zip_path.clone();
            let bytes = archive_bytes.to_vec();
            move || std::fs::write(&zp, &bytes)
        })
        .await
        .map_err(|_| "Archive write task panicked.".to_string())?
        .map_err(|e| format!("Failed writing engine archive: {e}"))?;

        let mut tar_cmd = Command::new("tar");
        tar_cmd
            .arg("-xf")
            .arg(&zip_path)
            .arg("-C")
            .arg(&engine_dir);
        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            tar_cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let tar_status = tar_cmd
            .status()
            .await
            .map_err(|_| "Windows tar extractor could not run.".to_string())?;

        let _ = tokio::task::spawn_blocking(move || std::fs::remove_file(&zip_path)).await;

        if !tar_status.success() {
            return Err("Could not extract OBS engine archive cleanly.".to_string());
        }

        let out_dir = self.resolve_output_dir().await;
        let (width, height, fps, encoder, capture_mic, replay_sec) = {
            let guard = self.inner.lock().await;
            (
                guard.width,
                guard.height,
                guard.fps,
                guard.encoder.clone(),
                guard.capture_mic,
                guard.replay_buffer_sec,
            )
        };
        if let Some((exe_path, _)) = Self::find_engine_executable() {
            if let Some((obs_cfg, Some(portable_root))) = Self::resolve_obs_config_root(&exe_path) {
                Self::write_obs_config(
                    &obs_cfg,
                    &out_dir,
                    width,
                    height,
                    fps,
                    &encoder,
                    capture_mic,
                    replay_sec,
                    self.port,
                    false,
                );
                let _ = std::fs::write(portable_root.join("portable_mode"), b"");
            }
        }

        Ok(())
    }

    pub async fn apply_settings(&self, body: RecorderEngineSettingsBody) {
        let mut guard = self.inner.lock().await;
        if let Some(res) = body.resolution.as_deref() {
            let (w, h) = match res {
                "720p" => (1280, 720),
                "1440p" => (2560, 1440),
                "4K" => (3840, 2160),
                _ => (1920, 1080),
            };
            guard.width = w;
            guard.height = h;
        }
        if let Some(fps_str) = body.fps.as_deref() {
            if let Ok(parsed) = fps_str.trim().parse::<u32>() {
                guard.fps = parsed.clamp(24, 240);
            }
        }
        if let Some(enc) = body.encoder.as_deref() {
            let clean = enc.trim().to_ascii_lowercase();
            if matches!(clean.as_str(), "auto" | "nvenc" | "amf" | "qsv" | "x264") {
                guard.encoder = clean;
            }
        }
        if let Some(mic) = body.capture_mic {
            guard.capture_mic = mic;
        }
        if let Some(rb) = body.replay_buffer_sec {
            guard.replay_buffer_sec = rb.clamp(10, 180);
        }
        if let Some(dir) = body.output_dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            guard.output_dir = Some(PathBuf::from(dir));
        }
        if let Some(auto_clip) = body.auto_clip_kills {
            guard.auto_clip_kills = auto_clip;
        }

        let width = guard.width;
        let height = guard.height;
        let fps = guard.fps;
        let encoder = guard.encoder.clone();
        let capture_mic = guard.capture_mic;
        let replay_sec = guard.replay_buffer_sec;
        let out_dir = guard.output_dir.clone().unwrap_or_else(|| {
            dirs::video_dir()
                .map(|v| v.join("Leagutility"))
                .unwrap_or_else(|| PathBuf::from("."))
        });
        drop(guard);

        if let Some((exe_path, _)) = Self::find_engine_executable() {
            if let Some((obs_cfg, portable_root)) = Self::resolve_obs_config_root(&exe_path) {
                Self::write_obs_config(
                    &obs_cfg,
                    &out_dir,
                    width,
                    height,
                    fps,
                    &encoder,
                    capture_mic,
                    replay_sec,
                    self.port,
                    portable_root.is_none(),
                );
            }
        }

        if self.probe_ws().await {
            let out_str = out_dir.to_string_lossy().replace('\\', "/");
            let rec_encoder = Self::resolve_rec_encoder(&encoder);
            let _ = self
                .send_obs_request_with_data(
                    "SetRecordDirectory",
                    Some(json!({ "recordDirectory": out_str })),
                )
                .await;
            let _ = self
                .send_obs_request_with_data(
                    "SetProfileParameter",
                    Some(json!({
                        "parameterCategory": "SimpleOutput",
                        "parameterName": "FilePath",
                        "parameterValue": out_str,
                    })),
                )
                .await;
            let _ = self
                .send_obs_request_with_data(
                    "SetProfileParameter",
                    Some(json!({
                        "parameterCategory": "SimpleOutput",
                        "parameterName": "RecFormat2",
                        "parameterValue": "hybrid_mp4",
                    })),
                )
                .await;
            let _ = self
                .send_obs_request_with_data(
                    "SetProfileParameter",
                    Some(json!({
                        "parameterCategory": "SimpleOutput",
                        "parameterName": "RecEncoder",
                        "parameterValue": rec_encoder,
                    })),
                )
                .await;
            let _ = self
                .send_obs_request_with_data(
                    "SetProfileParameter",
                    Some(json!({
                        "parameterCategory": "SimpleOutput",
                        "parameterName": "RecRBTime",
                        "parameterValue": replay_sec.to_string(),
                    })),
                )
                .await;
            let _ = self
                .send_obs_request_with_data(
                    "SetInputMute",
                    Some(json!({
                        "inputName": "Microphone",
                        "inputMuted": !capture_mic,
                    })),
                )
                .await;

            if !self.is_recording().await {
                let _ = self
                    .send_obs_request_with_data(
                        "SetVideoSettings",
                        Some(json!({
                            "fpsNumerator": fps,
                            "fpsDenominator": 1,
                            "baseWidth": width,
                            "baseHeight": height,
                            "outputWidth": width,
                            "outputHeight": height,
                        })),
                    )
                    .await;
            }
        }
    }

    pub async fn shutdown_sidecar(&self) {
        if self.probe_ws().await {
            let active_rec = self
                .send_obs_request("GetRecordStatus")
                .await
                .ok()
                .and_then(|d| d.get("outputActive").and_then(Value::as_bool))
                .unwrap_or(false);
            if active_rec || self.is_recording().await {
                let _ = self.send_obs_request("StopRecord").await;
                for _ in 0..10 {
                    tokio::time::sleep(Duration::from_millis(250)).await;
                    let still_active = self
                        .send_obs_request("GetRecordStatus")
                        .await
                        .ok()
                        .and_then(|d| d.get("outputActive").and_then(Value::as_bool))
                        .unwrap_or(false);
                    if !still_active {
                        break;
                    }
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        }
        let child = {
            let mut guard = self.inner.lock().await;
            guard.sidecar_child.take()
        };
        if let Some(mut c) = child {
            let _ = c.kill().await;
        }
    }

    pub async fn set_auto_record(&self, enabled: bool) {
        self.inner.lock().await.auto_record = enabled;
    }

    pub async fn is_auto_record_enabled(&self) -> bool {
        self.inner.lock().await.auto_record
    }

    pub async fn is_recording(&self) -> bool {
        self.inner.lock().await.recording
    }

    pub async fn last_output_path(&self) -> Option<String> {
        self.inner.lock().await.last_output_path.clone()
    }

    pub async fn set_output_dir(&self, dir: PathBuf) {
        self.inner.lock().await.output_dir = Some(dir);
    }

    async fn probe_ws(&self) -> bool {
        let addr = format!("{}:{}", self.host, self.port);
        matches!(
            timeout(Duration::from_millis(PROBE_TIMEOUT_MS), TcpStream::connect(&addr)).await,
            Ok(Ok(_))
        )
    }

    fn build_obs_auth_string(password: &str, salt: &str, challenge: &str) -> String {
        let mut h1 = Sha256::new();
        h1.update(format!("{password}{salt}").as_bytes());
        let secret_b64 = BASE64.encode(h1.finalize());

        let mut h2 = Sha256::new();
        h2.update(format!("{secret_b64}{challenge}").as_bytes());
        BASE64.encode(h2.finalize())
    }

    fn effective_ws_password(&self) -> String {
        if !self.password.is_empty() {
            return self.password.clone();
        }
        if let Some((exe_path, _)) = Self::find_engine_executable() {
            if let Some((obs_cfg, _)) = Self::resolve_obs_config_root(&exe_path) {
                let ws_cfg_path = obs_cfg.join("plugin_config").join("obs-websocket").join("config.json");
                if let Ok(raw) = std::fs::read_to_string(ws_cfg_path) {
                    if let Ok(parsed) = serde_json::from_str::<Value>(&raw) {
                        if let Some(pw) = parsed.get("server_password").and_then(Value::as_str) {
                            if !pw.is_empty() {
                                return pw.to_string();
                            }
                        }
                    }
                }
            }
        }
        String::new()
    }

    pub async fn wait_for_ws(&self, max_ms: u64) -> bool {
        let steps = (max_ms / 400).max(1);
        for _ in 0..steps {
            if self.probe_ws().await {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(400)).await;
        }
        self.probe_ws().await
    }

    async fn send_obs_request(&self, request_type: &str) -> Result<Value, String> {
        self.send_obs_request_with_data(request_type, None).await
    }

    async fn send_obs_request_with_data(
        &self,
        request_type: &str,
        request_data: Option<Value>,
    ) -> Result<Value, String> {
        let url = format!("ws://{}:{}", self.host, self.port);
        let req_id = format!(
            "leagutility_{}",
            self.req_counter.fetch_add(1, Ordering::Relaxed)
        );
        let password = self.effective_ws_password();
        let req_type = request_type.to_string();

        timeout(Duration::from_millis(WS_OP_TIMEOUT_MS), async move {
            let (mut ws, _) = connect_async(&url)
                .await
                .map_err(|_| format!("Could not connect to OBS WebSocket on {url}."))?;

            while let Some(frame) = ws.next().await {
                let msg = frame.map_err(|_| "OBS WebSocket connection closed unexpectedly.".to_string())?;
                let Message::Text(text) = msg else {
                    continue;
                };
                let Ok(parsed) = serde_json::from_str::<Value>(text.as_str()) else {
                    continue;
                };
                let op = parsed.get("op").and_then(Value::as_i64).unwrap_or(-1);
                let d = parsed.get("d").cloned().unwrap_or_else(|| json!({}));

                // Op 0: Hello -> send Op 1 Identify
                if op == 0 {
                    let mut identify_d = json!({ "rpcVersion": 1 });
                    if let (Some(challenge), Some(salt)) = (
                        d.pointer("/authentication/challenge").and_then(Value::as_str),
                        d.pointer("/authentication/salt").and_then(Value::as_str),
                    ) {
                        if password.is_empty() {
                            return Err("OBS WebSocket requires a password. Set OBS_WS_PASSWORD in your local .env file.".to_string());
                        }
                        identify_d["authentication"] =
                            Value::String(Self::build_obs_auth_string(&password, salt, challenge));
                    }
                    let payload = json!({ "op": 1, "d": identify_d }).to_string();
                    ws.send(Message::Text(payload.into()))
                        .await
                        .map_err(|_| "Failed to authenticate with OBS WebSocket.".to_string())?;
                    continue;
                }

                // Op 2: Identified -> send Op 6 Request
                if op == 2 {
                    let mut req_obj = json!({
                        "requestType": req_type,
                        "requestId": req_id,
                    });
                    if let Some(data_val) = &request_data {
                        req_obj["requestData"] = data_val.clone();
                    }
                    let payload = json!({ "op": 6, "d": req_obj }).to_string();
                    ws.send(Message::Text(payload.into()))
                        .await
                        .map_err(|_| "Failed to send command to OBS WebSocket.".to_string())?;
                    continue;
                }

                // Op 7: RequestResponse
                if op == 7 && d.get("requestId").and_then(Value::as_str) == Some(req_id.as_str()) {
                    let ok = d
                        .pointer("/requestStatus/result")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    if ok {
                        let data = d.get("responseData").cloned().unwrap_or_else(|| json!({}));
                        let _ = ws.close(None).await;
                        return Ok(data);
                    }
                    let comment = d
                        .pointer("/requestStatus/comment")
                        .and_then(Value::as_str)
                        .unwrap_or("OBS rejected the recording command.");
                    let _ = ws.close(None).await;
                    return Err(comment.to_string());
                }
            }

            Err("OBS WebSocket closed before responding.".to_string())
        })
        .await
        .map_err(|_| format!("OBS WebSocket request ({request_type}) timed out."))?
    }

    pub async fn get_status(&self) -> ObsBridgeStatus {
        let available = self.probe_ws().await;
        let engine_found = Self::find_engine_executable();
        let engine_installed = engine_found.is_some();

        let (
            auto_record,
            engine_installing,
            sidecar_name,
            encoder,
            last_output_path,
            last_clip_path,
        ) = {
            let guard = self.inner.lock().await;
            (
                guard.auto_record,
                guard.engine_installing,
                guard.sidecar_name.clone(),
                guard.encoder.clone(),
                guard.last_output_path.clone(),
                guard.last_clip_path.clone(),
            )
        };

        let engine_label = sidecar_name
            .or_else(|| engine_found.map(|(_, l)| l.to_string()))
            .unwrap_or_else(|| "Not installed".to_string());

        if available {
            let mut recording = self.inner.lock().await.recording;
            if let Ok(data) = self.send_obs_request("GetRecordStatus").await {
                if let Some(active) = data.get("outputActive").and_then(Value::as_bool) {
                    recording = active;
                    self.inner.lock().await.recording = active;
                }
            }

            let mut replay_active = self.inner.lock().await.replay_buffer_active;
            if let Ok(rb) = self.send_obs_request("GetReplayBufferStatus").await {
                if let Some(active) = rb.get("outputActive").and_then(Value::as_bool) {
                    replay_active = active;
                    self.inner.lock().await.replay_buffer_active = active;
                }
            }

            return ObsBridgeStatus {
                available: true,
                host: self.host.clone(),
                port: self.port,
                mode: "obs-websocket".to_string(),
                recording,
                replay_buffer_active: replay_active,
                auto_record,
                engine_installed: true,
                engine_installing,
                engine_label: engine_label.clone(),
                encoder,
                last_output_path,
                last_clip_path,
                message: format!(
                    "{engine_label} active on {}:{}. Replay Buffer {}.",
                    self.host,
                    self.port,
                    if replay_active { "ready" } else { "idle" }
                ),
            };
        }

        self.inner.lock().await.recording = false;
        self.inner.lock().await.replay_buffer_active = false;
        ObsBridgeStatus {
            available: false,
            host: self.host.clone(),
            port: self.port,
            mode: "browser-capture".to_string(),
            recording: false,
            replay_buffer_active: false,
            auto_record,
            engine_installed,
            engine_installing,
            engine_label: engine_label.clone(),
            encoder,
            last_output_path,
            last_clip_path,
            message: if engine_installing {
                "Installing headless OBS Windows recording engine…".to_string()
            } else if engine_installed {
                format!("{engine_label} found locally — click Launch Engine to connect.")
            } else {
                "Native OBS recording engine not installed yet. Click Install Engine in Recording Settings."
                    .to_string()
            },
        }
    }

    pub async fn recording_started_at_ms(&self) -> Option<i64> {
        self.inner.lock().await.recording_started_at_ms
    }

    pub async fn start_recording(&self) -> Result<(), String> {
        if !self.probe_ws().await {
            self.try_launch_sidecar().await;
            let _ = self.wait_for_ws(5000).await;
        }
        if !self.probe_ws().await {
            return Err(format!(
                "Native OBS engine is not running on {}:{}. Install or launch it in Settings.",
                self.host, self.port
            ));
        }
        self.send_obs_request("StartRecord").await?;
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let mut guard = self.inner.lock().await;
        guard.recording = true;
        guard.recording_started_at_ms = Some(now_ms);
        Ok(())
    }

    pub async fn stop_recording(&self) -> Result<Option<String>, String> {
        if !self.probe_ws().await {
            let mut guard = self.inner.lock().await;
            guard.recording = false;
            guard.recording_started_at_ms = None;
            return Err(format!(
                "Native OBS engine is not running on {}:{}.",
                self.host, self.port
            ));
        }
        let data = self.send_obs_request("StopRecord").await?;
        let path = data
            .get("outputPath")
            .and_then(Value::as_str)
            .map(|s| s.to_string());
        {
            let mut guard = self.inner.lock().await;
            guard.recording = false;
            guard.recording_started_at_ms = None;
            if path.is_some() {
                guard.last_output_path = path.clone();
            }
        }
        Ok(path)
    }

    pub async fn start_replay_buffer(&self) -> Result<(), String> {
        if !self.probe_ws().await {
            self.try_launch_sidecar().await;
            let _ = self.wait_for_ws(5000).await;
        }
        if !self.probe_ws().await {
            return Err("Native OBS engine is not running.".to_string());
        }
        self.send_obs_request("StartReplayBuffer").await?;
        self.inner.lock().await.replay_buffer_active = true;
        Ok(())
    }

    pub async fn save_replay_clip(&self) -> Result<Option<String>, String> {
        if !self.probe_ws().await {
            return Err("Native OBS engine is not running.".to_string());
        }
        // Ensure Replay Buffer is active first
        if let Ok(rb) = self.send_obs_request("GetReplayBufferStatus").await {
            if !rb.get("outputActive").and_then(Value::as_bool).unwrap_or(false) {
                let _ = self.send_obs_request("StartReplayBuffer").await;
                tokio::time::sleep(Duration::from_millis(400)).await;
            }
        }
        self.send_obs_request("SaveReplayBuffer").await?;
        tokio::time::sleep(Duration::from_millis(450)).await;
        let last = self
            .send_obs_request("GetLastReplayBufferReplay")
            .await
            .ok()
            .and_then(|d| {
                d.get("savedReplayPath")
                    .and_then(Value::as_str)
                    .map(|s| s.to_string())
            });
        if last.is_some() {
            self.inner.lock().await.last_clip_path = last.clone();
        }
        Ok(last)
    }

    pub fn write_recording_manifest(
        video_path: &Path,
        parsed: &ParsedRiotMatch,
        bookmarks: Vec<u64>,
        sync_offset_sec: Option<f64>,
        sync_source: Option<String>,
        recording_start_ms: Option<i64>,
        capture_game_time_sec: Option<f64>,
    ) {
        let mut manifest_os = video_path.as_os_str().to_os_string();
        manifest_os.push(".leagutility.json");
        let manifest_path = PathBuf::from(manifest_os);

        let existing = Self::read_recording_manifest(video_path);
        let (final_offset, final_source) = match existing.as_ref() {
            Some(ex) if ex.sync_source.as_deref() == Some("manual") && ex.sync_offset_sec.is_some() => {
                (ex.sync_offset_sec, ex.sync_source.clone())
            }
            _ => (sync_offset_sec, sync_source),
        };

        let manifest = RecordingMatchManifest {
            match_id: parsed.match_id.clone(),
            queue: parsed.queue_label.clone(),
            champion: parsed.champion_name.clone(),
            result: parsed.result.clone(),
            kda: format!("{}/{}/{}", parsed.kills, parsed.deaths, parsed.assists),
            cs: parsed.total_cs,
            duration_sec: parsed.game_duration_sec,
            events: parsed.timeline_events.clone(),
            bookmarks,
            sync_offset_sec: final_offset,
            sync_source: final_source,
            recording_start_ms,
            capture_game_time_sec,
        };

        if let Ok(json_str) = serde_json::to_string_pretty(&manifest) {
            let _ = std::fs::write(manifest_path, json_str);
        }
    }

    pub fn write_bookmark_manifest(
        video_path: &Path,
        bookmarks: Vec<u64>,
        duration_sec: i64,
        sync_offset_sec: Option<f64>,
        sync_source: Option<String>,
        recording_start_ms: Option<i64>,
        capture_game_time_sec: Option<f64>,
    ) {
        let mut manifest_os = video_path.as_os_str().to_os_string();
        manifest_os.push(".leagutility.json");
        let manifest_path = PathBuf::from(manifest_os);

        let manifest = RecordingMatchManifest {
            match_id: String::new(),
            queue: "Recording".to_string(),
            champion: String::new(),
            result: String::new(),
            kda: String::new(),
            cs: 0,
            duration_sec: duration_sec.max(0),
            events: Vec::new(),
            bookmarks,
            sync_offset_sec,
            sync_source,
            recording_start_ms,
            capture_game_time_sec,
        };

        if let Ok(json_str) = serde_json::to_string_pretty(&manifest) {
            let _ = std::fs::write(manifest_path, json_str);
        }
    }

    pub fn update_recording_sync(
        video_path: &Path,
        sync_offset_sec: f64,
        sync_source: &str,
        match_id: Option<&str>,
    ) -> Result<(), String> {
        let mut manifest_os = video_path.as_os_str().to_os_string();
        manifest_os.push(".leagutility.json");
        let manifest_path = PathBuf::from(manifest_os);

        let mut manifest = Self::read_recording_manifest(video_path).unwrap_or_else(|| {
            RecordingMatchManifest {
                match_id: match_id.unwrap_or_default().to_string(),
                queue: "Recording".to_string(),
                champion: String::new(),
                result: String::new(),
                kda: String::new(),
                cs: 0,
                duration_sec: 0,
                events: Vec::new(),
                bookmarks: Vec::new(),
                sync_offset_sec: None,
                sync_source: None,
                recording_start_ms: None,
                capture_game_time_sec: None,
            }
        });
        if let Some(mid) = match_id.map(str::trim).filter(|s| !s.is_empty()) {
            manifest.match_id = mid.to_string();
        }
        manifest.sync_offset_sec = Some(sync_offset_sec);
        manifest.sync_source = Some(sync_source.to_string());

        let json_str = serde_json::to_string_pretty(&manifest)
            .map_err(|_| "Could not serialize recording sync metadata.".to_string())?;
        std::fs::write(manifest_path, json_str)
            .map_err(|_| "Could not write recording sync metadata to disk.".to_string())
    }

    pub fn read_recording_manifest(video_path: &Path) -> Option<RecordingMatchManifest> {
        let mut manifest_os = video_path.as_os_str().to_os_string();
        manifest_os.push(".leagutility.json");
        let manifest_path = PathBuf::from(manifest_os);
        let raw = std::fs::read_to_string(manifest_path).ok()?;
        serde_json::from_str::<RecordingMatchManifest>(&raw).ok()
    }

    pub async fn export_trimmed_clip(
        source_path: &Path,
        output_dir: &Path,
        start_sec: f64,
        end_sec: f64,
        title: Option<&str>,
    ) -> Result<String, String> {
        let Some(ffmpeg) = Self::find_ffmpeg_executable() else {
            return Err("FFmpeg binary not found for native clip cutting.".to_string());
        };
        let clips_dir = output_dir.join("Clips");
        let _ = std::fs::create_dir_all(&clips_dir);

        let safe_title: String = title
            .unwrap_or("Highlight")
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
            .take(40)
            .collect();
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let out_name = format!(
            "Clip_{}_{}.mp4",
            if safe_title.is_empty() { "Highlight" } else { &safe_title },
            ts
        );
        let out_path = clips_dir.join(&out_name);

        let start = start_sec.max(0.0);
        let dur = (end_sec - start).max(1.0);

        let mut cmd = Command::new(&ffmpeg);
        cmd.arg("-y")
            .arg("-ss")
            .arg(format!("{start:.2}"))
            .arg("-i")
            .arg(source_path)
            .arg("-t")
            .arg(format!("{dur:.2}"))
            .arg("-c")
            .arg("copy")
            .arg("-movflags")
            .arg("+faststart")
            .arg(&out_path);

        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let status = cmd.status().await.map_err(|err| {
            if err.kind() == std::io::ErrorKind::NotFound {
                "FFmpeg is not installed or not on PATH.".to_string()
            } else {
                "Could not run FFmpeg to cut clip.".to_string()
            }
        })?;
        if !status.success() {
            return Err("FFmpeg exited with an error while trimming the clip.".to_string());
        }
        Ok(out_path.to_string_lossy().to_string())
    }

    /// Ensures a recorded file plays cleanly in Windows WebView2 (<video>):
    /// probes codec via `ffmpeg -hide_banner -i`, remuxing losslessly when already H.264
    /// or transcoding to H.264 yuv420p + AAC when encoded in HEVC/AV1/etc.
    pub async fn remux_for_preview(
        source_path: &Path,
    ) -> Result<(PathBuf, &'static str), String> {
        let Some(ffmpeg) = Self::find_ffmpeg_executable() else {
            return Err("FFmpeg binary not found. Install FFmpeg or re-record with OBS H.264 MP4.".to_string());
        };

        let mut probe_cmd = Command::new(&ffmpeg);
        probe_cmd
            .arg("-hide_banner")
            .arg("-i")
            .arg(source_path)
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            probe_cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let probe_output = probe_cmd.output().await.map_err(|err| {
            if err.kind() == std::io::ErrorKind::NotFound {
                "FFmpeg is not installed or not on PATH.".to_string()
            } else {
                "Could not run FFmpeg to inspect the recording.".to_string()
            }
        })?;
        let probe_stderr = String::from_utf8_lossy(&probe_output.stderr).to_ascii_lowercase();

        let is_h264 = probe_stderr.contains("video: h264");
        let is_8bit_420 = probe_stderr.contains("yuv420p")
            && !probe_stderr.contains("yuv420p10")
            && !probe_stderr.contains("yuv420p12")
            && !probe_stderr.contains("yuv422p")
            && !probe_stderr.contains("yuv444p")
            && !probe_stderr.contains("high 10")
            && !probe_stderr.contains("high 4:4:4")
            && !probe_stderr.contains("high 4:2:2");
        let is_aac = probe_stderr.contains("audio: aac");

        let parent = source_path
            .parent()
            .ok_or_else(|| "Invalid recording directory.".to_string())?;
        let stem = source_path
            .file_stem()
            .and_then(|s| s.to_str())
            .ok_or_else(|| "Invalid recording file name.".to_string())?;
        let src_ext = source_path
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();

        let final_path = parent.join(format!("{stem}.mp4"));
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let temp_path = parent.join(format!(".{stem}.preview_{ts}.mp4"));

        let run_ffmpeg = |args: Vec<String>| {
            let bin = ffmpeg.clone();
            async move {
                let mut cmd = Command::new(&bin);
                cmd.args(&args).stdout(Stdio::null()).stderr(Stdio::piped());
                #[cfg(target_os = "windows")]
                {
                    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                    cmd.creation_flags(CREATE_NO_WINDOW);
                }
                cmd.output().await.map(|out| {
                    let tail = String::from_utf8_lossy(&out.stderr)
                        .lines()
                        .rev()
                        .find(|l| !l.trim().is_empty())
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    (out.status.success(), tail)
                })
            }
        };

        let src_str = source_path.to_string_lossy().to_string();
        let tmp_str = temp_path.to_string_lossy().to_string();
        let mode: &'static str;

        if is_h264 && is_8bit_420 {
            mode = "remux";
            let mut args = vec!["-y".to_string(), "-i".to_string(), src_str.clone(), "-c:v".to_string(), "copy".to_string()];
            if is_aac {
                args.extend(["-c:a".to_string(), "copy".to_string()]);
            } else {
                args.extend(["-c:a".to_string(), "aac".to_string(), "-b:a".to_string(), "160k".to_string()]);
            }
            args.extend(["-movflags".to_string(), "+faststart".to_string(), tmp_str.clone()]);
            let (ok, err_tail) = run_ffmpeg(args).await.unwrap_or((false, String::new()));
            if !ok {
                let _ = std::fs::remove_file(&temp_path);
                let msg = if err_tail.is_empty() {
                    "FFmpeg failed to remux the H.264 recording.".to_string()
                } else {
                    format!("FFmpeg failed to remux the H.264 recording ({err_tail}).")
                };
                return Err(msg);
            }
        } else {
            mode = "transcode";
            let gpu = Self::detect_auto_rec_encoder();
            let hw_encoder = match gpu {
                "nvenc" => Some("h264_nvenc"),
                "amd" => Some("h264_amf"),
                "qsv" => Some("h264_qsv"),
                _ => None,
            };
            let mut ok = false;
            let mut err_tail = String::new();
            if let Some(hw) = hw_encoder {
                let args = vec![
                    "-y".to_string(),
                    "-i".to_string(),
                    src_str.clone(),
                    "-c:v".to_string(),
                    hw.to_string(),
                    "-g".to_string(),
                    "60".to_string(),
                    "-pix_fmt".to_string(),
                    "yuv420p".to_string(),
                    "-c:a".to_string(),
                    "aac".to_string(),
                    "-b:a".to_string(),
                    "160k".to_string(),
                    "-movflags".to_string(),
                    "+faststart".to_string(),
                    tmp_str.clone(),
                ];
                let res = run_ffmpeg(args).await.unwrap_or((false, String::new()));
                ok = res.0;
                if !ok {
                    err_tail = res.1;
                }
            }
            if !ok {
                let _ = std::fs::remove_file(&temp_path);
                let args = vec![
                    "-y".to_string(),
                    "-i".to_string(),
                    src_str,
                    "-c:v".to_string(),
                    "libx264".to_string(),
                    "-preset".to_string(),
                    "veryfast".to_string(),
                    "-crf".to_string(),
                    "23".to_string(),
                    "-g".to_string(),
                    "60".to_string(),
                    "-keyint_min".to_string(),
                    "60".to_string(),
                    "-pix_fmt".to_string(),
                    "yuv420p".to_string(),
                    "-c:a".to_string(),
                    "aac".to_string(),
                    "-b:a".to_string(),
                    "160k".to_string(),
                    "-movflags".to_string(),
                    "+faststart".to_string(),
                    tmp_str,
                ];
                let res = run_ffmpeg(args).await.unwrap_or((false, String::new()));
                ok = res.0;
                err_tail = res.1;
            }
            if !ok {
                let _ = std::fs::remove_file(&temp_path);
                let msg = if err_tail.is_empty() {
                    "FFmpeg could not convert this video to H.264 MP4.".to_string()
                } else {
                    format!("FFmpeg could not convert this video to H.264 MP4 ({err_tail}).")
                };
                return Err(msg);
            }
        }

        let valid_size = std::fs::metadata(&temp_path).map(|m| m.len() > 0).unwrap_or(false);
        if !valid_size {
            let _ = std::fs::remove_file(&temp_path);
            return Err("Converted video file was empty.".to_string());
        }

        // Replace target atomically on disk and preserve sidecar manifest metadata
        if src_ext == "mp4" {
            let backup_path = parent.join(format!(".{stem}.orig_{ts}.mp4"));
            let _ = std::fs::rename(source_path, &backup_path);
            if std::fs::rename(&temp_path, &final_path).is_err() {
                let _ = std::fs::rename(&backup_path, source_path);
                let _ = std::fs::remove_file(&temp_path);
                return Err("Could not replace the original recording file (it may be open elsewhere).".to_string());
            }
            let _ = std::fs::remove_file(&backup_path);
        } else {
            if std::fs::rename(&temp_path, &final_path).is_err() {
                let _ = std::fs::remove_file(&temp_path);
                return Err("Could not save converted MP4 file.".to_string());
            }
            let old_manifest = format!("{}.leagutility.json", source_path.to_string_lossy());
            let new_manifest = format!("{}.leagutility.json", final_path.to_string_lossy());
            if Path::new(&old_manifest).exists() {
                let _ = std::fs::rename(&old_manifest, &new_manifest);
            }
            let _ = std::fs::remove_file(source_path);
        }

        Ok((final_path, mode))
    }

    pub async fn export_discord_compressed_clip(
        source_path: &Path,
        start_sec: f64,
        end_sec: f64,
        title: Option<&str>,
    ) -> Result<PathBuf, String> {
        let Some(ffmpeg) = Self::find_ffmpeg_executable() else {
            return Err("FFmpeg binary not found for Discord clip compression.".to_string());
        };

        let start = start_sec.max(0.0);
        let dur = (end_sec - start).clamp(1.0, 90.0);
        // Target ~8.8 MB total (under Discord's 10 MB standard upload limit), reserving 96 kbps for AAC audio
        let total_bits = 8_800_000_f64 * 8.0;
        let audio_kbps = 96_u32;
        let video_kbps = (((total_bits / dur) / 1000.0) - audio_kbps as f64)
            .clamp(350.0, 4500.0) as u32;

        let safe_title: String = title
            .unwrap_or("Leagutility_Clip")
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
            .take(36)
            .collect();
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let out_path = std::env::temp_dir().join(format!(
            "{}_{}.mp4",
            if safe_title.is_empty() { "Leagutility_Clip" } else { &safe_title },
            ts
        ));

        let mut cmd = Command::new(&ffmpeg);
        cmd.arg("-y")
            .arg("-ss")
            .arg(format!("{start:.2}"))
            .arg("-i")
            .arg(source_path)
            .arg("-t")
            .arg(format!("{dur:.2}"))
            .arg("-vf")
            .arg("scale='min(1280,iw)':-2")
            .arg("-c:v")
            .arg("libx264")
            .arg("-preset")
            .arg("veryfast")
            .arg("-b:v")
            .arg(format!("{video_kbps}k"))
            .arg("-maxrate")
            .arg(format!("{}k", (video_kbps as f64 * 1.2) as u32))
            .arg("-bufsize")
            .arg(format!("{}k", video_kbps * 2))
            .arg("-pix_fmt")
            .arg("yuv420p")
            .arg("-c:a")
            .arg("aac")
            .arg("-b:a")
            .arg(format!("{audio_kbps}k"))
            .arg("-movflags")
            .arg("+faststart")
            .arg(&out_path);

        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let status = cmd.status().await.map_err(|err| {
            if err.kind() == std::io::ErrorKind::NotFound {
                "FFmpeg is not installed or not on PATH.".to_string()
            } else {
                "Could not run FFmpeg to compress clip for Discord.".to_string()
            }
        })?;
        if !status.success() {
            let _ = std::fs::remove_file(&out_path);
            return Err("FFmpeg could not compress this video for Discord.".to_string());
        }
        Ok(out_path)
    }

    pub async fn auto_extract_match_highlights(
        source_path: &Path,
        output_dir: &Path,
        champion: &str,
        events: &[ParsedTimelineEvent],
    ) -> Vec<String> {
        let mut windows: Vec<(f64, f64, String)> = Vec::new();
        let mut last_sec: i64 = -30;
        for ev in events {
            if ev.category != "kills" {
                continue;
            }
            if ev.seconds - last_sec < 14 {
                continue;
            }
            last_sec = ev.seconds;
            let start = (ev.seconds - 10).max(0) as f64;
            let end = (ev.seconds + 5) as f64;
            windows.push((start, end, format!("{champion}_Kill_{}s", ev.seconds)));
            if windows.len() >= 5 {
                break;
            }
        }
        if windows.len() < 3 {
            let mut last_obj: i64 = -30;
            for ev in events {
                if !matches!(ev.category.as_str(), "baron" | "dragon" | "herald") {
                    continue;
                }
                if ev.seconds - last_obj < 14 {
                    continue;
                }
                last_obj = ev.seconds;
                let start = (ev.seconds - 10).max(0) as f64;
                let end = (ev.seconds + 5) as f64;
                windows.push((
                    start,
                    end,
                    format!("{champion}_{}_{}s", ev.category, ev.seconds),
                ));
                if windows.len() >= 5 {
                    break;
                }
            }
        }

        let mut created = Vec::new();
        for (start, end, title) in windows {
            if let Ok(path) = Self::export_trimmed_clip(source_path, output_dir, start, end, Some(&title)).await {
                created.push(path);
            }
        }
        created
    }

    pub async fn is_auto_clip_kills_enabled(&self) -> bool {
        self.inner.lock().await.auto_clip_kills
    }

    pub fn enforce_native_storage_cap(
        output_dir: &Path,
        cap_gb: u64,
        pinned_names: &[String],
    ) -> (usize, u64) {
        if cap_gb == 0 || !output_dir.is_dir() {
            return (0, 0);
        }
        let max_bytes = cap_gb.saturating_mul(1024 * 1024 * 1024);
        let Ok(entries) = std::fs::read_dir(output_dir) else {
            return (0, 0);
        };

        let mut total_bytes: u64 = 0;
        let mut candidates: Vec<(PathBuf, String, u64, i64)> = Vec::new();
        for entry in entries.flatten() {
            let p = entry.path();
            if !p.is_file() {
                continue;
            }
            let ext = p
                .extension()
                .and_then(|e| e.to_str())
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            if !matches!(ext.as_str(), "mp4" | "mkv" | "webm" | "mov") {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let size = meta.len();
            total_bytes = total_bytes.saturating_add(size);
            let name = p
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_string();
            let modified = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            if !pinned_names.iter().any(|pin| pin == &name) && !name.starts_with("Clip_") {
                candidates.push((p, name, size, modified));
            }
        }

        if total_bytes <= max_bytes {
            return (0, 0);
        }

        candidates.sort_by_key(|c| c.3);
        let mut removed = 0usize;
        let mut freed = 0u64;
        for (path, _name, size, _mod) in candidates {
            if total_bytes <= max_bytes {
                break;
            }
            if std::fs::remove_file(&path).is_ok() {
                let mut manifest_os = path.as_os_str().to_os_string();
                manifest_os.push(".leagutility.json");
                let _ = std::fs::remove_file(PathBuf::from(manifest_os));
                total_bytes = total_bytes.saturating_sub(size);
                freed = freed.saturating_add(size);
                removed += 1;
            }
        }
        (removed, freed)
    }

    pub async fn get_diagnostics(&self) -> ObsCaptureDiagnostics {
        let gpu_encoder = Self::detect_auto_rec_encoder().to_string();
        let obs_running = self.probe_ws().await;

        let mut game_audio_active = false;
        let mut game_audio_muted = false;
        let mut mic_active = false;
        let mut mic_muted = false;

        if obs_running {
            if let Ok(res) = self
                .send_obs_request_with_data("GetInputMute", Some(json!({ "inputName": "Game Audio" })))
                .await
            {
                game_audio_active = true;
                game_audio_muted = res.get("inputMuted").and_then(Value::as_bool).unwrap_or(false);
            }
            if let Ok(res) = self
                .send_obs_request_with_data("GetInputMute", Some(json!({ "inputName": "Microphone" })))
                .await
            {
                mic_active = true;
                mic_muted = res.get("inputMuted").and_then(Value::as_bool).unwrap_or(false);
            }
        }

        let ffmpeg_available = match Self::find_ffmpeg_executable() {
            Some(p) if p.is_file() => true,
            Some(p) => {
                let mut cmd = Command::new(&p);
                cmd.arg("-version");
                #[cfg(target_os = "windows")]
                {
                    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                    cmd.creation_flags(CREATE_NO_WINDOW);
                }
                cmd.output().await.is_ok_and(|o| o.status.success())
            }
            None => false,
        };

        let (league_running, league_window_mode) = tokio::task::spawn_blocking(|| {
            let mut running = false;
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                if let Ok(out) = std::process::Command::new("tasklist")
                    .args(["/FI", "IMAGENAME eq League of Legends.exe", "/NH"])
                    .creation_flags(CREATE_NO_WINDOW)
                    .output()
                {
                    let txt = String::from_utf8_lossy(&out.stdout);
                    running = txt.to_ascii_lowercase().contains("league of legends.exe");
                }
            }

            let mut mode = if running {
                "Unknown".to_string()
            } else {
                "NotRunning".to_string()
            };

            let mut cfg_candidates = vec![
                PathBuf::from(r"C:\Riot Games\League of Legends\Config\game.cfg"),
                PathBuf::from(r"D:\Riot Games\League of Legends\Config\game.cfg"),
                PathBuf::from(r"E:\Riot Games\League of Legends\Config\game.cfg"),
                PathBuf::from(r"F:\Riot Games\League of Legends\Config\game.cfg"),
            ];
            if let Some(local) = dirs::data_local_dir() {
                cfg_candidates.push(local.join("Riot Games").join("League of Legends").join("Config").join("game.cfg"));
            }
            for cfg in cfg_candidates {
                if let Ok(raw) = std::fs::read_to_string(&cfg) {
                    for line in raw.lines() {
                        let trimmed = line.trim();
                        if let Some(val) = trimmed.strip_prefix("WindowMode=") {
                            mode = match val.trim() {
                                "0" => "Fullscreen".to_string(),
                                "1" => "Windowed".to_string(),
                                "2" => "Borderless".to_string(),
                                _ => mode,
                            };
                            break;
                        }
                    }
                    break;
                }
            }
            (running, mode)
        })
        .await
        .unwrap_or((false, "Unknown".to_string()));

        ObsCaptureDiagnostics {
            gpu_encoder,
            obs_running,
            game_audio_active,
            game_audio_muted,
            mic_active,
            mic_muted,
            league_running,
            league_window_mode,
            ffmpeg_available,
        }
    }
}

#[cfg(target_os = "windows")]
fn hide_windows_for_pid(target_pid: u32) -> u32 {
    use std::ffi::c_void;

    const SW_HIDE: i32 = 0;

    #[repr(C)]
    struct HideCtx {
        pid: u32,
        hidden: u32,
    }

    #[link(name = "user32")]
    extern "system" {
        fn EnumWindows(
            cb: Option<unsafe extern "system" fn(*mut c_void, isize) -> i32>,
            lparam: isize,
        ) -> i32;
        fn GetWindowThreadProcessId(hwnd: *mut c_void, process_id: *mut u32) -> u32;
        fn IsWindowVisible(hwnd: *mut c_void) -> i32;
        fn ShowWindow(hwnd: *mut c_void, cmd_show: i32) -> i32;
    }

    unsafe extern "system" fn enum_cb(hwnd: *mut c_void, lparam: isize) -> i32 {
        unsafe {
            let ctx = &mut *(lparam as *mut HideCtx);
            let mut win_pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, &mut win_pid);
            if win_pid == ctx.pid && IsWindowVisible(hwnd) != 0 {
                ShowWindow(hwnd, SW_HIDE);
                ctx.hidden += 1;
            }
        }
        1
    }

    let mut ctx = HideCtx {
        pid: target_pid,
        hidden: 0,
    };
    unsafe {
        let _ = EnumWindows(Some(enum_cb), &mut ctx as *mut HideCtx as isize);
    }
    ctx.hidden
}
