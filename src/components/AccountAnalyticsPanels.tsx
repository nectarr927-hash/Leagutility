import { useMemo, useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  Minus,
  TrendingUp,
} from 'lucide-react';
import type { MatchRecord, RankSnapshot } from '../types';

export type AnalyticsMetricTab = 'kda_wr' | 'cs_gold' | 'dmg_vision' | 'rank_lp';

const TIER_ORDER = [
  'IRON',
  'BRONZE',
  'SILVER',
  'GOLD',
  'PLATINUM',
  'EMERALD',
  'DIAMOND',
  'MASTER',
  'GRANDMASTER',
  'CHALLENGER',
];

const DIV_OFFSET: Record<string, number> = {
  IV: 0,
  III: 100,
  II: 200,
  I: 300,
};

function snapshotAbsoluteLp(s: RankSnapshot): number {
  const tierIdx = Math.max(0, TIER_ORDER.indexOf(s.tier.toUpperCase()));
  if (tierIdx >= 7) {
    // Master+ shares a single continuous LP ladder
    return 7 * 400 + Math.max(0, s.lp);
  }
  const divOffset = DIV_OFFSET[s.rank.toUpperCase()] ?? 0;
  return tierIdx * 400 + divOffset + Math.max(0, Math.min(100, s.lp));
}

function formatTierShort(tier: string, rank: string): string {
  const t = tier ? tier.charAt(0).toUpperCase() + tier.slice(1).toLowerCase() : 'Unranked';
  const upper = tier.toUpperCase();
  if (upper === 'MASTER' || upper === 'GRANDMASTER' || upper === 'CHALLENGER') return t;
  return `${t} ${rank}`.trim();
}

