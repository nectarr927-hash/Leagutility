use std::collections::HashMap;

use chrono::Utc;

use crate::models::{
    ParsedParticipantSummary, ParsedRiotMatch, ParsedTimelineEvent, TimelineCsPoint,
};
use crate::riot_client::{
    RiotAccountResponse, RiotMatchSummaryResponse, RiotMatchTimelineResponse, RiotParticipant,
};

fn queue_labels(queue_id: i64) -> (&'static str, &'static str) {
    match queue_id {
        420 => ("Ranked Solo/Duo", "Ranked Solo"),
        440 => ("Ranked Flex", "Ranked Flex"),
        400 => ("Normal Draft", "Normal Draft"),
        430 => ("Normal Blind", "Normal Blind"),
        490 => ("Quickplay", "Quickplay"),
        480 => ("Swiftplay", "Swiftplay"),
        450 => ("ARAM", "ARAM"),
        700 => ("Clash", "Clash"),
        _ => ("Custom / Other", "Other"),
    }
}

fn format_duration(total_seconds: i64) -> String {
    let sec = total_seconds.max(0);
    let m = sec / 60;
    let s = sec % 60;
    format!("{m}m {s:02}s")
}

fn normalize_patch(game_version: Option<&str>) -> String {
    let Some(version) = game_version else {
        return "14.23".to_string();
    };
    let parts: Vec<&str> = version.split('.').collect();
    if parts.len() >= 2 {
        format!("{}.{}", parts[0], parts[1])
    } else {
        version.to_string()
    }
}

fn total_cs(p: &RiotParticipant) -> i64 {
    p.total_minions_killed + p.neutral_minions_killed
}

fn round_one(val: f64) -> f64 {
    (val * 10.0).round() / 10.0
}

fn compute_ui_score(p: &RiotParticipant, cs_per_min: f64, kp_pct: i64) -> f64 {
    let kda = (p.kills + p.assists) as f64 / p.deaths.max(1) as f64;
    let raw = 4.2 + (kda * 0.42).min(3.2) + (cs_per_min * 0.16).min(1.6) + (kp_pct as f64 / 75.0).min(1.0);
    round_one(raw.clamp(3.5, 10.0))
}

fn position_of(p: &RiotParticipant) -> String {
    p.team_position
        .as_deref()
        .filter(|s| !s.is_empty())
        .or_else(|| p.individual_position.as_deref().filter(|s| !s.is_empty()))
        .unwrap_or("")
        .to_ascii_uppercase()
}

fn find_lane_opponent<'a>(player: &RiotParticipant, participants: &'a [RiotParticipant]) -> Option<&'a RiotParticipant> {
    let pos = position_of(player);
    if !pos.is_empty() && pos != "INVALID" {
        if let Some(exact) = participants
            .iter()
            .find(|p| p.team_id != player.team_id && position_of(p) == pos)
        {
            return Some(exact);
        }
    }
    participants.iter().find(|p| p.team_id != player.team_id)
}

