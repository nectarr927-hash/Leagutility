use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, UNIX_EPOCH};

use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::Utc;
use reqwest::Client;
use serde::Deserialize;
use serde_json::json;
use tauri::Manager;
use tokio::sync::Mutex;
use tower_http::cors::CorsLayer;
use url::Url;

use crate::models::{
    ApiErrorBody, ClipExportBody, DesktopConfigStatus, DesktopEventItem, DesktopSettingsBody,
    DiscordSendBody, ObsRecordingFile, OverlayStatePayload, OverlayTriggerBody,
    ParsedTimelineEvent, RecorderEngineSettingsBody, RiotKeyBody, RiotLookupRequest, ToggleBody,
};
use crate::obs_bridge::ObsBridge;
use crate::riot_client::RiotApiClient;
use crate::updater::UpdaterRuntime;
use crate::worker::RiotMatchWorker;

const ALLOWED_DISCORD_HOSTS: &[&str] = &[
    "discord.com",
    "discordapp.com",
    "canary.discord.com",
    "ptb.discord.com",
];

const ALLOWED_ORIGINS: &[&str] = &[
    "http://tauri.localhost",
    "https://tauri.localhost",
    "tauri://localhost",
    "http://localhost:1420",
    "http://127.0.0.1:1420",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
];

fn default_overlay_enabled() -> bool {
    true
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedDesktopSettings {
    pub obs_output_dir: String,
    pub global_hotkeys_enabled: bool,
    pub hotkey_record: String,
    pub hotkey_bookmark: String,
    #[serde(default = "default_overlay_enabled")]
    pub overlay_enabled: bool,
}

#[derive(Clone)]
pub struct DesktopRuntime {
    pub obs_output_dir: Arc<RwLock<String>>,
    pub autostart_enabled: Arc<RwLock<bool>>,
    pub global_hotkeys_enabled: Arc<RwLock<bool>>,
    pub hotkey_record: Arc<RwLock<String>>,
    pub hotkey_bookmark: Arc<RwLock<String>>,
    pub overlay_enabled: Arc<RwLock<bool>>,
    pub overlay_seq: Arc<AtomicU64>,
    pub overlay_state: Arc<RwLock<OverlayStatePayload>>,
    pub settings_file_path: Option<PathBuf>,
    pub events: Arc<Mutex<Vec<DesktopEventItem>>>,
    pub app_handle: Arc<RwLock<Option<tauri::AppHandle>>>,
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub fn parse_shortcut_str(raw: &str) -> Option<tauri_plugin_global_shortcut::Shortcut> {
    use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut};

    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let tokens: Vec<String> = trimmed
        .split('+')
        .map(|t| t.trim().to_ascii_uppercase())
        .filter(|t| !t.is_empty())
        .collect();
    if tokens.is_empty() {
        return None;
    }

    let mut mods = Modifiers::empty();
    for mod_tok in &tokens[..tokens.len() - 1] {
        match mod_tok.as_str() {
            "CTRL" | "CONTROL" => mods |= Modifiers::CONTROL,
            "ALT" | "OPTION" => mods |= Modifiers::ALT,
            "SHIFT" => mods |= Modifiers::SHIFT,
            "META" | "SUPER" | "WIN" | "CMD" => mods |= Modifiers::SUPER,
            _ => {}
        }
    }

    let key = tokens.last()?.as_str();
    let code = match key {
        "F1" => Code::F1,
        "F2" => Code::F2,
        "F3" => Code::F3,
        "F4" => Code::F4,
        "F5" => Code::F5,
        "F6" => Code::F6,
        "F7" => Code::F7,
        "F8" => Code::F8,
        "F9" => Code::F9,
        "F10" => Code::F10,
        "F11" => Code::F11,
        "F12" => Code::F12,
        "A" => Code::KeyA,
        "B" => Code::KeyB,
        "C" => Code::KeyC,
        "D" => Code::KeyD,
        "E" => Code::KeyE,
        "F" => Code::KeyF,
        "G" => Code::KeyG,
        "H" => Code::KeyH,
        "I" => Code::KeyI,
        "J" => Code::KeyJ,
        "K" => Code::KeyK,
        "L" => Code::KeyL,
        "M" => Code::KeyM,
        "N" => Code::KeyN,
        "O" => Code::KeyO,
        "P" => Code::KeyP,
        "Q" => Code::KeyQ,
        "R" => Code::KeyR,
        "S" => Code::KeyS,
        "T" => Code::KeyT,
        "U" => Code::KeyU,
        "V" => Code::KeyV,
        "W" => Code::KeyW,
        "X" => Code::KeyX,
        "Y" => Code::KeyY,
        "Z" => Code::KeyZ,
        "0" => Code::Digit0,
        "1" => Code::Digit1,
        "2" => Code::Digit2,
        "3" => Code::Digit3,
        "4" => Code::Digit4,
        "5" => Code::Digit5,
        "6" => Code::Digit6,
        "7" => Code::Digit7,
        "8" => Code::Digit8,
        "9" => Code::Digit9,
        "INSERT" | "INS" => Code::Insert,
        "HOME" => Code::Home,
        "END" => Code::End,
        "PAGEUP" | "PGUP" => Code::PageUp,
        "PAGEDOWN" | "PGDN" => Code::PageDown,
        "PAUSE" => Code::Pause,
        "SCROLLLOCK" => Code::ScrollLock,
        "BACKQUOTE" | "`" => Code::Backquote,
        _ => return None,
    };

    Some(Shortcut::new(
        if mods.is_empty() { None } else { Some(mods) },
        code,
    ))
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub fn rebind_desktop_hotkeys(app: &tauri::AppHandle, desktop: &DesktopRuntime) {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;

    let _ = app.global_shortcut().unregister_all();
    let rec_str = desktop
        .hotkey_record
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "F8".to_string());
    let bm_str = desktop
        .hotkey_bookmark
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "F9".to_string());

    if let Some(sc) = parse_shortcut_str(&rec_str) {
        let _ = app.global_shortcut().register(sc);
    }
    if let Some(sc) = parse_shortcut_str(&bm_str) {
        let _ = app.global_shortcut().register(sc);
    }
}

impl DesktopRuntime {
    pub fn new(
        initial_obs_dir: String,
        autostart: bool,
        settings_file_path: Option<PathBuf>,
    ) -> Self {
        let persisted = settings_file_path
            .as_deref()
            .and_then(|p| std::fs::read_to_string(p).ok())
            .and_then(|raw| serde_json::from_str::<PersistedDesktopSettings>(&raw).ok());

        let obs_dir = persisted
            .as_ref()
            .map(|p| p.obs_output_dir.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or(initial_obs_dir);
        let global_hotkeys = persisted
            .as_ref()
            .map(|p| p.global_hotkeys_enabled)
            .unwrap_or(true);
        let hotkey_rec = persisted
            .as_ref()
            .map(|p| p.hotkey_record.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "F8".to_string());
        let hotkey_bm = persisted
            .as_ref()
            .map(|p| p.hotkey_bookmark.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "F9".to_string());
        let overlay_enabled = persisted
            .as_ref()
            .map(|p| p.overlay_enabled)
            .unwrap_or(true);

        Self {
            obs_output_dir: Arc::new(RwLock::new(obs_dir)),
            autostart_enabled: Arc::new(RwLock::new(autostart)),
            global_hotkeys_enabled: Arc::new(RwLock::new(global_hotkeys)),
            hotkey_record: Arc::new(RwLock::new(hotkey_rec.clone())),
            hotkey_bookmark: Arc::new(RwLock::new(hotkey_bm.clone())),
            overlay_enabled: Arc::new(RwLock::new(overlay_enabled)),
            overlay_seq: Arc::new(AtomicU64::new(0)),
            overlay_state: Arc::new(RwLock::new(OverlayStatePayload {
                visible: false,
                seq: 0,
                kind: "recording".to_string(),
                title: "Recording Started".to_string(),
                subtitle: "Capturing League gameplay locally".to_string(),
                hotkey_record: hotkey_rec,
                hotkey_bookmark: hotkey_bm,
                duration_ms: 4500,
            })),
            settings_file_path,
            events: Arc::new(Mutex::new(Vec::new())),
            app_handle: Arc::new(RwLock::new(None)),
        }
    }

    pub fn save_to_disk(&self) {
        let Some(ref path) = self.settings_file_path else {
            return;
        };
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let payload = PersistedDesktopSettings {
            obs_output_dir: self
                .obs_output_dir
                .read()
                .map(|g| g.clone())
                .unwrap_or_default(),
            global_hotkeys_enabled: self
                .global_hotkeys_enabled
                .read()
                .map(|g| *g)
                .unwrap_or(true),
            hotkey_record: self
                .hotkey_record
                .read()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "F8".to_string()),
            hotkey_bookmark: self
                .hotkey_bookmark
                .read()
                .map(|g| g.clone())
                .unwrap_or_else(|_| "F9".to_string()),
            overlay_enabled: self
                .overlay_enabled
                .read()
                .map(|g| *g)
                .unwrap_or(true),
        };
        if let Ok(json_str) = serde_json::to_string_pretty(&payload) {
            let _ = std::fs::write(path, json_str);
        }
    }

