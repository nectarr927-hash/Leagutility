use std::collections::HashMap;
use std::sync::{Arc, RwLock};
use std::time::Duration;

use reqwest::Client;
use serde::Deserialize;
use serde::de::DeserializeOwned;

use crate::models::RankedQueueSnapshot;

pub const RIOT_ROUTING_HOST: &str = "americas.api.riotgames.com";
const RETRY_DELAY_MS: u64 = 3000;
const REQUEST_TIMEOUT_SECS: u64 = 10;

#[derive(Debug, Clone)]
pub struct RiotApiError {
    pub status: u16,
    pub code: String,
    pub message: String,
}

impl RiotApiError {
    pub fn new(message: impl Into<String>, status: u16, code: impl Into<String>) -> Self {
        Self {
            status,
            code: code.into(),
            message: message.into(),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RiotAccountResponse {
    pub puuid: String,
    pub game_name: String,
    pub tag_line: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RiotChallenges {
    pub kill_participation: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RiotParticipant {
    pub participant_id: i64,
    pub puuid: String,
    pub team_id: i64,
    pub champion_name: String,
    pub riot_id_game_name: Option<String>,
    pub riot_id_tagline: Option<String>,
    pub summoner_name: Option<String>,
    pub team_position: Option<String>,
    pub individual_position: Option<String>,
    pub kills: i64,
    pub deaths: i64,
    pub assists: i64,
    #[serde(default)]
    pub total_minions_killed: i64,
    #[serde(default)]
    pub neutral_minions_killed: i64,
    #[serde(default)]
    pub gold_earned: i64,
    #[serde(default)]
    pub total_damage_dealt_to_champions: i64,
    #[serde(default)]
    pub vision_score: i64,
    #[serde(default)]
    pub win: bool,
    pub item0: Option<i64>,
    pub item1: Option<i64>,
    pub item2: Option<i64>,
    pub item3: Option<i64>,
    pub item4: Option<i64>,
    pub item5: Option<i64>,
    pub challenges: Option<RiotChallenges>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RiotMatchMetadata {
    pub match_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RiotMatchInfo {
    pub queue_id: i64,
    pub game_duration: i64,
    pub game_start_timestamp: Option<i64>,
    pub game_end_timestamp: Option<i64>,
    pub game_version: Option<String>,
    #[serde(default)]
    pub participants: Vec<RiotParticipant>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RiotMatchSummaryResponse {
    pub metadata: RiotMatchMetadata,
    pub info: RiotMatchInfo,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RiotTimelineParticipantFrame {
    #[serde(default)]
    pub minions_killed: i64,
    #[serde(default)]
    pub jungle_minions_killed: i64,
    #[serde(default)]
    pub total_gold: i64,
    #[serde(default)]
    pub xp: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RiotTimelineEvent {
    #[serde(rename = "type")]
    pub event_type: String,
    #[serde(default)]
    pub timestamp: i64,
    pub killer_id: Option<i64>,
    pub victim_id: Option<i64>,
    #[serde(default)]
    pub assisting_participant_ids: Vec<i64>,
    pub monster_type: Option<String>,
    pub monster_sub_type: Option<String>,
    pub killer_team_id: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RiotTimelineFrame {
    #[serde(default)]
    pub participant_frames: HashMap<String, RiotTimelineParticipantFrame>,
    #[serde(default)]
    pub events: Vec<RiotTimelineEvent>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RiotTimelineInfo {
    #[serde(default)]
    pub frames: Vec<RiotTimelineFrame>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RiotMatchTimelineResponse {
    pub info: RiotTimelineInfo,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RiotSummonerV4Response {
    id: Option<String>,
    profile_icon_id: i64,
    summoner_level: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RiotLeagueEntryResponse {
    queue_type: String,
    tier: String,
    rank: String,
    #[serde(default)]
    league_points: i64,
    #[serde(default)]
    wins: i64,
    #[serde(default)]
    losses: i64,
}

#[derive(Debug, Clone)]
pub struct SummonerMeta {
    pub profile_icon_id: i64,
    pub summoner_level: i64,
    pub platform: String,
    pub ranked_solo: Option<RankedQueueSnapshot>,
    pub ranked_flex: Option<RankedQueueSnapshot>,
}

#[derive(Clone)]
pub struct RiotApiClient {
    http: Client,
    api_key: Arc<RwLock<Option<String>>>,
}

impl RiotApiClient {
    pub fn new() -> Self {
        let http = Client::builder()
            .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
            .build()
            .unwrap_or_else(|_| Client::new());
        let initial = std::env::var("RIOT_API_KEY")
            .ok()
            .map(|s| s.trim().trim_matches(|c| c == '"' || c == '\'').trim().to_string())
            .filter(|s| !s.is_empty());
        Self {
            http,
            api_key: Arc::new(RwLock::new(initial)),
        }
    }

    pub fn set_api_key(&self, new_key: String) {
        if let Ok(mut guard) = self.api_key.write() {
            let trimmed = new_key.trim().trim_matches(|c| c == '"' || c == '\'').trim();
            *guard = if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            };
        }
    }

    pub fn is_api_key_configured(&self) -> bool {
        self.read_api_key().is_some()
    }

    fn read_api_key(&self) -> Option<String> {
        self.api_key.read().ok()?.clone()
    }

    fn require_api_key(&self) -> Result<String, RiotApiError> {
        self.read_api_key().ok_or_else(|| {
            RiotApiError::new(
                "RIOT_API_KEY is not configured. Add your Riot developer key in Settings and try again.",
                503,
                "MISSING_API_KEY",
            )
        })
    }

    pub fn validate_riot_id(game_name_raw: &str, tag_line_raw: &str) -> Result<(String, String), RiotApiError> {
        let game_name = game_name_raw.trim();
        let tag_line = tag_line_raw.trim();

        if game_name.is_empty() || game_name.chars().count() > 32 {
            return Err(RiotApiError::new(
                "Enter a valid Riot game name (1-32 characters).",
                400,
                "INVALID_RIOT_ID",
            ));
        }
        if tag_line.is_empty()
            || tag_line.chars().count() > 16
            || !tag_line.chars().all(|c| c.is_ascii_alphanumeric())
        {
            return Err(RiotApiError::new(
                "Enter a valid Riot tag line (letters and numbers, 1-16 characters).",
                400,
                "INVALID_RIOT_ID",
            ));
        }

        Ok((game_name.to_string(), tag_line.to_string()))
    }

    pub fn validate_match_id(match_id: &str) -> Result<String, RiotApiError> {
        let clean = match_id.trim();
        let Some((prefix, digits)) = clean.split_once('_') else {
            return Err(RiotApiError::new(
                "Received an unexpected match ID format from Riot API.",
                502,
                "INVALID_MATCH_ID",
            ));
        };
        if prefix.is_empty()
            || digits.is_empty()
            || !prefix.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
            || !digits.chars().all(|c| c.is_ascii_digit())
        {
            return Err(RiotApiError::new(
                "Received an unexpected match ID format from Riot API.",
                502,
                "INVALID_MATCH_ID",
            ));
        }
        Ok(clean.to_string())
    }

    fn encode_path_segment(input: &str) -> String {
        let mut out = String::with_capacity(input.len());
        for b in input.as_bytes() {
            if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
                out.push(*b as char);
            } else {
                out.push_str(&format!("%{b:02X}"));
            }
        }
        out
    }

    async fn fetch_json<T: DeserializeOwned>(
        &self,
        routing_host: &str,
        path: &str,
        retry_on_not_indexed: bool,
    ) -> Result<T, RiotApiError> {
        let api_key = self.require_api_key()?;
        let url = format!("https://{routing_host}{path}");

        let mut res = self.send_get(&url, &api_key).await?;
        let status = res.status().as_u16();
        if retry_on_not_indexed && (status == 404 || status >= 500) {
            tokio::time::sleep(Duration::from_millis(RETRY_DELAY_MS)).await;
            res = self.send_get(&url, &api_key).await?;
        }

        let final_status = res.status().as_u16();
        if !res.status().is_success() {
            return Err(match final_status {
                401 | 403 => RiotApiError::new(
                    "Riot API rejected the request (invalid or expired RIOT_API_KEY). Update your key in .env.",
                    final_status,
                    "UNAUTHORIZED",
                ),
                404 => RiotApiError::new(
                    format!("No matching Riot account or match was found on {routing_host}."),
                    404,
                    "NOT_FOUND",
                ),
                429 => RiotApiError::new(
                    "Riot API rate limit reached. Wait a few seconds and try again.",
                    429,
                    "RATE_LIMITED",
                ),
                _ => RiotApiError::new(
                    format!("Riot API returned an unexpected status ({final_status})."),
                    final_status,
                    "UPSTREAM_ERROR",
                ),
            });
        }

        res.json::<T>().await.map_err(|_| {
            RiotApiError::new(
                "Received unreadable JSON from Riot API.",
                502,
                "PARSE_ERROR",
            )
        })
    }

    async fn send_get(&self, url: &str, api_key: &str) -> Result<reqwest::Response, RiotApiError> {
        self.http
            .get(url)
            .header("X-Riot-Token", api_key)
            .header("Accept", "application/json")
            .send()
            .await
            .map_err(|err| {
                if err.is_timeout() {
                    RiotApiError::new(
                        "Riot API request timed out. Please try again in a moment.",
                        504,
                        "TIMEOUT",
                    )
                } else {
                    RiotApiError::new(
                        "Could not reach Riot API servers. Check your network connection.",
                        502,
                        "NETWORK_ERROR",
                    )
                }
            })
    }

    fn resolve_platform(tag_line: &str) -> &'static str {
        match tag_line.trim().to_ascii_uppercase().as_str() {
            "NA1" | "NA" => "na1",
            "BR1" | "BR" => "br1",
            "LA1" | "LAN" => "la1",
            "LA2" | "LAS" => "la2",
            "EUW1" | "EUW" => "euw1",
            "EUN1" | "EUNE" => "eun1",
            "TR1" | "TR" => "tr1",
            "RU" => "ru",
            "ME1" => "me1",
            "KR" => "kr",
            "JP1" | "JP" => "jp1",
            "OC1" | "OCE" => "oc1",
            "PH2" | "PH" => "ph2",
            "SG2" | "SG" => "sg2",
            "TH2" | "TH" => "th2",
            "TW2" | "TW" => "tw2",
            "VN2" | "VN" => "vn2",
            _ => "na1",
        }
    }

    fn resolve_account_routing_host(tag_line: &str) -> &'static str {
        match Self::resolve_platform(tag_line) {
            "euw1" | "eun1" | "tr1" | "ru" | "me1" => "europe.api.riotgames.com",
            "kr" | "jp1" | "oc1" | "ph2" | "sg2" | "th2" | "tw2" | "vn2" => {
                "asia.api.riotgames.com"
            }
            _ => "americas.api.riotgames.com",
        }
    }

    fn resolve_match_routing_host_by_platform(platform: &str) -> &'static str {
        match platform.trim().to_ascii_lowercase().as_str() {
            "euw1" | "eun1" | "tr1" | "ru" | "me1" => "europe.api.riotgames.com",
            "kr" | "jp1" => "asia.api.riotgames.com",
            "oc1" | "ph2" | "sg2" | "th2" | "tw2" | "vn2" => "sea.api.riotgames.com",
            _ => "americas.api.riotgames.com",
        }
    }

    fn resolve_match_routing_host_by_match_id(match_id: &str) -> &'static str {
        let prefix = match_id.trim().split('_').next().unwrap_or("na1");
        Self::resolve_match_routing_host_by_platform(prefix)
    }

    pub async fn get_account_by_riot_id(
        &self,
        game_name_raw: &str,
        tag_line_raw: &str,
    ) -> Result<RiotAccountResponse, RiotApiError> {
        let (game_name, tag_line) = Self::validate_riot_id(game_name_raw, tag_line_raw)?;
        let routing_host = Self::resolve_account_routing_host(&tag_line);
        let path = format!(
            "/riot/account/v1/accounts/by-riot-id/{}/{}",
            Self::encode_path_segment(&game_name),
            Self::encode_path_segment(&tag_line)
        );
        self.fetch_json(routing_host, &path, false).await
    }

    pub async fn get_recent_match_ids(
        &self,
        puuid: &str,
        count: i64,
        tag_line: &str,
    ) -> Result<Vec<String>, RiotApiError> {
        let clean = puuid.trim();
        if clean.is_empty() || clean.len() > 128 {
            return Err(RiotApiError::new(
                "Invalid player PUUID received from Riot API.",
                502,
                "INVALID_PUUID",
            ));
        }
        let safe_count = count.clamp(1, 20);
        let routing_host = Self::resolve_match_routing_host_by_platform(Self::resolve_platform(tag_line));
        let path = format!(
            "/lol/match/v5/matches/by-puuid/{}/ids?start=0&count={safe_count}",
            Self::encode_path_segment(clean)
        );
        let ids: Vec<String> = self.fetch_json(routing_host, &path, true).await?;
        if ids.is_empty() {
            return Err(RiotApiError::new(
                format!("No recent matches found for this Riot ID on {routing_host}."),
                404,
                "NO_MATCHES",
            ));
        }
        ids.into_iter().map(|id| Self::validate_match_id(&id)).collect()
    }

    pub async fn get_match_summary(&self, match_id: &str) -> Result<RiotMatchSummaryResponse, RiotApiError> {
        let valid = Self::validate_match_id(match_id)?;
        let routing_host = Self::resolve_match_routing_host_by_match_id(&valid);
        let path = format!("/lol/match/v5/matches/{}", Self::encode_path_segment(&valid));
        self.fetch_json(routing_host, &path, true).await
    }

    pub async fn get_match_timeline(&self, match_id: &str) -> Result<RiotMatchTimelineResponse, RiotApiError> {
        let valid = Self::validate_match_id(match_id)?;
        let routing_host = Self::resolve_match_routing_host_by_match_id(&valid);
        let path = format!("/lol/match/v5/matches/{}/timeline", Self::encode_path_segment(&valid));
        self.fetch_json(routing_host, &path, true).await
    }

    async fn fetch_league_entries(
        &self,
        url: &str,
        api_key: &str,
    ) -> Option<(Option<RankedQueueSnapshot>, Option<RankedQueueSnapshot>)> {
        let res = self.send_get(url, api_key).await.ok()?;
        if !res.status().is_success() {
            return None;
        }
        let entries = res.json::<Vec<RiotLeagueEntryResponse>>().await.ok()?;

        let mut solo = None;
        let mut flex = None;
        for entry in entries {
            let snap = RankedQueueSnapshot {
                queue_type: entry.queue_type.clone(),
                tier: entry.tier,
                rank: entry.rank,
                league_points: entry.league_points,
                wins: entry.wins,
                losses: entry.losses,
            };
            if entry.queue_type == "RANKED_SOLO_5x5" {
                solo = Some(snap);
            } else if entry.queue_type == "RANKED_FLEX_SR" {
                flex = Some(snap);
            }
        }
        Some((solo, flex))
    }

    async fn get_league_entries_by_puuid_or_summoner(
        &self,
        platform: &str,
        puuid: &str,
        summoner_id: Option<&str>,
        api_key: &str,
    ) -> (Option<RankedQueueSnapshot>, Option<RankedQueueSnapshot>) {
        let puuid_url = format!(
            "https://{platform}.api.riotgames.com/lol/league/v4/entries/by-puuid/{}",
            Self::encode_path_segment(puuid.trim())
        );
        if let Some(entries) = self.fetch_league_entries(&puuid_url, api_key).await {
            return entries;
        }
        if let Some(id) = summoner_id.map(str::trim).filter(|s| !s.is_empty()) {
            let id_url = format!(
                "https://{platform}.api.riotgames.com/lol/league/v4/entries/by-summoner/{}",
                Self::encode_path_segment(id)
            );
            if let Some(entries) = self.fetch_league_entries(&id_url, api_key).await {
                return entries;
            }
        }
        (None, None)
    }

    pub async fn get_summoner_profile_by_puuid(&self, puuid: &str, tag_line: &str) -> Option<SummonerMeta> {
        let clean = puuid.trim();
        if clean.is_empty() || clean.len() > 128 {
            return None;
        }
        let platform = Self::resolve_platform(tag_line);
        let api_key = self.read_api_key()?;
        let url = format!(
            "https://{platform}.api.riotgames.com/lol/summoner/v4/summoners/by-puuid/{}",
            Self::encode_path_segment(clean)
        );
        let res = self.send_get(&url, &api_key).await.ok()?;
        if !res.status().is_success() {
            return None;
        }
        let data = res.json::<RiotSummonerV4Response>().await.ok()?;
        let (ranked_solo, ranked_flex) = self
            .get_league_entries_by_puuid_or_summoner(platform, clean, data.id.as_deref(), &api_key)
            .await;
        Some(SummonerMeta {
            profile_icon_id: data.profile_icon_id,
            summoner_level: data.summoner_level,
            platform: platform.to_ascii_uppercase(),
            ranked_solo,
            ranked_flex,
        })
    }
}
