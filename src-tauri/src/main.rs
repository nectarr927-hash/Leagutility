#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod api;
mod match_parser;
mod models;
mod obs_bridge;
mod riot_client;
mod updater;
mod worker;

use std::path::PathBuf;
use std::process::Command;

use rand::RngCore;
use reqwest::Client;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tokio::net::TcpListener;

use crate::api::{AppState, DesktopRuntime, build_router};
use crate::obs_bridge::ObsBridge;
use crate::riot_client::RiotApiClient;
use crate::updater::UpdaterRuntime;
use crate::worker::RiotMatchWorker;

fn generate_session_token() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    let mut hex = String::with_capacity(64);
    for b in bytes {
        hex.push_str(&format!("{b:02x}"));
    }
    hex
}

fn config_dir() -> Option<PathBuf> {
    dirs::config_dir().map(|d| d.join("Leagutility"))
}

fn primary_env_path() -> PathBuf {
    if let Some(dir) = config_dir() {
        return dir.join(".env");
    }
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            return exe_dir.join(".env");
        }
    }
    PathBuf::from(".env")
}

fn load_env_files() {
    if let Some(dir) = config_dir() {
        let appdata_env = dir.join(".env");
        if appdata_env.is_file() {
            let _ = dotenvy::from_path(appdata_env);
        }
    }
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            let local_env = exe_dir.join(".env");
            if local_env.is_file() {
                let _ = dotenvy::from_path_override(local_env);
            }
        }
    }
    let _ = dotenvy::dotenv();
}

fn open_config_folder() {
    if let Some(dir) = config_dir() {
        let _ = std::fs::create_dir_all(&dir);
        #[cfg(target_os = "windows")]
        {
            let _ = Command::new("explorer").arg(&dir).spawn();
        }
        #[cfg(target_os = "macos")]
        {
            let _ = Command::new("open").arg(&dir).spawn();
        }
        #[cfg(target_os = "linux")]
        {
            let _ = Command::new("xdg-open").arg(&dir).spawn();
        }
    }
}