    pub async fn show_recording_overlay(
        &self,
        kind: &str,
        title: &str,
        subtitle: &str,
        duration_ms: u64,
        force: bool,
    ) {
        let enabled = self
            .overlay_enabled
            .read()
            .map(|g| *g)
            .unwrap_or(true);
        if !force && !enabled {
            return;
        }

        let clamped_ms = duration_ms.clamp(1500, 12000);
        let seq = self.overlay_seq.fetch_add(1, Ordering::SeqCst) + 1;
        let hotkey_record = self
            .hotkey_record
            .read()
            .map(|g| g.clone())
            .unwrap_or_else(|_| "F8".to_string());
        let hotkey_bookmark = self
            .hotkey_bookmark
            .read()
            .map(|g| g.clone())
            .unwrap_or_else(|_| "F9".to_string());

        let payload = OverlayStatePayload {
            visible: true,
            seq,
            kind: kind.to_string(),
            title: title.to_string(),
            subtitle: subtitle.to_string(),
            hotkey_record,
            hotkey_bookmark,
            duration_ms: clamped_ms,
        };

        if let Ok(mut guard) = self.overlay_state.write() {
            *guard = payload.clone();
        }

        let app_opt = self
            .app_handle
            .read()
            .ok()
            .and_then(|g| g.clone());

        let Some(app) = app_opt else {
            return;
        };

        if let Some(win) = app.get_webview_window("overlay") {
            if let Ok(Some(monitor)) = app.primary_monitor() {
                let scale = monitor.scale_factor().max(1.0);
                let mon_pos = monitor.position();
                let mon_size = monitor.size();
                let overlay_phys_w = (360.0 * scale).round() as i32;
                let x = mon_pos.x + ((mon_size.width as i32 - overlay_phys_w) / 2).max(16);
                let y = mon_pos.y + (20.0 * scale).round() as i32;
                let _ = win.set_position(tauri::Position::Physical(tauri::PhysicalPosition::new(x, y)));
            }
            let _ = win.set_ignore_cursor_events(true);
            let _ = win.set_always_on_top(true);
            if let Ok(json_str) = serde_json::to_string(&payload) {
                let js = format!(
                    "window.__LEAGUTILITY_SET_OVERLAY__ && window.__LEAGUTILITY_SET_OVERLAY__({json_str});"
                );
                let _ = win.eval(&js);
            }
            let _ = win.show();
        }

        let seq_ref = self.overlay_seq.clone();
        let state_ref = self.overlay_state.clone();
        let app_ref = app.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(clamped_ms)).await;
            if seq_ref.load(Ordering::SeqCst) != seq {
                return;
            }
            if let Ok(mut guard) = state_ref.write() {
                if guard.seq == seq {
                    guard.visible = false;
                }
            }
            if let Some(win) = app_ref.get_webview_window("overlay") {
                let hide_js = format!(
                    "window.__LEAGUTILITY_HIDE_OVERLAY__ && window.__LEAGUTILITY_HIDE_OVERLAY__({seq});"
                );
                let _ = win.eval(&hide_js);
            }
            tokio::time::sleep(Duration::from_millis(280)).await;
            if seq_ref.load(Ordering::SeqCst) != seq {
                return;
            }
            if let Some(win) = app_ref.get_webview_window("overlay") {
                let _ = win.hide();
            }
        });
    }

    pub async fn push_event(&self, kind: &str) {
        if !*self.global_hotkeys_enabled.read().unwrap_or_else(|e| e.into_inner()) {
            return;
        }
        let mut guard = self.events.lock().await;
        if guard.len() >= 32 {
            guard.remove(0);
        }
        guard.push(DesktopEventItem {
            kind: kind.to_string(),
            timestamp_ms: Utc::now().timestamp_millis(),
        });
    }

    pub fn current_obs_dir(&self) -> PathBuf {
        let configured = self
            .obs_output_dir
            .read()
            .ok()
            .map(|g| g.trim().to_string())
            .unwrap_or_default();
        if !configured.is_empty() {
            return PathBuf::from(configured);
        }
        if let Some(videos) = dirs::video_dir() {
            return videos.join("Leagutility");
        }
        PathBuf::from(".")
    }
}

#[derive(Clone)]
pub struct AppState {
    pub worker: RiotMatchWorker,
    pub riot: RiotApiClient,
    pub obs: ObsBridge,
    pub desktop: DesktopRuntime,
    pub updater: UpdaterRuntime,
    pub http: Client,
    pub session_token: String,
    pub env_file_path: PathBuf,
}

#[derive(Debug, Deserialize)]
struct ObsFilesQuery {
    dir: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ObsFileQuery {
    name: Option<String>,
    dir: Option<String>,
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

async fn require_session_token(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response {
    if req.method() == Method::OPTIONS {
        return next.run(req).await;
    }

    let header_val = req
        .headers()
        .get("x-leagutility-token")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");

    let query_token_ok = if req.uri().path() == "/api/recorder/obs-file" {
        req.uri()
            .query()
            .and_then(|q| {
                q.split('&')
                    .filter_map(|pair| pair.split_once('='))
                    .find(|(k, _)| *k == "token")
                    .map(|(_, v)| constant_time_eq(v.as_bytes(), state.session_token.as_bytes()))
            })
            .unwrap_or(false)
    } else {
        false
    };

    if !query_token_ok && !constant_time_eq(header_val.as_bytes(), state.session_token.as_bytes()) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(ApiErrorBody {
                error: "Unauthorized local IPC request.".to_string(),
                code: "UNAUTHORIZED_IPC".to_string(),
            }),
        )
            .into_response();
    }

    next.run(req).await
}

fn parse_lookup_input(body: &RiotLookupRequest) -> Option<(String, String)> {
    if let (Some(g), Some(t)) = (body.game_name.as_deref(), body.tag_line.as_deref()) {
        let g = g.trim();
        let t = t.trim();
        if !g.is_empty() && !t.is_empty() {
            return Some((g.to_string(), t.to_string()));
        }
    }
    if let Some(raw) = body.riot_id.as_deref() {
        let trimmed = raw.trim();
        if let Some((g, t)) = trimmed.rsplit_once('#') {
            let g = g.trim();
            let t = t.trim();
            if !g.is_empty() && !t.is_empty() {
                return Some((g.to_string(), t.to_string()));
            }
        }
    }
    None
}

fn validate_discord_webhook_url(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() {
        return None;
    }
    let parsed = Url::parse(trimmed).ok()?;
    if parsed.scheme() != "https" {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    if !ALLOWED_DISCORD_HOSTS.contains(&host.as_str()) {
        return None;
    }
    if !parsed.path().starts_with("/api/webhooks/") {
        return None;
    }
    Some(parsed.to_string())
}

fn is_allowed_video_ext(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .as_deref(),
        Some("mp4") | Some("mkv") | Some("webm") | Some("mov")
    )
}

fn video_mime(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("webm") => "video/webm",
        Some("mkv") => "video/x-matroska",
        Some("mov") => "video/quicktime",
        _ => "video/mp4",
    }
}

fn resolve_safe_rel_path(name: &str) -> Option<PathBuf> {
    let normalized = name.replace('\\', "/");
    let p = Path::new(&normalized);
    let mut parts = Vec::new();
    for comp in p.components() {
        match comp {
            Component::Normal(s) => parts.push(s.to_os_string()),
            _ => return None,
        }
    }
    if parts.is_empty() || parts.len() > 2 {
        return None;
    }
    if parts.len() == 2 && parts[0].to_string_lossy() != "Clips" {
        return None;
    }
    let mut rel = PathBuf::new();
    for part in parts {
        rel.push(part);
    }
    Some(rel)
}

