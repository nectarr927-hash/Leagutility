import type {
  ParsedParticipantSummary,
  ParsedRiotMatch,
  ParsedTimelineEvent,
  TimelineCsPoint,
} from '../../src/shared/riotTypes';
import type {
  RiotAccountResponse,
  RiotMatchSummaryResponse,
  RiotMatchTimelineResponse,
  RiotParticipant,
} from './riotApiClient';

const QUEUE_LABELS: Record<number, { full: string; short: string }> = {
  420: { full: 'Ranked Solo/Duo', short: 'Ranked Solo' },
  440: { full: 'Ranked Flex', short: 'Ranked Flex' },
  400: { full: 'Normal Draft', short: 'Normal Draft' },
  430: { full: 'Normal Blind', short: 'Normal Blind' },
  490: { full: 'Quickplay', short: 'Quickplay' },
  480: { full: 'Swiftplay', short: 'Swiftplay' },
  450: { full: 'ARAM', short: 'ARAM' },
  700: { full: 'Clash', short: 'Clash' },
};

function formatDuration(totalSeconds: number): string {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(sec / 60);
  const s = String(sec % 60).padStart(2, '0');
  return `${m}m ${s}s`;
}

function normalizePatch(gameVersion?: string): string {
  if (!gameVersion) return '14.23';
  const parts = gameVersion.split('.');
  if (parts.length >= 2) return `${parts[0]}.${parts[1]}`;
  return gameVersion;
}

function getTotalCs(p: RiotParticipant): number {
  return (p.totalMinionsKilled ?? 0) + (p.neutralMinionsKilled ?? 0);
}

function computeUiScore(
  p: RiotParticipant,
  csPerMin: number,
  kpPct: number
): number {
  const kda = (p.kills + p.assists) / Math.max(1, p.deaths);
  const raw = 4.2 + Math.min(3.2, kda * 0.42) + Math.min(1.6, csPerMin * 0.16) + Math.min(1.0, kpPct / 75);
  return Number(Math.min(10, Math.max(3.5, raw)).toFixed(1));
}

function findLaneOpponent(
  player: RiotParticipant,
  participants: RiotParticipant[]
): RiotParticipant | null {
  const pos = (player.teamPosition || player.individualPosition || '').toUpperCase();
  if (pos && pos !== 'INVALID') {
    const exactMatch = participants.find(
      (p) =>
        p.teamId !== player.teamId &&
        (p.teamPosition || p.individualPosition || '').toUpperCase() === pos
    );
    if (exactMatch) return exactMatch;
  }

  // Fallback: match by participant index order on opposite team
  const oppositeTeam = participants.filter((p) => p.teamId !== player.teamId);
  return oppositeTeam[0] ?? null;
}

