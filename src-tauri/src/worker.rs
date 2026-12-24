use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use chrono::Utc;
use reqwest::Client;
use serde::Deserialize;
use tokio::sync::Mutex;

use crate::api::DesktopRuntime;
use crate::match_parser::parse_riot_match_data;
use crate::models::{
    ParsedRiotMatch, RecentMatchesResponse, RiotIdParts, RiotSummonerProfile, WorkerState,
    WorkerStatus,
};
use crate::obs_bridge::ObsBridge;
use crate::riot_client::{RIOT_ROUTING_HOST, RiotApiClient, RiotApiError};

const LIVE_CLIENT_URL: &str = "https://127.0.0.1:2999/liveclientdata/activeplayer";
const LIVE_EVENTS_URL: &str = "https://127.0.0.1:2999/liveclientdata/eventdata";
const LIVE_GAMESTATS_URL: &str = "https://127.0.0.1:2999/liveclientdata/gamestats";
const POLL_INTERVAL_MS: u64 = 5000;
const POST_GAME_WAIT_MS: u64 = 8000;

#[derive(Debug, Deserialize)]
struct LiveGameStatsPayload {
    #[serde(rename = "gameTime")]
    game_time: f64,
}

#[derive(Debug, Deserialize)]
struct ActivePlayerPayload {
    #[serde(rename = "riotId")]
    riot_id: Option<String>,
    #[serde(rename = "riotIdGameName")]
    riot_id_game_name: Option<String>,
    #[serde(rename = "riotIdTagLine")]
    riot_id_tag_line: Option<String>,
    #[serde(rename = "summonerName")]
    summoner_name: Option<String>,
}

#[derive(Debug, Deserialize)]
struct LiveEventsPayload {
    #[serde(rename = "Events", default)]
    events: Vec<LiveClientEvent>,
}

#[derive(Debug, Deserialize)]
struct LiveClientEvent {
    #[serde(rename = "EventID")]
    event_id: i64,
    #[serde(rename = "EventName")]
    event_name: String,
    #[serde(rename = "EventTime")]
    event_time: f64,
    #[serde(rename = "KillerName")]
    killer_name: Option<String>,
}

#[derive(Debug, Deserialize)]
struct LcuSummonerPayload {
    #[serde(rename = "gameName")]
    game_name: Option<String>,
    #[serde(rename = "tagLine")]
    tag_line: Option<String>,
}

struct WorkerInner {
    state: WorkerState,
    running: bool,
    active_riot_id: Option<RiotIdParts>,
    last_match_id: Option<String>,
    last_error: Option<String>,
    last_updated: String,
    post_game_countdown_sec: Option<u64>,
    latest_parsed_match: Option<ParsedRiotMatch>,
    fetch_in_flight: bool,
    match_start_ms: Option<i64>,
    recording_started_at_ms: Option<i64>,
    capture_game_time_sec: Option<f64>,
    sync_offset_sec: Option<f64>,
    live_bookmarks: Vec<u64>,
    seen_live_event_ids: Vec<i64>,
}

#[derive(Clone)]
pub struct RiotMatchWorker {
    riot: RiotApiClient,
    obs: ObsBridge,
    desktop: DesktopRuntime,
    live_http: Client,
    inner: Arc<Mutex<WorkerInner>>,
}

impl RiotMatchWorker {
    pub fn new(riot: RiotApiClient, obs: ObsBridge, desktop: DesktopRuntime) -> Self {
        // Dedicated loopback-only client for League's self-signed localhost ports (2999 & LCU).
        let live_http = Client::builder()
            .danger_accept_invalid_certs(true)
            .timeout(Duration::from_millis(1800))
            .build()
            .unwrap_or_else(|_| Client::new());

        let auto_start = std::env::var("RIOT_WORKER_ENABLED")
            .map(|v| v.trim().to_ascii_lowercase() != "false")
            .unwrap_or(true);

        let worker = Self {
            riot,
            obs,
            desktop,
            live_http,
            inner: Arc::new(Mutex::new(WorkerInner {
                state: if auto_start {
                    WorkerState::Idle
                } else {
                    WorkerState::Stopped
                },
                running: auto_start,
                active_riot_id: None,
                last_match_id: None,
                last_error: None,
                last_updated: Utc::now().to_rfc3339(),
                post_game_countdown_sec: None,
                latest_parsed_match: None,
                fetch_in_flight: false,
                match_start_ms: None,
                recording_started_at_ms: None,
                capture_game_time_sec: None,
                sync_offset_sec: None,
                live_bookmarks: Vec::new(),
                seen_live_event_ids: Vec::new(),
            })),
        };

        worker.spawn_poll_loop();
        worker
    }

