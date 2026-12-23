use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::net::TcpStream;
use tokio::process::{Child, Command};
use tokio::sync::Mutex;
use tokio::time::timeout;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;

use crate::models::ObsBridgeStatus;

const DEFAULT_OBS_HOST: &str = "127.0.0.1";
const DEFAULT_OBS_PORT: u16 = 4455;
const PROBE_TIMEOUT_MS: u64 = 800;
const WS_OP_TIMEOUT_MS: u64 = 4500;

struct ObsInner {
    recording: bool,
    auto_record: bool,
    sidecar_child: Option<Child>,
    sidecar_name: Option<String>,
}

#[derive(Clone)]
pub struct ObsBridge {
    host: String,
    port: u16,
    password: String,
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

        Self {
            host,
            port,
            password,
            inner: Arc::new(Mutex::new(ObsInner {
                recording: false,
                auto_record,
                sidecar_child: None,
                sidecar_name: None,
            })),
        }
    }

    /// Launches the optional compiled C/C++ OBS Studio fork sidecar placed alongside the `.exe`
    /// without using any shell interpreter.
    pub async fn try_launch_sidecar(&self) {
        if self.probe_ws().await {
            return;
        }
        let Some(path) = Self::find_sidecar_executable() else {
            return;
        };

        let mut cmd = Command::new(&path);
        cmd.arg("--host")
            .arg(&self.host)
            .arg("--port")
            .arg(self.port.to_string())
            .arg("--headless");

        if let Some(dir) = dirs::video_dir() {
            let out_dir = dir.join("Leagutility");
            cmd.arg("--output-dir").arg(out_dir);
        }

        if let Ok(child) = cmd.spawn() {
            let mut guard = self.inner.lock().await;
            guard.sidecar_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .map(|s| s.to_string());
            guard.sidecar_child = Some(child);
        }
    }

    fn find_sidecar_executable() -> Option<PathBuf> {
        let exe_dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
        let candidates = [
            exe_dir.join("leagutility-obs-sidecar.exe"),
            exe_dir.join("binaries").join("leagutility-obs-sidecar.exe"),
            exe_dir.join("leagutility-obs-sidecar"),
        ];
        candidates.into_iter().find(|p| p.is_file())
    }

    pub async fn shutdown_sidecar(&self) {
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

    async fn send_obs_request(&self, request_type: &str) -> Result<Value, String> {
        let url = format!("ws://{}:{}", self.host, self.port);
        let req_id = format!(
            "leagutility_{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        );
        let password = self.password.clone();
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
                    let payload = json!({
                        "op": 6,
                        "d": {
                            "requestType": req_type,
                            "requestId": req_id,
                        }
                    })
                    .to_string();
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
        let (auto_record, sidecar_name) = {
            let guard = self.inner.lock().await;
            (guard.auto_record, guard.sidecar_name.clone())
        };

        if available {
            let mut recording = self.inner.lock().await.recording;
            if let Ok(data) = self.send_obs_request("GetRecordStatus").await {
                if let Some(active) = data.get("outputActive").and_then(Value::as_bool) {
                    recording = active;
                    self.inner.lock().await.recording = active;
                }
            }
            let source_label = sidecar_name
                .as_deref()
                .unwrap_or("OBS Studio WebSocket");
            return ObsBridgeStatus {
                available: true,
                host: self.host.clone(),
                port: self.port,
                mode: "obs-websocket".to_string(),
                recording,
                auto_record,
                message: format!(
                    "{source_label} connected on {}:{}. Auto-record {}.",
                    self.host,
                    self.port,
                    if auto_record { "enabled" } else { "paused" }
                ),
            };
        }

        self.inner.lock().await.recording = false;
        ObsBridgeStatus {
            available: false,
            host: self.host.clone(),
            port: self.port,
            mode: "browser-capture".to_string(),
            recording: false,
            auto_record,
            message: format!(
                "No OBS sidecar or WebSocket detected on {}:{}. Using built-in WebView2 screen capture.",
                self.host, self.port
            ),
        }
    }

    pub async fn start_recording(&self) -> Result<(), String> {
        if !self.probe_ws().await {
            return Err(format!(
                "OBS WebSocket sidecar is not running on {}:{}.",
                self.host, self.port
            ));
        }
        self.send_obs_request("StartRecord").await?;
        self.inner.lock().await.recording = true;
        Ok(())
    }

    pub async fn stop_recording(&self) -> Result<Option<String>, String> {
        if !self.probe_ws().await {
            self.inner.lock().await.recording = false;
            return Err(format!(
                "OBS WebSocket sidecar is not running on {}:{}.",
                self.host, self.port
            ));
        }
        let data = self.send_obs_request("StopRecord").await?;
        self.inner.lock().await.recording = false;
        Ok(data
            .get("outputPath")
            .and_then(Value::as_str)
            .map(|s| s.to_string()))
    }
}
