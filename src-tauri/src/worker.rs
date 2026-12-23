use std::sync::Arc;
use std::time::Duration;

use chrono::Utc;
use reqwest::Client;
use serde::Deserialize;
use tokio::sync::Mutex;

use crate::match_parser::parse_riot_match_data;
use crate::models::{
    ParsedRiotMatch, RecentMatchesResponse, RiotIdParts, RiotSummonerProfile, WorkerState,
    WorkerStatus,
};
use crate::obs_bridge::ObsBridge;
use crate::riot_client::{RIOT_ROUTING_HOST, RiotApiClient, RiotApiError};

const LIVE_CLIENT_URL: &str = "https://127.0.0.1:2999/liveclientdata/activeplayer";
const POLL_INTERVAL_MS: u64 = 5000;
const POST_GAME_WAIT_MS: u64 = 8000;

#[derive(Debug, Deserialize)]
struct ActivePlayerPayload {
    #[serde(rename = "riotId")]
    riot_id: Option<String>,
    #[serde(rename = "riotIdGameName")]
    riot_id_game_name: Option<String>,
    #[serde(rename = "riotIdTagLine")]
    riot_id_tag_line: Option<String>,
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
    live_bookmarks: Vec<u64>,
}

#[derive(Clone)]
pub struct RiotMatchWorker {
    riot: RiotApiClient,
    obs: ObsBridge,
    live_http: Client,
    inner: Arc<Mutex<WorkerInner>>,
}

impl RiotMatchWorker {
    pub fn new(riot: RiotApiClient, obs: ObsBridge) -> Self {
        // Dedicated loopback-only client for League's self-signed localhost port 2999.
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
                live_bookmarks: Vec::new(),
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
                    Some(riot_id) => {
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
                                guard.live_bookmarks.clear();
                            }
                        }

                        if first_frame && this.obs.is_auto_record_enabled().await {
                            let obs = this.obs.clone();
                            tokio::spawn(async move {
                                let _ = obs.start_recording().await;
                            });
                        }
                    }
                    None => {
                        if was_in_game {
                            was_in_game = false;
                            if this.obs.is_recording().await {
                                let _ = this.obs.stop_recording().await;
                            }

                            if let Some(riot_id) = last_seen_id.clone() {
                                let wait_secs = (POST_GAME_WAIT_MS / 1000).max(1);
                                for remaining in (1..=wait_secs).rev() {
                                    if !this.inner.lock().await.running {
                                        break;
                                    }
                                    {
                                        let mut guard = this.inner.lock().await;
                                        guard.state = WorkerState::WaitingPostGame;
                                        guard.post_game_countdown_sec = Some(remaining);
                                        guard.last_updated = Utc::now().to_rfc3339();
                                    }
                                    tokio::time::sleep(Duration::from_secs(1)).await;
                                }

                                if this.inner.lock().await.running {
                                    this.handle_match_finished(riot_id).await;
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

    async fn probe_active_player(&self) -> Option<RiotIdParts> {
        let res = self.live_http.get(LIVE_CLIENT_URL).send().await.ok()?;
        if !res.status().is_success() {
            return None;
        }
        let body = res.json::<ActivePlayerPayload>().await.ok()?;
        if let (Some(g), Some(t)) = (body.riot_id_game_name, body.riot_id_tag_line) {
            let g = g.trim();
            let t = t.trim();
            if !g.is_empty() && !t.is_empty() {
                return Some(RiotIdParts::new(g.to_string(), t.to_string()));
            }
        }
        if let Some(raw) = body.riot_id {
            if let Some((g, t)) = raw.rsplit_once('#') {
                let g = g.trim();
                let t = t.trim();
                if !g.is_empty() && !t.is_empty() {
                    return Some(RiotIdParts::new(g.to_string(), t.to_string()));
                }
            }
        }
        None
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
            let ids = self.riot.get_recent_match_ids(&account.puuid, 1).await?;
            let match_id = &ids[0];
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
                self.riot.get_recent_match_ids(&account.puuid, count),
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
        let start = guard.match_start_ms?;
        let offset = ((Utc::now().timestamp_millis() - start) / 1000).max(0) as u64;
        if !guard.live_bookmarks.contains(&offset) {
            guard.live_bookmarks.push(offset);
        }
        Some(offset)
    }

    async fn handle_match_finished(&self, riot_id: RiotIdParts) {
        if self.inner.lock().await.fetch_in_flight {
            return;
        }
        if let Ok(parsed) = self
            .lookup_latest_match(&riot_id.game_name, &riot_id.tag_line)
            .await
        {
            let bookmarks = {
                let mut guard = self.inner.lock().await;
                guard.last_match_id = Some(parsed.match_id.clone());
                guard.latest_parsed_match = Some(parsed.clone());
                guard.match_start_ms = None;
                std::mem::take(&mut guard.live_bookmarks)
            };

            if let Some(video_path_str) = self.obs.last_output_path().await {
                ObsBridge::write_recording_manifest(
                    std::path::Path::new(&video_path_str),
                    &parsed,
                    bookmarks,
                );
            }
        }
    }
}