    fn spawn_poll_loop(&self) {
        let this = self.clone();
        tokio::spawn(async move {
            let mut was_in_game = false;
            let mut last_seen_id: Option<RiotIdParts> = None;

            loop {
                tokio::time::sleep(Duration::from_millis(POLL_INTERVAL_MS)).await;

                let running = this.inner.lock().await.running;
                if !running {
                    was_in_game = false;
                    continue;
                }

                match this.probe_active_player().await {
                    Some((riot_id, summoner_name)) => {
                        let first_frame = !was_in_game;
                        was_in_game = true;
                        last_seen_id = Some(riot_id.clone());

                        {
                            let mut guard = this.inner.lock().await;
                            guard.state = WorkerState::InGame;
                            guard.active_riot_id = Some(riot_id.clone());
                            guard.post_game_countdown_sec = None;
                            guard.last_updated = Utc::now().to_rfc3339();
                            if first_frame {
                                guard.match_start_ms = Some(Utc::now().timestamp_millis());
                                guard.recording_started_at_ms = None;
                                guard.capture_game_time_sec = None;
                                guard.sync_offset_sec = None;
                                guard.live_bookmarks.clear();
                                guard.seen_live_event_ids.clear();
                            }
                        }

                        if first_frame && this.obs.is_auto_record_enabled().await {
                            let obs = this.obs.clone();
                            let desktop = this.desktop.clone();
                            tokio::spawn(async move {
                                if obs.start_recording().await.is_ok() {
                                    desktop
                                        .show_recording_overlay(
                                            "recording",
                                            "Recording Match",
                                            "Auto-capturing League gameplay",
                                            4500,
                                            false,
                                        )
                                        .await;
                                }
                            });
                        }

                        if this.inner.lock().await.sync_offset_sec.is_none()
                            && this.obs.is_recording().await
                        {
                            if let Some(game_time) = this.probe_game_time().await {
                                let now_ms = Utc::now().timestamp_millis();
                                let rec_start_ms = this
                                    .obs
                                    .recording_started_at_ms()
                                    .await
                                    .unwrap_or(now_ms);
                                let elapsed_video_sec =
                                    ((now_ms - rec_start_ms) as f64 / 1000.0).max(0.0);
                                let computed_offset =
                                    ((elapsed_video_sec - game_time) * 100.0).round() / 100.0;
                                let mut guard = this.inner.lock().await;
                                guard.recording_started_at_ms = Some(rec_start_ms);
                                guard.capture_game_time_sec = Some(game_time);
                                guard.sync_offset_sec = Some(computed_offset);
                            }
                        }

                        this.poll_live_events(&riot_id.game_name, summoner_name.as_deref())
                            .await;
                    }
                    None => {
                        if was_in_game {
                            was_in_game = false;
                            if this.obs.is_recording().await {
                                let _ = this.obs.stop_recording().await;
                            }
                            let recorded_output_path = this.obs.last_output_path().await;
                            let (
                                live_bookmarks,
                                match_start_ms,
                                recording_started_at_ms,
                                capture_game_time_sec,
                                sync_offset_sec,
                            ) = {
                                let mut guard = this.inner.lock().await;
                                (
                                    std::mem::take(&mut guard.live_bookmarks),
                                    guard.match_start_ms.take(),
                                    guard.recording_started_at_ms.take(),
                                    guard.capture_game_time_sec.take(),
                                    guard.sync_offset_sec.take(),
                                )
                            };
                            let approx_duration_sec = match_start_ms
                                .map(|s| ((Utc::now().timestamp_millis() - s) / 1000).max(0))
                                .unwrap_or(0);
                            let sync_source = sync_offset_sec.map(|_| "live-clock".to_string());

                            if let Some(riot_id) = last_seen_id.clone() {
                                let worker_bg = this.clone();
                                tokio::spawn(async move {
                                    let wait_secs = (POST_GAME_WAIT_MS / 1000).max(1);
                                    for remaining in (1..=wait_secs).rev() {
                                        if !worker_bg.inner.lock().await.running {
                                            break;
                                        }
                                        {
                                            let mut guard = worker_bg.inner.lock().await;
                                            guard.state = WorkerState::WaitingPostGame;
                                            guard.post_game_countdown_sec = Some(remaining);
                                            guard.last_updated = Utc::now().to_rfc3339();
                                        }
                                        tokio::time::sleep(Duration::from_secs(1)).await;
                                    }

                                    if worker_bg.inner.lock().await.running {
                                        worker_bg
                                            .handle_match_finished(
                                                riot_id,
                                                recorded_output_path,
                                                live_bookmarks,
                                                approx_duration_sec,
                                                sync_offset_sec,
                                                sync_source,
                                                recording_started_at_ms,
                                                capture_game_time_sec,
                                            )
                                            .await;
                                    } else if let Some(path_str) = recorded_output_path {
                                        if !live_bookmarks.is_empty() || sync_offset_sec.is_some() {
                                            ObsBridge::write_bookmark_manifest(
                                                std::path::Path::new(&path_str),
                                                live_bookmarks,
                                                approx_duration_sec,
                                                sync_offset_sec,
                                                sync_source,
                                                recording_started_at_ms,
                                                capture_game_time_sec,
                                            );
                                        }
                                    }
                                });
                            } else if let Some(path_str) = recorded_output_path {
                                if !live_bookmarks.is_empty() || sync_offset_sec.is_some() {
                                    ObsBridge::write_bookmark_manifest(
                                        std::path::Path::new(&path_str),
                                        live_bookmarks,
                                        approx_duration_sec,
                                        sync_offset_sec,
                                        sync_source,
                                        recording_started_at_ms,
                                        capture_game_time_sec,
                                    );
                                }
                            }
                        } else {
                            let mut guard = this.inner.lock().await;
                            if !guard.fetch_in_flight && guard.state != WorkerState::Error {
                                guard.state = WorkerState::Idle;
                                guard.post_game_countdown_sec = None;
                                guard.last_updated = Utc::now().to_rfc3339();
                            }
                        }
                    }
                }
            }
        });
    }

