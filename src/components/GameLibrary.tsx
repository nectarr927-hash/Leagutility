import { useEffect, useMemo, useRef, useState } from 'react';
import {
  FolderOpen,
  Link2,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Scissors,
  Search,
  Send,
  Trash2,
  Upload,
  Video,
} from 'lucide-react';
import type { RiotSummonerProfile } from '../shared/riotTypes';
import type { LocalVodMeta, MatchRecord } from '../types';
import { getSummonerIconUrl, useDDragonVersion } from '../utils/championIcons';
import { formatBytes } from '../utils/vodStorage';
import { ChampionIcon, ItemIcon } from './ChampionIcon';
import { ScoreRing } from './ScoreRing';

interface GameLibraryProps {
  matches: MatchRecord[];
  vods: LocalVodMeta[];
  isRecording: boolean;
  linkedRiotId: string | null;
  summonerProfile: RiotSummonerProfile | null;
  lookupLoading: boolean;
  obsDir?: string;
  hotkeyRecord?: string;
  onSyncAccount: () => Promise<void>;
  onOpenSettings: () => void;
  onToggleRecording: () => void;
  onOpenReplay: (matchId: string) => void;
  onOpenClips: () => void;
  onQuickSend: (match: MatchRecord) => void;
  onDeleteMatch: (matchId: string) => void;
  onClearAllMatches: () => void;
  onPlayVod: (vodId: string) => void;
  onClipVod: (vodId: string) => void;
  onDownloadVod: (vod: LocalVodMeta) => void;
  onDeleteVod: (vodId: string) => void;
  onBulkDeleteVods?: (vodIds: string[]) => Promise<void>;
  onRenameVod?: (vod: LocalVodMeta, newTitle: string) => Promise<void>;
  onOpenFolder?: (nativeFileName?: string) => void;
  onTogglePinVod: (vodId: string) => void;
  onImportVideoFile: (file: File) => void;
  onAttachVodToMatch: (vodId: string, matchId: string) => void;
}

function formatDuration(sec: number): string {
  const clamped = Math.max(0, Math.floor(sec));
  const m = String(Math.floor(clamped / 60)).padStart(2, '0');
  const s = String(clamped % 60).padStart(2, '0');
  return `${m}:${s}`;
}

