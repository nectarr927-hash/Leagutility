use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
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
    DiscordSendBody, ObsRecordingFile, RecorderEngineSettingsBody, RiotKeyBody,
    RiotLookupRequest, ToggleBody,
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
];

#[derive(Clone)]
pub struct DesktopRuntime {
    pub obs_output_dir: Arc<RwLock<String>>,
    pub autostart_enabled: Arc<RwLock<bool>>,
    pub global_hotkeys_enabled: Arc<RwLock<bool>>,
    pub events: Arc<Mutex<Vec<DesktopEventItem>>>,
    pub app_handle: Arc<RwLock<Option<tauri::AppHandle>>>,
}

impl DesktopRuntime {
    pub fn new(initial_obs_dir: String, autostart: bool) -> Self {
        Self {
            obs_output_dir: Arc::new(RwLock::new(initial_obs_dir)),
            autostart_enabled: Arc::new(RwLock::new(autostart)),
            global_hotkeys_enabled: Arc::new(RwLock::new(true)),
            events: Arc::new(Mutex::new(Vec::new())),
            app_handle: Arc::new(RwLock::new(None)),
        }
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
            let leag = videos.join("Leagutility");
            if leag.is_dir() {
                return leag;
            }
            return videos;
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
    tokio::time::sleep(Duration::from_millis(800)).await;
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

    Json(DesktopConfigStatus {
        api_key_configured: state.riot.is_api_key_configured(),
        can_write_api_key: true,
        obs_output_dir: state.desktop.current_obs_dir().to_string_lossy().to_string(),
        is_tauri: true,
        autostart_enabled: autostart,
        global_hotkeys_enabled: hotkeys,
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
                let is_clip = prefix.is_some() || raw_name.starts_with("Clip_");
                files.push(ObsRecordingFile {
                    name: rel_name,
                    size_bytes: meta.len(),
                    modified_at,
                    is_clip,
                    match_id: manifest.as_ref().map(|m| m.match_id.clone()),
                    champion: manifest.as_ref().map(|m| m.champion.clone()),
                    kda: manifest.as_ref().map(|m| m.kda.clone()),
                    result: manifest.as_ref().map(|m| m.result.clone()),
                    duration_sec: manifest.as_ref().map(|m| m.duration_sec),
                    bookmarks: manifest.map(|m| m.bookmarks).unwrap_or_default(),
                });
            }
        }
    }
    drop(entries);
    files.sort_by(|a, b| b.modified_at.cmp(&a.modified_at));
    files.truncate(60);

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
    let requested_end = if end_str.is_empty() {
        total_len - 1
    } else {
        end_str.parse::<u64>().ok()?.min(total_len - 1)
    };
    if requested_end < start {
        return None;
    }
    // Cap each chunk read to 4 MB so WebView2 streams large 4K recordings with minimal RAM
    const MAX_CHUNK: u64 = 4 * 1024 * 1024;
    let clamped_end = requested_end.min(start + MAX_CHUNK - 1);
    Some((start, clamped_end))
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
    let mime = video_mime(&canon_file);

    if let Some(range_val) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        let Some((start, end)) = parse_range_header(range_val, total_len) else {
            return Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{total_len}"))
                .body(Body::empty())
                .unwrap_or_else(|_| StatusCode::RANGE_NOT_SATISFIABLE.into_response());
        };
        let chunk_len = end - start + 1;
        let path_clone = canon_file.clone();
        let Ok(Ok(bytes)) = tokio::task::spawn_blocking(move || -> std::io::Result<Vec<u8>> {
            let mut file = std::fs::File::open(path_clone)?;
            file.seek(SeekFrom::Start(start))?;
            let mut buf = Vec::with_capacity(chunk_len as usize);
            file.take(chunk_len).read_to_end(&mut buf)?;
            Ok(buf)
        })
        .await
        else {
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        };

        return Response::builder()
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_TYPE, mime)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_LENGTH, bytes.len().to_string())
            .header(
                header::CONTENT_RANGE,
                format!("bytes {start}-{}/{total_len}", start + bytes.len() as u64 - 1),
            )
            .body(Body::from(bytes))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    // For initial non-Range requests on very large videos, cap at first 16 MB or full small file
    let read_len = total_len.min(16 * 1024 * 1024);
    let path_clone = canon_file.clone();
    let Ok(Ok(bytes)) = tokio::task::spawn_blocking(move || -> std::io::Result<Vec<u8>> {
        let mut file = std::fs::File::open(path_clone)?;
        let mut buf = Vec::with_capacity(read_len as usize);
        file.take(read_len).read_to_end(&mut buf)?;
        Ok(buf)
    })
    .await
    else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };

    Response::builder()
        .status(if read_len < total_len {
            StatusCode::PARTIAL_CONTENT
        } else {
            StatusCode::OK
        })
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, bytes.len().to_string())
        .body(Body::from(bytes))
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

    let count = body.count.unwrap_or(5).clamp(1, 10);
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
            header::HeaderName::from_static("x-leagutility-token"),
        ]);

    Router::new()
        .route("/api/worker/status", get(get_worker_status))
        .route("/api/worker/toggle", post(post_worker_toggle))
        .route("/api/recorder/status", get(get_recorder_status))
        .route("/api/recorder/auto-record", post(post_recorder_auto_record))
        .route("/api/recorder/start", post(post_recorder_start))
        .route("/api/recorder/stop", post(post_recorder_stop))
        .route("/api/recorder/engine/launch", post(post_recorder_engine_launch))
        .route("/api/recorder/engine/bootstrap", post(post_recorder_engine_bootstrap))
        .route("/api/recorder/replay-buffer/start", post(post_recorder_replay_start))
        .route("/api/recorder/replay-buffer/save", post(post_recorder_replay_save))
        .route("/api/recorder/settings", post(post_recorder_settings))
        .route("/api/recorder/clip-export", post(post_recorder_clip_export))
        .route("/api/recorder/obs-files", get(get_obs_files))
        .route("/api/recorder/obs-file", get(get_obs_file))
        .route("/api/config/desktop", get(get_config_desktop))
        .route("/api/config/riot-key", post(post_config_riot_key))
        .route("/api/desktop/settings", post(post_desktop_settings))
        .route("/api/desktop/events", get(get_desktop_events))
        .route("/api/desktop/window", post(post_desktop_window))
        .route("/api/updater/status", get(get_updater_status))
        .route("/api/updater/check", post(post_updater_check))
        .route("/api/updater/install", post(post_updater_install))
        .route("/api/discord/send", post(post_discord_send))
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