fn persist_riot_key_to_env(env_path: &Path, api_key: &str) -> Result<(), String> {
    if let Some(parent) = env_path.parent() {
        std::fs::create_dir_all(parent).map_err(|_| "Could not create config directory.")?;
    }
    let existing = std::fs::read_to_string(env_path).unwrap_or_default();
    let mut replaced = false;
    let mut lines: Vec<String> = existing
        .lines()
        .map(|line| {
            let trimmed = line.trim_start();
            if trimmed.starts_with("RIOT_API_KEY=") || trimmed.starts_with("RIOT_API_KEY ") {
                replaced = true;
                format!("RIOT_API_KEY=\"{api_key}\"")
            } else {
                line.to_string()
            }
        })
        .collect();
    if !replaced {
        lines.push(format!("RIOT_API_KEY=\"{api_key}\""));
    }
    let mut content = lines.join("\n");
    content.push('\n');
    std::fs::write(env_path, content).map_err(|_| "Could not write .env file.".to_string())
}

fn riot_error_response(status: u16, code: String, message: String) -> Response {
    let http_status = StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_GATEWAY);
    (http_status, Json(ApiErrorBody { error: message, code })).into_response()
}

async fn get_worker_status(State(state): State<AppState>) -> impl IntoResponse {
    Json(state.worker.get_status().await)
}

async fn post_worker_toggle(
    State(state): State<AppState>,
    body: Option<Json<ToggleBody>>,
) -> impl IntoResponse {
    let current = state.worker.get_status().await.running;
    let desired = body.and_then(|Json(b)| b.enabled).unwrap_or(!current);
    Json(state.worker.set_running(desired).await)
}

async fn get_recorder_status(State(state): State<AppState>) -> impl IntoResponse {
    Json(state.obs.get_status().await)
}

async fn post_recorder_auto_record(
    State(state): State<AppState>,
    body: Option<Json<ToggleBody>>,
) -> impl IntoResponse {
    let current = state.obs.is_auto_record_enabled().await;
    let desired = body.and_then(|Json(b)| b.enabled).unwrap_or(!current);
    state.obs.set_auto_record(desired).await;
    Json(state.obs.get_status().await)
}

async fn post_recorder_start(State(state): State<AppState>) -> Response {
    match state.obs.start_recording().await {
        Ok(()) => {
            state
                .desktop
                .show_recording_overlay(
                    "recording",
                    "Recording Started",
                    "Capturing League gameplay locally",
                    4500,
                    false,
                )
                .await;
            (
                StatusCode::OK,
                Json(json!({ "ok": true, "status": state.obs.get_status().await })),
            )
                .into_response()
        }
        Err(err) => (
            StatusCode::CONFLICT,
            Json(json!({ "ok": false, "error": err })),
        )
            .into_response(),
    }
}

async fn post_recorder_stop(State(state): State<AppState>) -> Response {
    match state.obs.stop_recording().await {
        Ok(output_path) => (
            StatusCode::OK,
            Json(json!({
                "ok": true,
                "outputPath": output_path,
                "status": state.obs.get_status().await
            })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::CONFLICT,
            Json(json!({ "ok": false, "error": err })),
        )
            .into_response(),
    }
}

async fn post_recorder_engine_launch(State(state): State<AppState>) -> impl IntoResponse {
    state.obs.try_launch_sidecar().await;
    let _ = state.obs.wait_for_ws(4500).await;
    Json(state.obs.get_status().await)
}

async fn post_recorder_engine_bootstrap(State(state): State<AppState>) -> Response {
    match state.obs.bootstrap_engine(&state.http).await {
        Ok(()) => (
            StatusCode::OK,
            Json(json!({ "ok": true, "status": state.obs.get_status().await })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "ok": false, "error": err, "status": state.obs.get_status().await })),
        )
            .into_response(),
    }
}

async fn post_recorder_replay_start(State(state): State<AppState>) -> Response {
    match state.obs.start_replay_buffer().await {
        Ok(()) => (
            StatusCode::OK,
            Json(json!({ "ok": true, "status": state.obs.get_status().await })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::CONFLICT,
            Json(json!({ "ok": false, "error": err })),
        )
            .into_response(),
    }
}

async fn post_recorder_replay_save(State(state): State<AppState>) -> Response {
    let _bookmark = state.worker.add_live_bookmark().await;
    match state.obs.save_replay_clip().await {
        Ok(clip_path) => (
            StatusCode::OK,
            Json(json!({
                "ok": true,
                "clipPath": clip_path,
                "status": state.obs.get_status().await
            })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::CONFLICT,
            Json(json!({ "ok": false, "error": err })),
        )
            .into_response(),
    }
}

async fn post_recorder_settings(
    State(state): State<AppState>,
    Json(body): Json<RecorderEngineSettingsBody>,
) -> impl IntoResponse {
    if let Some(dir) = body.output_dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(mut guard) = state.desktop.obs_output_dir.write() {
            *guard = dir.to_string();
        }
    }
    state.obs.apply_settings(body).await;
    Json(state.obs.get_status().await)
}

async fn post_recorder_clip_export(
    State(state): State<AppState>,
    Json(body): Json<ClipExportBody>,
) -> Response {
    let Some(rel) = resolve_safe_rel_path(&body.source_name) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: "Invalid source recording name.".to_string(),
                code: "INVALID_FILENAME".to_string(),
            }),
        )
            .into_response();
    };
    let base_dir = match body.dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(custom) => PathBuf::from(custom),
        None => state.desktop.current_obs_dir(),
    };
    let Ok(canon_base) = std::fs::canonicalize(&base_dir) else {
        return (
            StatusCode::NOT_FOUND,
            Json(ApiErrorBody {
                error: "Recordings folder not found.".to_string(),
                code: "NOT_FOUND".to_string(),
            }),
        )
            .into_response();
    };
    let Ok(canon_source) = std::fs::canonicalize(base_dir.join(rel)) else {
        return (
            StatusCode::NOT_FOUND,
            Json(ApiErrorBody {
                error: "Source video file not found.".to_string(),
                code: "NOT_FOUND".to_string(),
            }),
        )
            .into_response();
    };
    if !canon_source.starts_with(&canon_base) {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: "Disallowed recording path.".to_string(),
                code: "INVALID_FILENAME".to_string(),
            }),
        )
            .into_response();
    }

    match ObsBridge::export_trimmed_clip(
        &canon_source,
        &canon_base,
        body.start_sec,
        body.end_sec,
        body.title.as_deref(),
    )
    .await
    {
        Ok(out_path) => (StatusCode::OK, Json(json!({ "ok": true, "clipPath": out_path }))).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(ApiErrorBody {
                error: err,
                code: "CLIP_EXPORT_FAILED".to_string(),
            }),
        )
            .into_response(),
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemuxPreviewBody {
    name: String,
    dir: Option<String>,
}

async fn post_recorder_remux_for_preview(
    State(state): State<AppState>,
    Json(body): Json<RemuxPreviewBody>,
) -> Response {
    let Some(rel) = resolve_safe_rel_path(&body.name) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: "Invalid recording file name.".to_string(),
                code: "INVALID_FILENAME".to_string(),
            }),
        )
            .into_response();
    };
    let base_dir = match body.dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(custom) => PathBuf::from(custom),
        None => state.desktop.current_obs_dir(),
    };
    let Ok(canon_base) = std::fs::canonicalize(&base_dir) else {
        return (
            StatusCode::NOT_FOUND,
            Json(ApiErrorBody {
                error: "Recordings folder not found.".to_string(),
                code: "NOT_FOUND".to_string(),
            }),
        )
            .into_response();
    };
    let Ok(canon_source) = std::fs::canonicalize(base_dir.join(&rel)) else {
        return (
            StatusCode::NOT_FOUND,
            Json(ApiErrorBody {
                error: "Recording file not found.".to_string(),
                code: "NOT_FOUND".to_string(),
            }),
        )
            .into_response();
    };
    if !canon_source.starts_with(&canon_base) || !is_allowed_video_ext(&canon_source) {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: "Unsupported or disallowed recording file.".to_string(),
                code: "UNSUPPORTED_TYPE".to_string(),
            }),
        )
            .into_response();
    }

    match ObsBridge::remux_for_preview(&canon_source).await {
        Ok((out_path, mode)) => {
            let rel_name = out_path
                .strip_prefix(&canon_base)
                .map(|p| p.to_string_lossy().replace('\\', "/"))
                .unwrap_or_else(|_| {
                    out_path
                        .file_name()
                        .map(|n| n.to_string_lossy().to_string())
                        .unwrap_or_else(|| body.name.clone())
                });
            let size_bytes = std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
            (
                StatusCode::OK,
                Json(json!({
                    "ok": true,
                    "name": rel_name,
                    "sizeBytes": size_bytes,
                    "mode": mode,
                })),
            )
                .into_response()
        }
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(ApiErrorBody {
                error: err,
                code: "REMUX_FAILED".to_string(),
            }),
        )
            .into_response(),
    }
}