export function GameLibrary({
  matches,
  vods,
  isRecording,
  linkedRiotId,
  summonerProfile,
  lookupLoading,
  obsDir: _obsDir,
  hotkeyRecord = 'F8',
  onSyncAccount,
  onOpenSettings,
  onToggleRecording,
  onOpenReplay,
  onOpenClips,
  onQuickSend,
  onDeleteMatch,
  onClearAllMatches,
  onOpenFolder,
  onImportVideoFile,
}: GameLibraryProps) {
  const ddVersion = useDDragonVersion();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [iconFailed, setIconFailed] = useState(false);
  useEffect(() => {
    setIconFailed(false);
  }, [summonerProfile?.profileIconId]);
  const [searchQuery, setSearchQuery] = useState('');
  const [queueFilter, setQueueFilter] = useState('All Queues');
  const [roleFilter, setRoleFilter] = useState('All Roles');
  const [resultFilter, setResultFilter] = useState('All Results');
  const [patchFilter, setPatchFilter] = useState('All Patches');
  const [confirmClear, setConfirmClear] = useState(false);
  const isLinked = Boolean(linkedRiotId || summonerProfile);

  const clipsAndUnlinkedCount = useMemo(
    () => vods.filter((v) => v.isClip || !v.matchId).length,
    [vods]
  );

  const patchOptions = useMemo(() => {
    const unique = Array.from(new Set(matches.map((m) => `Patch ${m.patch}`)));
    return ['All Patches', ...unique];
  }, [matches]);

  const roleOptions = useMemo(() => {
    const unique = Array.from(new Set(matches.map((m) => m.role).filter(Boolean)));
    return ['All Roles', ...unique];
  }, [matches]);

  const queueOptions = useMemo(() => {
    const unique = Array.from(new Set(matches.map((m) => m.queue).filter(Boolean)));
    return ['All Queues', ...unique];
  }, [matches]);

  const filteredMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return matches.filter((m) => {
      if (queueFilter !== 'All Queues' && m.queue !== queueFilter) return false;
      if (roleFilter !== 'All Roles' && m.role !== roleFilter) return false;
      if (resultFilter !== 'All Results' && m.result !== resultFilter) return false;
      if (patchFilter !== 'All Patches' && `Patch ${m.patch}` !== patchFilter) return false;
      if (q) {
        const teamIds = [...m.blueTeam, ...m.redTeam]
          .map((p) => p.summonerId ?? '')
          .join(' ');
        const haystack = `${m.champion} ${m.queue} ${m.kills}/${m.deaths}/${m.assists} ${m.opponent} ${m.opponentSummoner ?? ''} ${teamIds} ${m.buildSummary} ${m.summoner}`.toLowerCase();
        return haystack.includes(q);
      }
      return true;
    });
  }, [matches, searchQuery, queueFilter, roleFilter, resultFilter, patchFilter]);

  const summaryStats = useMemo(() => {
    const count = filteredMatches.length;
    if (count === 0) return null;
    let wins = 0;
    let losses = 0;
    let kills = 0;
    let deaths = 0;
    let assists = 0;
    let csPerMinSum = 0;
    for (const m of filteredMatches) {
      if (m.result === 'Victory') wins += 1;
      else losses += 1;
      kills += m.kills;
      deaths += m.deaths;
      assists += m.assists;
      csPerMinSum += m.csPerMin;
    }
    const winrate = (wins / count) * 100;
    const avgKda = (kills + assists) / Math.max(1, deaths);
    const avgCsPerMin = csPerMinSum / count;
    return { count, wins, losses, winrate, avgKda, avgCsPerMin };
  }, [filteredMatches]);

  const hasFilters =
    searchQuery.trim() !== '' ||
    queueFilter !== 'All Queues' ||
    roleFilter !== 'All Roles' ||
    resultFilter !== 'All Results' ||
    patchFilter !== 'All Patches';

  const resetFilters = () => {
    setSearchQuery('');
    setQueueFilter('All Queues');
    setRoleFilter('All Roles');
    setResultFilter('All Results');
    setPatchFilter('All Patches');
  };

  return (
    <div className="flex-1 flex flex-col min-w-0">
      <main className="flex-1 px-6 py-5 pb-20 flex flex-col gap-5 max-w-[1440px] w-full">
        {/* Top Page Title & Primary Actions */}
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="font-headline text-[22px] leading-[28px] tracking-tight font-bold text-on-surface">
              League of Legends
            </h1>
            <p className="text-[12px] text-on-surface-variant mt-0.5 tabular-nums">
              {vods.length} {vods.length === 1 ? 'recording' : 'recordings'} · {matches.length}{' '}
              {matches.length === 1 ? 'match' : 'matches'} synced
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            {isLinked ? (
              <button
                type="button"
                disabled={lookupLoading}
                onClick={() => void onSyncAccount()}
                title="Sync recent matches"
                className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
              >
                {summonerProfile && !iconFailed && (
                  <img
                    src={getSummonerIconUrl(summonerProfile.profileIconId, ddVersion)}
                    alt=""
                    referrerPolicy="no-referrer"
                    onError={() => setIconFailed(true)}
                    className="w-4 h-4 rounded-sm object-cover shrink-0"
                  />
                )}
                <span className="font-mono text-[12px]">
                  {summonerProfile
                    ? `${summonerProfile.gameName}#${summonerProfile.tagLine}`
                    : linkedRiotId}
                </span>
                {lookupLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" aria-hidden="true" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5 text-on-surface-variant" aria-hidden="true" />
                )}
              </button>
            ) : (
              <button
                type="button"
                onClick={onOpenSettings}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary transition-colors text-[12px] font-semibold cursor-pointer whitespace-nowrap"
              >
                <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Link Riot Account</span>
              </button>
            )}

            <input
              ref={fileInputRef}
              type="file"
              accept="video/mp4,video/webm,video/quicktime,video/x-matroska,video/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onImportVideoFile(f);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary transition-colors cursor-pointer whitespace-nowrap text-[12px] font-semibold"
            >
              <Upload className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Import Video</span>
            </button>

            <button
              type="button"
              onClick={onToggleRecording}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-[12px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                isRecording
                  ? 'border border-error bg-error-container text-on-error-container'
                  : 'bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container'
              }`}
            >
              <Video className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{isRecording ? 'Stop Recording' : 'Record'}</span>
            </button>
          </div>
        </header>

        {/* Search & Toolbar Row */}
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex-1 min-w-[220px] max-w-md block">
              <span className="sr-only">Search recordings and matches</span>
              <div className="relative flex items-center">
                <Search
                  className="w-4 h-4 text-on-surface-variant absolute left-3 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search recordings, champion, summoner, or KDA..."
                  className="w-full pl-9 pr-3 py-1.5 rounded-lg bg-surface-container-low border border-outline-variant text-[13px] text-on-surface placeholder:text-on-surface-variant focus:border-primary focus:outline-none transition-colors"
                />
              </div>
            </label>

            <div className="flex items-center gap-2 shrink-0 flex-wrap">
              {onOpenFolder && (
                <button
                  type="button"
                  onClick={() => onOpenFolder()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-container-low border border-outline-variant text-on-surface-variant hover:text-on-surface hover:border-primary transition-colors cursor-pointer whitespace-nowrap text-[12px] font-semibold"
                >
                  <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Open folder</span>
                </button>
              )}

              <button
                type="button"
                onClick={onOpenClips}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary transition-colors cursor-pointer whitespace-nowrap text-[12px] font-semibold"
              >
                <Scissors className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Clips</span>
                {clipsAndUnlinkedCount > 0 && (
                  <span className="ml-0.5 px-1.5 py-0.5 rounded bg-primary-tint border border-primary/40 font-mono text-[10px] leading-none text-on-primary-tint tabular-nums">
                    {clipsAndUnlinkedCount}
                  </span>
                )}
              </button>
            </div>
          </div>

          {matches.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Queue filter"
                value={queueFilter}
                onChange={(e) => setQueueFilter(e.target.value)}
                className="px-2.5 py-1 rounded-md bg-surface-container-low border border-outline-variant text-[12px] text-on-surface-variant focus:border-primary focus:text-on-surface focus:outline-none cursor-pointer"
              >
                {queueOptions.map((opt) => (
                  <option key={opt}>{opt}</option>
                ))}
              </select>
              <select
                aria-label="Role filter"
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value)}
                className="px-2.5 py-1 rounded-md bg-surface-container-low border border-outline-variant text-[12px] text-on-surface-variant focus:border-primary focus:text-on-surface focus:outline-none cursor-pointer"
              >
                {roleOptions.map((opt) => (
                  <option key={opt}>{opt}</option>
                ))}
              </select>
              <select
                aria-label="Result filter"
                value={resultFilter}
                onChange={(e) => setResultFilter(e.target.value)}
                className="px-2.5 py-1 rounded-md bg-surface-container-low border border-outline-variant text-[12px] text-on-surface-variant focus:border-primary focus:text-on-surface focus:outline-none cursor-pointer"
              >
                <option>All Results</option>
                <option>Victory</option>
                <option>Defeat</option>
              </select>
              <select
                aria-label="Patch filter"
                value={patchFilter}
                onChange={(e) => setPatchFilter(e.target.value)}
                className="px-2.5 py-1 rounded-md bg-surface-container-low border border-outline-variant text-[12px] text-on-surface-variant focus:border-primary focus:text-on-surface focus:outline-none cursor-pointer"
              >
                {patchOptions.map((opt) => (
                  <option key={opt}>{opt}</option>
                ))}
              </select>

              {hasFilters && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[12px] text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Reset</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Match History */}
        <section className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-4 flex-wrap">
              <h2 className="font-headline text-[14px] font-semibold text-on-surface">
                Match History ({filteredMatches.length})
              </h2>
              {summaryStats && (
                <div className="flex items-center gap-4 text-[12px] font-mono tabular-nums text-on-surface-variant">
                  <span>
                    <strong className="text-win font-semibold">{summaryStats.wins}W</strong>
                    <span className="mx-1">–</span>
                    <strong className="text-loss font-semibold">{summaryStats.losses}L</strong>
                  </span>
                  <span>
                    WR{' '}
                    <strong
                      className={
                        summaryStats.winrate >= 50 ? 'text-win' : 'text-loss'
                      }
                    >
                      {summaryStats.winrate.toFixed(0)}%
                    </strong>
                  </span>
                  <span>
                    KDA <strong className="text-on-surface">{summaryStats.avgKda.toFixed(2)}</strong>
                  </span>
                  <span>
                    CS/m{' '}
                    <strong className="text-on-surface">
                      {summaryStats.avgCsPerMin.toFixed(1)}
                    </strong>
                  </span>
                </div>
              )}
              {clipsAndUnlinkedCount > 0 && (
                <button
                  type="button"
                  onClick={onOpenClips}
                  className="inline-flex items-center gap-1.5 text-[12px] text-on-surface-variant hover:text-primary transition-colors cursor-pointer"
                >
                  <Scissors className="w-3.5 h-3.5" aria-hidden="true" />
                  <span className="tabular-nums">
                    {clipsAndUnlinkedCount} clip{clipsAndUnlinkedCount === 1 ? '' : 's'} / unlinked in Clips
                  </span>
                </button>
              )}
            </div>

            {matches.length > 0 && (
              <div className="flex items-center gap-2">
                {confirmClear ? (
                  <>
                    <span className="text-[12px] text-error font-medium">
                      Clear all {matches.length} matches?
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        onClearAllMatches();
                        setConfirmClear(false);
                      }}
                      className="px-2.5 py-1 rounded-md bg-error text-on-error text-[12px] font-semibold cursor-pointer hover:opacity-90"
                    >
                      Confirm Clear
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClear(false)}
                      className="px-2.5 py-1 rounded-md bg-surface-container-low border border-outline-variant text-[12px] text-on-surface-variant hover:text-on-surface cursor-pointer"
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClear(true)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-surface-container-low border border-outline-variant text-[12px] text-on-surface-variant hover:text-error hover:border-error transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Clear All</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {matches.length === 0 ? (
            <div className="rounded-lg bg-surface-container-lowest border border-outline-variant/45 p-12 flex flex-col items-center justify-center text-center gap-3">
              <p className="font-headline text-[16px] font-semibold text-on-surface">
                No matches synced yet
              </p>
              <p className="text-[13px] text-on-surface-variant max-w-md">
                {isLinked
                  ? `Click Sync in the header to pull your recent games with CS timelines, or press ${hotkeyRecord} to record locally.`
                  : `Link your Riot account once in Settings to sync your summoner icon and recent games, or press ${hotkeyRecord} to record locally.`}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 mt-1">
                {isLinked ? (
                  <button
                    type="button"
                    disabled={lookupLoading}
                    onClick={() => void onSyncAccount()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container disabled:opacity-50 transition-colors text-[13px] font-semibold cursor-pointer"
                  >
                    <RefreshCw className="w-4 h-4" aria-hidden="true" />
                    <span>{lookupLoading ? 'Syncing…' : 'Sync Matches'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container transition-colors text-[13px] font-semibold cursor-pointer"
                  >
                    <Link2 className="w-4 h-4" aria-hidden="true" />
                    <span>Link Riot Account</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onToggleRecording}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary transition-colors text-[13px] font-semibold cursor-pointer"
                >
                  <Video className="w-4 h-4" aria-hidden="true" />
                  <span>{isRecording ? 'Stop Recording' : `Record Screen (${hotkeyRecord})`}</span>
                </button>
              </div>
            </div>
          ) : filteredMatches.length === 0 ? (
            <div className="rounded-lg bg-surface-container-lowest border border-outline-variant/45 p-10 flex flex-col items-center justify-center text-center gap-3">
              <p className="font-headline text-[15px] font-semibold text-on-surface">
                No matches match your filters
              </p>
              <button
                type="button"
                onClick={resetFilters}
                className="px-4 py-2 rounded-lg bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container transition-colors text-[13px] font-semibold cursor-pointer"
              >
                Reset Filters
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {filteredMatches.map((match) => {
                const isWin = match.result === 'Victory';
                const linkedVod = vods.find((v) => v.id === match.vodId || v.matchId === match.id);
                const kdaValue = ((match.kills + match.assists) / Math.max(1, match.deaths)).toFixed(
                  2
                );
                return (
                  <article
                    key={match.id}
                    tabIndex={0}
                    role="button"
                    aria-label={`Open ${match.champion} ${match.result} replay (${match.kills}/${match.deaths}/${match.assists})`}
                    onClick={() => onOpenReplay(match.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onOpenReplay(match.id);
                      }
                    }}
                    className="rounded-lg bg-surface-container-lowest border border-outline-variant/45 transition-colors duration-150 hover:bg-surface-container-low hover:border-outline/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-4 cursor-pointer group"
                  >
                    <div className="flex items-center gap-4 min-w-0 flex-1 flex-wrap sm:flex-nowrap">
                      {/* Col 1: WIN/LOSS + Duration + Queue + Time · Patch */}
                      <div className="w-36 shrink-0 flex flex-col">
                        <div className="flex items-center gap-2">
                          <span
                            className={`text-[12px] font-bold tracking-wide uppercase ${
                              isWin ? 'text-win' : 'text-loss'
                            }`}
                          >
                            {isWin ? 'WIN' : 'LOSS'}
                          </span>
                          <span className="font-mono text-[12px] font-semibold text-on-surface tabular-nums">
                            {match.duration}
                          </span>
                        </div>
                        <span className="text-[12px] font-medium text-on-surface truncate">
                          {match.queue}
                        </span>
                        <span className="text-[11px] text-on-surface-variant truncate">
                          {match.timeAgo} · Patch {match.patch}
                        </span>
                      </div>

                      {/* Col 2: Summoner + Role/Rank */}
                      <div className="hidden md:flex w-32 shrink-0 flex-col min-w-0">
                        <span className="text-[12px] font-medium text-on-surface truncate">
                          {match.summoner}
                        </span>
                        <span className="text-[11px] text-on-surface-variant truncate">
                          {match.role} · {match.rank}
                        </span>
                      </div>

                      {/* Col 3: Champion Portrait & Name */}
                      <div className="flex items-center gap-2.5 w-36 shrink-0 min-w-0">
                        <ChampionIcon
                          championName={match.champion}
                          className="w-10 h-10 border border-outline-variant/45 shrink-0"
                          roundedClass="rounded-md"
                        />
                        <div className="flex flex-col min-w-0">
                          <span className="font-headline text-[14px] font-semibold text-on-surface truncate group-hover:text-primary transition-colors">
                            {match.champion}
                          </span>
                          {linkedVod ? (
                            <span className="inline-flex items-center gap-1 font-mono text-[10px] text-on-primary-tint tabular-nums truncate">
                              <Play className="w-2.5 h-2.5 fill-current shrink-0" aria-hidden="true" />
                              <span>
                                {linkedVod.durationSec > 0
                                  ? `${formatDuration(linkedVod.durationSec)} · `
                                  : ''}
                                {linkedVod.sizeBytes > 0
                                  ? formatBytes(linkedVod.sizeBytes)
                                  : 'Recorded'}
                              </span>
                            </span>
                          ) : (
                            <span className="font-mono text-[10px] text-on-surface-variant/70">
                              No recording
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Col 4: K/D/A + KDA + CS */}
                      <div className="w-32 shrink-0 flex flex-col">
                        <span className="font-mono text-[14px] font-bold text-on-surface tabular-nums">
                          {match.kills}{' '}
                          <span className="text-on-surface-variant font-normal">/</span>{' '}
                          {match.deaths}{' '}
                          <span className="text-on-surface-variant font-normal">/</span>{' '}
                          {match.assists}
                        </span>
                        <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                          {kdaValue} KDA
                        </span>
                        <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                          {match.cs} CS ({match.csPerMin.toFixed(1)})
                        </span>
                      </div>

                      {/* Col 5: Items + vs Opponent */}
                      <div className="hidden lg:flex items-center gap-3 flex-1 min-w-0">
                        {match.itemIds && match.itemIds.length > 0 ? (
                          <div className="flex items-center gap-1 shrink-0">
                            {match.itemIds.slice(0, 6).map((itemId, i) => (
                              <ItemIcon
                                key={`${match.id}-item-${itemId}-${i}`}
                                itemId={itemId}
                                label={match.items[i]?.name ?? `Item #${itemId}`}
                                className="w-6 h-6"
                              />
                            ))}
                          </div>
                        ) : (
                          <span className="font-mono text-[11px] text-on-surface-variant truncate max-w-[140px]">
                            {match.buildSummary}
                          </span>
                        )}

                        <span className="text-[11px] text-on-surface-variant shrink-0">vs</span>

                        <div className="flex items-center gap-2 min-w-0">
                          <ChampionIcon
                            championName={match.opponent}
                            className="w-8 h-8 border border-outline-variant/45 shrink-0"
                            roundedClass="rounded-md"
                          />
                          <div className="hidden xl:flex flex-col min-w-0">
                            <span className="font-mono text-[12px] font-medium text-on-surface tabular-nums truncate">
                              {match.opponentKda}
                            </span>
                            <span className="text-[11px] text-on-surface-variant truncate">
                              {match.opponentSummoner ?? match.opponent}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Col 6: ScoreRing + Actions */}
                    <div
                      className="flex items-center justify-between sm:justify-end gap-3 shrink-0"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <ScoreRing score={match.score} isWin={isWin} size={40} />

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onOpenReplay(match.id)}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border transition-colors text-[12px] font-semibold cursor-pointer whitespace-nowrap ${
                            linkedVod
                              ? 'bg-primary text-on-primary border-primary hover:bg-primary-container hover:text-on-primary-container'
                              : 'bg-surface-container-low border-outline-variant text-on-surface hover:border-primary hover:bg-primary hover:text-on-primary'
                          }`}
                        >
                          {linkedVod && <Play className="w-3 h-3 fill-current" aria-hidden="true" />}
                          <span>{linkedVod ? 'Watch Replay' : 'Analytics'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onQuickSend(match)}
                          title="Send match summary to Discord"
                          aria-label={`Send ${match.champion} match to Discord`}
                          className="inline-flex items-center justify-center p-1.5 rounded-md bg-surface-container-low border border-outline-variant text-on-surface-variant hover:text-on-surface hover:border-discord transition-colors cursor-pointer"
                        >
                          <Send className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteMatch(match.id)}
                          aria-label={`Delete ${match.champion} match from history`}
                          title="Delete match"
                          className="inline-flex items-center justify-center p-1.5 rounded-md bg-surface-container-low border border-outline-variant text-on-surface-variant hover:text-error hover:border-error transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