fn main() {
    load_env_files();

    let start_hidden = std::env::args().any(|a| a == "--hidden");
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("failed to initialize Tokio runtime");

    let session_token = generate_session_token();
    let riot_client = RiotApiClient::new();
    let obs_bridge = ObsBridge::from_env();
    let obs_for_exit = obs_bridge.clone();
    let initial_obs_dir = std::env::var("OBS_OUTPUT_DIR").unwrap_or_default();
    let settings_file_path = config_dir().map(|d| d.join("desktop-settings.json"));
    let desktop = DesktopRuntime::new(initial_obs_dir, false, settings_file_path);
    let updater = UpdaterRuntime::new(env!("CARGO_PKG_VERSION").to_string());
    updater.attach_obs(obs_bridge.clone());
    let env_file_path = primary_env_path();

    let (api_port, worker) = runtime.block_on(async {
        let configured_obs_dir = desktop
            .obs_output_dir
            .read()
            .ok()
            .map(|g| g.trim().to_string())
            .unwrap_or_default();
        if !configured_obs_dir.is_empty() {
            obs_bridge.set_output_dir(PathBuf::from(configured_obs_dir)).await;
        }
        obs_bridge.try_launch_sidecar().await;

        let worker = RiotMatchWorker::new(riot_client.clone(), obs_bridge.clone(), desktop.clone());
        let state = AppState {
            worker: worker.clone(),
            riot: riot_client,
            obs: obs_bridge.clone(),
            desktop: desktop.clone(),
            updater: updater.clone(),
            http: Client::new(),
            session_token: session_token.clone(),
            env_file_path,
        };

        let router = build_router(state);
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("failed to bind loopback API port");
        let port = listener
            .local_addr()
            .expect("failed to read bound port")
            .port();

        tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });

        (port, worker)
    });

    let _keep_worker_alive = worker;
    let init_script = format!(
        "window.__LEAGUTILITY_API_BASE__ = \"http://127.0.0.1:{api_port}\";\nwindow.__LEAGUTILITY_API_TOKEN__ = \"{session_token}\";"
    );
    let desktop_for_setup = desktop.clone();
    let updater_for_setup = updater.clone();
    let rt_for_setup = runtime.handle().clone();

    tauri::Builder::default()
        .setup(move |app| {
            // Wire autostart plugin (launches minimized to tray via --hidden flag)
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                use tauri_plugin_autostart::ManagerExt;
                app.handle().plugin(tauri_plugin_autostart::init(
                    tauri_plugin_autostart::MacosLauncher::LaunchAgent,
                    Some(vec!["--hidden"]),
                ))?;
                let is_enabled = app.autolaunch().is_enabled().unwrap_or(false);
                if let Ok(mut guard) = desktop_for_setup.autostart_enabled.write() {
                    *guard = is_enabled;
                }
                if let Ok(mut handle_guard) = desktop_for_setup.app_handle.write() {
                    *handle_guard = Some(app.handle().clone());
                }

                // Wire customizable global record & highlight bookmark hotkeys
                use tauri_plugin_global_shortcut::ShortcutState;
                let desktop_hk = desktop_for_setup.clone();
                let rt_hk = rt_for_setup.clone();

                app.handle().plugin(
                    tauri_plugin_global_shortcut::Builder::new()
                        .with_handler(move |_app, shortcut, event| {
                            if event.state() != ShortcutState::Pressed {
                                return;
                            }
                            let rec_str = desktop_hk
                                .hotkey_record
                                .read()
                                .map(|g| g.clone())
                                .unwrap_or_else(|_| "F8".to_string());
                            let bm_str = desktop_hk
                                .hotkey_bookmark
                                .read()
                                .map(|g| g.clone())
                                .unwrap_or_else(|_| "F9".to_string());

                            let rec_sc = crate::api::parse_shortcut_str(&rec_str);
                            let bm_sc = crate::api::parse_shortcut_str(&bm_str);

                            let kind = if rec_sc.as_ref() == Some(shortcut) {
                                Some("toggle-record")
                            } else if bm_sc.as_ref() == Some(shortcut) {
                                Some("bookmark")
                            } else {
                                None
                            };
                            if let Some(k) = kind {
                                let d = desktop_hk.clone();
                                rt_hk.spawn(async move {
                                    d.push_event(k).await;
                                });
                            }
                        })
                        .build(),
                )?;
                crate::api::rebind_desktop_hotkeys(app.handle(), &desktop_for_setup);

                // Register signed updater plugin only when pubkey + release endpoint are configured
                let updater_configured = UpdaterRuntime::is_plugin_configured(app.handle());
                if updater_configured {
                    app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
                    updater_for_setup.attach_app(app.handle().clone(), true);
                    let updater_bg = updater_for_setup.clone();
                    rt_for_setup.spawn(async move {
                        tokio::time::sleep(std::time::Duration::from_secs(4)).await;
                        updater_bg.spawn_check(true);
                        let mut interval =
                            tokio::time::interval(std::time::Duration::from_secs(30 * 60));
                        interval.tick().await;
                        loop {
                            interval.tick().await;
                            updater_bg.spawn_check(true);
                        }
                    });
                } else {
                    updater_for_setup.attach_app(app.handle().clone(), false);
                }
            }

            let win_url = WebviewUrl::App("index.html".into());
            let mut builder = WebviewWindowBuilder::new(app, "main", win_url)
                .title("Leagutility")
                .inner_size(1440.0, 900.0)
                .min_inner_size(1024.0, 680.0)
                .decorations(false)
                .visible(!start_hidden)
                .initialization_script(&init_script);

            if let Some(icon) = app.default_window_icon() {
                builder = builder.icon(icon.clone())?;
            }
            let _window = builder.build()?;

            // Pre-warm hidden transparent click-through overlay window for recording status popups over League
            let overlay_url = WebviewUrl::App("index.html?overlay=1".into());
            let overlay_builder = WebviewWindowBuilder::new(app, "overlay", overlay_url)
                .title("Leagutility Overlay")
                .inner_size(360.0, 88.0)
                .decorations(false)
                .transparent(true)
                .always_on_top(true)
                .skip_taskbar(true)
                .resizable(false)
                .shadow(false)
                .focused(false)
                .focusable(false)
                .visible(false)
                .initialization_script(&init_script);
            #[cfg(target_os = "windows")]
            let overlay_builder = overlay_builder.no_redirection_bitmap(true);
            if let Ok(overlay_win) = overlay_builder.build() {
                let _ = overlay_win.set_ignore_cursor_events(true);
            }

            let show_item = MenuItem::with_id(app, "show", "Open Leagutility", true, None::<&str>)?;
            let toggle_rec = MenuItem::with_id(
                app,
                "toggle_rec",
                "Start / Stop Recording",
                true,
                None::<&str>,
            )?;
            let save_clip = MenuItem::with_id(
                app,
                "save_clip",
                "Save Instant Replay Clip",
                true,
                None::<&str>,
            )?;
            let toggle_auto = MenuItem::with_id(
                app,
                "toggle_auto",
                "Toggle Auto-Record",
                true,
                None::<&str>,
            )?;
            let open_cfg =
                MenuItem::with_id(app, "open_cfg", "Open Config Folder", true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[
                    &show_item,
                    &toggle_rec,
                    &save_clip,
                    &toggle_auto,
                    &open_cfg,
                    &sep,
                    &quit_item,
                ],
            )?;

            let obs_for_menu = obs_bridge.clone();
            let desktop_for_menu = desktop.clone();
            let obs_for_quit = obs_bridge.clone();
            let rt_handle = rt_for_setup.clone();

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("Leagutility")
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    "toggle_rec" => {
                        let obs = obs_for_menu.clone();
                        let desktop = desktop_for_menu.clone();
                        rt_handle.spawn(async move {
                            if obs.is_recording().await {
                                let _ = obs.stop_recording().await;
                            } else if obs.start_recording().await.is_ok() {
                                desktop
                                    .show_recording_overlay(
                                        "recording",
                                        "Recording Started",
                                        "Capturing League gameplay locally",
                                        4500,
                                        false,
                                    )
                                    .await;
                            }
                        });
                    }
                    "save_clip" => {
                        let obs = obs_for_menu.clone();
                        rt_handle.spawn(async move {
                            let _ = obs.save_replay_clip().await;
                        });
                    }
                    "toggle_auto" => {
                        let obs = obs_for_menu.clone();
                        rt_handle.spawn(async move {
                            let curr = obs.is_auto_record_enabled().await;
                            obs.set_auto_record(!curr).await;
                        });
                    }
                    "open_cfg" => {
                        open_config_folder();
                    }
                    "quit" => {
                        let obs = obs_for_quit.clone();
                        rt_handle.block_on(async move {
                            obs.shutdown_sidecar().await;
                        });
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        if let Some(w) = tray.app_handle().get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _tray = tray_builder.build(app)?;

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let _ = window.hide();
                api.prevent_close();
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to start Leagutility Tauri application")
        .run(move |_app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                runtime.block_on(async {
                    obs_for_exit.shutdown_sidecar().await;
                });
            }
        });
}
