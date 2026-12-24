use std::sync::{Arc, Mutex as StdMutex, RwLock};

use serde_json::Value;
use tauri::AppHandle;
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex as AsyncMutex;

use crate::models::UpdaterStatus;
use crate::obs_bridge::ObsBridge;

#[derive(Clone)]
pub struct UpdaterRuntime {
    status: Arc<StdMutex<UpdaterStatus>>,
    pending_update: Arc<AsyncMutex<Option<Update>>>,
    app_handle: Arc<RwLock<Option<AppHandle>>>,
    obs: Arc<RwLock<Option<ObsBridge>>>,
    configured: Arc<RwLock<bool>>,
}

impl UpdaterRuntime {
    pub fn new(current_version: String) -> Self {
        Self {
            status: Arc::new(StdMutex::new(UpdaterStatus {
                current_version,
                configured: false,
                status: "unconfigured".to_string(),
                available_version: None,
                notes: None,
                downloaded_bytes: 0,
                total_bytes: None,
                error: None,
            })),
            pending_update: Arc::new(AsyncMutex::new(None)),
            app_handle: Arc::new(RwLock::new(None)),
            obs: Arc::new(RwLock::new(None)),
            configured: Arc::new(RwLock::new(false)),
        }
    }

    pub fn attach_obs(&self, obs: ObsBridge) {
        if let Ok(mut guard) = self.obs.write() {
            *guard = Some(obs);
        }
    }

