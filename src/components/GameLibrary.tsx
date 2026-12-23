import { useMemo, useRef, useState } from 'react';
import {
  Download,
  Film,
  Link2,
  Loader2,
  Pin,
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

interface GameLibraryProps {
  matches: MatchRecord[];
  vods: LocalVodMeta[];
  isRecording: boolean;
  linkedRiotId: string | null;
  summonerProfile: RiotSummonerProfile | null;
  lookupLoading: boolean;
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

function formatTimestamp(ms: number): string {
  try {
    return new Date(ms).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export function GameLibrary({
  matches,
  vods,
  isRecording,
  linkedRiotId,
  summonerProfile,
  lookupLoading,
  onSyncAccount,
  onOpenSettings,
  onToggleRecording,
  onOpenReplay,
  onOpenClips,
  onQuickSend,
  onDeleteMatch,
  onClearAllMatches,
  onPlayVod,
  onClipVod,
  onDownloadVod,
  onDeleteVod,
  onTogglePinVod,
  onImportVideoFile,
  onAttachVodToMatch,
}: GameLibraryProps) {
  const ddVersion = useDDragonVersion();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [iconFailed, setIconFailed] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [queueFilter, setQueueFilter] = useState('All Queues');
  const [roleFilter, setRoleFilter] = useState('All Roles');
  const [resultFilter, setResultFilter] = useState('All Results');
  const [patchFilter, setPatchFilter] = useState('All Patches');
  const [confirmClear, setConfirmClear] = useState(false);
  const isLinked = Boolean(linkedRiotId || summonerProfile);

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
      {/* Top Header */}
      <header className="px-6 py-4 border-b border-outline-variant bg-surface flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-headline text-[24px] leading-[30px] tracking-tight font-bold text-on-surface">
            Game Library
          </h1>
          <p className="text-[12px] text-on-surface-variant mt-0.5">
            Local gameplay recordings and synced League match history
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0 flex-wrap">
          {isLinked ? (
            <button
              type="button"
              disabled={lookupLoading}
              onClick={() => void onSyncAccount()}
              title="Sync recent matches"
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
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
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary transition-colors text-[12px] font-semibold cursor-pointer whitespace-nowrap"
            >
              <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Link Riot Account</span>
            </button>
          )}
          <button
            type="button"
            onClick={onToggleRecording}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-[12px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              isRecording
                ? 'border-error bg-error-container text-on-error-container'
                : 'border-primary bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container'
            }`}
          >
            <Video className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{isRecording ? 'Stop Recording (F8)' : 'Record Screen (F8)'}</span>
          </button>
        </div>
      </header>

      <main className="flex-1 px-6 py-6 pb-20 flex flex-col gap-6 max-w-[1440px] w-full">
        {/* Local Recordings (IndexedDB) */}
        <section className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-headline text-[16px] font-semibold text-on-surface">
                Local Recordings ({vods.length})
              </h2>
              <p className="text-[12px] text-on-surface-variant">
                Captured directly in your browser and saved locally in IndexedDB as WebM video
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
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
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary transition-colors cursor-pointer whitespace-nowrap shrink-0 text-[12px] font-semibold"
              >
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Import Video</span>
              </button>
              <button
                type="button"
                onClick={onOpenClips}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-discord text-on-discord hover:opacity-90 transition-opacity cursor-pointer whitespace-nowrap shrink-0 text-[12px] font-semibold"
              >
                <Send className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Clips &amp; Discord</span>
              </button>
            </div>
          </div>

          {vods.length === 0 ? (
            <div className="rounded-md bg-surface-container-lowest border border-outline-variant px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <Film className="w-4 h-4 text-on-surface-variant shrink-0" aria-hidden="true" />
                <p className="text-[13px] text-on-surface-variant truncate">
                  No local recordings yet — press <span className="font-mono text-on-surface">F8</span> to capture or import a video file.
                </p>
              </div>
              <button
                type="button"
                onClick={onToggleRecording}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[12px] font-semibold transition-colors cursor-pointer shrink-0 whitespace-nowrap ${
                  isRecording
                    ? 'bg-error-container text-on-error-container border border-error'
                    : 'bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container'
                }`}
              >
                <Video className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{isRecording ? 'Stop Recording' : 'Start Capture'}</span>
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {vods.map((vod) => (
                <article
                  key={vod.id}
                  className="rounded-md bg-surface-container-lowest border border-outline-variant p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="inline-flex items-center justify-center w-9 h-9 rounded-md bg-primary-tint border border-primary/40 text-on-primary-tint shrink-0">
                      <Film className="w-4 h-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="font-headline text-[14px] font-semibold text-on-surface truncate">
                        {vod.title}
                      </p>
                      <p className="font-mono text-[11px] text-on-surface-variant tabular-nums truncate">
                        {formatTimestamp(vod.createdAt)} · {formatDuration(vod.durationSec)} ·{' '}
                        {formatBytes(vod.sizeBytes)} · {vod.resolution} {vod.fps}fps
                        {vod.pinned ? ' · Pinned' : ''}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {matches.length > 0 && (
                      <select
                        aria-label="Link recording to match"
                        value={vod.matchId ?? ''}
                        onChange={(e) => {
                          if (e.target.value) onAttachVodToMatch(vod.id, e.target.value);
                        }}
                        className="px-2.5 py-1.5 rounded-md bg-surface-container-low border border-outline-variant font-mono text-[11px] text-on-surface-variant focus:border-primary focus:text-on-surface focus:outline-none cursor-pointer"
                      >
                        <option value="">Unlinked</option>
                        {matches.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.champion} · {m.kills}/{m.deaths}/{m.assists}
                          </option>
                        ))}
                      </select>
                    )}

                    <button
                      type="button"
                      onClick={() => onPlayVod(vod.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container text-[12px] font-semibold cursor-pointer"
                    >
                      <Play className="w-3 h-3 fill-current" aria-hidden="true" />
                      <span>Watch</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onClipVod(vod.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary text-[12px] font-semibold cursor-pointer"
                    >
                      <Scissors className="w-3 h-3" aria-hidden="true" />
                      <span>Clip</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDownloadVod(vod)}
                      aria-label={`Download ${vod.title}`}
                      className="inline-flex items-center justify-center p-1.5 rounded-md bg-surface-container-low border border-outline-variant text-on-surface-variant hover:text-on-surface hover:border-primary cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onTogglePinVod(vod.id)}
                      aria-label={vod.pinned ? `Unpin ${vod.title}` : `Pin ${vod.title}`}
                      title={vod.pinned ? 'Unpin (allow auto-cleanup)' : 'Pin (protect from auto-cleanup)'}
                      className={`inline-flex items-center justify-center p-1.5 rounded-md border transition-colors cursor-pointer ${
                        vod.pinned
                          ? 'bg-primary-tint border-primary text-on-primary-tint'
                          : 'bg-surface-container-low border-outline-variant text-on-surface-variant hover:text-on-surface hover:border-primary'
                      }`}
                    >
                      <Pin className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteVod(vod.id)}
                      aria-label={`Delete ${vod.title}`}
                      className="inline-flex items-center justify-center p-1.5 rounded-md bg-surface-container-low border border-outline-variant text-on-surface-variant hover:text-error hover:border-error cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

        {/* Fetched Riot Matches */}
        <section className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-headline text-[16px] font-semibold text-on-surface">
              Match History ({matches.length})
            </h2>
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

          {matches.length > 0 && (
            <div className="flex flex-col gap-3">
              {summaryStats && (
                <div
                  aria-label="Recent match summary"
                  className="grid grid-cols-2 sm:grid-cols-4 gap-2.5"
                >
                  <div className="px-3.5 py-2.5 rounded-md bg-surface-container-lowest border border-outline-variant flex items-baseline justify-between gap-2">
                    <span className="text-[12px] text-on-surface-variant">Record</span>
                    <span className="font-mono text-[14px] font-semibold text-on-surface tabular-nums">
                      <span className="text-secondary">{summaryStats.wins}W</span>
                      <span className="text-on-surface-variant mx-1">–</span>
                      <span className="text-error">{summaryStats.losses}L</span>
                    </span>
                  </div>
                  <div className="px-3.5 py-2.5 rounded-md bg-surface-container-lowest border border-outline-variant flex items-baseline justify-between gap-2">
                    <span className="text-[12px] text-on-surface-variant">Winrate</span>
                    <span
                      className={`font-mono text-[14px] font-semibold tabular-nums ${
                        summaryStats.winrate >= 50 ? 'text-secondary' : 'text-error'
                      }`}
                    >
                      {summaryStats.winrate.toFixed(0)}%
                    </span>
                  </div>
                  <div className="px-3.5 py-2.5 rounded-md bg-surface-container-lowest border border-outline-variant flex items-baseline justify-between gap-2">
                    <span className="text-[12px] text-on-surface-variant">Avg KDA</span>
                    <span className="font-mono text-[14px] font-semibold text-on-surface tabular-nums">
                      {summaryStats.avgKda.toFixed(2)}
                    </span>
                  </div>
                  <div className="px-3.5 py-2.5 rounded-md bg-surface-container-lowest border border-outline-variant flex items-baseline justify-between gap-2">
                    <span className="text-[12px] text-on-surface-variant">Avg CS/m</span>
                    <span className="font-mono text-[14px] font-semibold text-on-surface tabular-nums">
                      {summaryStats.avgCsPerMin.toFixed(1)}
                    </span>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <label className="flex-1 min-w-[220px] max-w-sm block">
                  <span className="sr-only">Search games</span>
                  <div className="relative flex items-center">
                    <Search
                      className="w-4 h-4 text-on-surface-variant absolute left-3 pointer-events-none"
                      aria-hidden="true"
                    />
                    <input
                      type="search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search champion, queue, or KDA..."
                      className="w-full pl-9 pr-3 py-1.5 rounded-md bg-surface-container-low border border-outline-variant text-[13px] text-on-surface placeholder:text-on-surface-variant focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none transition-colors"
                    />
                  </div>
                </label>

                <select
                  aria-label="Queue filter"
                  value={queueFilter}
                  onChange={(e) => setQueueFilter(e.target.value)}
                  className="px-3 py-1.5 rounded-md bg-surface-container-low border border-outline-variant text-[12px] text-on-surface-variant focus:border-primary focus:text-on-surface focus:outline-none cursor-pointer"
                >
                  {queueOptions.map((opt) => (
                    <option key={opt}>{opt}</option>
                  ))}
                </select>
                <select
                  aria-label="Role filter"
                  value={roleFilter}
                  onChange={(e) => setRoleFilter(e.target.value)}
                  className="px-3 py-1.5 rounded-md bg-surface-container-low border border-outline-variant text-[12px] text-on-surface-variant focus:border-primary focus:text-on-surface focus:outline-none cursor-pointer"
                >
                  {roleOptions.map((opt) => (
                    <option key={opt}>{opt}</option>
                  ))}
                </select>
                <select
                  aria-label="Result filter"
                  value={resultFilter}
                  onChange={(e) => setResultFilter(e.target.value)}
                  className="px-3 py-1.5 rounded-md bg-surface-container-low border border-outline-variant text-[12px] text-on-surface-variant focus:border-primary focus:text-on-surface focus:outline-none cursor-pointer"
                >
                  <option>All Results</option>
                  <option>Victory</option>
                  <option>Defeat</option>
                </select>
                <select
                  aria-label="Patch filter"
                  value={patchFilter}
                  onChange={(e) => setPatchFilter(e.target.value)}
                  className="px-3 py-1.5 rounded-md bg-surface-container-low border border-outline-variant text-[12px] text-on-surface-variant focus:border-primary focus:text-on-surface focus:outline-none cursor-pointer"
                >
                  {patchOptions.map((opt) => (
                    <option key={opt}>{opt}</option>
                  ))}
                </select>

                {hasFilters && (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-[12px] text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Reset</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {matches.length === 0 ? (
            <div className="rounded-md bg-surface-container-lowest border border-outline-variant p-12 flex flex-col items-center justify-center text-center gap-3">
              <p className="font-headline text-[16px] font-semibold text-on-surface">
                No matches synced yet
              </p>
              <p className="text-[13px] text-on-surface-variant max-w-md">
                {isLinked
                  ? 'Click Sync Matches to pull your recent games with CS timelines, or press F8 to record locally.'
                  : 'Link your Riot account once in Settings to sync your summoner icon and recent games, or press F8 to record locally.'}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 mt-1">
                {isLinked ? (
                  <button
                    type="button"
                    disabled={lookupLoading}
                    onClick={() => void onSyncAccount()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container disabled:opacity-50 transition-colors text-[13px] font-semibold cursor-pointer"
                  >
                    <RefreshCw className="w-4 h-4" aria-hidden="true" />
                    <span>{lookupLoading ? 'Syncing…' : 'Sync Matches'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container transition-colors text-[13px] font-semibold cursor-pointer"
                  >
                    <Link2 className="w-4 h-4" aria-hidden="true" />
                    <span>Link Riot Account</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onToggleRecording}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary transition-colors text-[13px] font-semibold cursor-pointer"
                >
                  <Video className="w-4 h-4" aria-hidden="true" />
                  <span>{isRecording ? 'Stop Recording' : 'Record Screen (F8)'}</span>
                </button>
              </div>
            </div>
          ) : filteredMatches.length === 0 ? (
            <div className="rounded-md bg-surface-container-lowest border border-outline-variant p-10 flex flex-col items-center justify-center text-center gap-3">
              <p className="font-headline text-[15px] font-semibold text-on-surface">
                No matches match your filters
              </p>
              <button
                type="button"
                onClick={resetFilters}
                className="px-4 py-2 rounded-md bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container transition-colors text-[13px] font-semibold cursor-pointer"
              >
                Reset Filters
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-2.5">
              {filteredMatches.map((match, idx) => {
                const isWin = match.result === 'Victory';
                const linkedVod = vods.find((v) => v.id === match.vodId || v.matchId === match.id);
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
                    className={`rounded-md bg-surface-container-lowest border border-outline-variant transition-[transform,background-color,border-color,box-shadow] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-0.5 motion-reduce:hover:translate-y-0 hover:bg-surface-container-low focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 p-3.5 cursor-pointer group ${
                      isWin
                        ? 'hover:border-secondary/60 hover:shadow-[0_8px_24px_-12px_color-mix(in_srgb,var(--color-secondary)_35%,transparent)]'
                        : 'hover:border-error/60 hover:shadow-[0_8px_24px_-12px_color-mix(in_srgb,var(--color-error)_35%,transparent)]'
                    }`}
                  >
                    <div className="flex items-center gap-3.5 min-w-0 flex-wrap sm:flex-nowrap">
                      <span
                        className={`w-1 group-hover:w-1.5 h-12 rounded-full shrink-0 transition-[width,filter] duration-150 group-hover:brightness-125 ${
                          isWin ? 'bg-secondary' : 'bg-error'
                        }`}
                        aria-hidden="true"
                      />

                      <div className="w-32 shrink-0 flex flex-col">
                        <span className="text-[13px] font-semibold text-on-surface truncate">
                          {match.queue}
                        </span>
                        <span className="text-[12px] text-on-surface-variant truncate">
                          {match.timeAgo} · {match.patch}
                        </span>
                        <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                          {match.duration}
                        </span>
                      </div>

                      <div className="w-44 shrink-0 flex items-center gap-2.5 min-w-0">
                        <div className="shrink-0 overflow-hidden rounded-md transition-transform duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-105 motion-reduce:group-hover:scale-100">
                          <ChampionIcon
                            championName={match.champion}
                            className={`w-9 h-9 border transition-colors duration-150 ${
                              isWin
                                ? 'border-outline-variant group-hover:border-secondary/70'
                                : 'border-outline-variant group-hover:border-error/70'
                            }`}
                            roundedClass="rounded-md"
                          />
                        </div>
                        <div className="flex flex-col min-w-0">
                          <span
                            className={`font-headline text-[15px] font-semibold text-on-surface transition-colors duration-150 truncate ${
                              isWin ? 'group-hover:text-secondary' : 'group-hover:text-error'
                            }`}
                          >
                            {match.champion}
                          </span>
                          <span className="text-[12px] text-on-surface-variant truncate">
                            {linkedVod
                              ? 'VOD attached'
                              : match.opponentSummoner
                                ? `vs ${match.opponent} · ${match.opponentSummoner}`
                                : `vs ${match.opponent}`}
                          </span>
                        </div>
                      </div>

                      <div className="w-28 shrink-0 flex flex-col">
                        <span
                          className={`font-mono text-[13px] font-semibold tabular-nums ${
                            isWin ? 'text-secondary' : 'text-error'
                          }`}
                        >
                          {match.kills} / {match.deaths} / {match.assists}
                        </span>
                        <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                          {match.cs} cs ({match.csPerMin.toFixed(1)})
                        </span>
                      </div>

                      <div className="hidden lg:flex items-center gap-2.5 text-on-surface-variant min-w-0">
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
                          <span className="font-mono text-[11px] whitespace-nowrap truncate max-w-[160px]">
                            {match.buildSummary}
                          </span>
                        )}
                        <span className="hidden xl:inline text-[12px] whitespace-nowrap truncate">
                          vs {match.opponent} ({match.opponentKda})
                        </span>
                      </div>
                    </div>

                    <div
                      className="flex items-center justify-between sm:justify-end gap-3.5 shrink-0 pl-5 sm:pl-0"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="flex flex-col items-start sm:items-end">
                        <span
                          className={`font-mono text-[18px] leading-[22px] font-semibold tabular-nums transition-colors duration-150 ${
                            isWin
                              ? 'text-on-primary-tint group-hover:text-secondary'
                              : 'text-on-surface-variant group-hover:text-on-surface'
                          }`}
                        >
                          {match.score.toFixed(1)}
                        </span>
                        <span className="text-[11px] text-on-surface-variant">Score</span>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onOpenReplay(match.id)}
                          className={`px-3 py-1.5 rounded-md text-[12px] font-semibold transition-colors duration-150 cursor-pointer whitespace-nowrap ${
                            idx === 0
                              ? 'bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container'
                              : 'bg-surface-container-low border border-outline-variant text-on-surface group-hover:border-primary hover:bg-primary hover:text-on-primary'
                          }`}
                        >
                          Replay
                        </button>
                        <button
                          type="button"
                          onClick={() => onQuickSend(match)}
                          className="px-3 py-1.5 rounded-md bg-surface-container-low border border-outline-variant text-on-surface hover:border-discord transition-colors duration-150 text-[12px] font-semibold cursor-pointer whitespace-nowrap"
                        >
                          Send
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteMatch(match.id)}
                          aria-label={`Delete ${match.champion} match from history`}
                          title="Delete match"
                          className="inline-flex items-center justify-center p-1.5 rounded-md bg-surface-container-low border border-outline-variant text-on-surface-variant opacity-80 group-hover:opacity-100 hover:text-error hover:border-error transition-[color,border-color,opacity] duration-150 cursor-pointer"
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