async fn get_config_desktop(State(state): State<AppState>) -> impl IntoResponse {
    let autostart = *state
        .desktop
        .autostart_enabled
        .read()
        .unwrap_or_else(|e| e.into_inner());
    let hotkeys = *state
        .desktop
        .global_hotkeys_enabled
        .read()
        .unwrap_or_else(|e| e.into_inner());
    let hotkey_record = state
        .desktop
        .hotkey_record
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let hotkey_bookmark = state
        .desktop
        .hotkey_bookmark
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let overlay_enabled = *state
        .desktop
        .overlay_enabled
        .read()
        .unwrap_or_else(|e| e.into_inner());

    Json(DesktopConfigStatus {
        api_key_configured: state.riot.is_api_key_configured(),
        can_write_api_key: true,
        obs_output_dir: state.desktop.current_obs_dir().to_string_lossy().to_string(),
        is_tauri: true,
        autostart_enabled: autostart,
        global_hotkeys_enabled: hotkeys,
        hotkey_record,
        hotkey_bookmark,
        overlay_enabled,
    })
}

async fn post_config_riot_key(
    State(state): State<AppState>,
    Json(body): Json<RiotKeyBody>,
) -> Response {
    let raw = body.api_key.unwrap_or_default();
    let cleaned = raw.trim().trim_matches(|c| c == '"' || c == '\'').trim();
    if cleaned.len() < 10
        || cleaned.len() > 256
        || cleaned
            .chars()
            .any(|c| c.is_whitespace() || c == '"' || c == '\'' || c == '`')
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: "Enter a valid Riot API key (no spaces or quotes).".to_string(),
                code: "INVALID_API_KEY".to_string(),
            }),
        )
            .into_response();
    }

    if let Err(msg) = persist_riot_key_to_env(&state.env_file_path, cleaned) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(ApiErrorBody {
                error: msg,
                code: "KEY_SAVE_FAILED".to_string(),
            }),
        )
            .into_response();
    }

    state.riot.set_api_key(cleaned.to_string());
    (
        StatusCode::OK,
        Json(json!({ "ok": true, "apiKeyConfigured": true })),
    )
        .into_response()
}

async fn post_desktop_settings(
    State(state): State<AppState>,
    Json(body): Json<DesktopSettingsBody>,
) -> impl IntoResponse {
    if let Some(dir) = body.obs_output_dir {
        if let Ok(mut guard) = state.desktop.obs_output_dir.write() {
            *guard = dir.trim().to_string();
        }
    }
    if let Some(hotkeys) = body.global_hotkeys_enabled {
        if let Ok(mut guard) = state.desktop.global_hotkeys_enabled.write() {
            *guard = hotkeys;
        }
    }
    if let Some(overlay) = body.overlay_enabled {
        if let Ok(mut guard) = state.desktop.overlay_enabled.write() {
            *guard = overlay;
        }
    }
    let mut hotkey_changed = false;
    if let Some(rec_hk) = body.hotkey_record {
        let trimmed = rec_hk.trim().to_string();
        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        if parse_shortcut_str(&trimmed).is_some() {
            if let Ok(mut guard) = state.desktop.hotkey_record.write() {
                if *guard != trimmed {
                    *guard = trimmed;
                    hotkey_changed = true;
                }
            }
        }
    }
    if let Some(bm_hk) = body.hotkey_bookmark {
        let trimmed = bm_hk.trim().to_string();
        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        if parse_shortcut_str(&trimmed).is_some() {
            if let Ok(mut guard) = state.desktop.hotkey_bookmark.write() {
                if *guard != trimmed {
                    *guard = trimmed;
                    hotkey_changed = true;
                }
            }
        }
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    if hotkey_changed {
        if let Some(app_handle) = state
            .desktop
            .app_handle
            .read()
            .ok()
            .and_then(|g| g.clone())
        {
            rebind_desktop_hotkeys(&app_handle, &state.desktop);
        }
    }
    if let Some(auto) = body.autostart_enabled {
        if let Ok(mut guard) = state.desktop.autostart_enabled.write() {
            *guard = auto;
        }
        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        if let Some(app_handle) = state
            .desktop
            .app_handle
            .read()
            .ok()
            .and_then(|g| g.clone())
        {
            use tauri_plugin_autostart::ManagerExt;
            let mgr = app_handle.autolaunch();
            if auto {
                let _ = mgr.enable();
            } else {
                let _ = mgr.disable();
            }
        }
    }

    state.desktop.save_to_disk();
    get_config_desktop(State(state)).await
}

#[derive(Debug, Deserialize)]
struct WindowActionBody {
    action: String,
}

async fn post_desktop_window(
    State(state): State<AppState>,
    Json(body): Json<WindowActionBody>,
) -> Response {
    let Some(app_handle) = state
        .desktop
        .app_handle
        .read()
        .ok()
        .and_then(|g| g.clone())
    else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(ApiErrorBody {
                error: "Desktop window handle not ready.".to_string(),
                code: "WINDOW_UNAVAILABLE".to_string(),
            }),
        )
            .into_response();
    };

    let Some(window) = app_handle.get_webview_window("main") else {
        return (
            StatusCode::NOT_FOUND,
            Json(ApiErrorBody {
                error: "Main window not found.".to_string(),
                code: "WINDOW_NOT_FOUND".to_string(),
            }),
        )
            .into_response();
    };

    match body.action.as_str() {
        "minimize" => {
            let _ = window.minimize();
        }
        "toggle-maximize" => {
            if window.is_maximized().unwrap_or(false) {
                let _ = window.unmaximize();
            } else {
                let _ = window.maximize();
            }
        }
        "close" => {
            let _ = window.close();
        }
        "drag" => {
            let _ = window.start_dragging();
        }
        _ => {
            return (
                StatusCode::BAD_REQUEST,
                Json(ApiErrorBody {
                    error: "Unknown window action.".to_string(),
                    code: "INVALID_WINDOW_ACTION".to_string(),
                }),
            )
                .into_response();
        }
    }

    let maximized = window.is_maximized().unwrap_or(false);
    (
        StatusCode::OK,
        Json(json!({ "ok": true, "maximized": maximized })),
    )
        .into_response()
}

async fn get_desktop_events(State(state): State<AppState>) -> impl IntoResponse {
    let mut guard = state.desktop.events.lock().await;
    let drained: Vec<DesktopEventItem> = guard.drain(..).collect();
    Json(json!({ "events": drained }))
}

async fn get_desktop_overlay(State(state): State<AppState>) -> impl IntoResponse {
    let payload = state
        .desktop
        .overlay_state
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| OverlayStatePayload {
            visible: false,
            seq: 0,
            kind: "recording".to_string(),
            title: "Recording Started".to_string(),
            subtitle: "Capturing League gameplay locally".to_string(),
            hotkey_record: "F8".to_string(),
            hotkey_bookmark: "F9".to_string(),
            duration_ms: 4500,
        });
    Json(payload)
}