    pub fn is_plugin_configured(app: &AppHandle) -> bool {
        let Ok(plugins_val) = serde_json::to_value(&app.config().plugins) else {
            return false;
        };
        let Some(updater) = plugins_val.get("updater") else {
            return false;
        };
        let pubkey_ok = updater
            .get("pubkey")
            .and_then(Value::as_str)
            .map(|s| {
                let t = s.trim();
                !t.is_empty() && !t.contains("REPLACE_WITH")
            })
            .unwrap_or(false);
        let endpoint_ok = updater
            .get("endpoints")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter().any(|item| {
                    item.as_str()
                        .map(|u| {
                            let t = u.trim();
                            t.starts_with("https://") && !t.contains("REPLACE_WITH")
                        })
                        .unwrap_or(false)
                })
            })
            .unwrap_or(false);
        pubkey_ok && endpoint_ok
    }

    pub fn attach_app(&self, app: AppHandle, configured: bool) {
        let version = app.package_info().version.to_string();
        if let Ok(mut guard) = self.app_handle.write() {
            *guard = Some(app);
        }
        if let Ok(mut guard) = self.configured.write() {
            *guard = configured;
        }
        if let Ok(mut st) = self.status.lock() {
            st.current_version = version;
            st.configured = configured;
            st.status = if configured {
                "idle".to_string()
            } else {
                "unconfigured".to_string()
            };
            st.error = None;
        }
    }

    pub fn snapshot(&self) -> UpdaterStatus {
        self.status
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| UpdaterStatus {
                current_version: env!("CARGO_PKG_VERSION").to_string(),
                configured: false,
                status: "error".to_string(),
                available_version: None,
                notes: None,
                downloaded_bytes: 0,
                total_bytes: None,
                error: Some("Could not read updater state.".to_string()),
            })
    }

    fn set_status<F>(&self, update_fn: F)
    where
        F: FnOnce(&mut UpdaterStatus),
    {
        if let Ok(mut st) = self.status.lock() {
            update_fn(&mut st);
        }
    }

    pub fn spawn_check(&self, silent_on_error: bool) {
        let configured = self.configured.read().map(|g| *g).unwrap_or(false);
        if !configured {
            return;
        }
        let app_opt = self.app_handle.read().ok().and_then(|g| g.clone());
        let Some(app) = app_opt else {
            return;
        };

        // Avoid overlapping checks or interrupting an active download
        if let Ok(st) = self.status.lock() {
            if st.status == "checking" || st.status == "downloading" || st.status == "ready" {
                return;
            }
        }

        self.set_status(|st| {
            st.status = "checking".to_string();
            st.error = None;
        });

        let runtime = self.clone();
        tauri::async_runtime::spawn(async move {
            let updater = match app.updater() {
                Ok(u) => u,
                Err(err) => {
                    runtime.set_status(|st| {
                        st.status = if silent_on_error {
                            "idle".to_string()
                        } else {
                            "error".to_string()
                        };
                        st.error = if silent_on_error {
                            None
                        } else {
                            Some(format!("Updater unavailable: {err}"))
                        };
                    });
                    return;
                }
            };

            match updater.check().await {
                Ok(Some(update)) => {
                    let version = update.version.clone();
                    let notes = update
                        .body
                        .clone()
                        .map(|b| b.trim().to_string())
                        .filter(|b| !b.is_empty());
                    {
                        let mut pending = runtime.pending_update.lock().await;
                        *pending = Some(update);
                    }
                    runtime.set_status(|st| {
                        st.status = "available".to_string();
                        st.available_version = Some(version);
                        st.notes = notes;
                        st.downloaded_bytes = 0;
                        st.total_bytes = None;
                        st.error = None;
                    });
                }
                Ok(None) => {
                    {
                        let mut pending = runtime.pending_update.lock().await;
                        *pending = None;
                    }
                    runtime.set_status(|st| {
                        st.status = "up-to-date".to_string();
                        st.available_version = None;
                        st.notes = None;
                        st.downloaded_bytes = 0;
                        st.total_bytes = None;
                        st.error = None;
                    });
                }
                Err(err) => {
                    runtime.set_status(|st| {
                        st.status = if silent_on_error {
                            "idle".to_string()
                        } else {
                            "error".to_string()
                        };
                        st.error = if silent_on_error {
                            None
                        } else {
                            Some(format!("Update check failed: {err}"))
                        };
                    });
                }
            }
        });
    }

    pub async fn start_install(&self) -> Result<(), String> {
        let app_opt = self.app_handle.read().ok().and_then(|g| g.clone());
        let Some(app) = app_opt else {
            return Err("Desktop app handle unavailable.".to_string());
        };

        let mut update_opt = {
            let mut pending = self.pending_update.lock().await;
            pending.take()
        };
        if update_opt.is_none() {
            let updater = app
                .updater()
                .map_err(|err| format!("Updater unavailable: {err}"))?;
            update_opt = updater
                .check()
                .await
                .map_err(|err| format!("Update check failed: {err}"))?;
        }
        let Some(update) = update_opt else {
            return Err("No update is ready to install. Check for updates first.".to_string());
        };

        self.set_status(|st| {
            st.status = "downloading".to_string();
            st.downloaded_bytes = 0;
            st.total_bytes = None;
            st.error = None;
        });

        let runtime = self.clone();
        let status_for_progress = self.status.clone();
        let status_for_finish = self.status.clone();

        tauri::async_runtime::spawn(async move {
            let mut downloaded: u64 = 0;
            let result = update
                .download_and_install(
                    move |chunk_len, content_len| {
                        downloaded = downloaded.saturating_add(chunk_len as u64);
                        if let Ok(mut st) = status_for_progress.lock() {
                            st.downloaded_bytes = downloaded;
                            if content_len.is_some() {
                                st.total_bytes = content_len;
                            }
                        }
                    },
                    move || {
                        if let Ok(mut st) = status_for_finish.lock() {
                            st.status = "ready".to_string();
                        }
                    },
                )
                .await;

            match result {
                Ok(()) => {
                    runtime.set_status(|st| {
                        st.status = "ready".to_string();
                        st.error = None;
                    });
                    // Shut down OBS sidecar cleanly so the installer can replace files safely
                    if let Some(obs) = runtime.obs.read().ok().and_then(|g| g.clone()) {
                        obs.shutdown_sidecar().await;
                    }
                    // Relaunch cleanly into the updated version
                    app.restart();
                }
                Err(err) => {
                    runtime.set_status(|st| {
                        st.status = "error".to_string();
                        st.error = Some(format!("Update failed to install: {err}"));
                    });
                }
            }
        });

        Ok(())
    }
}
