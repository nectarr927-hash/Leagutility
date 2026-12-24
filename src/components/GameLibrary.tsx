import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckSquare,
  Download,
  Film,
  FolderOpen,
  LayoutGrid,
  Link2,
  List,
  Loader2,
  Pencil,
  Pin,
  Play,
  RefreshCw,
  RotateCcw,
  Scissors,
  Search,
  Send,
  Square,
  Trash2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import type { RiotSummonerProfile } from '../shared/riotTypes';
import type { LocalVodMeta, MatchRecord } from '../types';
import { getStreamUrl } from '../utils/apiClient';
import { getSummonerIconUrl, useDDragonVersion } from '../utils/championIcons';
import { formatBytes, getVodBlob } from '../utils/vodStorage';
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

function VodPreview({
  vod,
  obsDir,
}: {
  vod: LocalVodMeta;
  obsDir?: string;
}) {
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);
  const [thumbFailed, setThumbFailed] = useState(false);

  const nativeStreamUrl = useMemo(() => {
    if (!vod.nativeFileName) return null;
    const params = new URLSearchParams({ name: vod.nativeFileName });
    if (obsDir?.trim()) params.set('dir', obsDir.trim());
    return `${getStreamUrl(`/api/recorder/obs-file?${params.toString()}`)}#t=0.5`;
  }, [vod.nativeFileName, obsDir]);

  useEffect(() => {
    setThumbFailed(false);
    if (nativeStreamUrl) {
      setThumbUrl(nativeStreamUrl);
      return;
    }
    let active = true;
    let createdUrl: string | null = null;
    void getVodBlob(vod.id)
      .then((blob) => {
        if (!active || !blob) return;
        createdUrl = `${URL.createObjectURL(blob)}#t=0.5`;
        setThumbUrl(createdUrl);
      })
      .catch(() => {
        // Ignore IndexedDB read issues
      });
    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl.split('#')[0]);
    };
  }, [vod.id, nativeStreamUrl]);

  if (!thumbUrl || thumbFailed) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-surface-dim text-on-surface-variant">
        <Film className="w-7 h-7 opacity-40" aria-hidden="true" />
      </div>
    );
  }

  return (
    <video
      src={thumbUrl}
      aria-label={vod.title}
      preload="metadata"
      muted
      playsInline
      onError={() => setThumbFailed(true)}
      className="w-full h-full object-cover bg-black"
    />
  );
}

