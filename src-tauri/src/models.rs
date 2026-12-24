use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum WorkerState {
    Stopped,
    Idle,
    InGame,
    WaitingPostGame,
    Fetching,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RiotIdParts {
    pub game_name: String,
    pub tag_line: String,
    pub full: String,
}

impl RiotIdParts {
    pub fn new(game_name: String, tag_line: String) -> Self {
        let full = format!("{game_name}#{tag_line}");
        Self {
            game_name,
            tag_line,
            full,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineCsPoint {
    pub minute: usize,
    pub player_cs: i64,
    pub opponent_cs: i64,
    pub diff: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedTimelineEvent {
    pub id: String,
    pub timestamp_ms: i64,
    pub seconds: i64,
    pub category: String,
    pub short_label: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RankedQueueSnapshot {
    pub queue_type: String,
    pub tier: String,
    pub rank: String,
    pub league_points: i64,
    pub wins: i64,
    pub losses: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedParticipantSummary {
    pub participant_id: i64,
    pub puuid: String,
    pub team_id: i64,
    pub champion_name: String,
    pub riot_id_game_name: String,
    pub riot_id_tag_line: String,
    pub team_position: String,
    pub kills: i64,
    pub deaths: i64,
    pub assists: i64,
    pub total_damage_dealt_to_champions: i64,
    pub total_cs: i64,
    pub gold_earned: i64,
    pub vision_score: i64,
    pub win: bool,
    pub is_player: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedRiotMatch {
    pub match_id: String,
    pub queue_id: i64,
    pub queue_label: String,
    pub queue_short: String,
    pub game_duration_sec: i64,
    pub game_duration_label: String,
    #[serde(default)]
    pub game_start_timestamp: Option<i64>,
    pub game_end_timestamp: i64,
    pub patch: String,
    pub game_name: String,
    pub tag_line: String,
    pub puuid: String,
    pub participant_id: i64,
    pub opponent_participant_id: Option<i64>,
    pub team_position: String,
    pub role_label: String,
    pub champion_name: String,
    pub opponent_champion_name: String,
    pub opponent_kda: String,
    pub result: String,
    pub kills: i64,
    pub deaths: i64,
    pub assists: i64,
    pub total_cs: i64,
    pub cs_per_min: f64,
    pub opponent_total_cs: i64,
    pub opponent_cs_per_min: f64,
    pub gold_earned: i64,
    pub opponent_gold_earned: i64,
    pub damage_dealt: i64,
    pub opponent_damage_dealt: i64,
    pub vision_score: i64,
    pub opponent_vision_score: i64,
    pub kill_participation_pct: i64,
    pub score: f64,
    pub item_ids: Vec<i64>,
    pub item_names: Vec<String>,
    pub team_kills_blue: i64,
    pub team_kills_red: i64,
    pub participants: Vec<ParsedParticipantSummary>,
    pub timeline_cs_comparison: Vec<TimelineCsPoint>,
    pub timeline_events: Vec<ParsedTimelineEvent>,
    pub gold_series: Vec<i64>,
    pub cs_series: Vec<i64>,
    pub xp_series: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RiotSummonerProfile {
    pub game_name: String,
    pub tag_line: String,
    pub puuid: String,
    pub profile_icon_id: i64,
    pub summoner_level: i64,
    pub platform: String,
    pub ranked_solo: Option<RankedQueueSnapshot>,
    pub ranked_flex: Option<RankedQueueSnapshot>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingMatchManifest {
    pub match_id: String,
    pub queue: String,
    pub champion: String,
    pub result: String,
    pub kda: String,
    pub cs: i64,
    pub duration_sec: i64,
    pub events: Vec<ParsedTimelineEvent>,
    pub bookmarks: Vec<u64>,
    #[serde(default)]
    pub sync_offset_sec: Option<f64>,
    #[serde(default)]
    pub sync_source: Option<String>,
    #[serde(default)]
    pub recording_start_ms: Option<i64>,
    #[serde(default)]
    pub capture_game_time_sec: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObsRecordingFile {
    pub name: String,
    pub size_bytes: u64,
    pub modified_at: i64,
    pub is_clip: bool,
    pub match_id: Option<String>,
    pub champion: Option<String>,
    pub kda: Option<String>,
    pub result: Option<String>,
    pub duration_sec: Option<i64>,
    pub bookmarks: Vec<u64>,
    pub sync_offset_sec: Option<f64>,
    pub sync_source: Option<String>,
    pub recording_start_ms: Option<i64>,
    pub capture_game_time_sec: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopConfigStatus {
    pub api_key_configured: bool,
    pub can_write_api_key: bool,
    pub obs_output_dir: String,
    pub is_tauri: bool,
    pub autostart_enabled: bool,
    pub global_hotkeys_enabled: bool,
    pub hotkey_record: String,
    pub hotkey_bookmark: String,
    pub overlay_enabled: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayStatePayload {
    pub visible: bool,
    pub seq: u64,
    pub kind: String,
    pub title: String,
    pub subtitle: String,
    pub hotkey_record: String,
    pub hotkey_bookmark: String,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayTriggerBody {
    pub kind: Option<String>,
    pub title: Option<String>,
    pub subtitle: Option<String>,
    pub duration_ms: Option<u64>,
    pub force: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopEventItem {
    pub kind: String,
    pub timestamp_ms: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterStatus {
    pub current_version: String,
    pub configured: bool,
    pub status: String,
    pub available_version: Option<String>,
    pub notes: Option<String>,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RiotKeyBody {
    pub api_key: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSettingsBody {
    pub obs_output_dir: Option<String>,
    pub autostart_enabled: Option<bool>,
    pub global_hotkeys_enabled: Option<bool>,
    pub hotkey_record: Option<String>,
    pub hotkey_bookmark: Option<String>,
    pub overlay_enabled: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecorderEngineSettingsBody {
    pub resolution: Option<String>,
    pub fps: Option<String>,
    pub encoder: Option<String>,
    pub capture_mic: Option<bool>,
    pub replay_buffer_sec: Option<u32>,
    pub output_dir: Option<String>,
    pub auto_clip_kills: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipExportBody {
    pub source_name: String,
    pub start_sec: f64,
    pub end_sec: f64,
    pub title: Option<String>,
    pub dir: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObsCaptureDiagnostics {
    pub gpu_encoder: String,
    pub obs_running: bool,
    pub game_audio_active: bool,
    pub game_audio_muted: bool,
    pub mic_active: bool,
    pub mic_muted: bool,
    pub league_running: bool,
    pub league_window_mode: String,
    pub ffmpeg_available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerStatus {
    pub state: WorkerState,
    pub running: bool,
    pub api_key_configured: bool,
    pub routing_cluster: String,
    pub poll_interval_ms: u64,
    pub post_game_wait_ms: u64,
    pub active_riot_id: Option<RiotIdParts>,
    pub last_match_id: Option<String>,
    pub last_error: Option<String>,
    pub last_updated: String,
    pub post_game_countdown_sec: Option<u64>,
    pub latest_parsed_match: Option<ParsedRiotMatch>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObsBridgeStatus {
    pub available: bool,
    pub host: String,
    pub port: u16,
    pub mode: String,
    pub recording: bool,
    pub replay_buffer_active: bool,
    pub auto_record: bool,
    pub engine_installed: bool,
    pub engine_installing: bool,
    pub engine_label: String,
    pub encoder: String,
    pub last_output_path: Option<String>,
    pub last_clip_path: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RiotLookupRequest {
    pub riot_id: Option<String>,
    pub game_name: Option<String>,
    pub tag_line: Option<String>,
    pub count: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentMatchesResponse {
    pub matches: Vec<ParsedRiotMatch>,
    pub profile: Option<RiotSummonerProfile>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiErrorBody {
    pub error: String,
    pub code: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToggleBody {
    pub enabled: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordSendBody {
    pub webhook_url: Option<String>,
    pub content: Option<String>,
    pub title: Option<String>,
    pub description: Option<String>,
}
