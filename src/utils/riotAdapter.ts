import type { ParsedRiotMatch } from '../shared/riotTypes';
import type { GraphSeries, MatchRecord, ScoreboardEntry } from '../types';

function pickIconForChamp(name: string): string {
  const n = name.toLowerCase();
  if (n.includes('jhin')) return 'crosshair';
  if (n.includes('kai')) return 'zap';
  if (n.includes('vayne') || n.includes('cait')) return 'target';
  if (n.includes('lucian') || n.includes('brand')) return 'flame';
  if (n.includes('ezreal') || n.includes('jinx') || n.includes('ahri')) return 'sparkles';
  if (n.includes('naut') || n.includes('thresh') || n.includes('pyke')) return 'anchor';
  if (n.includes('lux') || n.includes('leona')) return 'sun';
  if (n.includes('diana') || n.includes('nocturne') || n.includes('nami')) return 'moon';
  if (n.includes('ornn') || n.includes('pantheon') || n.includes('malph')) return 'shield';
  return 'swords';
}

function formatK(val: number): string {
  return val >= 1000 ? `${(val / 1000).toFixed(1)}k` : String(val);
}

function buildGraphSeries(
  values: number[],
  delta: string,
  peak: string,
  relativeZero: boolean
): GraphSeries {
  if (values.length < 2) {
    return {
      delta,
      peak,
      line: 'M0 60 L600 60',
      area: 'M0 60 L600 60 L600 60 Z',
      dotX: 300,
      dotY: 60,
    };
  }

  const minVal = relativeZero ? Math.min(0, ...values) : 0;
  const maxVal = Math.max(relativeZero ? 1 : 10, ...values);
  const span = Math.max(1, maxVal - minVal);

  const coords = values.map((v, i) => {
    const x = Math.round((i / (values.length - 1)) * 600);
    const norm = (v - minVal) / span;
    const y = Math.round(60 - norm * 48);
    return { x, y };
  });

  const line = coords
    .map((pt, idx) => `${idx === 0 ? 'M' : 'L'}${pt.x} ${pt.y}`)
    .join(' ');
  const area = `${line} L600 60 L0 60 Z`;
  const mid = coords[Math.floor(coords.length / 2)] ?? coords[0];

  return { delta, peak, line, area, dotX: mid.x, dotY: mid.y };
}

function formatRiotId(gameName?: string, tagLine?: string): string {
  const name = (gameName ?? '').trim();
  const tag = (tagLine ?? '').trim();
  if (!name) return '';
  return tag ? `${name}#${tag}` : name;
}

function formatTimeAgo(timestampMs?: number): string {
  if (!timestampMs || !Number.isFinite(timestampMs)) return 'Synced';
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  const diffMonths = Math.floor(diffDays / 30);
  return `${diffMonths}mo ago`;
}

function buildRadarPoints(parsed: ParsedRiotMatch): string {
  const mins = Math.max(1, parsed.gameDurationSec / 60);
  const dpm = parsed.damageDealt / mins;
  const gpm = parsed.goldEarned / mins;
  const deathsPerMin = parsed.deaths / mins;
  const clampNorm = (val: number) => Math.min(1, Math.max(0.18, val));

  // Axes aligned with MatchReplay outer hexagon centered at (105, 76):
  // Damage (top), Survive (top-right), Gold (bottom-right), Vision (bottom-left), CS (top-left)
  const scores = [
    clampNorm(dpm / 900),
    clampNorm(1 - deathsPerMin / 0.45),
    clampNorm(gpm / 500),
    clampNorm(parsed.visionScore / (mins * 1.4)),
    clampNorm(parsed.csPerMin / 8.5),
  ];
  const vertices: ReadonlyArray<readonly [number, number]> = [
    [105, 20],
    [162, 56],
    [140, 122],
    [70, 122],
    [48, 56],
  ];
  const cx = 105;
  const cy = 76;
  return vertices
    .map(([vx, vy], i) => {
      const t = scores[i];
      const px = Math.round(cx + (vx - cx) * t);
      const py = Math.round(cy + (vy - cy) * t);
      return `${px},${py}`;
    })
    .join(' ');
}