async fn post_desktop_overlay(
    State(state): State<AppState>,
    body: Option<Json<OverlayTriggerBody>>,
) -> impl IntoResponse {
    let trigger = body.map(|Json(b)| b);
    let kind = trigger
        .as_ref()
        .and_then(|b| b.kind.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("recording")
        .to_string();
    let title = trigger
        .as_ref()
        .and_then(|b| b.title.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Recording Match")
        .to_string();
    let subtitle = trigger
        .as_ref()
        .and_then(|b| b.subtitle.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Auto-capturing League gameplay")
        .to_string();
    let duration_ms = trigger.as_ref().and_then(|b| b.duration_ms).unwrap_or(4500);
    let force = trigger.as_ref().and_then(|b| b.force).unwrap_or(true);

    state
        .desktop
        .show_recording_overlay(&kind, &title, &subtitle, duration_ms, force)
        .await;

    let payload = state
        .desktop
        .overlay_state
        .read()
        .map(|g| g.clone())
        .unwrap_or_else(|_| OverlayStatePayload {
            visible: true,
            seq: 1,
            kind,
            title,
            subtitle,
            hotkey_record: "F8".to_string(),
            hotkey_bookmark: "F9".to_string(),
            duration_ms,
        });
    Json(json!({ "ok": true, "overlay": payload }))
}

async fn get_obs_files(
    State(state): State<AppState>,
    Query(query): Query<ObsFilesQuery>,
) -> Response {
    let base_dir = match query.dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(custom) => PathBuf::from(custom),
        None => state.desktop.current_obs_dir(),
    };

    if !base_dir.is_dir() {
        return (
            StatusCode::OK,
            Json(json!({
                "dir": base_dir.to_string_lossy(),
                "exists": false,
                "files": Vec::<ObsRecordingFile>::new()
            })),
        )
            .into_response();
    }

    let Ok(entries) = std::fs::read_dir(&base_dir) else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(ApiErrorBody {
                error: "Could not read OBS output folder.".to_string(),
                code: "OBS_DIR_ERROR".to_string(),
            }),
        )
            .into_response();
    };

    let mut files = Vec::new();
    let mut scan_dirs: Vec<(PathBuf, Option<&str>)> = vec![(base_dir.clone(), None)];
    let clips_dir = base_dir.join("Clips");
    if clips_dir.is_dir() {
        scan_dirs.push((clips_dir, Some("Clips")));
    }

    for (dir_path, prefix) in scan_dirs {
        let Ok(dir_entries) = std::fs::read_dir(&dir_path) else {
            continue;
        };
        for entry in dir_entries.flatten() {
            let path = entry.path();
            if !path.is_file() || !is_allowed_video_ext(&path) {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let modified_at = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            if let Some(raw_name) = path.file_name().and_then(|n| n.to_str()) {
                let rel_name = match prefix {
                    Some(p) => format!("{p}/{raw_name}"),
                    None => raw_name.to_string(),
                };
                let manifest = ObsBridge::read_recording_manifest(&path);
                let lower = raw_name.to_ascii_lowercase();
                let is_clip = prefix.is_some()
                    || lower.starts_with("clip_")
                    || lower.starts_with("replay")
                    || lower.contains("clip");
                files.push(ObsRecordingFile {
                    name: rel_name,
                    size_bytes: meta.len(),
                    modified_at,
                    is_clip,
                    match_id: manifest.as_ref().map(|m| m.match_id.clone()).filter(|s| !s.is_empty()),
                    champion: manifest.as_ref().map(|m| m.champion.clone()).filter(|s| !s.is_empty()),
                    kda: manifest.as_ref().map(|m| m.kda.clone()).filter(|s| !s.is_empty()),
                    result: manifest.as_ref().map(|m| m.result.clone()).filter(|s| !s.is_empty()),
                    duration_sec: manifest.as_ref().map(|m| m.duration_sec).filter(|&d| d > 0),
                    sync_offset_sec: manifest.as_ref().and_then(|m| m.sync_offset_sec),
                    sync_source: manifest.as_ref().and_then(|m| m.sync_source.clone()),
                    recording_start_ms: manifest.as_ref().and_then(|m| m.recording_start_ms),
                    capture_game_time_sec: manifest.as_ref().and_then(|m| m.capture_game_time_sec),
                    bookmarks: manifest.map(|m| m.bookmarks).unwrap_or_default(),
                });
            }
        }
    }
    drop(entries);
    files.sort_by(|a, b| b.modified_at.cmp(&a.modified_at));
    files.truncate(80);

    (
        StatusCode::OK,
        Json(json!({
            "dir": base_dir.to_string_lossy(),
            "exists": true,
            "files": files
        })),
    )
        .into_response()
}

fn parse_range_header(range_header: &str, total_len: u64) -> Option<(u64, u64)> {
    let trimmed = range_header.trim().strip_prefix("bytes=")?;
    let (start_str, end_str) = trimmed.split_once('-')?;
    if total_len == 0 {
        return None;
    }
    let start: u64 = if start_str.is_empty() {
        let suffix: u64 = end_str.parse().ok()?;
        total_len.saturating_sub(suffix)
    } else {
        start_str.parse().ok()?
    };
    if start >= total_len {
        return None;
    }
    let requested_end = if start_str.is_empty() || end_str.is_empty() {
        total_len - 1
    } else {
        end_str.parse::<u64>().ok()?.min(total_len - 1)
    };
    if requested_end < start {
        return None;
    }
    // Cap open-ended range spans at 8 MB so WebView2 streams large 4K recordings with minimal RAM
    const MAX_RANGE: u64 = 8 * 1024 * 1024;
    let clamped_end = requested_end.min(start + MAX_RANGE - 1);
    Some((start, clamped_end))
}

fn stream_file_slice(path: PathBuf, start: u64, end_inclusive: u64) -> Body {
    let remaining = end_inclusive.saturating_sub(start).saturating_add(1);
    let stream = futures_util::stream::unfold(
        (path, start, remaining),
        |(p, offset, left)| async move {
            if left == 0 {
                return None;
            }
            const STREAM_CHUNK: u64 = 256 * 1024;
            let to_read = left.min(STREAM_CHUNK);
            let path_clone = p.clone();
            let res = tokio::task::spawn_blocking(move || -> std::io::Result<Vec<u8>> {
                let mut file = std::fs::File::open(path_clone)?;
                file.seek(SeekFrom::Start(offset))?;
                let mut buf = Vec::with_capacity(to_read as usize);
                file.take(to_read).read_to_end(&mut buf)?;
                Ok(buf)
            })
            .await;

            match res {
                Ok(Ok(bytes)) if !bytes.is_empty() => {
                    let read_len = bytes.len() as u64;
                    Some((
                        Ok::<Vec<u8>, std::io::Error>(bytes),
                        (p, offset + read_len, left.saturating_sub(read_len)),
                    ))
                }
                _ => None,
            }
        },
    );
    Body::from_stream(stream)
}

async fn get_obs_file(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<ObsFileQuery>,
) -> Response {
    let Some(name) = query.name.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: "Missing recording file name.".to_string(),
                code: "INVALID_FILENAME".to_string(),
            }),
        )
            .into_response();
    };
    let Some(rel_path) = resolve_safe_rel_path(name) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: "Invalid recording file name.".to_string(),
                code: "INVALID_FILENAME".to_string(),
            }),
        )
            .into_response();
    };

    let base_dir = match query.dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(custom) => PathBuf::from(custom),
        None => state.desktop.current_obs_dir(),
    };
    let Ok(canon_base) = std::fs::canonicalize(&base_dir) else {
        return (
            StatusCode::NOT_FOUND,
            Json(ApiErrorBody {
                error: "OBS output folder not found.".to_string(),
                code: "NOT_FOUND".to_string(),
            }),
        )
            .into_response();
    };
    let Ok(canon_file) = std::fs::canonicalize(base_dir.join(rel_path)) else {
        return (
            StatusCode::NOT_FOUND,
            Json(ApiErrorBody {
                error: "Recording file not found.".to_string(),
                code: "NOT_FOUND".to_string(),
            }),
        )
            .into_response();
    };
    if !canon_file.starts_with(&canon_base) || !is_allowed_video_ext(&canon_file) {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: "Unsupported or disallowed recording file.".to_string(),
                code: "UNSUPPORTED_TYPE".to_string(),
            }),
        )
            .into_response();
    }

    let Ok(meta) = std::fs::metadata(&canon_file) else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(ApiErrorBody {
                error: "Could not read recording file metadata.".to_string(),
                code: "READ_ERROR".to_string(),
            }),
        )
            .into_response();
    };
    let total_len = meta.len();
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let etag = format!("\"{total_len}-{modified_ms}\"");
    let mime = video_mime(&canon_file);
    let has_range = headers.contains_key(header::RANGE);

    if !has_range
        && headers
            .get(header::IF_NONE_MATCH)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.trim() == etag)
    {
        return Response::builder()
            .status(StatusCode::NOT_MODIFIED)
            .header(header::ETAG, etag)
            .header(header::CACHE_CONTROL, "public, max-age=3600")
            .body(Body::empty())
            .unwrap_or_else(|_| StatusCode::NOT_MODIFIED.into_response());
    }

    if let Some(range_val) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        let Some((start, end)) = parse_range_header(range_val, total_len) else {
            return Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{total_len}"))
                .body(Body::empty())
                .unwrap_or_else(|_| StatusCode::RANGE_NOT_SATISFIABLE.into_response());
        };
        let chunk_len = end - start + 1;
        let body = stream_file_slice(canon_file, start, end);
        return Response::builder()
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_TYPE, mime)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::ETAG, etag)
            .header(header::CACHE_CONTROL, "public, max-age=3600")
            .header(header::CONTENT_LENGTH, chunk_len.to_string())
            .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{total_len}"))
            .body(body)
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    if total_len == 0 {
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, mime)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::ETAG, etag)
            .header(header::CACHE_CONTROL, "public, max-age=3600")
            .header(header::CONTENT_LENGTH, "0")
            .body(Body::empty())
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    let body = stream_file_slice(canon_file, 0, total_len - 1);
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::ETAG, etag)
        .header(header::CACHE_CONTROL, "public, max-age=3600")
        .header(header::CONTENT_LENGTH, total_len.to_string())
        .body(body)
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