pub fn parse_riot_match_data(
    account: &RiotAccountResponse,
    summary: &RiotMatchSummaryResponse,
    timeline: &RiotMatchTimelineResponse,
) -> Result<ParsedRiotMatch, String> {
    let participants = &summary.info.participants;
    let player = participants
        .iter()
        .find(|p| p.puuid == account.puuid)
        .ok_or_else(|| "Could not locate the player inside the fetched Riot match summary.".to_string())?;

    let opponent = find_lane_opponent(player, participants);
    let duration_sec = summary.info.game_duration.max(1);
    let duration_min = duration_sec as f64 / 60.0;

    let player_cs = total_cs(player);
    let cs_per_min = round_one(player_cs as f64 / duration_min);

    let opponent_total_cs = opponent.map(total_cs).unwrap_or(0);
    let opponent_cs_per_min = opponent
        .map(|_| round_one(opponent_total_cs as f64 / duration_min))
        .unwrap_or(0.0);

    let team_kills_player: i64 = participants
        .iter()
        .filter(|p| p.team_id == player.team_id)
        .map(|p| p.kills)
        .sum();
    let team_kills_blue: i64 = participants
        .iter()
        .filter(|p| p.team_id == 100)
        .map(|p| p.kills)
        .sum();
    let team_kills_red: i64 = participants
        .iter()
        .filter(|p| p.team_id == 200)
        .map(|p| p.kills)
        .sum();

    let kp_pct = if let Some(kp) = player.challenges.as_ref().and_then(|c| c.kill_participation) {
        (kp * 100.0).round() as i64
    } else if team_kills_player > 0 {
        (((player.kills + player.assists) as f64 / team_kills_player as f64) * 100.0).round() as i64
    } else {
        0
    };

    let frames = &timeline.info.frames;
    let player_key = player.participant_id.to_string();
    let opponent_key = opponent.map(|o| o.participant_id.to_string());

    let mut timeline_cs_comparison = Vec::new();
    let mut idx = 3;
    while idx < frames.len() {
        if let Some(pf) = frames[idx].participant_frames.get(&player_key) {
            let p_cs = pf.minions_killed + pf.jungle_minions_killed;
            let o_cs = opponent_key
                .as_deref()
                .and_then(|k| frames[idx].participant_frames.get(k))
                .map(|of| of.minions_killed + of.jungle_minions_killed)
                .unwrap_or(0);
            timeline_cs_comparison.push(TimelineCsPoint {
                minute: idx,
                player_cs: p_cs,
                opponent_cs: o_cs,
                diff: p_cs - o_cs,
            });
        }
        idx += 3;
    }

    let mut champ_by_id: HashMap<i64, &str> = HashMap::new();
    for p in participants {
        champ_by_id.insert(p.participant_id, p.champion_name.as_str());
    }

    let mut timeline_events = Vec::new();
    for frame in frames {
        for ev in &frame.events {
            let ts_ms = ev.timestamp.max(0);
            let seconds = ts_ms / 1000;
            let mm = seconds / 60;
            let ss = seconds % 60;

            match ev.event_type.as_str() {
                "CHAMPION_KILL" => {
                    let is_killer = ev.killer_id == Some(player.participant_id);
                    let is_assist = ev.assisting_participant_ids.contains(&player.participant_id);
                    let is_victim = ev.victim_id == Some(player.participant_id);
                    if !is_killer && !is_assist && !is_victim {
                        continue;
                    }
                    let killer_champ = ev
                        .killer_id
                        .and_then(|id| champ_by_id.get(&id).copied())
                        .unwrap_or("Execution");
                    let victim_champ = ev
                        .victim_id
                        .and_then(|id| champ_by_id.get(&id).copied())
                        .unwrap_or("Enemy");

                    if is_victim {
                        timeline_events.push(ParsedTimelineEvent {
                            id: format!("{}-d-{ts_ms}", summary.metadata.match_id),
                            timestamp_ms: ts_ms,
                            seconds,
                            category: "deaths".to_string(),
                            short_label: format!("{mm:02}:{ss:02} Death"),
                            label: format!("Died to {killer_champ} at {mm:02}:{ss:02}"),
                        });
                    } else {
                        timeline_events.push(ParsedTimelineEvent {
                            id: format!("{}-k-{ts_ms}", summary.metadata.match_id),
                            timestamp_ms: ts_ms,
                            seconds,
                            category: "kills".to_string(),
                            short_label: if is_killer {
                                format!("{mm:02}:{ss:02} Kill")
                            } else {
                                format!("{mm:02}:{ss:02} Assist")
                            },
                            label: if is_killer {
                                format!("Eliminated {victim_champ} at {mm:02}:{ss:02}")
                            } else {
                                format!("Assisted vs {victim_champ} at {mm:02}:{ss:02}")
                            },
                        });
                    }
                }
                "ELITE_MONSTER_KILL" => {
                    let mt = ev.monster_type.as_deref().unwrap_or("").to_ascii_uppercase();
                    let team_label = if ev.killer_team_id == Some(player.team_id) {
                        "Ally"
                    } else {
                        "Enemy"
                    };
                    match mt.as_str() {
                        "BARON_NASHOR" => timeline_events.push(ParsedTimelineEvent {
                            id: format!("{}-baron-{ts_ms}", summary.metadata.match_id),
                            timestamp_ms: ts_ms,
                            seconds,
                            category: "baron".to_string(),
                            short_label: format!("{mm:02}:{ss:02} Baron"),
                            label: format!("{team_label} Baron Nashor at {mm:02}:{ss:02}"),
                        }),
                        "DRAGON" => {
                            let sub = ev
                                .monster_sub_type
                                .as_deref()
                                .unwrap_or("Dragon")
                                .replace("_DRAGON", "")
                                .replace('_', " ");
                            timeline_events.push(ParsedTimelineEvent {
                                id: format!("{}-drake-{ts_ms}", summary.metadata.match_id),
                                timestamp_ms: ts_ms,
                                seconds,
                                category: "dragon".to_string(),
                                short_label: format!("{mm:02}:{ss:02} Drake"),
                                label: format!("{team_label} {sub} Dragon at {mm:02}:{ss:02}"),
                            });
                        }
                        "RIFTHERALD" => timeline_events.push(ParsedTimelineEvent {
                            id: format!("{}-herald-{ts_ms}", summary.metadata.match_id),
                            timestamp_ms: ts_ms,
                            seconds,
                            category: "herald".to_string(),
                            short_label: format!("{mm:02}:{ss:02} Herald"),
                            label: format!("{team_label} Rift Herald at {mm:02}:{ss:02}"),
                        }),
                        "HORDE" => timeline_events.push(ParsedTimelineEvent {
                            id: format!("{}-grub-{ts_ms}", summary.metadata.match_id),
                            timestamp_ms: ts_ms,
                            seconds,
                            category: "grubs".to_string(),
                            short_label: format!("{mm:02}:{ss:02} Grubs"),
                            label: format!("{team_label} Voidgrub at {mm:02}:{ss:02}"),
                        }),
                        _ => {}
                    }
                }
                _ => {}
            }
        }
    }

    let mut gold_series = Vec::new();
    let mut cs_series = Vec::new();
    let mut xp_series = Vec::new();
    for frame in frames {
        if let Some(pf) = frame.participant_frames.get(&player_key) {
            let of = opponent_key.as_deref().and_then(|k| frame.participant_frames.get(k));
            let o_gold = of.map(|f| f.total_gold).unwrap_or(0);
            let o_xp = of.map(|f| f.xp).unwrap_or(0);
            gold_series.push(pf.total_gold - o_gold);
            cs_series.push(pf.minions_killed + pf.jungle_minions_killed);
            xp_series.push(pf.xp - o_xp);
        }
    }

    let (queue_label, queue_short) = queue_labels(summary.info.queue_id);
    let pos_raw = position_of(player);
    let team_position = if pos_raw.is_empty() || pos_raw == "INVALID" {
        "UNKNOWN".to_string()
    } else {
        pos_raw
    };
    let role_label = match team_position.as_str() {
        "TOP" => "Top",
        "JUNGLE" => "Jungle",
        "MIDDLE" => "Mid",
        "BOTTOM" => "Bot",
        "UTILITY" => "Support",
        _ => "Fill",
    }
    .to_string();

    let item_ids: Vec<i64> = [
        player.item0,
        player.item1,
        player.item2,
        player.item3,
        player.item4,
        player.item5,
    ]
    .into_iter()
    .flatten()
    .filter(|id| *id > 0)
    .collect();

    let item_names: Vec<String> = item_ids.iter().map(|id| format!("Item #{id}")).collect();

    let parsed_participants = participants
        .iter()
        .map(|p| ParsedParticipantSummary {
            participant_id: p.participant_id,
            puuid: p.puuid.clone(),
            team_id: p.team_id,
            champion_name: p.champion_name.clone(),
            riot_id_game_name: p
                .riot_id_game_name
                .clone()
                .or_else(|| p.summoner_name.clone())
                .unwrap_or_else(|| p.champion_name.clone()),
            riot_id_tag_line: p.riot_id_tagline.clone().unwrap_or_default(),
            team_position: {
                let pos = position_of(p);
                if pos.is_empty() {
                    "UNKNOWN".to_string()
                } else {
                    pos
                }
            },
            kills: p.kills,
            deaths: p.deaths,
            assists: p.assists,
            total_damage_dealt_to_champions: p.total_damage_dealt_to_champions,
            total_cs: total_cs(p),
            gold_earned: p.gold_earned,
            vision_score: p.vision_score,
            win: p.win,
            is_player: p.puuid == account.puuid,
        })
        .collect();

    let game_end_ts = summary
        .info
        .game_end_timestamp
        .unwrap_or_else(|| Utc::now().timestamp_millis());
    let game_start_ts = summary
        .info
        .game_start_timestamp
        .or_else(|| Some(game_end_ts - duration_sec * 1000));

    Ok(ParsedRiotMatch {
        match_id: summary.metadata.match_id.clone(),
        queue_id: summary.info.queue_id,
        queue_label: queue_label.to_string(),
        queue_short: queue_short.to_string(),
        game_duration_sec: duration_sec,
        game_duration_label: format_duration(duration_sec),
        game_start_timestamp: game_start_ts,
        game_end_timestamp: game_end_ts,
        patch: normalize_patch(summary.info.game_version.as_deref()),
        game_name: account.game_name.clone(),
        tag_line: account.tag_line.clone(),
        puuid: account.puuid.clone(),
        participant_id: player.participant_id,
        opponent_participant_id: opponent.map(|o| o.participant_id),
        team_position,
        role_label,
        champion_name: player.champion_name.clone(),
        opponent_champion_name: opponent
            .map(|o| o.champion_name.clone())
            .unwrap_or_else(|| "Opponent".to_string()),
        opponent_kda: opponent
            .map(|o| format!("{}/{}/{}", o.kills, o.deaths, o.assists))
            .unwrap_or_else(|| "0/0/0".to_string()),
        result: if player.win {
            "Victory".to_string()
        } else {
            "Defeat".to_string()
        },
        kills: player.kills,
        deaths: player.deaths,
        assists: player.assists,
        total_cs: player_cs,
        cs_per_min,
        opponent_total_cs,
        opponent_cs_per_min,
        gold_earned: player.gold_earned,
        opponent_gold_earned: opponent.map(|o| o.gold_earned).unwrap_or(0),
        damage_dealt: player.total_damage_dealt_to_champions,
        opponent_damage_dealt: opponent.map(|o| o.total_damage_dealt_to_champions).unwrap_or(0),
        vision_score: player.vision_score,
        opponent_vision_score: opponent.map(|o| o.vision_score).unwrap_or(0),
        kill_participation_pct: kp_pct,
        score: compute_ui_score(player, cs_per_min, kp_pct),
        item_ids,
        item_names,
        team_kills_blue,
        team_kills_red,
        participants: parsed_participants,
        timeline_cs_comparison,
        timeline_events,
        gold_series,
        cs_series,
        xp_series,
    })
}