export function GameLibrary({
  matches,
  vods,
  isRecording,
  linkedRiotId,
  summonerProfile,
  lookupLoading,
  obsDir,
  hotkeyRecord = 'F8',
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
  onBulkDeleteVods,
  onRenameVod,
  onOpenFolder,
  onTogglePinVod,
  onImportVideoFile,
  onAttachVodToMatch,
}: GameLibraryProps) {
  const ddVersion = useDDragonVersion();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [iconFailed, setIconFailed] = useState(false);
  const [vodView, setVodView] = useState<'grid' | 'list'>('grid');
  const [vodKindFilter, setVodKindFilter] = useState<'all' | 'matches' | 'clips'>('all');
  const [selectMode, setSelectMode] = useState(false);
  const [selectedVodIds, setSelectedVodIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (selectedVodIds.size === 0) return;
    const valid = new Set(vods.map((v) => v.id));
    let changed = false;
    const next = new Set<string>();
    for (const id of selectedVodIds) {
      if (valid.has(id)) next.add(id);
      else changed = true;
    }
    if (changed) setSelectedVodIds(next);
  }, [vods, selectedVodIds]);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [renamingVodId, setRenamingVodId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [queueFilter, setQueueFilter] = useState('All Queues');
  const [roleFilter, setRoleFilter] = useState('All Roles');
  const [resultFilter, setResultFilter] = useState('All Results');
  const [patchFilter, setPatchFilter] = useState('All Patches');
  const [confirmClear, setConfirmClear] = useState(false);
  const isLinked = Boolean(linkedRiotId || summonerProfile);

  const toggleSelectVod = (vodId: string) => {
    setSelectedVodIds((prev) => {
      const next = new Set(prev);
      if (next.has(vodId)) next.delete(vodId);
      else next.add(vodId);
      return next;
    });
  };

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

  const filteredVods = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return vods.filter((v) => {
      if (vodKindFilter === 'clips' && !v.isClip) return false;
      if (vodKindFilter === 'matches' && v.isClip) return false;
      if (!q) return true;
      const linked = matches.find((m) => m.id === v.matchId);
      const text = `${v.title} ${v.champion ?? ''} ${v.kda ?? ''} ${linked?.champion ?? ''} ${linked?.queue ?? ''}`.toLowerCase();
      return text.includes(q);
    });
  }, [vods, matches, searchQuery, vodKindFilter]);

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

              {vods.length > 0 && (
                <div
                  className="inline-flex items-center p-0.5 rounded-lg bg-surface-container-low border border-outline-variant"
                  role="group"
                  aria-label="Recordings layout"
                >
                  <button
                    type="button"
                    onClick={() => setVodView('list')}
                    aria-label="List view"
                    aria-pressed={vodView === 'list'}
                    className={`inline-flex items-center justify-center w-7 h-7 rounded-md transition-colors cursor-pointer ${
                      vodView === 'list'
                        ? 'bg-surface-container-high text-on-surface'
                        : 'text-on-surface-variant hover:text-on-surface'
                    }`}
                  >
                    <List className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setVodView('grid')}
                    aria-label="Grid view"
                    aria-pressed={vodView === 'grid'}
                    className={`inline-flex items-center justify-center w-7 h-7 rounded-md transition-colors cursor-pointer ${
                      vodView === 'grid'
                        ? 'bg-surface-container-high text-on-surface'
                        : 'text-on-surface-variant hover:text-on-surface'
                    }`}
                  >
                    <LayoutGrid className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              )}

              {vods.length > 0 && (
                selectMode ? (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={selectedVodIds.size === 0 || bulkDeleting}
                      onClick={async () => {
                        if (selectedVodIds.size === 0) return;
                        setBulkDeleting(true);
                        try {
                          const ids = Array.from(selectedVodIds);
                          if (onBulkDeleteVods) {
                            await onBulkDeleteVods(ids);
                          } else {
                            ids.forEach((id) => onDeleteVod(id));
                          }
                          setSelectedVodIds(new Set());
                          setSelectMode(false);
                        } finally {
                          setBulkDeleting(false);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-error text-on-error disabled:opacity-50 text-[12px] font-semibold cursor-pointer whitespace-nowrap"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>
                        {bulkDeleting
                          ? 'Deleting…'
                          : `Delete (${selectedVodIds.size})`}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectMode(false);
                        setSelectedVodIds(new Set());
                      }}
                      className="px-2.5 py-1.5 rounded-lg bg-surface-container-low border border-outline-variant text-[12px] font-semibold text-on-surface-variant hover:text-on-surface cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setSelectMode(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-container-low border border-outline-variant text-on-surface-variant hover:text-on-surface hover:border-primary transition-colors cursor-pointer whitespace-nowrap text-[12px] font-semibold"
                  >
                    <CheckSquare className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Select</span>
                  </button>
                )
              )}

              <button
                type="button"
                onClick={onOpenClips}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary transition-colors cursor-pointer whitespace-nowrap text-[12px] font-semibold"
              >
                <Scissors className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Clips</span>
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

        {/* Local Recordings (4-col Thumbnail Grid or List) */}
        <section className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <h2 className="font-headline text-[14px] font-semibold text-on-surface">
                Recordings
              </h2>
              {vods.length > 0 && (
                <div className="inline-flex items-center gap-1 p-0.5 rounded-md bg-surface-container-low border border-outline-variant">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'matches', label: 'Full Matches' },
                      { id: 'clips', label: 'Clips' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setVodKindFilter(tab.id)}
                      className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                        vodKindFilter === tab.id
                          ? 'bg-surface-container-high text-on-surface'
                          : 'text-on-surface-variant hover:text-on-surface'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
              {filteredVods.length} {filteredVods.length === 1 ? 'recording' : 'recordings'}
            </span>
          </div>

          {vods.length === 0 ? (
            <div className="rounded-lg bg-surface-container-lowest border border-outline-variant px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <Film className="w-4 h-4 text-on-surface-variant shrink-0" aria-hidden="true" />
                <p className="text-[13px] text-on-surface-variant truncate">
                  No local recordings yet — press <kbd className="font-mono text-on-surface">{hotkeyRecord}</kbd> to capture or import a video file.
                </p>
              </div>
              <button
                type="button"
                onClick={onToggleRecording}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-semibold transition-colors cursor-pointer shrink-0 whitespace-nowrap ${
                  isRecording
                    ? 'bg-error-container text-on-error-container border border-error'
                    : 'bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container'
                }`}
              >
                <Video className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{isRecording ? 'Stop Recording' : 'Start Capture'}</span>
              </button>
            </div>
          ) : filteredVods.length === 0 ? (
            <p className="text-[12px] text-on-surface-variant py-2">
              No recordings match your search.
            </p>
          ) : vodView === 'grid' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5">
              {filteredVods.map((vod) => {
                const linkedMatch = matches.find((m) => m.id === vod.matchId);
                const champName = linkedMatch?.champion ?? vod.champion ?? null;
                const resultStr = linkedMatch?.result ?? vod.result ?? null;
                const isWin = resultStr === 'Victory';
                const isSelected = selectedVodIds.has(vod.id);
                const isRenaming = renamingVodId === vod.id;
                return (
                  <article key={vod.id} className="group flex flex-col gap-2">
                    <div
                      className={`relative aspect-video rounded-lg overflow-hidden bg-surface-dim border transition-colors ${
                        isSelected
                          ? 'border-primary ring-2 ring-primary/40'
                          : 'border-outline-variant group-hover:border-primary/70'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          selectMode ? toggleSelectVod(vod.id) : onPlayVod(vod.id)
                        }
                        aria-label={selectMode ? `Select ${vod.title}` : `Play ${vod.title}`}
                        className="w-full h-full block cursor-pointer"
                      >
                        <VodPreview vod={vod} obsDir={obsDir} />
                      </button>

                      {/* Selection checkbox overlay */}
                      {selectMode && (
                        <button
                          type="button"
                          onClick={() => toggleSelectVod(vod.id)}
                          aria-label={isSelected ? `Deselect ${vod.title}` : `Select ${vod.title}`}
                          className={`absolute top-2 left-2 p-1 rounded border transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-primary border-primary text-on-primary'
                              : 'bg-black/80 border-white/30 text-white'
                          }`}
                        >
                          {isSelected ? (
                            <CheckSquare className="w-3.5 h-3.5" aria-hidden="true" />
                          ) : (
                            <Square className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                        </button>
                      )}

                      {/* Top-left Clip badge */}
                      {!selectMode && vod.isClip && (
                        <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-primary/90 text-on-primary font-mono text-[10px] font-semibold pointer-events-none">
                          CLIP
                        </span>
                      )}

                      {/* Bottom-left linked match champion badge */}
                      {champName && (
                        <div className="absolute bottom-2 left-2 pointer-events-none">
                          <ChampionIcon
                            championName={champName}
                            className="w-6 h-6 border border-black/60 shadow"
                            roundedClass="rounded"
                          />
                        </div>
                      )}

                      {/* Bottom-right duration badge */}
                      <span className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-black/80 text-white font-mono text-[11px] font-semibold tabular-nums pointer-events-none">
                        {vod.durationSec > 0 ? formatDuration(vod.durationSec) : vod.nativeFileName ? 'MP4' : '00:00'}
                      </span>

                      {/* Top-right hover quick actions */}
                      {!selectMode && (
                        <div className="absolute top-2 right-2 flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                          <button
                            type="button"
                            onClick={() => onClipVod(vod.id)}
                            aria-label={`Clip ${vod.title}`}
                            title="Open in Clip Editor"
                            className="p-1.5 rounded bg-black/80 text-white hover:bg-primary transition-colors cursor-pointer"
                          >
                            <Scissors className="w-3 h-3" aria-hidden="true" />
                          </button>
                          {vod.nativeFileName && onRenameVod && (
                            <button
                              type="button"
                              onClick={() => {
                                setRenamingVodId(vod.id);
                                setRenameDraft(
                                  vod.nativeFileName
                                    ?.replace(/^Clips\//, '')
                                    .replace(/\.[^.]+$/, '') ?? vod.title
                                );
                              }}
                              aria-label={`Rename ${vod.title}`}
                              title="Rename file"
                              className="p-1.5 rounded bg-black/80 text-white hover:bg-primary transition-colors cursor-pointer"
                            >
                              <Pencil className="w-3 h-3" aria-hidden="true" />
                            </button>
                          )}
                          {vod.nativeFileName && onOpenFolder && (
                            <button
                              type="button"
                              onClick={() => onOpenFolder(vod.nativeFileName)}
                              aria-label={`Show ${vod.title} in folder`}
                              title="Reveal in folder"
                              className="p-1.5 rounded bg-black/80 text-white hover:bg-primary transition-colors cursor-pointer"
                            >
                              <FolderOpen className="w-3 h-3" aria-hidden="true" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onTogglePinVod(vod.id)}
                            aria-label={vod.pinned ? `Unpin ${vod.title}` : `Pin ${vod.title}`}
                            title={vod.pinned ? 'Unpin' : 'Pin'}
                            className={`p-1.5 rounded transition-colors cursor-pointer ${
                              vod.pinned
                                ? 'bg-primary text-on-primary'
                                : 'bg-black/80 text-white hover:bg-primary'
                            }`}
                          >
                            <Pin className="w-3 h-3" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onDownloadVod(vod)}
                            aria-label={`Download ${vod.title}`}
                            title="Download"
                            className="p-1.5 rounded bg-black/80 text-white hover:bg-primary transition-colors cursor-pointer"
                          >
                            <Download className="w-3 h-3" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteVod(vod.id)}
                            aria-label={`Delete ${vod.title}`}
                            title="Delete"
                            className="p-1.5 rounded bg-black/80 text-white hover:bg-error transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" aria-hidden="true" />
                          </button>
                        </div>
                      )}
                    </div>

                    {isRenaming && onRenameVod ? (
                      <form
                        onSubmit={async (e) => {
                          e.preventDefault();
                          if (!renameDraft.trim()) return;
                          await onRenameVod(vod, renameDraft.trim());
                          setRenamingVodId(null);
                        }}
                        className="flex items-center gap-1"
                      >
                        <input
                          type="text"
                          value={renameDraft}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          aria-label="New file name"
                          autoFocus
                          className="flex-1 min-w-0 px-2 py-1 rounded bg-surface-container-low border border-primary text-[12px] text-on-surface focus:outline-none"
                        />
                        <button
                          type="submit"
                          aria-label="Save name"
                          className="p-1 rounded bg-primary text-on-primary cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setRenamingVodId(null)}
                          aria-label="Cancel rename"
                          className="p-1 rounded bg-surface-container-low border border-outline-variant text-on-surface-variant cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </form>
                    ) : (
                      <div className="flex items-start justify-between gap-2 px-0.5">
                        <button
                          type="button"
                          onClick={() =>
                            selectMode ? toggleSelectVod(vod.id) : onPlayVod(vod.id)
                          }
                          className="min-w-0 text-left cursor-pointer"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            {resultStr && (
                              <span
                                className={`text-[12px] font-semibold shrink-0 ${
                                  isWin ? 'text-win' : 'text-loss'
                                }`}
                              >
                                {isWin ? 'Win' : 'Loss'} ·
                              </span>
                            )}
                            <span className="text-[13px] font-semibold text-on-surface truncate group-hover:text-primary transition-colors">
                              {linkedMatch
                                ? `${linkedMatch.queue} · ${linkedMatch.champion}`
                                : champName
                                  ? `${champName}${vod.kda ? ` · ${vod.kda}` : ''}`
                                  : vod.title}
                            </span>
                          </div>
                          <p className="text-[11px] text-on-surface-variant tabular-nums truncate">
                            {formatTimestamp(vod.createdAt)} · {formatBytes(vod.sizeBytes)}
                            {vod.nativeFileName ? ' · Local PC' : ''}
                            {vod.pinned ? ' · Pinned' : ''}
                          </p>
                        </button>

                        {matches.length > 0 && !selectMode && (
                          <select
                            aria-label="Link recording to match"
                            value={vod.matchId ?? ''}
                            onChange={(e) => {
                              if (e.target.value) onAttachVodToMatch(vod.id, e.target.value);
                            }}
                            className="px-1.5 py-0.5 rounded bg-surface-container-low border border-outline-variant font-mono text-[10px] text-on-surface-variant focus:border-primary focus:outline-none cursor-pointer max-w-[110px]"
                          >
                            <option value="">Link match</option>
                            {matches.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.champion} · {m.kills}/{m.deaths}/{m.assists}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {filteredVods.map((vod) => {
                const isSelected = selectedVodIds.has(vod.id);
                const isRenaming = renamingVodId === vod.id;
                return (
                  <article
                    key={vod.id}
                    className={`rounded-lg bg-surface-container-lowest border p-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3 ${
                      isSelected ? 'border-primary ring-1 ring-primary/40' : 'border-outline-variant'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {selectMode && (
                        <button
                          type="button"
                          onClick={() => toggleSelectVod(vod.id)}
                          aria-label={isSelected ? `Deselect ${vod.title}` : `Select ${vod.title}`}
                          className={`p-1 rounded border cursor-pointer shrink-0 ${
                            isSelected
                              ? 'bg-primary border-primary text-on-primary'
                              : 'bg-surface-container-low border-outline-variant text-on-surface-variant'
                          }`}
                        >
                          {isSelected ? (
                            <CheckSquare className="w-4 h-4" aria-hidden="true" />
                          ) : (
                            <Square className="w-4 h-4" aria-hidden="true" />
                          )}
                        </button>
                      )}
                      <div className="w-20 aspect-video rounded overflow-hidden bg-surface-dim border border-outline-variant shrink-0 relative">
                        <VodPreview vod={vod} obsDir={obsDir} />
                      </div>
                      <div className="min-w-0 flex-1">
                        {isRenaming && onRenameVod ? (
                          <form
                            onSubmit={async (e) => {
                              e.preventDefault();
                              if (!renameDraft.trim()) return;
                              await onRenameVod(vod, renameDraft.trim());
                              setRenamingVodId(null);
                            }}
                            className="flex items-center gap-1.5"
                          >
                            <input
                              type="text"
                              value={renameDraft}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              aria-label="New file name"
                              autoFocus
                              className="px-2 py-1 rounded bg-surface-container-low border border-primary text-[12px] text-on-surface focus:outline-none"
                            />
                            <button
                              type="submit"
                              aria-label="Save name"
                              className="p-1 rounded bg-primary text-on-primary cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setRenamingVodId(null)}
                              aria-label="Cancel rename"
                              className="p-1 rounded bg-surface-container-low border border-outline-variant text-on-surface-variant cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          </form>
                        ) : (
                          <>
                            <p className="font-headline text-[14px] font-semibold text-on-surface truncate">
                              {vod.title}
                            </p>
                            <p className="font-mono text-[11px] text-on-surface-variant tabular-nums truncate">
                              {formatTimestamp(vod.createdAt)} · {formatDuration(vod.durationSec)} ·{' '}
                              {formatBytes(vod.sizeBytes)} · {vod.resolution} {vod.fps}fps
                              {vod.nativeFileName ? ' · Local PC' : ''}
                              {vod.pinned ? ' · Pinned' : ''}
                            </p>
                          </>
                        )}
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
                      {vod.nativeFileName && onRenameVod && (
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingVodId(vod.id);
                            setRenameDraft(
                              vod.nativeFileName
                                ?.replace(/^Clips\//, '')
                                .replace(/\.[^.]+$/, '') ?? vod.title
                            );
                          }}
                          aria-label={`Rename ${vod.title}`}
                          title="Rename file"
                          className="inline-flex items-center justify-center p-1.5 rounded-md bg-surface-container-low border border-outline-variant text-on-surface-variant hover:text-on-surface hover:border-primary cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                      {vod.nativeFileName && onOpenFolder && (
                        <button
                          type="button"
                          onClick={() => onOpenFolder(vod.nativeFileName)}
                          aria-label={`Reveal ${vod.title} in folder`}
                          title="Reveal in folder"
                          className="inline-flex items-center justify-center p-1.5 rounded-md bg-surface-container-low border border-outline-variant text-on-surface-variant hover:text-on-surface hover:border-primary cursor-pointer"
                        >
                          <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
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
                );
              })}
            </div>
          )}
        </section>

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
            <div className="rounded-lg bg-surface-container-lowest border border-outline-variant p-12 flex flex-col items-center justify-center text-center gap-3">
              <p className="font-headline text-[16px] font-semibold text-on-surface">
                No matches synced yet
              </p>
              <p className="text-[13px] text-on-surface-variant max-w-md">
                {isLinked
                  ? 'Click Sync in the header to pull your recent games with CS timelines, or press F8 to record locally.'
                  : 'Link your Riot account once in Settings to sync your summoner icon and recent games, or press F8 to record locally.'}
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
                  <span>{isRecording ? 'Stop Recording' : 'Record Screen (F8)'}</span>
                </button>
              </div>
            </div>
          ) : filteredMatches.length === 0 ? (
            <div className="rounded-lg bg-surface-container-lowest border border-outline-variant p-10 flex flex-col items-center justify-center text-center gap-3">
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
                    className="rounded-lg bg-surface-container-lowest border border-outline-variant transition-colors duration-150 hover:bg-surface-container-low hover:border-outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-4 cursor-pointer group"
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
                          className="w-10 h-10 border border-outline-variant shrink-0"
                          roundedClass="rounded-md"
                        />
                        <div className="flex flex-col min-w-0">
                          <span className="font-headline text-[14px] font-semibold text-on-surface truncate group-hover:text-primary transition-colors">
                            {match.champion}
                          </span>
                          {linkedVod && (
                            <span className="font-mono text-[10px] text-on-primary-tint">
                              VOD attached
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
                            className="w-8 h-8 border border-outline-variant shrink-0"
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
                          className="px-2.5 py-1.5 rounded-md bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary hover:bg-primary hover:text-on-primary transition-colors text-[12px] font-semibold cursor-pointer whitespace-nowrap"
                        >
                          Replay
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