    async fn probe_game_time(&self) -> Option<f64> {
        let res = self.live_http.get(LIVE_GAMESTATS_URL).send().await.ok()?;
        if !res.status().is_success() {
            return None;
        }
        let body = res.json::<LiveGameStatsPayload>().await.ok()?;
        if body.game_time.is_finite() && body.game_time >= 0.0 {
            Some(body.game_time)
        } else {
            None
        }
    }

    async fn probe_active_player(&self) -> Option<(RiotIdParts, Option<String>)> {
        let res = self.live_http.get(LIVE_CLIENT_URL).send().await.ok()?;
        if !res.status().is_success() {
            return None;
        }
        let body = res.json::<ActivePlayerPayload>().await.ok()?;
        let summoner_name = body
            .summoner_name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        if let (Some(g), Some(t)) = (body.riot_id_game_name, body.riot_id_tag_line) {
            let g = g.trim();
            let t = t.trim();
            if !g.is_empty() && !t.is_empty() {
                return Some((RiotIdParts::new(g.to_string(), t.to_string()), summoner_name));
            }
        }
        if let Some(raw) = body.riot_id {
            if let Some((g, t)) = raw.rsplit_once('#') {
                let g = g.trim();
                let t = t.trim();
                if !g.is_empty() && !t.is_empty() {
                    return Some((RiotIdParts::new(g.to_string(), t.to_string()), summoner_name));
                }
            }
        }
        None
    }

    async fn poll_live_events(&self, game_name: &str, summoner_name: Option<&str>) {
        let Ok(res) = self.live_http.get(LIVE_EVENTS_URL).send().await else {
            return;
        };
        if !res.status().is_success() {
            return;
        }
        let Ok(payload) = res.json::<LiveEventsPayload>().await else {
            return;
        };

        let mut guard = self.inner.lock().await;
        for ev in payload.events {
            if guard.seen_live_event_ids.contains(&ev.event_id) {
                continue;
            }
            guard.seen_live_event_ids.push(ev.event_id);

            let killer_matches = ev.killer_name.as_deref().is_some_and(|k| {
                let k_trim = k.trim();
                k_trim.eq_ignore_ascii_case(game_name)
                    || summoner_name.is_some_and(|sn| k_trim.eq_ignore_ascii_case(sn))
            });
            let is_highlight_event = matches!(
                ev.event_name.as_str(),
                "DragonKill" | "BaronKill" | "HeraldKill"
            ) || (matches!(ev.event_name.as_str(), "ChampionKill" | "Multikill")
                && killer_matches);

            if is_highlight_event {
                let offset = guard.sync_offset_sec.unwrap_or(0.0);
                let sec = (ev.event_time + offset).max(0.0).round() as u64;
                if !guard
                    .live_bookmarks
                    .iter()
                    .any(|&b| b.abs_diff(sec) < 4)
                {
                    guard.live_bookmarks.push(sec);
                }
            }
        }
    }