async fn post_discord_send(
    State(state): State<AppState>,
    Json(body): Json<DiscordSendBody>,
) -> Response {
    let Some(webhook_url) = validate_discord_webhook_url(body.webhook_url.as_deref()) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: "Enter a valid Discord webhook URL (https://discord.com/api/webhooks/...) in Settings.".to_string(),
                code: "INVALID_WEBHOOK_URL".to_string(),
            }),
        )
            .into_response();
    };

    let content: String = body
        .content
        .unwrap_or_default()
        .chars()
        .take(1800)
        .collect();
    let title: String = body.title.unwrap_or_default().chars().take(240).collect();
    let description: String = body
        .description
        .unwrap_or_default()
        .chars()
        .take(1000)
        .collect();

    if content.is_empty() && title.is_empty() && description.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: "Message content cannot be empty.".to_string(),
                code: "EMPTY_MESSAGE".to_string(),
            }),
        )
            .into_response();
    }

    let mut payload = json!({ "username": "Leagutility" });
    if !content.is_empty() {
        payload["content"] = json!(content);
    }
    if !title.is_empty() || !description.is_empty() {
        payload["embeds"] = json!([{
            "title": if title.is_empty() { "Leagutility Update" } else { title.as_str() },
            "description": if description.is_empty() { serde_json::Value::Null } else { json!(description) },
            "color": 0x6366f1,
            "timestamp": Utc::now().to_rfc3339(),
        }]);
    }

    match state
        .http
        .post(webhook_url)
        .timeout(Duration::from_secs(8))
        .json(&payload)
        .send()
        .await
    {
        Ok(res) if res.status().is_success() => {
            (StatusCode::OK, Json(json!({ "ok": true }))).into_response()
        }
        Ok(res) => {
            let status_code = res.status().as_u16();
            let http_status = if (400..500).contains(&status_code) {
                StatusCode::BAD_REQUEST
            } else {
                StatusCode::BAD_GATEWAY
            };
            (
                http_status,
                Json(ApiErrorBody {
                    error: format!("Discord webhook rejected the request (HTTP {status_code})."),
                    code: "DISCORD_REJECTED".to_string(),
                }),
            )
                .into_response()
        }
        Err(_) => (
            StatusCode::BAD_GATEWAY,
            Json(ApiErrorBody {
                error: "Could not reach Discord webhook endpoint. Check your URL and connection.".to_string(),
                code: "DISCORD_NETWORK_ERROR".to_string(),
            }),
        )
            .into_response(),
    }
}

async fn post_recent_matches(
    State(state): State<AppState>,
    Json(body): Json<RiotLookupRequest>,
) -> Response {
    let Some((game_name, tag_line)) = parse_lookup_input(&body) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: "Enter a Riot ID in the format GameName#TAG (for example, YourName#NA1).".to_string(),
                code: "INVALID_RIOT_ID".to_string(),
            }),
        )
            .into_response();
    };

    let count = body.count.unwrap_or(20).clamp(1, 20);
    match state
        .worker
        .lookup_recent_matches(&game_name, &tag_line, count)
        .await
    {
        Ok(resp) => (StatusCode::OK, Json(resp)).into_response(),
        Err(err) => riot_error_response(err.status, err.code, err.message),
    }
}

async fn post_latest_match(
    State(state): State<AppState>,
    Json(body): Json<RiotLookupRequest>,
) -> Response {
    let Some((game_name, tag_line)) = parse_lookup_input(&body) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: "Enter a Riot ID in the format GameName#TAG (for example, YourName#NA1).".to_string(),
                code: "INVALID_RIOT_ID".to_string(),
            }),
        )
            .into_response();
    };

    match state.worker.lookup_latest_match(&game_name, &tag_line).await {
        Ok(match_data) => (StatusCode::OK, Json(json!({ "match": match_data }))).into_response(),
        Err(err) => riot_error_response(err.status, err.code, err.message),
    }
}

async fn get_recorder_diagnostics(State(state): State<AppState>) -> impl IntoResponse {
    Json(state.obs.get_diagnostics().await)
}

async fn post_recorder_test(State(state): State<AppState>) -> Response {
    if state.obs.is_recording().await {
        return (
            StatusCode::CONFLICT,
            Json(ApiErrorBody {
                error: "Stop the active recording before running a 5-second capture test.".to_string(),
                code: "RECORDING_ACTIVE".to_string(),
            }),
        )
            .into_response();
    }
    if let Err(err) = state.obs.start_recording().await {
        return (
            StatusCode::CONFLICT,
            Json(ApiErrorBody {
                error: err,
                code: "TEST_START_FAILED".to_string(),
            }),
        )
            .into_response();
    }
    tokio::time::sleep(Duration::from_millis(4500)).await;
    match state.obs.stop_recording().await {
        Ok(output_path) => {
            let file_name = output_path
                .as_deref()
                .and_then(|p| Path::new(p).file_name())
                .and_then(|n| n.to_str())
                .map(|s| s.to_string());
            (
                StatusCode::OK,
                Json(json!({
                    "ok": true,
                    "outputPath": output_path,
                    "fileName": file_name,
                    "status": state.obs.get_status().await
                })),
            )
                .into_response()
        }
        Err(err) => (
            StatusCode::CONFLICT,
            Json(ApiErrorBody {
                error: err,
                code: "TEST_STOP_FAILED".to_string(),
            }),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ObsFileDeleteBody {
    names: Vec<String>,
    dir: Option<String>,
}

async fn post_obs_file_delete(
    State(state): State<AppState>,
    Json(body): Json<ObsFileDeleteBody>,
) -> Response {
    let base_dir = match body.dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(custom) => PathBuf::from(custom),
        None => state.desktop.current_obs_dir(),
    };
    let Ok(canon_base) = std::fs::canonicalize(&base_dir) else {
        return (
            StatusCode::NOT_FOUND,
            Json(ApiErrorBody {
                error: "OBS output folder not found.".to_string(),
                code: "NOT_FOUND".to_string(),
            }),
        )
            .into_response();
    };

    let mut deleted = Vec::new();
    for raw_name in body.names.into_iter().take(60) {
        let Some(rel_path) = resolve_safe_rel_path(raw_name.trim()) else {
            continue;
        };
        let Ok(canon_file) = std::fs::canonicalize(base_dir.join(rel_path)) else {
            continue;
        };
        if !canon_file.starts_with(&canon_base) || !is_allowed_video_ext(&canon_file) {
            continue;
        }
        if std::fs::remove_file(&canon_file).is_ok() {
            let mut manifest_os = canon_file.as_os_str().to_os_string();
            manifest_os.push(".leagutility.json");
            let _ = std::fs::remove_file(PathBuf::from(manifest_os));
            deleted.push(raw_name);
        }
    }

    (
        StatusCode::OK,
        Json(json!({ "ok": true, "deleted": deleted })),
    )
        .into_response()
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ObsFileRenameBody {
    name: String,
    new_name: String,
    dir: Option<String>,
}

async fn post_obs_file_rename(
    State(state): State<AppState>,
    Json(body): Json<ObsFileRenameBody>,
) -> Response {
    let Some(rel_path) = resolve_safe_rel_path(body.name.trim()) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: "Invalid recording file name.".to_string(),
                code: "INVALID_FILENAME".to_string(),
            }),
        )
            .into_response();
    };
    let base_dir = match body.dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(custom) => PathBuf::from(custom),
        None => state.desktop.current_obs_dir(),
    };
    let Ok(canon_base) = std::fs::canonicalize(&base_dir) else {
        return (
            StatusCode::NOT_FOUND,
            Json(ApiErrorBody {
                error: "OBS output folder not found.".to_string(),
                code: "NOT_FOUND".to_string(),
            }),
        )
            .into_response();
    };
    let Ok(canon_src) = std::fs::canonicalize(base_dir.join(&rel_path)) else {
        return (
            StatusCode::NOT_FOUND,
            Json(ApiErrorBody {
                error: "Recording file not found.".to_string(),
                code: "NOT_FOUND".to_string(),
            }),
        )
            .into_response();
    };
    if !canon_src.starts_with(&canon_base) || !is_allowed_video_ext(&canon_src) {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: "Unsupported or disallowed recording file.".to_string(),
                code: "UNSUPPORTED_TYPE".to_string(),
            }),
        )
            .into_response();
    }

    let safe_stem: String = body
        .new_name
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == ' ' || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(80)
        .collect::<String>()
        .trim()
        .to_string();
    if safe_stem.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: "Enter a valid file name.".to_string(),
                code: "INVALID_FILENAME".to_string(),
            }),
        )
            .into_response();
    }

    let ext = canon_src
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("mp4");
    let Some(parent) = canon_src.parent() else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let dest = parent.join(format!("{safe_stem}.{ext}"));
    if dest.exists() {
        return (
            StatusCode::CONFLICT,
            Json(ApiErrorBody {
                error: "A file with that name already exists.".to_string(),
                code: "FILE_EXISTS".to_string(),
            }),
        )
            .into_response();
    }
    if std::fs::rename(&canon_src, &dest).is_err() {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(ApiErrorBody {
                error: "Could not rename the file (it may still be recording).".to_string(),
                code: "RENAME_FAILED".to_string(),
            }),
        )
            .into_response();
    }

    let mut old_manifest = canon_src.as_os_str().to_os_string();
    old_manifest.push(".leagutility.json");
    let old_manifest_path = PathBuf::from(old_manifest);
    if old_manifest_path.is_file() {
        let mut new_manifest = dest.as_os_str().to_os_string();
        new_manifest.push(".leagutility.json");
        let _ = std::fs::rename(old_manifest_path, PathBuf::from(new_manifest));
    }

    let new_rel = if rel_path.starts_with("Clips") {
        format!("Clips/{safe_stem}.{ext}")
    } else {
        format!("{safe_stem}.{ext}")
    };
    (StatusCode::OK, Json(json!({ "ok": true, "name": new_rel }))).into_response()
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ObsOpenFolderBody {
    name: Option<String>,
    dir: Option<String>,
}