export function parseRiotMatchData(
  account: RiotAccountResponse,
  summary: RiotMatchSummaryResponse,
  timeline: RiotMatchTimelineResponse
): ParsedRiotMatch {
  const { info, metadata } = summary;
  const participants = info.participants || [];
  const player = participants.find((p) => p.puuid === account.puuid);

  if (!player) {
    throw new Error('Could not locate the player inside the fetched Riot match summary.');
  }

  const opponent = findLaneOpponent(player, participants);
  const durationSec = Math.max(1, info.gameDuration ?? 1);
  const durationMin = durationSec / 60;

  const totalCs = getTotalCs(player);
  const csPerMin = Number((totalCs / durationMin).toFixed(1));

  const opponentTotalCs = opponent ? getTotalCs(opponent) : 0;
  const opponentCsPerMin = opponent
    ? Number((opponentTotalCs / durationMin).toFixed(1))
    : 0;

  const teamKillsPlayer = participants
    .filter((p) => p.teamId === player.teamId)
    .reduce((sum, p) => sum + p.kills, 0);

  const teamKillsBlue = participants
    .filter((p) => p.teamId === 100)
    .reduce((sum, p) => sum + p.kills, 0);
  const teamKillsRed = participants
    .filter((p) => p.teamId === 200)
    .reduce((sum, p) => sum + p.kills, 0);

  const kpPct =
    typeof player.challenges?.killParticipation === 'number'
      ? Math.round(player.challenges.killParticipation * 100)
      : teamKillsPlayer > 0
        ? Math.round(((player.kills + player.assists) / teamKillsPlayer) * 100)
        : 0;

  const frames = timeline?.info?.frames ?? [];
  const playerKey = String(player.participantId);
  const opponentKey = opponent ? String(opponent.participantId) : null;

  // Step 3: Sample every 3rd frame (index 3, 6, 9, 12...) for 3-minute CS comparison
  const timelineCsComparison: TimelineCsPoint[] = [];
  for (let idx = 3; idx < frames.length; idx += 3) {
    const frame = frames[idx];
    const pFrame = frame?.participantFrames?.[playerKey];
    if (!pFrame) continue;

    const playerCs = (pFrame.minionsKilled ?? 0) + (pFrame.jungleMinionsKilled ?? 0);
    const oFrame = opponentKey ? frame?.participantFrames?.[opponentKey] : undefined;
    const opponentCs = oFrame
      ? (oFrame.minionsKilled ?? 0) + (oFrame.jungleMinionsKilled ?? 0)
      : 0;

    timelineCsComparison.push({
      minute: idx,
      playerCs,
      opponentCs,
      diff: playerCs - opponentCs,
    });
  }

  // Parse real kill, death, and major objective events from timeline frames
  const participantById = new Map<number, RiotParticipant>();
  for (const p of participants) {
    participantById.set(p.participantId, p);
  }

  const timelineEvents: ParsedTimelineEvent[] = [];
  for (const frame of frames) {
    const evs = frame?.events ?? [];
    for (const ev of evs) {
      const tsMs = typeof ev.timestamp === 'number' ? ev.timestamp : 0;
      const seconds = Math.max(0, Math.floor(tsMs / 1000));
      const mm = String(Math.floor(seconds / 60)).padStart(2, '0');
      const ss = String(seconds % 60).padStart(2, '0');

      if (ev.type === 'CHAMPION_KILL') {
        const isKiller = ev.killerId === player.participantId;
        const isAssist = Array.isArray(ev.assistingParticipantIds) && ev.assistingParticipantIds.includes(player.participantId);
        const isVictim = ev.victimId === player.participantId;
        if (!isKiller && !isAssist && !isVictim) continue;

        const killerChamp = ev.killerId ? participantById.get(ev.killerId)?.championName ?? 'Enemy' : 'Execution';
        const victimChamp = ev.victimId ? participantById.get(ev.victimId)?.championName ?? 'Enemy' : 'Enemy';

        if (isVictim) {
          timelineEvents.push({
            id: `${metadata.matchId}-d-${tsMs}`,
            timestampMs: tsMs,
            seconds,
            category: 'deaths',
            shortLabel: `${mm}:${ss} Death`,
            label: `Died to ${killerChamp} at ${mm}:${ss}`,
          });
        } else {
          timelineEvents.push({
            id: `${metadata.matchId}-k-${tsMs}`,
            timestampMs: tsMs,
            seconds,
            category: 'kills',
            shortLabel: isKiller ? `${mm}:${ss} Kill` : `${mm}:${ss} Assist`,
            label: isKiller
              ? `Eliminated ${victimChamp} at ${mm}:${ss}`
              : `Assisted vs ${victimChamp} at ${mm}:${ss}`,
          });
        }
      } else if (ev.type === 'ELITE_MONSTER_KILL') {
        const mt = (ev.monsterType || '').toUpperCase();
        const isAlly = ev.killerTeamId === player.teamId;
        const teamLabel = isAlly ? 'Ally' : 'Enemy';
        if (mt === 'BARON_NASHOR') {
          timelineEvents.push({
            id: `${metadata.matchId}-baron-${tsMs}`,
            timestampMs: tsMs,
            seconds,
            category: 'baron',
            shortLabel: `${mm}:${ss} Baron`,
            label: `${teamLabel} Baron Nashor at ${mm}:${ss}`,
          });
        } else if (mt === 'DRAGON') {
          const sub = ev.monsterSubType ? ev.monsterSubType.replace('_DRAGON', '').replace(/_/g, ' ') : 'Dragon';
          timelineEvents.push({
            id: `${metadata.matchId}-drake-${tsMs}`,
            timestampMs: tsMs,
            seconds,
            category: 'dragon',
            shortLabel: `${mm}:${ss} Drake`,
            label: `${teamLabel} ${sub} Dragon at ${mm}:${ss}`,
          });
        } else if (mt === 'RIFTHERALD') {
          timelineEvents.push({
            id: `${metadata.matchId}-herald-${tsMs}`,
            timestampMs: tsMs,
            seconds,
            category: 'herald',
            shortLabel: `${mm}:${ss} Herald`,
            label: `${teamLabel} Rift Herald at ${mm}:${ss}`,
          });
        } else if (mt === 'HORDE') {
          timelineEvents.push({
            id: `${metadata.matchId}-grub-${tsMs}`,
            timestampMs: tsMs,
            seconds,
            category: 'grubs',
            shortLabel: `${mm}:${ss} Grubs`,
            label: `${teamLabel} Voidgrub at ${mm}:${ss}`,
          });
        }
      }
    }
  }

  // Extract full-game series for telemetry graphs
  const goldSeries: number[] = [];
  const csSeries: number[] = [];
  const xpSeries: number[] = [];
  for (const frame of frames) {
    const pf = frame?.participantFrames?.[playerKey];
    if (!pf) continue;
    const of = opponentKey ? frame?.participantFrames?.[opponentKey] : undefined;
    goldSeries.push((pf.totalGold ?? 0) - (of?.totalGold ?? 0));
    csSeries.push((pf.minionsKilled ?? 0) + (pf.jungleMinionsKilled ?? 0));
    xpSeries.push((pf.xp ?? 0) - (of?.xp ?? 0));
  }

  const queueMeta = QUEUE_LABELS[info.queueId] ?? {
    full: 'Custom / Other',
    short: 'Other',
  };

  const pos = (player.teamPosition || player.individualPosition || 'UNKNOWN').toUpperCase();
  const roleMap: Record<string, ParsedRiotMatch['roleLabel']> = {
    TOP: 'Top',
    JUNGLE: 'Jungle',
    MIDDLE: 'Mid',
    BOTTOM: 'Bot',
    UTILITY: 'Support',
  };
  const roleLabel: ParsedRiotMatch['roleLabel'] = roleMap[pos] ?? 'Fill';

  const itemIds = [
    player.item0,
    player.item1,
    player.item2,
    player.item3,
    player.item4,
    player.item5,
  ].filter((id): id is number => typeof id === 'number' && id > 0);

  const itemNames = itemIds.map((id) => `Item #${id}`);

  const parsedParticipants: ParsedParticipantSummary[] = participants.map((p) => ({
    participantId: p.participantId,
    puuid: p.puuid,
    teamId: p.teamId,
    championName: p.championName,
    riotIdGameName: p.riotIdGameName || p.summonerName || p.championName,
    riotIdTagLine: p.riotIdTagline || '',
    teamPosition: p.teamPosition || p.individualPosition || 'UNKNOWN',
    kills: p.kills,
    deaths: p.deaths,
    assists: p.assists,
    totalDamageDealtToChampions: p.totalDamageDealtToChampions ?? 0,
    totalCs: getTotalCs(p),
    goldEarned: p.goldEarned ?? 0,
    visionScore: p.visionScore ?? 0,
    win: Boolean(p.win),
    isPlayer: p.puuid === account.puuid,
  }));

  return {
    matchId: metadata.matchId,
    queueId: info.queueId,
    queueLabel: queueMeta.full,
    queueShort: queueMeta.short,
    gameDurationSec: durationSec,
    gameDurationLabel: formatDuration(durationSec),
    gameStartTimestamp:
      info.gameStartTimestamp ??
      (info.gameEndTimestamp ? info.gameEndTimestamp - durationSec * 1000 : undefined),
    gameEndTimestamp: info.gameEndTimestamp ?? Date.now(),
    patch: normalizePatch(info.gameVersion),
    gameName: account.gameName,
    tagLine: account.tagLine,
    puuid: account.puuid,
    participantId: player.participantId,
    opponentParticipantId: opponent ? opponent.participantId : null,
    teamPosition: pos,
    roleLabel,
    championName: player.championName,
    opponentChampionName: opponent ? opponent.championName : 'Opponent',
    opponentKda: opponent
      ? `${opponent.kills}/${opponent.deaths}/${opponent.assists}`
      : '0/0/0',
    result: player.win ? 'Victory' : 'Defeat',
    kills: player.kills,
    deaths: player.deaths,
    assists: player.assists,
    totalCs,
    csPerMin,
    opponentTotalCs,
    opponentCsPerMin,
    goldEarned: player.goldEarned ?? 0,
    opponentGoldEarned: opponent?.goldEarned ?? 0,
    damageDealt: player.totalDamageDealtToChampions ?? 0,
    opponentDamageDealt: opponent?.totalDamageDealtToChampions ?? 0,
    visionScore: player.visionScore ?? 0,
    opponentVisionScore: opponent?.visionScore ?? 0,
    killParticipationPct: kpPct,
    score: computeUiScore(player, csPerMin, kpPct),
    itemIds,
    itemNames,
    teamKillsBlue,
    teamKillsRed,
    participants: parsedParticipants,
    timelineCsComparison,
    timelineEvents,
    goldSeries,
    csSeries,
    xpSeries,
  };
}
