import { useMemo, useState } from 'react';
import {
  ExternalLink,
  Plus,
  Trash2,
  User,
} from 'lucide-react';
import type { RiotSummonerProfile } from '../shared/riotTypes';
import type { ChampionStat, MatchRecord, RankSnapshot, SavedBuild } from '../types';
import { getSummonerIconUrl, useDDragonVersion } from '../utils/championIcons';
import {
  formatGold,
  getItemName,
  sumItemGold,
  useItemCatalog,
} from '../utils/itemCatalog';
import { AccountAnalyticsPanels, extractMatchMetrics } from './AccountAnalyticsPanels';
import { BuildBuilderModal, BuildViewerModal, getSafeBuildUrl } from './BuildModals';
import { ChampionIcon, ItemIcon } from './ChampionIcon';

interface AccountBuildsProps {
  latestPlayerIdentity: { gameName: string; tagLine: string } | null;
  summonerProfile: RiotSummonerProfile | null;
  matches?: MatchRecord[];
  rankSnapshots?: RankSnapshot[];
  championStats: ChampionStat[];
  savedBuilds: SavedBuild[];
  onLogMatch: (entry: {
    result: 'W' | 'L';
    champion: string;
    cs: number;
    dmg: number;
    kills: number;
    mins: number;
  }) => void;
  onSaveBuild: (build: SavedBuild) => void;
  onDeleteBuild: (id: number) => void;
}

const TIER_COLORS: Record<string, { primary: string; secondary: string; accent: string }> = {
  IRON: { primary: '#64748b', secondary: '#475569', accent: '#94a3b8' },
  BRONZE: { primary: '#b45309', secondary: '#78350f', accent: '#d97706' },
  SILVER: { primary: '#94a3b8', secondary: '#64748b', accent: '#cbd5e1' },
  GOLD: { primary: '#eab308', secondary: '#a16207', accent: '#fde047' },
  PLATINUM: { primary: '#14b8a6', secondary: '#0f766e', accent: '#5eead4' },
  EMERALD: { primary: '#10b981', secondary: '#047857', accent: '#6ee7b7' },
  DIAMOND: { primary: '#38bdf8', secondary: '#0284c7', accent: '#bae6fd' },
  MASTER: { primary: '#a855f7', secondary: '#7e22ce', accent: '#e9d5ff' },
  GRANDMASTER: { primary: '#ef4444', secondary: '#b91c1c', accent: '#fca5a5' },
  CHALLENGER: { primary: '#38bdf8', secondary: '#eab308', accent: '#fef08a' },
};

const APEX_TIERS = new Set(['MASTER', 'GRANDMASTER', 'CHALLENGER']);

function RankedCrest({ tier, className = 'w-10 h-10' }: { tier: string; className?: string }) {
  const palette = TIER_COLORS[tier.toUpperCase()] ?? TIER_COLORS.SILVER;
  return (
    <svg
      viewBox="0 0 40 40"
      className={`${className} shrink-0`}
      aria-hidden="true"
    >
      <path
        d="M20 3L33 10V22L20 36L7 22V10L20 3Z"
        fill={palette.secondary}
        stroke={palette.accent}
        strokeWidth="1.5"
      />
      <path
        d="M20 7L29 12.2V20.5L20 30.8L11 20.5V12.2L20 7Z"
        fill={palette.primary}
      />
      <path
        d="M20 11L25 18L20 26L15 18L20 11Z"
        fill={palette.accent}
        fillOpacity="0.92"
      />
    </svg>
  );
}

function formatTierName(tier: string): string {
  if (!tier) return '';
  return tier.charAt(0).toUpperCase() + tier.slice(1).toLowerCase();
}