async fn post_obs_file_open_folder(
    State(state): State<AppState>,
    Json(body): Json<ObsOpenFolderBody>,
) -> Response {
    let base_dir = match body.dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(custom) => PathBuf::from(custom),
        None => state.desktop.current_obs_dir(),
    };
    let _ = std::fs::create_dir_all(&base_dir);
    let selected_file = body
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(resolve_safe_rel_path)
        .and_then(|rel| std::fs::canonicalize(base_dir.join(rel)).ok());

    #[cfg(target_os = "windows")]
    {
        if let Some(file) = selected_file {
            let arg = format!("/select,{}", file.to_string_lossy());
            let _ = std::process::Command::new("explorer").arg(arg).spawn();
        } else {
            let _ = std::process::Command::new("explorer").arg(&base_dir).spawn();
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Some(file) = selected_file {
            let _ = std::process::Command::new("open").args(["-R"]).arg(file).spawn();
        } else {
            let _ = std::process::Command::new("open").arg(&base_dir).spawn();
        }
    }
    #[cfg(target_os = "linux")]
    {
        let target = selected_file
            .as_ref()
            .and_then(|p| p.parent().map(Path::to_path_buf))
            .unwrap_or_else(|| base_dir.clone());
        let _ = std::process::Command::new("xdg-open").arg(target).spawn();
    }

    (StatusCode::OK, Json(json!({ "ok": true }))).into_response()
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ObsFileSyncBody {
    name: String,
    sync_offset_sec: f64,
    sync_source: Option<String>,
    match_id: Option<String>,
    dir: Option<String>,
}

async fn post_obs_file_sync(
    State(state): State<AppState>,
    Json(body): Json<ObsFileSyncBody>,
) -> Response {
    let Some(rel_path) = resolve_safe_rel_path(body.name.trim()) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: "Invalid recording file name.".to_string(),
                code: "INVALID_FILENAME".to_string(),
            }),
        )
            .into_response();
    };
    if !body.sync_offset_sec.is_finite() {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: "Invalid sync offset value.".to_string(),
                code: "INVALID_OFFSET".to_string(),
            }),
        )
            .into_response();
    }
    let base_dir = match body.dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(custom) => PathBuf::from(custom),
        None => state.desktop.current_obs_dir(),
    };
    let Ok(canon_base) = std::fs::canonicalize(&base_dir) else {
        return (
            StatusCode::NOT_FOUND,
            Json(ApiErrorBody {
                error: "OBS output folder not found.".to_string(),
                code: "NOT_FOUND".to_string(),
            }),
        )
            .into_response();
    };
    let Ok(canon_file) = std::fs::canonicalize(base_dir.join(rel_path)) else {
        return (
            StatusCode::NOT_FOUND,
            Json(ApiErrorBody {
                error: "Recording file not found.".to_string(),
                code: "NOT_FOUND".to_string(),
            }),
        )
            .into_response();
    };
    if !canon_file.starts_with(&canon_base) || !is_allowed_video_ext(&canon_file) {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: "Unsupported recording file.".to_string(),
                code: "UNSUPPORTED_TYPE".to_string(),
            }),
        )
            .into_response();
    }

    let source = body
        .sync_source
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("manual")
        .to_string();
    let offset = (body.sync_offset_sec * 100.0).round() / 100.0;
    let match_id = body.match_id.clone();

    let res = tokio::task::spawn_blocking(move || {
        ObsBridge::update_recording_sync(&canon_file, offset, &source, match_id.as_deref())
    })
    .await;

    match res {
        Ok(Ok(())) => (
            StatusCode::OK,
            Json(json!({ "ok": true, "syncOffsetSec": offset })),
        )
            .into_response(),
        Ok(Err(err)) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(ApiErrorBody {
                error: err,
                code: "SYNC_SAVE_FAILED".to_string(),
            }),
        )
            .into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StorageCleanupBody {
    cap_gb: u64,
    pinned_names: Option<Vec<String>>,
    dir: Option<String>,
}

async fn post_recorder_cleanup(
    State(state): State<AppState>,
    Json(body): Json<StorageCleanupBody>,
) -> Response {
    let base_dir = match body.dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(custom) => PathBuf::from(custom),
        None => state.desktop.current_obs_dir(),
    };
    let pinned = body.pinned_names.unwrap_or_default();
    let cap_gb = body.cap_gb;
    let res = tokio::task::spawn_blocking(move || {
        ObsBridge::enforce_native_storage_cap(&base_dir, cap_gb, &pinned)
    })
    .await
    .unwrap_or((0, 0));

    (
        StatusCode::OK,
        Json(json!({ "ok": true, "removed": res.0, "freedBytes": res.1 })),
    )
        .into_response()
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AutoClipsBody {
    source_name: String,
    champion: Option<String>,
    events: Vec<ParsedTimelineEvent>,
    dir: Option<String>,
}

async fn post_recorder_auto_clips(
    State(state): State<AppState>,
    Json(body): Json<AutoClipsBody>,
) -> Response {
    let Some(rel) = resolve_safe_rel_path(&body.source_name) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: "Invalid source recording name.".to_string(),
                code: "INVALID_FILENAME".to_string(),
            }),
        )
            .into_response();
    };
    let base_dir = match body.dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(custom) => PathBuf::from(custom),
        None => state.desktop.current_obs_dir(),
    };
    let Ok(canon_base) = std::fs::canonicalize(&base_dir) else {
        return (
            StatusCode::NOT_FOUND,
            Json(ApiErrorBody {
                error: "Recordings folder not found.".to_string(),
                code: "NOT_FOUND".to_string(),
            }),
        )
            .into_response();
    };
    let Ok(canon_source) = std::fs::canonicalize(base_dir.join(rel)) else {
        return (
            StatusCode::NOT_FOUND,
            Json(ApiErrorBody {
                error: "Source video file not found.".to_string(),
                code: "NOT_FOUND".to_string(),
            }),
        )
            .into_response();
    };
    if !canon_source.starts_with(&canon_base) {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: "Disallowed recording path.".to_string(),
                code: "INVALID_FILENAME".to_string(),
            }),
        )
            .into_response();
    }

    let champ = body
        .champion
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Match");
    let created =
        ObsBridge::auto_extract_match_highlights(&canon_source, &canon_base, champ, &body.events)
            .await;

    (
        StatusCode::OK,
        Json(json!({ "ok": true, "created": created, "count": created.len() })),
    )
        .into_response()
}