export function adaptParsedRiotMatch(parsed: ParsedRiotMatch): MatchRecord {
  const toEntry = (p: ParsedRiotMatch['participants'][number]): ScoreboardEntry => ({
    champion: p.isPlayer ? `${p.championName} (You)` : p.championName,
    summonerId: formatRiotId(p.riotIdGameName, p.riotIdTagLine),
    iconKey: pickIconForChamp(p.championName),
    kda: `${p.kills}/${p.deaths}/${p.assists}`,
    damage: formatK(p.totalDamageDealtToChampions),
    isPlayer: p.isPlayer,
  });

  const blueTeam = parsed.participants.filter((p) => p.teamId === 100).map(toEntry);
  const redTeam = parsed.participants.filter((p) => p.teamId === 200).map(toEntry);
  const opponentParticipant = parsed.opponentParticipantId
    ? parsed.participants.find((p) => p.participantId === parsed.opponentParticipantId)
    : undefined;

  const goldDiffFinal =
    parsed.goldSeries.length > 0
      ? parsed.goldSeries[parsed.goldSeries.length - 1]
      : parsed.goldEarned - parsed.opponentGoldEarned;
  const goldPeak =
    parsed.goldSeries.length > 0 ? Math.max(...parsed.goldSeries) : goldDiffFinal;
  const csDiff = parsed.totalCs - parsed.opponentTotalCs;
  const xpFinal =
    parsed.xpSeries.length > 0 ? parsed.xpSeries[parsed.xpSeries.length - 1] : 0;

  const dateLabel = new Date(parsed.gameEndTimestamp).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });

  const lastThreeMin = parsed.timelineCsComparison[parsed.timelineCsComparison.length - 1];

  return {
    id: parsed.matchId,
    queue: parsed.queueLabel,
    queueShort: parsed.queueShort,
    queueKey: parsed.queueId === 440 ? 'flex' : parsed.queueId === 420 ? 'solo' : 'other',
    role: parsed.roleLabel,
    result: parsed.result,
    timeAgo: formatTimeAgo(parsed.gameEndTimestamp),
    recordedDate: dateLabel,
    gameStartTimestamp:
      parsed.gameStartTimestamp ??
      (parsed.gameEndTimestamp && parsed.gameDurationSec
        ? parsed.gameEndTimestamp - parsed.gameDurationSec * 1000
        : undefined),
    gameEndTimestamp: parsed.gameEndTimestamp,
    patch: parsed.patch,
    duration: parsed.gameDurationLabel,
    durationSeconds: parsed.gameDurationSec,
    champion: parsed.championName,
    championIconKey: pickIconForChamp(parsed.championName),
    summoner: `${parsed.gameName}#${parsed.tagLine}`,
    rank: parsed.queueShort,
    kills: parsed.kills,
    deaths: parsed.deaths,
    assists: parsed.assists,
    cs: parsed.totalCs,
    csPerMin: parsed.csPerMin,
    gold: formatK(parsed.goldEarned),
    goldEarned: parsed.goldEarned,
    damageDealt: parsed.damageDealt,
    kp: `${parsed.killParticipationPct}%`,
    vision: parsed.visionScore,
    buildSummary:
      parsed.itemNames.length > 0
        ? parsed.itemNames.slice(0, 3).join(' · ')
        : 'No completed items',
    opponent: parsed.opponentChampionName,
    opponentSummoner: opponentParticipant
      ? formatRiotId(opponentParticipant.riotIdGameName, opponentParticipant.riotIdTagLine)
      : undefined,
    opponentIconKey: pickIconForChamp(parsed.opponentChampionName),
    opponentKda: parsed.opponentKda,
    score: parsed.score,
    scoreHud: `${parsed.teamKillsBlue} vs ${parsed.teamKillsRed} · ${parsed.kills}/${parsed.deaths}/${parsed.assists} · ${parsed.totalCs} CS`,
    winrateSummary: `${parsed.csPerMin.toFixed(1)} CS/m`,
    clipTitle: `${parsed.championName} · ${parsed.kills}/${parsed.deaths}/${parsed.assists} Highlight`,
    clipInPct: 35,
    clipOutPct: 75,
    source: 'riot',
    participantId: parsed.participantId,
    opponentParticipantId: parsed.opponentParticipantId,
    teamPosition: parsed.teamPosition,
    timelineCsComparison: parsed.timelineCsComparison,
    itemIds: parsed.itemIds ?? [],
    events:
      parsed.timelineEvents && parsed.timelineEvents.length > 0
        ? parsed.timelineEvents.map((ev) => {
            const exactSec = ev.timestampMs > 0 ? ev.timestampMs / 1000 : ev.seconds;
            const totalMin = Math.floor(exactSec / 60);
            const remSec = Math.floor(exactSec % 60);
            const pct = Math.min(
              100,
              Math.max(0, (exactSec / Math.max(1, parsed.gameDurationSec)) * 100)
            );
            return {
              id: ev.id,
              time: `${String(totalMin).padStart(2, '0')}:${String(remSec).padStart(2, '0')}`,
              seconds: exactSec,
              timestampMs: ev.timestampMs,
              pct,
              category: ev.category,
              shortLabel: ev.shortLabel,
              label: ev.label,
            };
          })
        : parsed.timelineCsComparison.map((pt) => {
            const exactSec = pt.minute * 60;
            return {
              id: `${parsed.matchId}-cs-${pt.minute}`,
              time: `${String(pt.minute).padStart(2, '0')}:00`,
              seconds: exactSec,
              timestampMs: exactSec * 1000,
              pct: Math.min(
                100,
                Math.max(0, (exactSec / Math.max(1, parsed.gameDurationSec)) * 100)
              ),
              category: 'bookmark' as const,
              shortLabel: `${String(pt.minute).padStart(2, '0')}:00 CS`,
              label: `${pt.minute}m CS: ${pt.playerCs} vs ${pt.opponentCs} (${pt.diff >= 0 ? '+' : ''}${pt.diff})`,
            };
          }),
    blueTeam,
    redTeam,
    matchup: [
      { metric: 'CS', player: String(parsed.totalCs), opponent: String(parsed.opponentTotalCs) },
      { metric: 'CS/min', player: parsed.csPerMin.toFixed(1), opponent: parsed.opponentCsPerMin.toFixed(1) },
      { metric: 'Gold', player: formatK(parsed.goldEarned), opponent: formatK(parsed.opponentGoldEarned) },
      { metric: 'Damage', player: formatK(parsed.damageDealt), opponent: formatK(parsed.opponentDamageDealt) },
      { metric: 'Vision', player: String(parsed.visionScore), opponent: String(parsed.opponentVisionScore) },
    ],
    items: (parsed.itemIds ?? []).map((itemId, i) => ({
      time: `Slot ${i + 1}`,
      name: parsed.itemNames[i] ?? `Item #${itemId}`,
      itemId,
    })),
    radarPoints: buildRadarPoints(parsed),
    graphs: {
      gold: buildGraphSeries(
        parsed.goldSeries,
        `${goldDiffFinal >= 0 ? '+' : ''}${formatK(goldDiffFinal)} lane gold diff`,
        `Peak ${goldPeak >= 0 ? '+' : ''}${formatK(goldPeak)}`,
        true
      ),
      cs: buildGraphSeries(
        parsed.csSeries,
        `${parsed.totalCs} CS (${parsed.csPerMin.toFixed(1)}/min)`,
        `${csDiff >= 0 ? '+' : ''}${csDiff} CS vs ${parsed.opponentChampionName}`,
        false
      ),
      xp: buildGraphSeries(
        parsed.xpSeries,
        `${xpFinal >= 0 ? '+' : ''}${xpFinal} XP diff`,
        lastThreeMin ? `${lastThreeMin.minute}m CS: ${lastThreeMin.playerCs}` : 'Timeline synced',
        true
      ),
      apm: buildGraphSeries(
        parsed.csSeries.map((v, i) => (i > 0 ? Math.max(0, v - parsed.csSeries[i - 1]) * 18 : 0)),
        'CS pace estimate',
        `${parsed.csPerMin.toFixed(1)} avg CS/min`,
        false
      ),
    },
  };
}