export function AccountBuilds({
  latestPlayerIdentity,
  summonerProfile,
  matches = [],
  rankSnapshots = [],
  championStats,
  savedBuilds,
  onLogMatch,
  onSaveBuild,
  onDeleteBuild,
}: AccountBuildsProps) {
  const ddVersion = useDDragonVersion();
  const { items: itemCatalog, loading: catalogLoading } = useItemCatalog();
  const [iconFailed, setIconFailed] = useState(false);
  const [queueFilter, setQueueFilter] = useState<'all' | 'solo' | 'flex'>('all');
  const [buildFilter, setBuildFilter] = useState('all');

  const [logResult, setLogResult] = useState<'W' | 'L'>('W');
  const [logChamp, setLogChamp] = useState('');
  const [logCs, setLogCs] = useState('');
  const [logDmg, setLogDmg] = useState('');
  const [logKills, setLogKills] = useState('');
  const [logMins, setLogMins] = useState('');

  const [viewingBuild, setViewingBuild] = useState<SavedBuild | null>(null);
  const [editingBuild, setEditingBuild] = useState<SavedBuild | null | 'new'>(null);

  const filteredStats = useMemo(() => {
    return queueFilter === 'all'
      ? championStats
      : championStats.filter((c) => c.queue === queueFilter);
  }, [championStats, queueFilter]);

  const totals = useMemo(() => {
    let w = 0;
    let l = 0;
    let cs = 0;
    let dmg = 0;
    let kills = 0;
    let mins = 0;
    for (const c of filteredStats) {
      w += c.wins;
      l += c.losses;
      cs += c.cs;
      dmg += c.dmg;
      kills += c.kills;
      mins += c.mins;
    }
    const games = w + l;
    const wr = games ? (w / games) * 100 : 0;
    const csm = mins ? cs / mins : 0;
    const dpm = mins ? Math.round(dmg / mins) : 0;
    const avgK = games ? kills / games : 0;
    return { w, l, games, wr, csm, dpm, avgK };
  }, [filteredStats]);

  const extendedMatchStats = useMemo(() => {
    const filtered =
      queueFilter === 'all' ? matches : matches.filter((m) => m.queueKey === queueFilter);
    const computed = extractMatchMetrics(filtered);
    if (computed.length === 0) return null;
    const n = computed.length;
    return {
      count: n,
      avgKda: computed.reduce((s, m) => s + m.kda, 0) / n,
      avgKills: computed.reduce((s, m) => s + m.kills, 0) / n,
      avgDeaths: computed.reduce((s, m) => s + m.deaths, 0) / n,
      avgAssists: computed.reduce((s, m) => s + m.assists, 0) / n,
      avgGpm: Math.round(computed.reduce((s, m) => s + m.goldPerMin, 0) / n),
      avgDpm: Math.round(computed.reduce((s, m) => s + m.dmgPerMin, 0) / n),
      avgCs: computed.reduce((s, m) => s + m.csPerMin, 0) / n,
      avgVision: computed.reduce((s, m) => s + m.vision, 0) / n,
    };
  }, [matches, queueFilter]);

  const activeTierKey = (
    queueFilter === 'flex'
      ? summonerProfile?.rankedFlex?.tier ?? summonerProfile?.rankedSolo?.tier
      : summonerProfile?.rankedSolo?.tier ?? summonerProfile?.rankedFlex?.tier
  )?.toUpperCase();
  const rankPalette =
    (activeTierKey && TIER_COLORS[activeTierKey]) || {
      primary: '#6366f1',
      secondary: '#4338ca',
      accent: '#a5b4fc',
    };

  const buildFilterOptions = useMemo(() => {
    const champs = Array.from(new Set(savedBuilds.map((b) => b.champ)));
    return ['all', ...champs];
  }, [savedBuilds]);

  const visibleBuilds = useMemo(() => {
    return buildFilter === 'all'
      ? savedBuilds
      : savedBuilds.filter((b) => b.champ === buildFilter);
  }, [savedBuilds, buildFilter]);

  const handleLogSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const champion = logChamp.trim();
    if (!champion) return;
    onLogMatch({
      result: logResult,
      champion,
      cs: Math.max(0, Number(logCs) || 0),
      dmg: Math.max(0, Number(logDmg) || 0),
      kills: Math.max(0, Number(logKills) || 0),
      mins: Math.max(1, Number(logMins) || 30),
    });
    setLogChamp('');
    setLogCs('');
    setLogDmg('');
    setLogKills('');
    setLogMins('');
  };

  return (
    <div className="flex-1 flex flex-col min-w-0">
      <header className="px-6 py-3.5 border-b border-outline-variant bg-surface flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <User className="w-4 h-4 text-on-surface-variant" aria-hidden="true" />
          <h1 className="font-headline text-[18px] font-semibold text-on-surface">
            Account Dashboard
          </h1>
        </div>

        <div
          className="flex items-center gap-1 p-1 rounded-md bg-surface-container-low border border-outline-variant"
          role="group"
          aria-label="Filter account stats by queue"
        >
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'solo', label: 'Solo' },
              { id: 'flex', label: 'Flex' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setQueueFilter(tab.id)}
              className={`px-2.5 py-1 rounded font-mono text-[12px] transition-colors cursor-pointer ${
                queueFilter === tab.id
                  ? 'bg-surface-container-high text-on-surface border border-primary font-medium'
                  : 'text-on-surface-variant hover:text-on-surface border border-transparent'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </header>

      <main className="flex-1 px-6 py-6 pb-20 flex flex-col gap-6 max-w-[1440px] w-full">
        {/* Rank-Colored Hero Banner + Vibrant KPI Summary */}
        <section
          aria-label="Account identity and stats"
          className="relative overflow-hidden p-6 rounded-xl bg-surface-container-lowest border border-outline-variant flex flex-col gap-5"
          style={{
            backgroundImage: `radial-gradient(640px circle at 12% 18%, ${rankPalette.primary}30, transparent 62%), radial-gradient(520px circle at 88% 12%, ${rankPalette.accent}20, transparent 58%)`,
          }}
        >
          <div className="relative z-10 flex flex-wrap items-center justify-between gap-6">
            <div className="flex items-center gap-5 min-w-0">
              <div className="relative w-24 h-24 shrink-0">
                {summonerProfile && !iconFailed ? (
                  <>
                    <div
                      className="absolute -inset-1.5 rounded-2xl opacity-55 blur-md pointer-events-none"
                      style={{ backgroundColor: rankPalette.primary }}
                      aria-hidden="true"
                    />
                    <img
                      src={getSummonerIconUrl(summonerProfile.profileIconId, ddVersion)}
                      alt={`${summonerProfile.gameName}#${summonerProfile.tagLine} Summoner Icon`}
                      referrerPolicy="no-referrer"
                      onError={() => setIconFailed(true)}
                      className="relative w-24 h-24 rounded-xl object-cover shadow-xl"
                      style={{ border: `2px solid ${rankPalette.accent}` }}
                    />
                    <span className="absolute -top-2 -left-2 px-1.5 py-0.5 rounded bg-surface-container-high text-on-surface border border-outline font-mono text-[10px] font-bold">
                      {summonerProfile.platform}
                    </span>
                    <span
                      className="absolute -bottom-2 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded-md bg-surface-container-high font-mono text-[11px] font-bold text-on-surface tabular-nums shadow"
                      style={{ border: `1px solid ${rankPalette.primary}90` }}
                    >
                      Lv {summonerProfile.summonerLevel}
                    </span>
                  </>
                ) : (
                  <div
                    className="w-24 h-24 rounded-xl bg-surface-container-low flex items-center justify-center"
                    style={{ border: `2px solid ${rankPalette.primary}70` }}
                  >
                    <User className="w-10 h-10 text-on-surface-variant" aria-hidden="true" />
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-1 min-w-0">
                <div className="flex flex-wrap items-baseline gap-2.5 min-w-0">
                  <span className="font-headline text-3xl sm:text-4xl leading-none tracking-tight font-bold text-on-surface truncate">
                    {summonerProfile?.gameName ?? latestPlayerIdentity?.gameName ?? 'No Riot ID linked'}
                  </span>
                  {(summonerProfile?.tagLine || latestPlayerIdentity?.tagLine) && (
                    <span
                      className="font-mono text-[16px] font-semibold"
                      style={{ color: rankPalette.accent }}
                    >
                      #{summonerProfile?.tagLine ?? latestPlayerIdentity?.tagLine}
                    </span>
                  )}
                </div>
                <span className="font-mono text-[12px] text-on-surface-variant tabular-nums">
                  {summonerProfile
                    ? `Level ${summonerProfile.summonerLevel} · ${totals.w}W – ${totals.l}L synced (${totals.wr.toFixed(1)}% WR)`
                    : latestPlayerIdentity
                      ? 'Sync again on the Games tab to load your summoner icon & rank'
                      : 'Link your Riot ID in Settings to load your summoner icon, rank & graphs'}
                </span>
              </div>
            </div>

            <div className="flex flex-col sm:items-end gap-2 min-w-[260px]">
              {summonerProfile?.rankedSolo ? (
                <div className="flex items-center gap-3">
                  <RankedCrest tier={summonerProfile.rankedSolo.tier} className="w-12 h-12" />
                  <div className="flex flex-col gap-1 min-w-[180px]">
                    <div className="flex items-baseline justify-between gap-2 font-mono text-[12px] text-on-surface tabular-nums">
                      <span className="font-semibold text-on-surface">
                        {formatTierName(summonerProfile.rankedSolo.tier)}{' '}
                        {APEX_TIERS.has(summonerProfile.rankedSolo.tier.toUpperCase())
                          ? ''
                          : summonerProfile.rankedSolo.rank}
                      </span>
                      <span className="text-primary font-semibold">
                        {summonerProfile.rankedSolo.leaguePoints} LP
                      </span>
                    </div>
                    <div
                      className="w-full h-1.5 rounded-full bg-surface-container-high overflow-hidden"
                      aria-label="Ranked LP progress"
                    >
                      <div
                        className="h-full rounded-full transition-[width] duration-200"
                        style={{
                          width: APEX_TIERS.has(summonerProfile.rankedSolo.tier.toUpperCase())
                            ? '100%'
                            : `${Math.min(100, Math.max(2, summonerProfile.rankedSolo.leaguePoints))}%`,
                          backgroundColor: (
                            TIER_COLORS[summonerProfile.rankedSolo.tier.toUpperCase()] ??
                            TIER_COLORS.SILVER
                          ).primary,
                        }}
                      />
                    </div>
                    <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                      {summonerProfile.rankedSolo.wins}W {summonerProfile.rankedSolo.losses}L ·{' '}
                      {(
                        (summonerProfile.rankedSolo.wins /
                          Math.max(
                            1,
                            summonerProfile.rankedSolo.wins + summonerProfile.rankedSolo.losses
                          )) *
                        100
                      ).toFixed(0)}
                      % WR
                    </span>
                  </div>
                </div>
              ) : summonerProfile ? (
                <span className="font-mono text-[12px] text-on-surface-variant">
                  Unranked (Solo/Duo)
                </span>
              ) : null}

              {summonerProfile?.rankedFlex && (
                <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                  Flex: {formatTierName(summonerProfile.rankedFlex.tier)}{' '}
                  {APEX_TIERS.has(summonerProfile.rankedFlex.tier.toUpperCase())
                    ? ''
                    : `${summonerProfile.rankedFlex.rank} `}
                  · {summonerProfile.rankedFlex.leaguePoints} LP
                </span>
              )}

              <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                Synced: {totals.w}W – {totals.l}L · {totals.wr.toFixed(1)}% WR
              </span>
            </div>
          </div>

          <div className="relative z-10 grid grid-cols-2 lg:grid-cols-4 gap-3">
            {/* Vibrant Card 1: Winrate */}
            <div className="p-4 rounded-lg bg-emerald-500/[0.08] border border-emerald-500/30 flex flex-col gap-1">
              <span className="text-[12px] font-semibold text-emerald-300">Win Rate</span>
              <span className="font-mono text-[26px] leading-[30px] font-bold text-on-surface tabular-nums">
                {totals.games > 0 ? `${totals.wr.toFixed(1)}%` : '—'}
              </span>
              <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                {totals.w}W · {totals.l}L ({totals.games} games)
              </span>
            </div>

            {/* Vibrant Card 2: KDA & Kills */}
            <div className="p-4 rounded-lg bg-sky-500/[0.08] border border-sky-500/30 flex flex-col gap-1">
              <span className="text-[12px] font-semibold text-sky-300">Avg KDA</span>
              <span className="font-mono text-[26px] leading-[30px] font-bold text-on-surface tabular-nums">
                {extendedMatchStats
                  ? extendedMatchStats.avgKda.toFixed(2)
                  : totals.games > 0
                    ? totals.avgK.toFixed(1)
                    : '—'}
              </span>
              <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                {extendedMatchStats
                  ? `${extendedMatchStats.avgKills.toFixed(1)} / ${extendedMatchStats.avgDeaths.toFixed(1)} / ${extendedMatchStats.avgAssists.toFixed(1)}`
                  : 'Avg kills per game'}
              </span>
            </div>

            {/* Vibrant Card 3: CS/min & Gold/min */}
            <div className="p-4 rounded-lg bg-amber-500/[0.08] border border-amber-500/30 flex flex-col gap-1">
              <span className="text-[12px] font-semibold text-amber-300">CS/m &amp; Gold/m</span>
              <span className="font-mono text-[26px] leading-[30px] font-bold text-on-surface tabular-nums">
                {extendedMatchStats
                  ? extendedMatchStats.avgCs.toFixed(1)
                  : totals.games > 0
                    ? totals.csm.toFixed(1)
                    : '—'}
              </span>
              <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                {extendedMatchStats ? `${extendedMatchStats.avgGpm} Gold/min avg` : 'Farm efficiency'}
              </span>
            </div>

            {/* Vibrant Card 4: DMG/min & Vision */}
            <div className="p-4 rounded-lg bg-violet-500/[0.08] border border-violet-500/30 flex flex-col gap-1">
              <span className="text-[12px] font-semibold text-violet-300">DMG/m &amp; Vision</span>
              <span className="font-mono text-[26px] leading-[30px] font-bold text-on-surface tabular-nums">
                {extendedMatchStats
                  ? extendedMatchStats.avgDpm
                  : totals.games > 0 && totals.dpm > 0
                    ? totals.dpm
                    : '—'}
              </span>
              <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                {extendedMatchStats ? `${extendedMatchStats.avgVision.toFixed(1)} Vision avg` : 'Average damage'}
              </span>
            </div>
          </div>
        </section>

        {/* Interactive Stats Graph + Stacked Last 20 Games Improvement Panel */}
        <AccountAnalyticsPanels
          matches={matches}
          rankSnapshots={rankSnapshots}
          queueFilter={queueFilter}
          rankAccentColor={rankPalette.primary}
        />

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left 7 cols */}
          <section className="lg:col-span-7 flex flex-col gap-4">
            <div className="rounded-md bg-surface-container-lowest border border-outline-variant overflow-hidden">
              <div className="px-4 py-3 border-b border-outline-variant flex items-center justify-between">
                <h2 className="font-headline text-[18px] font-semibold text-on-surface">
                  Champion Winrate &amp; Averages
                </h2>
                <span className="font-mono text-[12px] text-on-surface-variant tabular-nums">
                  {totals.games} games
                </span>
              </div>

              {filteredStats.length === 0 ? (
                <div className="p-8 text-center text-[13px] text-on-surface-variant">
                  No champion stats yet. Fetch a match from the Riot API or log a game below.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-outline-variant text-[12px] font-semibold text-on-surface-variant bg-surface-container-low">
                        <th className="px-4 py-2.5">Champion</th>
                        <th className="px-3 py-2.5">Record</th>
                        <th className="px-3 py-2.5">Winrate</th>
                        <th className="px-3 py-2.5">CS/min</th>
                        <th className="px-3 py-2.5">DPM</th>
                        <th className="px-4 py-2.5 text-right">Avg Kills</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-outline-variant text-[12px]">
                      {filteredStats.map((c) => {
                        const g = c.wins + c.losses;
                        const wr = g ? (c.wins / g) * 100 : 0;
                        const csm = c.mins ? c.cs / c.mins : 0;
                        const dpm = c.mins ? Math.round(c.dmg / c.mins) : 0;
                        const avgK = g ? c.kills / g : 0;
                        return (
                          <tr key={`${c.name}-${c.queue}`} className="hover:bg-surface-container-low transition-colors">
                            <td className="px-4 py-2.5">
                              <div className="flex items-center gap-2">
                                <ChampionIcon
                                  championName={c.name}
                                  className="w-7 h-7 border border-outline-variant"
                                />
                                <span className="font-semibold text-on-surface">{c.name}</span>
                              </div>
                            </td>
                            <td className="px-3 py-2.5 font-mono text-on-surface-variant tabular-nums whitespace-nowrap">
                              {c.wins}W – {c.losses}L
                            </td>
                            <td
                              className={`px-3 py-2.5 font-mono tabular-nums ${
                                wr >= 50 ? 'text-secondary' : 'text-error'
                              }`}
                            >
                              {wr.toFixed(1)}%
                            </td>
                            <td className="px-3 py-2.5 font-mono text-on-surface tabular-nums">
                              {csm.toFixed(1)}
                            </td>
                            <td className="px-3 py-2.5 font-mono text-on-surface tabular-nums">
                              {dpm || '—'}
                            </td>
                            <td className="px-4 py-2.5 font-mono text-on-surface text-right tabular-nums">
                              {avgK.toFixed(1)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Log Match Form */}
            <form
              onSubmit={handleLogSubmit}
              className="p-4 rounded-md bg-surface-container-lowest border border-outline-variant flex flex-col gap-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-headline text-[15px] font-semibold text-on-surface">
                  Log Match Manually
                </h2>
                <span className="text-[12px] text-on-surface-variant">
                  Saved locally in your browser
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-6 gap-2">
                <select
                  aria-label="Match result"
                  value={logResult}
                  onChange={(e) => setLogResult(e.target.value as 'W' | 'L')}
                  className="px-2.5 py-1.5 rounded-md bg-surface-container-low border border-outline-variant text-[12px] text-on-surface focus:border-primary focus:outline-none cursor-pointer"
                >
                  <option value="W">Win</option>
                  <option value="L">Loss</option>
                </select>
                <input
                  type="text"
                  required
                  value={logChamp}
                  onChange={(e) => setLogChamp(e.target.value)}
                  placeholder="Champion"
                  aria-label="Champion name"
                  className="px-2.5 py-1.5 rounded-md bg-surface-container-low border border-outline-variant text-[12px] text-on-surface focus:border-primary focus:outline-none"
                />
                <input
                  type="number"
                  min={0}
                  value={logCs}
                  onChange={(e) => setLogCs(e.target.value)}
                  placeholder="CS"
                  aria-label="Total CS"
                  className="px-2.5 py-1.5 rounded-md bg-surface-container-low border border-outline-variant font-mono text-[12px] text-on-surface tabular-nums focus:border-primary focus:outline-none"
                />
                <input
                  type="number"
                  min={0}
                  value={logDmg}
                  onChange={(e) => setLogDmg(e.target.value)}
                  placeholder="DMG"
                  aria-label="Total Damage"
                  className="px-2.5 py-1.5 rounded-md bg-surface-container-low border border-outline-variant font-mono text-[12px] text-on-surface tabular-nums focus:border-primary focus:outline-none"
                />
                <input
                  type="number"
                  min={0}
                  value={logKills}
                  onChange={(e) => setLogKills(e.target.value)}
                  placeholder="Kills"
                  aria-label="Kills"
                  className="px-2.5 py-1.5 rounded-md bg-surface-container-low border border-outline-variant font-mono text-[12px] text-on-surface tabular-nums focus:border-primary focus:outline-none"
                />
                <input
                  type="number"
                  min={1}
                  value={logMins}
                  onChange={(e) => setLogMins(e.target.value)}
                  placeholder="Min"
                  aria-label="Duration minutes"
                  className="px-2.5 py-1.5 rounded-md bg-surface-container-low border border-outline-variant font-mono text-[12px] text-on-surface tabular-nums focus:border-primary focus:outline-none"
                />
              </div>
              <div className="flex items-center justify-end">
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container transition-colors text-[13px] font-semibold cursor-pointer"
                >
                  <Plus className="w-4 h-4" aria-hidden="true" />
                  <span>Add Game</span>
                </button>
              </div>
            </form>
          </section>

          {/* Right 5 cols: Saved Builds */}
          <aside className="lg:col-span-5 rounded-md bg-surface-container-lowest border border-outline-variant p-4 flex flex-col gap-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-baseline gap-2">
                <h2 className="font-headline text-[18px] font-semibold text-on-surface">
                  Saved Builds
                </h2>
                <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                  {savedBuilds.length}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setEditingBuild('new')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container transition-colors text-[12px] font-semibold cursor-pointer shrink-0"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>New Build</span>
              </button>
            </div>

            {buildFilterOptions.length > 1 && (
              <div
                className="flex flex-wrap items-center gap-1"
                role="group"
                aria-label="Filter saved builds by champion"
              >
                {buildFilterOptions.map((champ) => (
                  <button
                    key={champ}
                    type="button"
                    onClick={() => setBuildFilter(champ)}
                    className={`px-2 py-0.5 rounded font-mono text-[11px] border transition-colors cursor-pointer ${
                      buildFilter === champ
                        ? 'bg-surface-container-high text-on-surface border-primary font-medium'
                        : 'bg-surface-container-lowest text-on-surface-variant border-outline-variant hover:text-on-surface'
                    }`}
                  >
                    {champ === 'all' ? 'All' : champ}
                  </button>
                ))}
              </div>
            )}

            <div className="flex flex-col gap-2">
              {visibleBuilds.length === 0 ? (
                <div className="p-6 rounded-md bg-surface-container-low border border-outline-variant text-center flex flex-col items-center gap-2">
                  <p className="text-[12px] text-on-surface-variant">
                    No saved builds yet. Create a build with item icons, runes, and gold cost.
                  </p>
                  <button
                    type="button"
                    onClick={() => setEditingBuild('new')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-surface-container-high border border-outline-variant text-on-surface hover:border-primary text-[12px] font-semibold cursor-pointer transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Create First Build</span>
                  </button>
                </div>
              ) : (
                visibleBuilds.map((b) => {
                  const startIds = b.startingItemIds ?? [];
                  const coreIds = b.coreItemIds ?? [];
                  const situationalIds = b.situationalItemIds ?? [];
                  const totalGold =
                    sumItemGold(startIds, itemCatalog) + sumItemGold(coreIds, itemCatalog);
                  const previewItems = coreIds.length > 0 ? coreIds : startIds;
                  const safeUrl = getSafeBuildUrl(b.url);

                  return (
                    <div
                      key={b.id}
                      className="group p-3 rounded-md bg-surface-container-low border border-outline-variant hover:border-primary/60 hover:bg-surface-container hover:-translate-y-0.5 transition-all duration-150 flex items-start justify-between gap-2.5"
                    >
                      <button
                        type="button"
                        onClick={() => setViewingBuild(b)}
                        className="flex-1 min-w-0 flex items-start gap-2.5 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 rounded"
                      >
                        <ChampionIcon
                          championName={b.champ}
                          className="w-9 h-9 border border-outline-variant shrink-0 group-hover:scale-105 transition-transform duration-150"
                          roundedClass="rounded-md"
                        />
                        <div className="flex flex-col gap-1.5 min-w-0 flex-1">
                          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="text-[13px] font-semibold text-on-surface truncate">
                                {b.title}
                              </span>
                              <span aria-hidden="true" className="text-on-surface-variant text-[11px]">
                                ·
                              </span>
                              <span className="text-[11px] text-on-surface-variant shrink-0">
                                {b.champ}
                              </span>
                            </div>
                            {totalGold > 0 && (
                              <span className="font-mono text-[11px] text-on-surface-variant tabular-nums shrink-0">
                                {formatGold(totalGold)}
                              </span>
                            )}
                          </div>

                          {previewItems.length > 0 ? (
                            <div className="flex flex-wrap items-center gap-1">
                              {previewItems.slice(0, 6).map((itemId, idx) => (
                                <ItemIcon
                                  key={`${b.id}-${itemId}-${idx}`}
                                  itemId={itemId}
                                  label={getItemName(itemId, itemCatalog)}
                                  className="w-6 h-6"
                                />
                              ))}
                              {situationalIds.length > 0 && (
                                <span className="font-mono text-[10px] text-on-surface-variant pl-0.5 tabular-nums">
                                  +{situationalIds.length} flex
                                </span>
                              )}
                            </div>
                          ) : safeUrl ? (
                            <span className="font-mono text-[11px] text-on-surface-variant truncate">
                              {safeUrl}
                            </span>
                          ) : (
                            <span className="text-[11px] text-on-surface-variant">
                              Click to add items and notes
                            </span>
                          )}

                          {b.runesNote && (
                            <span className="text-[11px] text-on-surface-variant truncate">
                              {b.runesNote}
                            </span>
                          )}
                        </div>
                      </button>

                      <div className="flex items-center gap-1 shrink-0 pt-0.5">
                        {safeUrl && (
                          <a
                            href={safeUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            title="Open source link"
                            aria-label={`Open source link for ${b.title}`}
                            className="p-1.5 rounded text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high transition-colors"
                          >
                            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteBuild(b.id);
                          }}
                          title="Delete build"
                          aria-label={`Delete ${b.title}`}
                          className="p-1.5 rounded text-on-surface-variant hover:text-error hover:bg-surface-container-high transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </aside>
        </div>
      </main>

      {viewingBuild && (
        <BuildViewerModal
          build={viewingBuild}
          catalog={itemCatalog}
          onClose={() => setViewingBuild(null)}
          onEdit={(build) => {
            setViewingBuild(null);
            setEditingBuild(build);
          }}
          onDelete={onDeleteBuild}
        />
      )}

      {editingBuild !== null && (
        <BuildBuilderModal
          initialBuild={editingBuild === 'new' ? null : editingBuild}
          catalog={itemCatalog}
          catalogLoading={catalogLoading}
          onClose={() => setEditingBuild(null)}
          onSave={onSaveBuild}
        />
      )}
    </div>
  );
}