async fn get_riot_detect_client(State(state): State<AppState>) -> Response {
    match state.worker.detect_client_riot_id().await {
        Ok(riot_id) => (StatusCode::OK, Json(json!({ "ok": true, "riotId": riot_id }))).into_response(),
        Err(err) => (
            StatusCode::NOT_FOUND,
            Json(ApiErrorBody {
                error: err,
                code: "CLIENT_NOT_DETECTED".to_string(),
            }),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DiscordSendClipBody {
    webhook_url: Option<String>,
    content: Option<String>,
    title: Option<String>,
    description: Option<String>,
    source_name: String,
    start_sec: f64,
    end_sec: f64,
    dir: Option<String>,
}

async fn post_discord_send_clip(
    State(state): State<AppState>,
    Json(body): Json<DiscordSendClipBody>,
) -> Response {
    let Some(webhook_url) = validate_discord_webhook_url(body.webhook_url.as_deref()) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: "Enter a valid Discord webhook URL (https://discord.com/api/webhooks/...) in Settings.".to_string(),
                code: "INVALID_WEBHOOK_URL".to_string(),
            }),
        )
            .into_response();
    };

    let Some(rel) = resolve_safe_rel_path(&body.source_name) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: "Invalid source recording name.".to_string(),
                code: "INVALID_FILENAME".to_string(),
            }),
        )
            .into_response();
    };
    let base_dir = match body.dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(custom) => PathBuf::from(custom),
        None => state.desktop.current_obs_dir(),
    };
    let Ok(canon_base) = std::fs::canonicalize(&base_dir) else {
        return (
            StatusCode::NOT_FOUND,
            Json(ApiErrorBody {
                error: "Recordings folder not found.".to_string(),
                code: "NOT_FOUND".to_string(),
            }),
        )
            .into_response();
    };
    let Ok(canon_source) = std::fs::canonicalize(base_dir.join(rel)) else {
        return (
            StatusCode::NOT_FOUND,
            Json(ApiErrorBody {
                error: "Source video file not found.".to_string(),
                code: "NOT_FOUND".to_string(),
            }),
        )
            .into_response();
    };
    if !canon_source.starts_with(&canon_base) {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: "Disallowed recording path.".to_string(),
                code: "INVALID_FILENAME".to_string(),
            }),
        )
            .into_response();
    }

    let temp_clip_path = match ObsBridge::export_discord_compressed_clip(
        &canon_source,
        body.start_sec,
        body.end_sec,
        body.title.as_deref(),
    )
    .await
    {
        Ok(p) => p,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(ApiErrorBody {
                    error: err,
                    code: "CLIP_COMPRESS_FAILED".to_string(),
                }),
            )
                .into_response();
        }
    };

    let upload_name = temp_clip_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Leagutility_Clip.mp4")
        .to_string();

    let path_for_read = temp_clip_path.clone();
    let bytes_res = tokio::task::spawn_blocking(move || {
        let res = std::fs::read(&path_for_read);
        let _ = std::fs::remove_file(&path_for_read);
        res
    })
    .await;

    let Ok(Ok(bytes)) = bytes_res else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(ApiErrorBody {
                error: "Could not read compressed clip file.".to_string(),
                code: "READ_ERROR".to_string(),
            }),
        )
            .into_response();
    };
    let size_bytes = bytes.len();

    let content: String = body.content.unwrap_or_default().chars().take(1800).collect();
    let title: String = body.title.unwrap_or_default().chars().take(240).collect();
    let description: String = body.description.unwrap_or_default().chars().take(1000).collect();

    let mut payload = json!({ "username": "Leagutility" });
    if !content.is_empty() {
        payload["content"] = json!(content);
    }
    if !title.is_empty() || !description.is_empty() {
        payload["embeds"] = json!([{
            "title": if title.is_empty() { "Leagutility Clip" } else { title.as_str() },
            "description": if description.is_empty() { serde_json::Value::Null } else { json!(description) },
            "color": 0x6366f1,
            "timestamp": Utc::now().to_rfc3339(),
        }]);
    }

    let Ok(part) = reqwest::multipart::Part::bytes(bytes)
        .file_name(upload_name)
        .mime_str("video/mp4")
    else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let form = reqwest::multipart::Form::new()
        .text("payload_json", payload.to_string())
        .part("file", part);

    match state
        .http
        .post(webhook_url)
        .timeout(Duration::from_secs(45))
        .multipart(form)
        .send()
        .await
    {
        Ok(res) if res.status().is_success() => (
            StatusCode::OK,
            Json(json!({ "ok": true, "sizeBytes": size_bytes })),
        )
            .into_response(),
        Ok(res) => {
            let status_code = res.status().as_u16();
            let http_status = if (400..500).contains(&status_code) {
                StatusCode::BAD_REQUEST
            } else {
                StatusCode::BAD_GATEWAY
            };
            (
                http_status,
                Json(ApiErrorBody {
                    error: format!("Discord webhook rejected clip upload (HTTP {status_code})."),
                    code: "DISCORD_REJECTED".to_string(),
                }),
            )
                .into_response()
        }
        Err(_) => (
            StatusCode::BAD_GATEWAY,
            Json(ApiErrorBody {
                error: "Could not upload clip to Discord webhook. Check your connection.".to_string(),
                code: "DISCORD_NETWORK_ERROR".to_string(),
            }),
        )
            .into_response(),
    }
}

async fn get_updater_status(State(state): State<AppState>) -> impl IntoResponse {
    Json(state.updater.snapshot())
}

async fn post_updater_check(State(state): State<AppState>) -> impl IntoResponse {
    state.updater.spawn_check(false);
    Json(state.updater.snapshot())
}

async fn post_updater_install(State(state): State<AppState>) -> Response {
    match state.updater.start_install().await {
        Ok(()) => (StatusCode::OK, Json(state.updater.snapshot())).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBody {
                error: err,
                code: "UPDATER_INSTALL_ERROR".to_string(),
            }),
        )
            .into_response(),
    }
}

pub fn build_router(state: AppState) -> Router {
    let origins: Vec<HeaderValue> = ALLOWED_ORIGINS
        .iter()
        .filter_map(|o| HeaderValue::from_str(o).ok())
        .collect();

    let cors = CorsLayer::new()
        .allow_origin(origins)
        .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
        .allow_headers([
            header::CONTENT_TYPE,
            header::RANGE,
            header::HeaderName::from_static("x-leagutility-token"),
        ])
        .expose_headers([
            header::CONTENT_RANGE,
            header::ACCEPT_RANGES,
            header::CONTENT_LENGTH,
            header::ETAG,
        ]);

    Router::new()
        .route("/api/worker/status", get(get_worker_status))
        .route("/api/worker/toggle", post(post_worker_toggle))
        .route("/api/recorder/status", get(get_recorder_status))
        .route("/api/recorder/diagnostics", get(get_recorder_diagnostics))
        .route("/api/recorder/test", post(post_recorder_test))
        .route("/api/recorder/auto-record", post(post_recorder_auto_record))
        .route("/api/recorder/start", post(post_recorder_start))
        .route("/api/recorder/stop", post(post_recorder_stop))
        .route("/api/recorder/engine/launch", post(post_recorder_engine_launch))
        .route("/api/recorder/engine/bootstrap", post(post_recorder_engine_bootstrap))
        .route("/api/recorder/replay-buffer/start", post(post_recorder_replay_start))
        .route("/api/recorder/replay-buffer/save", post(post_recorder_replay_save))
        .route("/api/recorder/settings", post(post_recorder_settings))
        .route("/api/recorder/clip-export", post(post_recorder_clip_export))
        .route("/api/recorder/auto-clips", post(post_recorder_auto_clips))
        .route("/api/recorder/cleanup", post(post_recorder_cleanup))
        .route("/api/recorder/obs-files", get(get_obs_files))
        .route("/api/recorder/obs-file", get(get_obs_file))
        .route("/api/recorder/obs-file/delete", post(post_obs_file_delete))
        .route("/api/recorder/obs-file/rename", post(post_obs_file_rename))
        .route("/api/recorder/obs-file/sync", post(post_obs_file_sync))
        .route("/api/recorder/obs-file/open-folder", post(post_obs_file_open_folder))
        .route("/api/recorder/remux-for-preview", post(post_recorder_remux_for_preview))
        .route("/api/config/desktop", get(get_config_desktop))
        .route("/api/config/riot-key", post(post_config_riot_key))
        .route("/api/desktop/settings", post(post_desktop_settings))
        .route("/api/desktop/events", get(get_desktop_events))
        .route("/api/desktop/overlay", get(get_desktop_overlay).post(post_desktop_overlay))
        .route("/api/desktop/window", post(post_desktop_window))
        .route("/api/updater/status", get(get_updater_status))
        .route("/api/updater/check", post(post_updater_check))
        .route("/api/updater/install", post(post_updater_install))
        .route("/api/discord/send", post(post_discord_send))
        .route("/api/discord/send-clip", post(post_discord_send_clip))
        .route("/api/riot/detect-client", get(get_riot_detect_client))
        .route("/api/riot/recent-matches", post(post_recent_matches))
        .route("/api/riot/latest-match", post(post_latest_match))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            require_session_token,
        ))
        .layer(DefaultBodyLimit::max(64 * 1024))
        .layer(cors)
        .with_state(state)
}