function parseFormattedNumber(raw?: string): number {
  if (!raw) return 0;
  const clean = raw.trim().toLowerCase();
  if (clean.endsWith('k')) {
    const n = parseFloat(clean.slice(0, -1));
    return Number.isFinite(n) ? n * 1000 : 0;
  }
  const n = parseFloat(clean.replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
}

export interface ComputedMatchMetric {
  id: string;
  label: string;
  champion: string;
  date: string;
  win: boolean;
  kda: number;
  kills: number;
  deaths: number;
  assists: number;
  csPerMin: number;
  goldPerMin: number;
  dmgPerMin: number;
  vision: number;
  timestamp: number;
}

export function extractMatchMetrics(matches: MatchRecord[]): ComputedMatchMetric[] {
  // Sort oldest -> newest so charts read left-to-right chronologically
  const sorted = [...matches].sort((a, b) => {
    const ta = a.gameEndTimestamp ?? 0;
    const tb = b.gameEndTimestamp ?? 0;
    if (ta && tb) return ta - tb;
    return 0;
  });
  // If timestamps are absent (e.g. demo matches stored newest-first), preserve oldest->newest order
  const hasTimestamps = sorted.some((m) => (m.gameEndTimestamp ?? 0) > 0);
  const chronological = hasTimestamps ? sorted : [...matches].reverse();

  return chronological.map((m) => {
    const mins = Math.max(1, (m.durationSeconds || 1800) / 60);
    const goldRaw =
      typeof m.goldEarned === 'number' && m.goldEarned > 0
        ? m.goldEarned
        : parseFormattedNumber(m.gold);
    const dmgFromMatchup = m.matchup.find((row) => row.metric.toLowerCase() === 'damage')?.player;
    const dmgRaw =
      typeof m.damageDealt === 'number' && m.damageDealt > 0
        ? m.damageDealt
        : parseFormattedNumber(dmgFromMatchup);
    const kda = (m.kills + m.assists) / Math.max(1, m.deaths);

    return {
      id: m.id,
      label: m.champion,
      champion: m.champion,
      date: m.recordedDate,
      win: m.result === 'Victory',
      kda,
      kills: m.kills,
      deaths: m.deaths,
      assists: m.assists,
      csPerMin: m.csPerMin || m.cs / mins,
      goldPerMin: goldRaw / mins,
      dmgPerMin: dmgRaw / mins,
      vision: m.vision,
      timestamp: m.gameEndTimestamp ?? 0,
    };
  });
}

function buildPolyline(
  values: number[],
  width: number,
  height: number,
  padX: number,
  padY: number,
  minOverride?: number,
  maxOverride?: number
): { points: { x: number; y: number }[]; path: string; area: string; min: number; max: number } {
  const minVal = minOverride !== undefined ? minOverride : Math.min(...values);
  const maxVal = maxOverride !== undefined ? maxOverride : Math.max(...values);
  const span = Math.max(0.001, maxVal - minVal);
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  const points = values.map((val, i) => {
    const x = values.length === 1 ? width / 2 : padX + (i / (values.length - 1)) * innerW;
    const norm = Math.min(1, Math.max(0, (val - minVal) / span));
    const y = padY + innerH - norm * innerH;
    return { x, y };
  });

  const path = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(' ');
  const baseY = padY + innerH;
  const area =
    points.length > 0
      ? `${path} L${points[points.length - 1].x.toFixed(1)} ${baseY.toFixed(1)} L${points[0].x.toFixed(1)} ${baseY.toFixed(1)} Z`
      : '';

  return { points, path, area, min: minVal, max: maxVal };
}

function formatDelta(val: number, decimals = 1, suffix = ''): string {
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(decimals)}${suffix}`;
}

function DeltaPill({
  delta,
  decimals = 1,
  suffix = '',
  invert = false,
}: {
  delta: number;
  decimals?: number;
  suffix?: string;
  invert?: boolean;
}) {
  const good = invert ? delta < -0.05 : delta > 0.05;
  const bad = invert ? delta > 0.05 : delta < -0.05;
  const Icon = good ? ArrowUpRight : bad ? ArrowDownRight : Minus;
  const cls = good
    ? 'text-delta-up'
    : bad
      ? 'text-delta-down'
      : 'text-on-surface-variant';
  return (
    <span className={`inline-flex items-center gap-0.5 font-mono text-[12px] font-semibold tabular-nums ${cls}`}>
      <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>{formatDelta(delta, decimals, suffix)}</span>
    </span>
  );
}

function MiniSparkBars({ values, color }: { values: number[]; color: string }) {
  const recent = values.slice(-12);
  if (recent.length === 0) return null;
  const max = Math.max(0.01, ...recent);
  return (
    <div className="flex items-end gap-1 h-7 pt-1" aria-hidden="true">
      {recent.map((v, idx) => {
        const h = Math.max(18, Math.round((v / max) * 100));
        return (
          <div
            key={idx}
            className="flex-1 rounded-t-sm transition-all"
            style={{
              height: `${h}%`,
              backgroundColor: color,
              opacity: idx >= recent.length - 4 ? 0.95 : 0.45,
            }}
          />
        );
      })}
    </div>
  );
}

const TAB_CONFIG: { id: AnalyticsMetricTab; label: string; colorA: string; colorB: string; nameA: string; nameB: string }[] = [
  { id: 'kda_wr', label: 'KDA & Win Rate', colorA: '#38bdf8', colorB: '#10b981', nameA: 'KDA', nameB: 'Rolling WR %' },
  { id: 'cs_gold', label: 'CS/m & Gold/m', colorA: '#f59e0b', colorB: '#10b981', nameA: 'CS/min', nameB: 'Gold/min' },
  { id: 'dmg_vision', label: 'DMG/m & Vision', colorA: '#a78bfa', colorB: '#38bdf8', nameA: 'DMG/min', nameB: 'Vision' },
  { id: 'rank_lp', label: 'Rank & LP', colorA: '#f472b6', colorB: '#fbbf24', nameA: 'LP Progress', nameB: '' },
];

export function AccountAnalyticsPanels({
  matches,
  rankSnapshots,
  queueFilter,
  rankAccentColor,
}: {
  matches: MatchRecord[];
  rankSnapshots: RankSnapshot[];
  queueFilter: 'all' | 'solo' | 'flex';
  rankAccentColor: string;
}) {
  const [activeTab, setActiveTab] = useState<AnalyticsMetricTab>('kda_wr');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const metrics = useMemo(() => {
    const filtered =
      queueFilter === 'all' ? matches : matches.filter((m) => m.queueKey === queueFilter);
    return extractMatchMetrics(filtered).slice(-20);
  }, [matches, queueFilter]);

  const filteredSnapshots = useMemo(() => {
    const targetQueue: 'solo' | 'flex' = queueFilter === 'flex' ? 'flex' : 'solo';
    return [...rankSnapshots]
      .filter((s) => s.queue === targetQueue)
      .sort((a, b) => a.timestamp - b.timestamp)
      .slice(-24);
  }, [rankSnapshots, queueFilter]);

  const tabMeta = TAB_CONFIG.find((t) => t.id === activeTab) ?? TAB_CONFIG[0];

  // Build SVG coordinates for active tab
  const W = 760;
  const H = 220;
  const PAD_X = 28;
  const PAD_Y = 24;

  const chartData = useMemo(() => {
    if (activeTab === 'rank_lp') {
      if (filteredSnapshots.length < 2) return null;
      const absVals = filteredSnapshots.map(snapshotAbsoluteLp);
      const minA = Math.min(...absVals);
      const maxA = Math.max(...absVals);
      const buffer = Math.max(25, Math.round((maxA - minA) * 0.2));
      const sA = buildPolyline(absVals, W, H, PAD_X, PAD_Y, minA - buffer, maxA + buffer);
      return {
        kind: 'rank_lp' as const,
        sA,
        sB: null,
        count: filteredSnapshots.length,
        labels: filteredSnapshots.map((s) => ({
          title: formatTierShort(s.tier, s.rank),
          sub: `${s.lp} LP · ${s.wins}W ${s.losses}L`,
          date: new Date(s.timestamp).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
          valA: `${s.lp} LP`,
          valB: formatTierShort(s.tier, s.rank),
          win: true,
        })),
      };
    }

    if (metrics.length < 2) return null;

    if (activeTab === 'kda_wr') {
      const kdaVals = metrics.map((m) => Number(m.kda.toFixed(2)));
      const rollingWr: number[] = metrics.map((_, idx) => {
        const winSlice = metrics.slice(Math.max(0, idx - 4), idx + 1);
        return (winSlice.filter((x) => x.win).length / winSlice.length) * 100;
      });
      const sA = buildPolyline(kdaVals, W, H, PAD_X, PAD_Y, 0, Math.max(5, ...kdaVals) * 1.15);
      const sB = buildPolyline(rollingWr, W, H, PAD_X, PAD_Y, 0, 100);
      return {
        kind: 'dual' as const,
        sA,
        sB,
        count: metrics.length,
        labels: metrics.map((m, idx) => ({
          title: `${m.champion} · ${m.win ? 'Win' : 'Loss'}`,
          sub: `${m.kills}/${m.deaths}/${m.assists}`,
          date: m.date,
          valA: `${m.kda.toFixed(2)} KDA`,
          valB: `${Math.round(rollingWr[idx])}% WR (5g)`,
          win: m.win,
        })),
      };
    }

    if (activeTab === 'cs_gold') {
      const csVals = metrics.map((m) => Number(m.csPerMin.toFixed(1)));
      const gpmVals = metrics.map((m) => Math.round(m.goldPerMin));
      const sA = buildPolyline(csVals, W, H, PAD_X, PAD_Y, 0, Math.max(8, ...csVals) * 1.15);
      const sB = buildPolyline(gpmVals, W, H, PAD_X, PAD_Y, Math.max(0, Math.min(...gpmVals) * 0.8), Math.max(400, ...gpmVals) * 1.12);
      return {
        kind: 'dual' as const,
        sA,
        sB,
        count: metrics.length,
        labels: metrics.map((m) => ({
          title: `${m.champion} · ${m.win ? 'Win' : 'Loss'}`,
          sub: `${m.kills}/${m.deaths}/${m.assists}`,
          date: m.date,
          valA: `${m.csPerMin.toFixed(1)} CS/m`,
          valB: `${Math.round(m.goldPerMin)} G/m`,
          win: m.win,
        })),
      };
    }

    const dpmVals = metrics.map((m) => Math.round(m.dmgPerMin));
    const visVals = metrics.map((m) => m.vision);
    const sA = buildPolyline(dpmVals, W, H, PAD_X, PAD_Y, 0, Math.max(500, ...dpmVals) * 1.15);
    const sB = buildPolyline(visVals, W, H, PAD_X, PAD_Y, 0, Math.max(20, ...visVals) * 1.2);
    return {
      kind: 'dual' as const,
      sA,
      sB,
      count: metrics.length,
      labels: metrics.map((m) => ({
        title: `${m.champion} · ${m.win ? 'Win' : 'Loss'}`,
        sub: `${m.kills}/${m.deaths}/${m.assists}`,
        date: m.date,
        valA: `${Math.round(m.dmgPerMin)} DMG/m`,
        valB: `${m.vision} Vision`,
        win: m.win,
      })),
    };
  }, [activeTab, metrics, filteredSnapshots]);

  // Last 20 Games Improvement (Earlier half vs Recent half)
  const improvement = useMemo(() => {
    const n = metrics.length;
    const split = Math.floor(n / 2);
    const earlier = n >= 2 ? metrics.slice(0, split) : [];
    const recent = n >= 2 ? metrics.slice(split) : metrics;

    const avg = (arr: ComputedMatchMetric[], fn: (m: ComputedMatchMetric) => number) =>
      arr.length === 0 ? 0 : arr.reduce((sum, m) => sum + fn(m), 0) / arr.length;

    const eWr = avg(earlier, (m) => (m.win ? 100 : 0));
    const rWr = avg(recent, (m) => (m.win ? 100 : 0));
    const eKda = avg(earlier, (m) => m.kda);
    const rKda = avg(recent, (m) => m.kda);
    const eCs = avg(earlier, (m) => m.csPerMin);
    const rCs = avg(recent, (m) => m.csPerMin);
    const eGpm = avg(earlier, (m) => m.goldPerMin);
    const rGpm = avg(recent, (m) => m.goldPerMin);
    const eDpm = avg(earlier, (m) => m.dmgPerMin);
    const rDpm = avg(recent, (m) => m.dmgPerMin);
    const eVis = avg(earlier, (m) => m.vision);
    const rVis = avg(recent, (m) => m.vision);

    const lpDelta =
      filteredSnapshots.length >= 2
        ? snapshotAbsoluteLp(filteredSnapshots[filteredSnapshots.length - 1]) -
          snapshotAbsoluteLp(filteredSnapshots[0])
        : 0;
    const latestSnap = filteredSnapshots[filteredSnapshots.length - 1] ?? null;

    // Pick headline takeaway
    let takeaway = 'Sync at least 2 matches to compare your recent form against earlier games.';
    if (earlier.length > 0 && recent.length > 0) {
      const candidates = [
        { score: (rWr - eWr) / 10, text: `Win rate is ${rWr >= eWr ? 'up' : 'down'} ${Math.abs(rWr - eWr).toFixed(0)}% over your most recent ${recent.length} games.` },
        { score: (rKda - eKda) / 0.5, text: `KDA is ${rKda >= eKda ? 'climbing' : 'dipping'} (${eKda.toFixed(2)} → ${rKda.toFixed(2)}) across your last ${recent.length} games.` },
        { score: (rCs - eCs) / 0.6, text: `CS/min ${rCs >= eCs ? 'improved' : 'slipped'} from ${eCs.toFixed(1)} to ${rCs.toFixed(1)} in recent matches.` },
        { score: (rDpm - eDpm) / 80, text: `Damage output moved from ${Math.round(eDpm)} to ${Math.round(rDpm)} DMG/min.` },
      ];
      candidates.sort((a, b) => Math.abs(b.score) - Math.abs(a.score));
      takeaway = candidates[0].text;
    }

    return {
      total: n,
      earlierCount: earlier.length,
      recentCount: recent.length,
      eWr, rWr,
      eKda, rKda,
      eCs, rCs,
      eGpm, rGpm,
      eDpm, rDpm,
      eVis, rVis,
      lpDelta,
      latestSnap,
      takeaway,
    };
  }, [metrics, filteredSnapshots]);

  const activeHover =
    chartData && hoverIdx !== null && hoverIdx >= 0 && hoverIdx < chartData.labels.length
      ? chartData.labels[hoverIdx]
      : null;
  const activePoint =
    chartData && hoverIdx !== null && chartData.sA.points[hoverIdx]
      ? chartData.sA.points[hoverIdx]
      : null;

  return (
    <>
      {/* Interactive Performance Stats Graph */}
      <section
        aria-label="Performance stats graph"
        className="rounded-lg bg-surface-container-lowest border border-outline-variant/45 p-5 flex flex-col gap-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <h2 className="font-headline text-[17px] font-semibold text-on-surface">
              Performance Trends
            </h2>
            <p className="text-[12px] text-on-surface-variant">
              {activeTab === 'rank_lp'
                ? `${filteredSnapshots.length} saved rank snapshot${filteredSnapshots.length === 1 ? '' : 's'} (recorded automatically on each sync)`
                : `Last ${metrics.length} synced game${metrics.length === 1 ? '' : 's'}${queueFilter === 'all' ? '' : ` · ${queueFilter === 'solo' ? 'Ranked Solo' : 'Ranked Flex'}`}`}
            </p>
          </div>

          <div
            className="flex flex-wrap items-center gap-1 p-1 rounded-md bg-surface-container-low border border-outline-variant/45"
            role="tablist"
            aria-label="Stats graph metric"
          >
            {TAB_CONFIG.map((tab) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => {
                    setActiveTab(tab.id);
                    setHoverIdx(null);
                  }}
                  className={`px-2.5 py-1 rounded text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    selected
                      ? 'bg-surface-container-high text-on-surface border border-outline'
                      : 'text-on-surface-variant hover:text-on-surface border border-transparent'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Legend Row */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
          <div className="flex items-center gap-4">
            <span className="inline-flex items-center gap-1.5 text-on-surface-variant">
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0"
                style={{ backgroundColor: activeTab === 'rank_lp' ? rankAccentColor : tabMeta.colorA }}
              />
              <span>{tabMeta.nameA}</span>
            </span>
            {tabMeta.nameB && (
              <span className="inline-flex items-center gap-1.5 text-on-surface-variant">
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: tabMeta.colorB }}
                />
                <span>{tabMeta.nameB}</span>
              </span>
            )}
          </div>

          {activeHover && (
            <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums text-on-surface">
              <span className="font-semibold">{activeHover.title}</span>
              <span className="text-on-surface-variant">{activeHover.sub} · {activeHover.date}</span>
              <span style={{ color: activeTab === 'rank_lp' ? rankAccentColor : tabMeta.colorA }}>
                {activeHover.valA}
              </span>
              {tabMeta.nameB && (
                <span style={{ color: tabMeta.colorB }}>{activeHover.valB}</span>
              )}
            </div>
          )}
        </div>

        {!chartData ? (
          <div className="h-[190px] rounded-md bg-surface-container-low/60 border border-dashed border-outline-variant/45 flex flex-col items-center justify-center text-center px-6 gap-1.5">
            <TrendingUp className="w-6 h-6 text-on-surface-variant/60" aria-hidden="true" />
            <p className="text-[13px] font-semibold text-on-surface">
              {activeTab === 'rank_lp'
                ? 'Waiting for more LP snapshots'
                : 'Not enough matches yet to draw a trend'}
            </p>
            <p className="text-[12px] text-on-surface-variant max-w-md">
              {activeTab === 'rank_lp'
                ? 'Riot does not provide past per-match LP history. Leagutility records a real snapshot every time your profile syncs — check back after your next ranked game.'
                : 'Sync at least 2 matches from the Games tab to plot your progression curves.'}
            </p>
          </div>
        ) : (
          <div className="relative w-full">
            <svg
              viewBox={`0 0 ${W} ${H}`}
              className="w-full h-[220px] overflow-visible select-none"
              onMouseLeave={() => setHoverIdx(null)}
              onMouseMove={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const relX = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
                const idx = Math.round(relX * (chartData.count - 1));
                setHoverIdx(idx);
              }}
            >
              <defs>
                <linearGradient id={`gradA-${activeTab}`} x1="0" y1="0" x2="0" y2="1">
                  <stop
                    offset="0%"
                    stopColor={activeTab === 'rank_lp' ? rankAccentColor : tabMeta.colorA}
                    stopOpacity="0.30"
                  />
                  <stop
                    offset="100%"
                    stopColor={activeTab === 'rank_lp' ? rankAccentColor : tabMeta.colorA}
                    stopOpacity="0.0"
                  />
                </linearGradient>
              </defs>

              {/* Subtle horizontal gridlines */}
              {[0, 0.25, 0.5, 0.75, 1].map((t) => {
                const y = PAD_Y + (H - PAD_Y * 2) * t;
                return (
                  <line
                    key={t}
                    x1={PAD_X}
                    x2={W - PAD_X}
                    y1={y}
                    y2={y}
                    stroke="currentColor"
                    strokeOpacity="0.10"
                    strokeDasharray={t === 1 ? undefined : '4 4'}
                  />
                );
              })}

              {/* Primary filled area + line */}
              <path d={chartData.sA.area} fill={`url(#gradA-${activeTab})`} />
              <path
                d={chartData.sA.path}
                fill="none"
                stroke={activeTab === 'rank_lp' ? rankAccentColor : tabMeta.colorA}
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />

              {/* Secondary metric line */}
              {chartData.sB && (
                <path
                  d={chartData.sB.path}
                  fill="none"
                  stroke={tabMeta.colorB}
                  strokeWidth="2"
                  strokeDasharray="6 4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  opacity="0.92"
                />
              )}

              {/* Hover crosshair */}
              {activePoint && (
                <line
                  x1={activePoint.x}
                  x2={activePoint.x}
                  y1={PAD_Y - 6}
                  y2={H - PAD_Y}
                  stroke="currentColor"
                  strokeOpacity="0.35"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                />
              )}

              {/* Data point dots */}
              {chartData.sA.points.map((pt, idx) => {
                const meta = chartData.labels[idx];
                const isHover = hoverIdx === idx;
                const dotColor =
                  activeTab === 'kda_wr'
                    ? meta.win
                      ? '#10b981'
                      : '#f43f5e'
                    : activeTab === 'rank_lp'
                      ? rankAccentColor
                      : tabMeta.colorA;
                return (
                  <circle
                    key={idx}
                    cx={pt.x}
                    cy={pt.y}
                    r={isHover ? 5.5 : 3.2}
                    fill={dotColor}
                    stroke="#0b0f19"
                    strokeWidth={isHover ? 2 : 1.2}
                  />
                );
              })}
            </svg>
          </div>
        )}
      </section>

      {/* Stacked Last 20 Games Improvement Panel (Same Page, Directly Below) */}
      <section
        aria-label="Last 20 games improvement tracker"
        className="rounded-lg bg-surface-container-lowest border border-outline-variant/45 p-5 flex flex-col gap-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <h2 className="font-headline text-[17px] font-semibold text-on-surface">
              Last 20 Games Improvement
            </h2>
            <p className="text-[12px] text-on-surface-variant">
              {improvement.takeaway}
            </p>
          </div>
          <span className="font-mono text-[11px] text-on-surface-variant tabular-nums shrink-0">
            {improvement.total >= 2
              ? `Earlier ${improvement.earlierCount} vs Recent ${improvement.recentCount}`
              : `${improvement.total} / 20 games synced`}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* Card 1: KDA & Win Rate */}
          <div className="p-4 rounded-lg bg-emerald-500/[0.06] border border-emerald-500/25 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-accent-emerald">KDA &amp; Win Rate</span>
              {improvement.total >= 2 && <DeltaPill delta={improvement.rKda - improvement.eKda} decimals={2} />}
            </div>
            <div className="flex items-baseline gap-2 font-mono tabular-nums">
              <span className="text-[22px] font-bold text-on-surface">
                {improvement.total > 0 ? improvement.rKda.toFixed(2) : '—'}
              </span>
              {improvement.total >= 2 && (
                <span className="text-[11px] text-on-surface-variant">
                  from {improvement.eKda.toFixed(2)}
                </span>
              )}
            </div>
            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-on-surface-variant">
              <span>WR {improvement.total > 0 ? `${improvement.rWr.toFixed(0)}%` : '—'}</span>
              {improvement.total >= 2 && (
                <DeltaPill delta={improvement.rWr - improvement.eWr} decimals={0} suffix="%" />
              )}
            </div>
            <MiniSparkBars values={metrics.map((m) => m.kda)} color="#10b981" />
          </div>

          {/* Card 2: CS/min & Gold/min */}
          <div className="p-4 rounded-lg bg-amber-500/[0.06] border border-amber-500/25 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-accent-amber">CS/m &amp; Gold/m</span>
              {improvement.total >= 2 && <DeltaPill delta={improvement.rCs - improvement.eCs} decimals={1} />}
            </div>
            <div className="flex items-baseline gap-2 font-mono tabular-nums">
              <span className="text-[22px] font-bold text-on-surface">
                {improvement.total > 0 ? improvement.rCs.toFixed(1) : '—'}
              </span>
              {improvement.total >= 2 && (
                <span className="text-[11px] text-on-surface-variant">
                  from {improvement.eCs.toFixed(1)}
                </span>
              )}
            </div>
            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-on-surface-variant">
              <span>{improvement.total > 0 ? `${Math.round(improvement.rGpm)} G/m` : '—'}</span>
              {improvement.total >= 2 && (
                <DeltaPill delta={improvement.rGpm - improvement.eGpm} decimals={0} suffix=" G" />
              )}
            </div>
            <MiniSparkBars values={metrics.map((m) => m.csPerMin)} color="#f59e0b" />
          </div>

          {/* Card 3: DMG/min & Vision */}
          <div className="p-4 rounded-lg bg-violet-500/[0.06] border border-violet-500/25 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-accent-violet">DMG/m &amp; Vision</span>
              {improvement.total >= 2 && <DeltaPill delta={improvement.rDpm - improvement.eDpm} decimals={0} />}
            </div>
            <div className="flex items-baseline gap-2 font-mono tabular-nums">
              <span className="text-[22px] font-bold text-on-surface">
                {improvement.total > 0 ? Math.round(improvement.rDpm) : '—'}
              </span>
              {improvement.total >= 2 && (
                <span className="text-[11px] text-on-surface-variant">
                  from {Math.round(improvement.eDpm)}
                </span>
              )}
            </div>
            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-on-surface-variant">
              <span>{improvement.total > 0 ? `${improvement.rVis.toFixed(1)} vis` : '—'}</span>
              {improvement.total >= 2 && (
                <DeltaPill delta={improvement.rVis - improvement.eVis} decimals={1} />
              )}
            </div>
            <MiniSparkBars values={metrics.map((m) => m.dmgPerMin)} color="#a78bfa" />
          </div>

          {/* Card 4: Rank & LP */}
          <div className="p-4 rounded-lg bg-sky-500/[0.06] border border-sky-500/25 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-accent-sky">Rank &amp; LP</span>
              {filteredSnapshots.length >= 2 && (
                <DeltaPill delta={improvement.lpDelta} decimals={0} suffix=" LP" />
              )}
            </div>
            <div className="flex items-baseline gap-2 font-mono tabular-nums">
              <span className="text-[22px] font-bold text-on-surface truncate">
                {improvement.latestSnap ? `${improvement.latestSnap.lp} LP` : '—'}
              </span>
              {improvement.latestSnap && (
                <span className="text-[11px] text-on-surface-variant truncate">
                  {formatTierShort(improvement.latestSnap.tier, improvement.latestSnap.rank)}
                </span>
              )}
            </div>
            <div className="text-[11px] font-mono tabular-nums text-on-surface-variant">
              {filteredSnapshots.length >= 2
                ? `${filteredSnapshots.length} tracked syncs`
                : 'Sync after games to track LP'}
            </div>
            <MiniSparkBars
              values={filteredSnapshots.map((s) => Math.max(5, s.lp))}
              color={rankAccentColor}
            />
          </div>
        </div>
      </section>
    </>
  );
}