    fn find_lcu_credentials() -> Option<(String, String)> {
        let lockfile_paths = [
            PathBuf::from(r"C:\Riot Games\League of Legends\lockfile"),
            PathBuf::from(r"D:\Riot Games\League of Legends\lockfile"),
            PathBuf::from(r"E:\Riot Games\League of Legends\lockfile"),
            PathBuf::from(r"F:\Riot Games\League of Legends\lockfile"),
        ];
        for path in lockfile_paths {
            if let Ok(raw) = std::fs::read_to_string(path) {
                let parts: Vec<&str> = raw.trim().split(':').collect();
                if parts.len() >= 4 {
                    let port = parts[2].trim();
                    let password = parts[3].trim();
                    if !port.is_empty() && !password.is_empty() {
                        return Some((port.to_string(), password.to_string()));
                    }
                }
            }
        }

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            if let Ok(out) = std::process::Command::new("powershell")
                .args([
                    "-NoProfile",
                    "-Command",
                    "(Get-CimInstance Win32_Process -Filter \"name='LeagueClientUx.exe'\").CommandLine",
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
            {
                let cmdline = String::from_utf8_lossy(&out.stdout);
                let extract = |flag: &str| -> Option<String> {
                    let idx = cmdline.find(flag)?;
                    let rest = &cmdline[idx + flag.len()..];
                    let val: String = rest
                        .chars()
                        .take_while(|c| !c.is_whitespace() && *c != '"' && *c != '\'')
                        .collect();
                    if val.is_empty() { None } else { Some(val) }
                };
                if let (Some(port), Some(token)) = (
                    extract("--app-port="),
                    extract("--remoting-auth-token="),
                ) {
                    return Some((port, token));
                }
            }
        }
        None
    }

    pub async fn detect_client_riot_id(&self) -> Result<RiotIdParts, String> {
        if let Some((riot_id, _)) = self.probe_active_player().await {
            return Ok(riot_id);
        }

        let creds = tokio::task::spawn_blocking(Self::find_lcu_credentials)
            .await
            .ok()
            .flatten();

        let Some((port, password)) = creds else {
            return Err("League client is not running. Open the League of Legends client and try again.".to_string());
        };

        let url = format!("https://127.0.0.1:{port}/lol-summoner/v1/current-summoner");
        let res = self
            .live_http
            .get(url)
            .basic_auth("riot", Some(&password))
            .send()
            .await
            .map_err(|_| "Could not reach the running League client.".to_string())?;

        if !res.status().is_success() {
            return Err("League client did not return the signed-in summoner yet.".to_string());
        }

        let payload = res
            .json::<LcuSummonerPayload>()
            .await
            .map_err(|_| "Could not parse Riot ID from League client.".to_string())?;

        let game_name = payload.game_name.unwrap_or_default().trim().to_string();
        let tag_line = payload.tag_line.unwrap_or_default().trim().to_string();
        if game_name.is_empty() || tag_line.is_empty() {
            return Err("League client returned an incomplete Riot ID.".to_string());
        }
        Ok(RiotIdParts::new(game_name, tag_line))
    }

    pub async fn get_status(&self) -> WorkerStatus {
        let guard = self.inner.lock().await;
        WorkerStatus {
            state: guard.state,
            running: guard.running,
            api_key_configured: self.riot.is_api_key_configured(),
            routing_cluster: RIOT_ROUTING_HOST.to_string(),
            poll_interval_ms: POLL_INTERVAL_MS,
            post_game_wait_ms: POST_GAME_WAIT_MS,
            active_riot_id: guard.active_riot_id.clone(),
            last_match_id: guard.last_match_id.clone(),
            last_error: guard.last_error.clone(),
            last_updated: guard.last_updated.clone(),
            post_game_countdown_sec: guard.post_game_countdown_sec,
            latest_parsed_match: guard.latest_parsed_match.clone(),
        }
    }

    pub async fn set_running(&self, enabled: bool) -> WorkerStatus {
        {
            let mut guard = self.inner.lock().await;
            guard.running = enabled;
            guard.post_game_countdown_sec = None;
            if enabled {
                guard.last_error = None;
                guard.state = WorkerState::Idle;
            } else {
                guard.state = WorkerState::Stopped;
            }
            guard.last_updated = Utc::now().to_rfc3339();
        }
        self.get_status().await
    }

    pub async fn lookup_latest_match(
        &self,
        game_name: &str,
        tag_line: &str,
    ) -> Result<ParsedRiotMatch, RiotApiError> {
        {
            let mut guard = self.inner.lock().await;
            guard.fetch_in_flight = true;
            guard.state = WorkerState::Fetching;
            guard.last_error = None;
            guard.post_game_countdown_sec = None;
            guard.last_updated = Utc::now().to_rfc3339();
        }

        let outcome = async {
            let account = self.riot.get_account_by_riot_id(game_name, tag_line).await?;
            let ids = self
                .riot
                .get_recent_match_ids(&account.puuid, 1, &account.tag_line)
                .await?;
            let Some(match_id) = ids.first() else {
                return Err(RiotApiError::new(
                    "No recent matches found for this Riot ID.",
                    404,
                    "NO_MATCHES",
                ));
            };
            let (summary_res, timeline_res) = tokio::join!(
                self.riot.get_match_summary(match_id),
                self.riot.get_match_timeline(match_id),
            );
            let summary = summary_res?;
            let timeline = timeline_res?;
            parse_riot_match_data(&account, &summary, &timeline)
                .map_err(|msg| RiotApiError::new(msg, 502, "PARSE_ERROR"))
        }
        .await;

        let mut guard = self.inner.lock().await;
        guard.fetch_in_flight = false;
        guard.last_updated = Utc::now().to_rfc3339();
        match &outcome {
            Ok(_) => {
                guard.last_error = None;
                guard.state = if guard.running {
                    WorkerState::Idle
                } else {
                    WorkerState::Stopped
                };
            }
            Err(err) => {
                guard.last_error = Some(err.message.clone());
                guard.state = WorkerState::Error;
            }
        }
        outcome
    }

    pub async fn lookup_recent_matches(
        &self,
        game_name: &str,
        tag_line: &str,
        count: i64,
    ) -> Result<RecentMatchesResponse, RiotApiError> {
        {
            let mut guard = self.inner.lock().await;
            guard.fetch_in_flight = true;
            guard.state = WorkerState::Fetching;
            guard.last_error = None;
            guard.post_game_countdown_sec = None;
            guard.last_updated = Utc::now().to_rfc3339();
        }

        let outcome = async {
            let account = self.riot.get_account_by_riot_id(game_name, tag_line).await?;
            let (ids_res, summoner_meta) = tokio::join!(
                self.riot
                    .get_recent_match_ids(&account.puuid, count, &account.tag_line),
                self.riot.get_summoner_profile_by_puuid(&account.puuid, &account.tag_line),
            );
            let match_ids = ids_res?;

            let profile = summoner_meta.map(|meta| RiotSummonerProfile {
                game_name: account.game_name.clone(),
                tag_line: account.tag_line.clone(),
                puuid: account.puuid.clone(),
                profile_icon_id: meta.profile_icon_id,
                summoner_level: meta.summoner_level,
                platform: meta.platform,
                ranked_solo: meta.ranked_solo,
                ranked_flex: meta.ranked_flex,
            });

            let mut matches = Vec::new();
            for match_id in match_ids {
                let (summary_res, timeline_res) = tokio::join!(
                    self.riot.get_match_summary(&match_id),
                    self.riot.get_match_timeline(&match_id),
                );
                if let (Ok(summary), Ok(timeline)) = (summary_res, timeline_res) {
                    if let Ok(parsed) = parse_riot_match_data(&account, &summary, &timeline) {
                        matches.push(parsed);
                    }
                }
            }

            if matches.is_empty() {
                return Err(RiotApiError::new(
                    "Could not load any match details for this Riot ID. Please try again shortly.",
                    502,
                    "MATCH_FETCH_FAILED",
                ));
            }

            Ok(RecentMatchesResponse { matches, profile })
        }
        .await;

        let mut guard = self.inner.lock().await;
        guard.fetch_in_flight = false;
        guard.last_updated = Utc::now().to_rfc3339();
        match &outcome {
            Ok(_) => {
                guard.last_error = None;
                guard.state = if guard.running {
                    WorkerState::Idle
                } else {
                    WorkerState::Stopped
                };
            }
            Err(err) => {
                guard.last_error = Some(err.message.clone());
                guard.state = WorkerState::Error;
            }
        }
        outcome
    }

    pub async fn add_live_bookmark(&self) -> Option<u64> {
        let mut guard = self.inner.lock().await;
        let start = guard.recording_started_at_ms.or(guard.match_start_ms)?;
        let offset = ((Utc::now().timestamp_millis() - start) / 1000).max(0) as u64;
        if !guard.live_bookmarks.contains(&offset) {
            guard.live_bookmarks.push(offset);
        }
        Some(offset)
    }

    async fn handle_match_finished(
        &self,
        riot_id: RiotIdParts,
        recorded_output_path: Option<String>,
        bookmarks: Vec<u64>,
        approx_duration_sec: i64,
        sync_offset_sec: Option<f64>,
        sync_source: Option<String>,
        recording_start_ms: Option<i64>,
        capture_game_time_sec: Option<f64>,
    ) {
        let previous_match_id = self.inner.lock().await.last_match_id.clone();
        let retry_delays_sec = [0u64, 10, 15, 20];
        let mut matched: Option<ParsedRiotMatch> = None;

        for (attempt, delay_sec) in retry_delays_sec.iter().enumerate() {
            if *delay_sec > 0 {
                tokio::time::sleep(Duration::from_secs(*delay_sec)).await;
            }
            if !self.inner.lock().await.running {
                break;
            }
            // Wait briefly if a manual sync is currently in flight
            if self.inner.lock().await.fetch_in_flight {
                continue;
            }

            match self
                .lookup_latest_match(&riot_id.game_name, &riot_id.tag_line)
                .await
            {
                Ok(parsed) => {
                    let is_stale = previous_match_id
                        .as_deref()
                        .is_some_and(|prev| prev == parsed.match_id);
                    if !is_stale {
                        matched = Some(parsed);
                        break;
                    }
                    // On the final attempt, do not attach an older match to the new VOD.
                    if attempt + 1 >= retry_delays_sec.len() {
                        break;
                    }
                }
                Err(err) => {
                    let retryable = matches!(
                        err.code.as_str(),
                        "NOT_FOUND" | "NO_MATCHES" | "TIMEOUT"
                    ) || err.status >= 500
                        || err.status == 429;
                    if !retryable {
                        break;
                    }
                }
            }
        }

        if let Some(parsed) = matched {
            {
                let mut guard = self.inner.lock().await;
                guard.last_match_id = Some(parsed.match_id.clone());
                guard.latest_parsed_match = Some(parsed.clone());
            }

            if let Some(video_path_str) = recorded_output_path {
                let video_path = std::path::Path::new(&video_path_str);
                ObsBridge::write_recording_manifest(
                    video_path,
                    &parsed,
                    bookmarks,
                    sync_offset_sec,
                    sync_source,
                    recording_start_ms,
                    capture_game_time_sec,
                );
                if self.obs.is_auto_clip_kills_enabled().await && video_path.is_file() {
                    if let Some(parent_dir) = video_path.parent() {
                        let src = video_path.to_path_buf();
                        let out = parent_dir.to_path_buf();
                        let champ = parsed.champion_name.clone();
                        let events = parsed.timeline_events.clone();
                        tokio::spawn(async move {
                            let _ = ObsBridge::auto_extract_match_highlights(
                                &src,
                                &out,
                                &champ,
                                &events,
                            )
                            .await;
                        });
                    }
                }
            }
        } else if let Some(video_path_str) = recorded_output_path {
            if !bookmarks.is_empty() || sync_offset_sec.is_some() {
                ObsBridge::write_bookmark_manifest(
                    std::path::Path::new(&video_path_str),
                    bookmarks,
                    approx_duration_sec,
                    sync_offset_sec,
                    sync_source,
                    recording_start_ms,
                    capture_game_time_sec,
                );
            }
        }
    }
}
