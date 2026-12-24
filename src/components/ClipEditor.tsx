import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Film,
  FolderOpen,
  LayoutGrid,
  Loader2,
  Pause,
  Pencil,
  Play,
  Plus,
  Scissors,
  Send,
  Settings,
  Trash2,
  Upload,
  Video,
  Wrench,
  X,
} from 'lucide-react';
import { DISCORD_CHANNELS } from '../data/mockData';
import type { EventCategory, LocalVodMeta, MatchRecord } from '../types';
import { getStreamUrl } from '../utils/apiClient';
import {
  computeLeadInSeekSec,
  DEFAULT_JUMP_LEAD_IN_SEC,
  formatClock,
  formatSignedOffset,
  resolveAutoSyncOffsetSec,
  toSyncedTimelineEvents,
  type SyncedTimelineEvent,
} from '../utils/timelineSync';
import { formatBytes, getVodBlob } from '../utils/vodStorage';
import { ChampionIcon, EventIcon } from './ChampionIcon';

interface ClipEditorProps {
  match: MatchRecord | null;
  activeVod: LocalVodMeta | null;
  videoUrl: string | null;
  defaultChannel: string;
  webhookConfigured: boolean;
  isRecording: boolean;
  onToggleRecording: () => void;
  onOpenSettings: () => void;
  onDownloadVod: (vod: LocalVodMeta) => void;
  onExportNativeClip?: (
    vod: LocalVodMeta,
    startSec: number,
    endSec: number,
    title: string
  ) => Promise<void>;
  exportingClip?: boolean;
  onBackToReplay: () => void;
  onSendClip: (
    title: string,
    channel: string,
    description: string,
    videoClip?: { sourceName: string; startSec: number; endSec: number }
  ) => Promise<void>;
  onNotify: (msg: string) => void;
  hotkeyRecord?: string;
  hotkeyBookmark?: string;
  vods?: LocalVodMeta[];
  matches?: MatchRecord[];
  obsDir?: string;
  onSelectVod?: (vodId: string) => void;
  onAttachVodToMatch?: (vodId: string, matchId: string) => void;
  onRenameVod?: (vod: LocalVodMeta, newTitle: string) => Promise<void>;
  onOpenFolder?: (nativeFileName?: string) => void;
  onDeleteVod?: (vodId: string) => void;
  onImportVideoFile?: (file: File) => void;
  repairingVodId?: string | null;
  onRepairVod?: (vod: LocalVodMeta) => Promise<void>;
}

function formatClipDate(ms: number): string {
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

function ClipThumbPreview({
  vod,
  obsDir,
  champion,
  onThumbError,
}: {
  vod: LocalVodMeta;
  obsDir?: string;
  champion?: string;
  onThumbError: (failed: boolean) => void;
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
    onThumbError(false);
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
      <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 bg-surface-dim text-on-surface-variant">
        {champion ? (
          <ChampionIcon
            championName={champion}
            className="w-10 h-10 border border-outline-variant opacity-80"
            roundedClass="rounded-md"
          />
        ) : (
          <Film className="w-7 h-7 opacity-40" aria-hidden="true" />
        )}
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
      onError={() => {
        setThumbFailed(true);
        onThumbError(true);
      }}
      className="w-full h-full object-cover bg-black"
    />
  );
}

const BASE_CATEGORIES: { key: EventCategory; label: string }[] = [
  { key: 'kills', label: 'Kills' },
  { key: 'deaths', label: 'Deaths' },
  { key: 'baron', label: 'Baron' },
  { key: 'dragon', label: 'Dragon' },
  { key: 'grubs', label: 'Grubs' },
  { key: 'herald', label: 'Rift Herald' },
  { key: 'bookmark', label: 'Marks' },
];

function formatSeconds(sec: number): string {
  return formatClock(sec, false);
}

export function ClipEditor({
  match,
  activeVod,
  videoUrl,
  defaultChannel,
  webhookConfigured,
  isRecording,
  onToggleRecording,
  onOpenSettings,
  onDownloadVod,
  onExportNativeClip,
  exportingClip,
  onBackToReplay,
  onSendClip,
  onNotify,
  hotkeyRecord = 'F8',
  hotkeyBookmark = 'F9',
  vods = [],
  matches = [],
  obsDir,
  onSelectVod,
  onAttachVodToMatch,
  onRenameVod,
  onOpenFolder,
  onDeleteVod,
  onImportVideoFile,
  repairingVodId,
  onRepairVod,
}: ClipEditorProps) {
  const CATEGORY_ORDER = useMemo(
    () =>
      BASE_CATEGORIES.map((c) =>
        c.key === 'bookmark' ? { ...c, label: `${hotkeyBookmark} Marks` } : c
      ),
    [hotkeyBookmark]
  );
  const [channel, setChannel] = useState(defaultChannel);
  const [clipTitle, setClipTitle] = useState(
    activeVod?.title ?? match?.clipTitle ?? 'Gameplay Clip'
  );
  const [selectedCategories, setSelectedCategories] = useState<Set<EventCategory>>(
    () => new Set(['kills', 'baron', 'dragon'])
  );
  const [trimInPct, setTrimInPct] = useState(0);
  const [trimOutPct, setTrimOutPct] = useState(100);
  const [playheadPct, setPlayheadPct] = useState(0);
  const [videoDurationSec, setVideoDurationSec] = useState(0);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [activeEventId, setActiveEventId] = useState<string | null>(null);
  const [activeEventLabel, setActiveEventLabel] = useState('Full clip');
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [sending, setSending] = useState(false);
  const [attachVideo, setAttachVideo] = useState(Boolean(activeVod?.nativeFileName));
  const [patchedReel, setPatchedReel] = useState<{
    segments: string;
    duration: string;
    count: number;
  } | null>(null);
  const [tabMode, setTabMode] = useState<'library' | 'editor'>(() =>
    activeVod ? 'editor' : 'library'
  );
  const [libraryFilter, setLibraryFilter] = useState<'unlinked' | 'clips' | 'all'>('all');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [failedThumbIds, setFailedThumbIds] = useState<Set<string>>(() => new Set());
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const trimTrackRef = useRef<HTMLDivElement | null>(null);
  const isScrubbingRef = useRef(false);
  const pendingSeekSecRef = useRef<number | null>(null);
  const seekRafRef = useRef<number | null>(null);

  const clipsAndUnlinked = useMemo(
    () => vods.filter((v) => v.isClip || !v.matchId),
    [vods]
  );

  const filteredLibrary = useMemo(() => {
    if (libraryFilter === 'clips') return clipsAndUnlinked.filter((v) => v.isClip);
    if (libraryFilter === 'unlinked') return clipsAndUnlinked.filter((v) => !v.matchId && !v.isClip);
    return clipsAndUnlinked;
  }, [clipsAndUnlinked, libraryFilter]);

  const setThumbFailed = (id: string, failed: boolean) => {
    setFailedThumbIds((prev) => {
      const has = prev.has(id);
      if (failed === has) return prev;
      const next = new Set(prev);
      if (failed) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  useEffect(() => {
    setClipTitle(activeVod?.title ?? match?.clipTitle ?? 'Gameplay Clip');
    setTrimInPct(0);
    setTrimOutPct(100);
    setPlayheadPct(0);
    setVideoDurationSec(activeVod?.durationSec ?? 0);
    setVideoError(null);
    setActiveEventId(match?.events[0]?.id ?? null);
    setActiveEventLabel(activeVod ? activeVod.title : match?.events[0]?.label ?? 'Full clip');
    setPatchedReel(null);
    setIsPlaying(false);
    setIsBuffering(false);
    setAttachVideo(Boolean(activeVod?.nativeFileName));
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.currentTime = 0;
    }
  }, [activeVod?.id, activeVod?.nativeFileName, match?.id, videoUrl]);

  useEffect(() => {
    setChannel(defaultChannel);
  }, [defaultChannel]);

  const autoSync = useMemo(
    () => resolveAutoSyncOffsetSec(match, activeVod, videoDurationSec),
    [match, activeVod, videoDurationSec]
  );
  const syncOffsetSec = autoSync.offsetSec;

  const totalDurationSec =
    videoUrl && videoDurationSec > 0
      ? videoDurationSec
      : activeVod?.durationSec ?? match?.durationSeconds ?? 0;

  const events: SyncedTimelineEvent[] = useMemo(() => {
    const rawMarks = (activeVod?.bookmarks ?? []).map((sec, idx) => ({
      id: `bm-${activeVod?.id}-${sec}-${idx}`,
      time: formatSeconds(sec),
      seconds: sec,
      pct: Math.min(100, Math.max(0, (sec / Math.max(1, totalDurationSec)) * 100)),
      category: 'bookmark' as const,
      shortLabel: `${formatSeconds(sec)} Mark`,
      label: `${hotkeyBookmark} highlight mark at ${formatSeconds(sec)}`,
      isVodBookmark: true,
    }));
    const synced = toSyncedTimelineEvents(
      [...(match?.events ?? []), ...rawMarks],
      syncOffsetSec,
      totalDurationSec
    );
    const dur = Math.max(1, totalDurationSec);
    return synced.map((ev) => ({
      ...ev,
      pct: Math.min(100, Math.max(0, (ev.videoSeconds / dur) * 100)),
    }));
  }, [
    match?.events,
    activeVod?.bookmarks,
    activeVod?.id,
    totalDurationSec,
    hotkeyBookmark,
    syncOffsetSec,
  ]);

  const categoryCounts = useMemo(() => {
    const counts: Record<EventCategory, number> = {
      kills: 0,
      deaths: 0,
      baron: 0,
      dragon: 0,
      grubs: 0,
      herald: 0,
      bookmark: 0,
    };
    for (const ev of events) {
      counts[ev.category] += 1;
    }
    return counts;
  }, [events]);

  const matchedEvents = useMemo(
    () => events.filter((e) => selectedCategories.has(e.category)),
    [events, selectedCategories]
  );

  const inSeconds = Math.round(((trimInPct / 100) * totalDurationSec) * 10) / 10;
  const outSeconds = Math.round(((trimOutPct / 100) * totalDurationSec) * 10) / 10;
  const selectedDurationSec = Math.max(0, Math.round((outSeconds - inSeconds) * 10) / 10);
  const playheadSeconds = (playheadPct / 100) * totalDurationSec;
  const totalDurationLabel = formatSeconds(totalDurationSec);

  const activeHighlightIndex = matchedEvents.findIndex((e) => e.id === activeEventId);

  if (!match && !activeVod) {
    return (
      <div className="flex-1 flex flex-col min-w-0">
        <main className="flex-1 w-full px-6 py-12 flex items-center justify-center">
          <div className="max-w-md w-full rounded-lg bg-surface-container-lowest border border-outline-variant/45 p-8 flex flex-col items-center text-center gap-3">
            <span className="inline-flex items-center justify-center w-12 h-12 rounded-lg bg-surface-container-low border border-outline-variant/45 text-on-surface-variant">
              <Film className="w-6 h-6" aria-hidden="true" />
            </span>
            <h1 className="font-headline text-[18px] font-bold text-on-surface">
              No recording ready to clip
            </h1>
            <p className="text-[13px] text-on-surface-variant">
              Record a gameplay video with {hotkeyRecord} to trim, download, and share updates straight to your Discord webhook.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
              <button
                type="button"
                onClick={onToggleRecording}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container text-[13px] font-semibold cursor-pointer"
              >
                <Video className="w-4 h-4" aria-hidden="true" />
                <span>{isRecording ? `Stop Recording (${hotkeyRecord})` : `Record Screen (${hotkeyRecord})`}</span>
              </button>
              <button
                type="button"
                onClick={onOpenSettings}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary text-[13px] font-semibold cursor-pointer"
              >
                <Settings className="w-4 h-4" aria-hidden="true" />
                <span>Discord Settings</span>
              </button>
            </div>
          </div>
        </main>
      </div>
    );
  }

  const handleTogglePlay = async () => {
    const vid = videoRef.current;
    if (!videoUrl || !vid) {
      onNotify('Select or record a local video first to preview clip playback.');
      return;
    }
    if (vid.paused) {
      const startTime = Number.isFinite(vid.duration) ? (trimInPct / 100) * vid.duration : 0;
      const endTime = Number.isFinite(vid.duration) ? (trimOutPct / 100) * vid.duration : 0;
      if (vid.currentTime < startTime || (endTime > 0 && vid.currentTime >= endTime - 0.1)) {
        vid.currentTime = startTime;
      }
      try {
        await vid.play();
        setIsPlaying(true);
      } catch {
        setIsPlaying(false);
      }
    } else {
      vid.pause();
      setIsPlaying(false);
    }
  };

  const toggleCategory = (cat: EventCategory) => {
    setSelectedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      return next;
    });
  };

  const handleJumpEvent = (ev: SyncedTimelineEvent) => {
    const dur = Math.max(1, totalDurationSec);
    const cueSec = computeLeadInSeekSec(
      ev.videoSeconds,
      totalDurationSec,
      DEFAULT_JUMP_LEAD_IN_SEC
    );
    const endSec =
      totalDurationSec > 0
        ? Math.min(totalDurationSec, Math.max(cueSec + 5, ev.videoSeconds + 9))
        : ev.videoSeconds + 9;
    const cuePct = Math.min(100, Math.max(0, (cueSec / dur) * 100));
    const endPct = Math.min(100, Math.max(cuePct + 0.5, (endSec / dur) * 100));

    setActiveEventId(ev.id);
    setPlayheadPct(cuePct);
    setTrimInPct(cuePct);
    setTrimOutPct(endPct);
    setActiveEventLabel(
      `${ev.shortLabel} · Cue @ ${formatClock(cueSec)} (-${DEFAULT_JUMP_LEAD_IN_SEC}s)`
    );
    const vid = videoRef.current;
    if (videoUrl && vid && Number.isFinite(vid.duration) && vid.duration > 0) {
      vid.currentTime = Math.min(vid.duration, Math.max(0, cueSec));
    }
  };

  const clientXToTrimPct = useCallback((clientX: number): number | null => {
    const el = trimTrackRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return null;
    return Math.min(100, Math.max(0, ((clientX - rect.left) / rect.width) * 100));
  }, []);

  const scheduleTrimScrub = useCallback(
    (pct: number) => {
      setPlayheadPct(pct);
      const vid = videoRef.current;
      const dur =
        vid && Number.isFinite(vid.duration) && vid.duration > 0
          ? vid.duration
          : totalDurationSec;
      const targetSec = (pct / 100) * dur;
      pendingSeekSecRef.current = targetSec;
      if (seekRafRef.current !== null) return;
      seekRafRef.current = window.requestAnimationFrame(() => {
        seekRafRef.current = null;
        const sec = pendingSeekSecRef.current;
        const el = videoRef.current;
        if (
          sec !== null &&
          videoUrl &&
          el &&
          Number.isFinite(el.duration) &&
          el.duration > 0
        ) {
          el.currentTime = Math.min(el.duration, Math.max(0, sec));
        }
      });
    },
    [totalDurationSec, videoUrl]
  );

  const handleTrimTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    isScrubbingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    const pct = clientXToTrimPct(e.clientX);
    if (pct !== null) scheduleTrimScrub(pct);
  };

  const handleTrimTrackPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isScrubbingRef.current) return;
    const pct = clientXToTrimPct(e.clientX);
    if (pct !== null) scheduleTrimScrub(pct);
  };

  const handleTrimTrackPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isScrubbingRef.current) return;
    isScrubbingRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const pct = clientXToTrimPct(e.clientX);
    if (pct !== null) scheduleTrimScrub(pct);
  };

  const handleStepClip = (delta: number) => {
    if (matchedEvents.length === 0) return;
    const base = activeHighlightIndex >= 0 ? activeHighlightIndex : 0;
    const nextIdx = (base + delta + matchedEvents.length) % matchedEvents.length;
    handleJumpEvent(matchedEvents[nextIdx]);
  };

  const handleCreateHighlight = () => {
    if (matchedEvents.length === 0) {
      onNotify('Select at least one event type to plan a highlight reel.');
      return;
    }
    const segments = matchedEvents.map((m) => m.shortLabel).join(' → ');
    const dur = formatSeconds(matchedEvents.length * 12);
    setPatchedReel({ segments, duration: dur, count: matchedEvents.length });

    const labels = CATEGORY_ORDER.filter((c) => selectedCategories.has(c.key))
      .map((c) => c.label)
      .join(' + ');
    setClipTitle(`${match?.champion ?? 'Clip'} · ${labels} (${dur})`);
    onNotify(`Marked ${matchedEvents.length} highlight segment${matchedEvents.length === 1 ? '' : 's'}.`);
  };

  const embedDescription = [
    activeVod
      ? `Recording: ${formatSeconds(selectedDurationSec)} clip (${formatSeconds(inSeconds)}–${formatSeconds(outSeconds)}) · ${formatBytes(activeVod.sizeBytes)}`
      : null,
    match
      ? `${match.champion} · ${match.kills}/${match.deaths}/${match.assists} · ${match.cs} CS (${match.csPerMin.toFixed(1)}/m) · ${match.result}`
      : null,
    patchedReel ? `Markers: ${patchedReel.segments}` : null,
  ]
    .filter(Boolean)
    .join('\n');

  const handleSend = async () => {
    setSending(true);
    try {
      const videoClip =
        attachVideo && activeVod?.nativeFileName && selectedDurationSec > 0
          ? {
              sourceName: activeVod.nativeFileName,
              startSec: inSeconds,
              endSec: outSeconds,
            }
          : undefined;
      await onSendClip(clipTitle || 'Untitled clip', channel, embedDescription, videoClip);
    } finally {
      setSending(false);
    }
  };

  const isWin = match ? match.result === 'Victory' : true;

  return (
    <div className="flex-1 flex flex-col min-w-0">
      {/* Compact Header */}
      <header className="px-5 py-3 border-b border-outline-variant/45 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBackToReplay}
            aria-label="Back to Match Replay"
            className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-surface-container-low border border-outline-variant text-on-surface-variant hover:text-on-surface hover:border-outline transition-colors cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          </button>
          <div className="flex flex-col min-w-0">
            <h1 className="font-headline text-[17px] leading-[22px] tracking-tight font-bold text-on-surface truncate">
              {match ? match.queue : 'Clip Editor'} · {clipTitle}
            </h1>
            <p className="text-[12px] text-on-surface-variant tabular-nums truncate">
              {match && (
                <>
                  <span className={isWin ? 'text-win font-medium' : 'text-loss font-medium'}>
                    {match.result}
                  </span>
                  {' · '}
                  {match.champion}
                  {' · '}
                </>
              )}
              <span className="font-mono">
                {formatSeconds(inSeconds)} to {formatSeconds(outSeconds)} ({formatSeconds(selectedDurationSec)})
              </span>
              {activeVod ? ` · ${activeVod.resolution} ${activeVod.fps}fps` : ''}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <div
            className="inline-flex items-center p-0.5 rounded-lg bg-surface-container-low border border-outline-variant/45"
            role="group"
            aria-label="Clips view mode"
          >
            <button
              type="button"
              onClick={() => setTabMode('library')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[12px] font-semibold transition-colors cursor-pointer ${
                tabMode === 'library'
                  ? 'bg-surface-container-high text-on-surface'
                  : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Library</span>
              {clipsAndUnlinked.length > 0 && (
                <span className="px-1.5 py-0.5 rounded bg-primary-tint border border-primary/40 font-mono text-[10px] leading-none text-on-primary-tint tabular-nums">
                  {clipsAndUnlinked.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setTabMode('editor')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[12px] font-semibold transition-colors cursor-pointer ${
                tabMode === 'editor'
                  ? 'bg-surface-container-high text-on-surface'
                  : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              <Scissors className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Editor</span>
            </button>
          </div>
          {tabMode === 'library' && onImportVideoFile && (
            <>
              <input
                ref={importInputRef}
                type="file"
                accept="video/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) onImportVideoFile(file);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => importInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary transition-colors text-[12px] font-semibold cursor-pointer whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Import Video</span>
              </button>
            </>
          )}
          {tabMode === 'editor' && activeVod && activeVod.nativeFileName && onExportNativeClip ? (
            <button
              type="button"
              disabled={Boolean(exportingClip) || selectedDurationSec <= 0}
              onClick={() =>
                void onExportNativeClip(activeVod, inSeconds, outSeconds, clipTitle)
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container disabled:opacity-50 transition-colors text-[12px] font-semibold cursor-pointer whitespace-nowrap"
            >
              {exportingClip ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Scissors className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>{exportingClip ? 'Exporting Clip…' : 'Save Trimmed Clip'}</span>
            </button>
          ) : null}
          {tabMode === 'editor' && activeVod && (
            <button
              type="button"
              onClick={() => onDownloadVod(activeVod)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary transition-colors text-[12px] font-semibold cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Download</span>
            </button>
          )}
        </div>
      </header>

      <main className="flex-1 w-full px-5 py-4 pb-16 max-w-[1600px]">
        {tabMode === 'library' ? (
          <section className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3 flex-wrap">
                <h2 className="font-headline text-[15px] font-semibold text-on-surface">
                  Clips & Unlinked Recordings
                </h2>
                <div className="inline-flex items-center gap-1 p-0.5 rounded-md bg-surface-container-low border border-outline-variant/45">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'clips', label: 'Clips' },
                      { id: 'unlinked', label: 'Unlinked' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setLibraryFilter(f.id)}
                      className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        libraryFilter === f.id
                          ? 'bg-surface-container-high text-on-surface'
                          : 'text-on-surface-variant hover:text-on-surface'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>
              <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                {filteredLibrary.length} {filteredLibrary.length === 1 ? 'item' : 'items'}
              </span>
            </div>

            {filteredLibrary.length === 0 ? (
              <div className="rounded-lg bg-surface-container-lowest border border-outline-variant/45 p-12 flex flex-col items-center justify-center text-center gap-3">
                <Scissors className="w-8 h-8 text-on-surface-variant/60" aria-hidden="true" />
                <div className="flex flex-col gap-1 max-w-md">
                  <p className="font-headline text-[15px] font-semibold text-on-surface">
                    No clips or unlinked recordings here
                  </p>
                  <p className="text-[12px] text-on-surface-variant">
                    Matched full-game recordings live directly inside Match History on the Games tab. Saved clips, manual captures, and unlinked videos appear here.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onToggleRecording}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-primary text-on-primary text-[12px] font-semibold cursor-pointer"
                >
                  <Video className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    {isRecording ? `Stop Recording (${hotkeyRecord})` : `Record Manually (${hotkeyRecord})`}
                  </span>
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                {filteredLibrary.map((vod) => {
                  const thumbBroken = failedThumbIds.has(vod.id);
                  const isRepairing = repairingVodId === vod.id;
                  const isRenaming = renamingId === vod.id;
                  return (
                    <article key={vod.id} className="group flex flex-col gap-2 min-w-0">
                      <div className="relative aspect-video rounded-lg overflow-hidden bg-surface-dim border border-outline-variant/45 group-hover:border-primary/70 transition-colors">
                        <button
                          type="button"
                          onClick={() => {
                            onSelectVod?.(vod.id);
                            setTabMode('editor');
                          }}
                          aria-label={`Open ${vod.title} in Clip Editor`}
                          className="absolute inset-0 w-full h-full cursor-pointer"
                        >
                          <ClipThumbPreview
                            vod={vod}
                            obsDir={obsDir}
                            champion={vod.champion}
                            onThumbError={(failed) => setThumbFailed(vod.id, failed)}
                          />
                        </button>

                        <div className="pointer-events-none absolute top-2 left-2 flex items-center gap-1">
                          <span className="px-1.5 py-0.5 rounded bg-black/80 font-mono text-[10px] font-semibold text-white">
                            {vod.isClip ? 'Clip' : 'Unlinked'}
                          </span>
                          {thumbBroken && (
                            <span className="px-1.5 py-0.5 rounded bg-error/90 font-mono text-[10px] font-semibold text-white">
                              Needs Convert
                            </span>
                          )}
                        </div>

                        <span className="pointer-events-none absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-black/80 text-white font-mono text-[11px] font-medium tabular-nums">
                          {formatSeconds(vod.durationSec)}
                        </span>

                        <div className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity flex items-center gap-1">
                          {vod.nativeFileName && onRepairVod && (thumbBroken || isRepairing) && (
                            <button
                              type="button"
                              disabled={isRepairing}
                              onClick={() => void onRepairVod(vod)}
                              title="Repair / Convert to H.264 MP4"
                              className="inline-flex items-center justify-center w-7 h-7 rounded bg-primary text-on-primary cursor-pointer"
                            >
                              {isRepairing ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                              ) : (
                                <Wrench className="w-3.5 h-3.5" aria-hidden="true" />
                              )}
                            </button>
                          )}
                          {vod.nativeFileName && onRenameVod && (
                            <button
                              type="button"
                              onClick={() => {
                                setRenamingId(vod.id);
                                setRenameDraft(vod.title);
                              }}
                              title="Rename"
                              className="inline-flex items-center justify-center w-7 h-7 rounded bg-black/80 text-white hover:bg-primary cursor-pointer"
                            >
                              <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          )}
                          {vod.nativeFileName && onOpenFolder && (
                            <button
                              type="button"
                              onClick={() => onOpenFolder(vod.nativeFileName)}
                              title="Open folder"
                              className="inline-flex items-center justify-center w-7 h-7 rounded bg-black/80 text-white hover:bg-primary cursor-pointer"
                            >
                              <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onDownloadVod(vod)}
                            title="Export"
                            className="inline-flex items-center justify-center w-7 h-7 rounded bg-black/80 text-white hover:bg-surface-container-high cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                          {onDeleteVod && (
                            <button
                              type="button"
                              onClick={() => onDeleteVod(vod.id)}
                              title="Delete"
                              className="inline-flex items-center justify-center w-7 h-7 rounded bg-black/80 text-white hover:bg-error cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </div>

                      {isRenaming && onRenameVod ? (
                        <form
                          onSubmit={async (e) => {
                            e.preventDefault();
                            if (!renameDraft.trim()) return;
                            await onRenameVod(vod, renameDraft.trim());
                            setRenamingId(null);
                          }}
                          className="flex items-center gap-1"
                        >
                          <input
                            type="text"
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            autoFocus
                            className="flex-1 min-w-0 px-2 py-1 rounded bg-surface-container-low border border-primary text-[12px] text-on-surface focus:outline-none"
                          />
                          <button type="submit" className="p-1 rounded bg-primary text-on-primary cursor-pointer">
                            <Check className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setRenamingId(null)}
                            className="p-1 rounded bg-surface-container-low border border-outline-variant text-on-surface-variant cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </form>
                      ) : (
                        <div className="flex items-start justify-between gap-2 min-w-0 px-0.5">
                          <button
                            type="button"
                            onClick={() => {
                              onSelectVod?.(vod.id);
                              setTabMode('editor');
                            }}
                            className="text-left min-w-0 flex-1 cursor-pointer"
                          >
                            <div className="text-[12.5px] font-semibold text-on-surface truncate">
                              {vod.title}
                            </div>
                            <div className="text-[11px] text-on-surface-variant truncate tabular-nums">
                              {formatClipDate(vod.createdAt)} · {formatBytes(vod.sizeBytes)}
                              {vod.kda ? ` · ${vod.kda}` : ''}
                            </div>
                          </button>
                          {matches.length > 0 && onAttachVodToMatch && (
                            <select
                              aria-label={`Link ${vod.title} to match`}
                              value={vod.matchId ?? ''}
                              onChange={(e) => onAttachVodToMatch(vod.id, e.target.value)}
                              className="shrink-0 max-w-[104px] px-1.5 py-0.5 rounded bg-surface-container-low border border-outline-variant text-[10.5px] text-on-surface-variant focus:border-primary focus:outline-none cursor-pointer"
                            >
                              <option value="">Link match…</option>
                              {matches.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.champion} · {m.result === 'Victory' ? 'W' : 'L'}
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
            )}
          </section>
        ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* Left 8 cols */}
          <section className="lg:col-span-8 flex flex-col gap-3">
            <article className="rounded-lg bg-surface-container-lowest border border-outline-variant/45 overflow-hidden flex flex-col">
              {/* Video Viewport */}
              <div className="relative bg-black aspect-video max-h-[450px] w-full overflow-hidden flex items-center justify-center">
                {videoUrl && !videoError ? (
                  <>
                    <video
                      ref={videoRef}
                      src={videoUrl}
                      preload="auto"
                      playsInline
                      onLoadedMetadata={(e) => {
                        setVideoError(null);
                        setIsBuffering(false);
                        const d = e.currentTarget.duration;
                        if (Number.isFinite(d) && d > 0) setVideoDurationSec(d);
                      }}
                      onWaiting={() => setIsBuffering(true)}
                      onSeeking={() => setIsBuffering(true)}
                      onCanPlay={() => setIsBuffering(false)}
                      onSeeked={() => {
                        setIsBuffering(false);
                        const v = videoRef.current;
                        if (
                          v &&
                          !isScrubbingRef.current &&
                          Number.isFinite(v.duration) &&
                          v.duration > 0
                        ) {
                          setPlayheadPct((v.currentTime / v.duration) * 100);
                        }
                      }}
                      onPlaying={() => {
                        setIsPlaying(true);
                        setIsBuffering(false);
                      }}
                      onError={(e) => {
                        setIsPlaying(false);
                        setIsBuffering(false);
                        const err = e.currentTarget.error;
                        const detail = err?.message?.trim() ? ` (${err.message.trim()})` : '';
                        let reason = `Could not decode this clip in WebView2 (unsupported codec such as HEVC/AV1 or incomplete container)${detail}.`;
                        if (err?.code === MediaError.MEDIA_ERR_NETWORK) {
                          reason = `Local video stream was interrupted (MEDIA_ERR_NETWORK)${detail}.`;
                        } else if (err?.code === MediaError.MEDIA_ERR_DECODE) {
                          reason =
                            `Video decoding failed (MEDIA_ERR_DECODE)${detail}. Use Repair / Convert below to rebuild an H.264 MP4.`;
                        } else if (err?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED) {
                          reason =
                            `Unsupported codec or container in WebView2 (MEDIA_ERR_SRC_NOT_SUPPORTED)${detail}. Use Repair / Convert below.`;
                        }
                        setVideoError(reason);
                      }}
                      onTimeUpdate={(e) => {
                        const v = e.currentTarget;
                        if (
                          isScrubbingRef.current ||
                          !Number.isFinite(v.duration) ||
                          v.duration <= 0
                        ) {
                          return;
                        }
                        const pct = (v.currentTime / v.duration) * 100;
                        setPlayheadPct(pct);
                        if (trimOutPct < 99.8 && pct >= trimOutPct) {
                          v.currentTime = (trimInPct / 100) * v.duration;
                        }
                      }}
                      onPlay={() => setIsPlaying(true)}
                      onPause={() => setIsPlaying(false)}
                      onEnded={() => setIsPlaying(false)}
                      onClick={() => void handleTogglePlay()}
                      className="w-full h-full object-contain bg-black cursor-pointer"
                    />
                    {isBuffering && (
                      <div className="absolute top-3 left-3 px-2.5 py-1 rounded bg-surface-dim/90 border border-outline-variant/60 text-on-surface font-mono text-[11px] flex items-center gap-1.5 backdrop-blur-sm pointer-events-none">
                        <Loader2 className="w-3 h-3 animate-spin text-primary" aria-hidden="true" />
                        <span>Seeking…</span>
                      </div>
                    )}
                    {!isPlaying && !isBuffering && (
                      <button
                        type="button"
                        onClick={() => void handleTogglePlay()}
                        aria-label="Play clip loop"
                        className="absolute inset-0 m-auto w-14 h-14 rounded-full bg-black/65 border border-white/15 text-white flex items-center justify-center hover:bg-primary/90 transition-colors cursor-pointer"
                      >
                        <Play className="w-6 h-6 fill-current ml-0.5" aria-hidden="true" />
                      </button>
                    )}
                  </>
                ) : videoError ? (
                  <div className="p-8 flex flex-col items-center justify-center text-center gap-2.5 max-w-md">
                    <Film className="w-8 h-8 text-error" aria-hidden="true" />
                    <p className="text-[13px] font-semibold text-on-surface">
                      Clip preview unavailable
                    </p>
                    <p className="text-[12px] text-on-surface-variant">{videoError}</p>
                    {activeVod && (
                      <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                        {activeVod.nativeFileName && onRepairVod && (
                          <button
                            type="button"
                            disabled={repairingVodId === activeVod.id}
                            onClick={() => void onRepairVod(activeVod)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container disabled:opacity-60 text-[12px] font-semibold cursor-pointer"
                          >
                            {repairingVodId === activeVod.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <Wrench className="w-3.5 h-3.5" aria-hidden="true" />
                            )}
                            <span>
                              {repairingVodId === activeVod.id
                                ? 'Converting…'
                                : 'Repair / Convert for Preview'}
                            </span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onDownloadVod(activeVod)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary text-[12px] font-semibold cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Export File</span>
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="p-8 flex flex-col items-center justify-center text-center gap-3">
                    <Film className="w-10 h-10 text-on-surface-variant" aria-hidden="true" />
                    <p className="text-[13px] text-on-surface-variant max-w-sm">
                      No local recording selected yet. Start a capture to loop and trim real footage.
                    </p>
                    <button
                      type="button"
                      onClick={onToggleRecording}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-primary text-on-primary text-[12px] font-semibold cursor-pointer"
                    >
                      <Video className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{isRecording ? `Stop Recording (${hotkeyRecord})` : `Record Match (${hotkeyRecord})`}</span>
                    </button>
                  </div>
                )}

                <div className="absolute bottom-3 left-3 px-2.5 py-1 rounded bg-surface-dim/90 text-on-surface border border-outline-variant font-mono text-[11px] font-medium tabular-nums backdrop-blur-sm pointer-events-none">
                  IN {formatSeconds(inSeconds)} · OUT {formatSeconds(outSeconds)} ·{' '}
                  {formatSeconds(selectedDurationSec)}
                </div>
              </div>

              {/* Event Strip + Trim Timeline + Controls */}
              <div className="p-4 border-t border-outline-variant/45 flex flex-col gap-3">
                {/* Interactive Trim & Precision Scrub Track */}
                <div
                  className="relative h-14 rounded-md bg-surface-container-low border border-outline-variant/45 flex items-center px-3 select-none"
                  aria-label="Clip trim timeline"
                >
                  <div
                    ref={trimTrackRef}
                    onPointerDown={handleTrimTrackPointerDown}
                    onPointerMove={handleTrimTrackPointerMove}
                    onPointerUp={handleTrimTrackPointerUp}
                    onPointerCancel={handleTrimTrackPointerUp}
                    className="w-full h-8 rounded bg-surface-container relative cursor-pointer touch-none"
                  >
                    <div
                      className="absolute top-0 bottom-0 bg-primary-tint/80 border-x-4 border-primary-container rounded-sm pointer-events-none"
                      style={{
                        left: `${trimInPct}%`,
                        right: `${100 - trimOutPct}%`,
                      }}
                    />
                    <div
                      className="absolute -top-1.5 -bottom-1.5 w-0.5 bg-on-surface pointer-events-none z-10"
                      style={{ left: `${playheadPct}%` }}
                    />
                    {events.map((ev) => {
                      const isMatch =
                        selectedCategories.size === 0 || selectedCategories.has(ev.category);
                      const badgeColor =
                        ev.category === 'deaths'
                          ? 'border-loss/70 text-loss bg-loss/15'
                          : ev.category === 'kills'
                            ? 'border-win/70 text-win bg-win/15'
                            : 'border-outline-variant text-on-surface-variant bg-surface-container-high';
                      return (
                        <button
                          key={ev.id}
                          type="button"
                          title={`${ev.shortLabel} — ${ev.label} (Cue -${DEFAULT_JUMP_LEAD_IN_SEC}s)`}
                          onClick={() => handleJumpEvent(ev)}
                          className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-5 h-5 rounded-full border flex items-center justify-center hover:scale-110 transition-all cursor-pointer z-20 ${badgeColor} ${
                            isMatch ? 'opacity-100' : 'opacity-25'
                          }`}
                          style={{ left: `${ev.pct}%` }}
                        >
                          <EventIcon category={ev.category} className="w-3 h-3" />
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Transport & Segment Controls Row */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <button
                      type="button"
                      onClick={() => void handleTogglePlay()}
                      aria-label={isPlaying ? 'Pause clip loop' : 'Play clip loop'}
                      className="inline-flex items-center justify-center w-8 h-8 rounded-md bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container transition-colors cursor-pointer shrink-0"
                    >
                      {isPlaying ? (
                        <Pause className="w-4 h-4 fill-current" aria-hidden="true" />
                      ) : (
                        <Play className="w-4 h-4 fill-current ml-0.5" aria-hidden="true" />
                      )}
                    </button>
                    <span className="font-mono text-[12px] font-medium text-on-surface tabular-nums shrink-0">
                      {formatSeconds(playheadSeconds)} / {totalDurationLabel}
                    </span>
                    <span className="font-mono text-[11px] text-on-surface-variant truncate">
                      {activeEventLabel}
                    </span>
                  </div>

                  {matchedEvents.length > 0 && (
                    <div className="flex items-center gap-1.5 font-mono text-[12px] text-on-surface tabular-nums">
                      <button
                        type="button"
                        onClick={() => handleStepClip(-1)}
                        aria-label="Previous highlight"
                        className="p-1 rounded hover:bg-surface-container-low text-on-surface-variant hover:text-on-surface cursor-pointer"
                      >
                        <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                      </button>
                      <span>
                        Clip {activeHighlightIndex >= 0 ? activeHighlightIndex + 1 : 1} of{' '}
                        {matchedEvents.length}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleStepClip(1)}
                        aria-label="Next highlight"
                        className="p-1 rounded hover:bg-surface-container-low text-on-surface-variant hover:text-on-surface cursor-pointer"
                      >
                        <ChevronRight className="w-4 h-4" aria-hidden="true" />
                      </button>
                    </div>
                  )}

                  <div className="flex items-center gap-2">
                    {match && activeVod && (
                      <span className="font-mono text-[10.5px] text-on-surface-variant tabular-nums">
                        Sync {formatSignedOffset(syncOffsetSec)} · {autoSync.label}
                      </span>
                    )}
                    <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                      {formatSeconds(inSeconds)} to {formatSeconds(outSeconds)} (
                      {formatSeconds(selectedDurationSec)})
                    </span>
                    <button
                      type="button"
                      onClick={handleCreateHighlight}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary text-[11px] font-semibold cursor-pointer whitespace-nowrap"
                    >
                      <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Plan Highlight</span>
                    </button>
                  </div>
                </div>

                {/* Trim In / Out Range Sliders */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11px] font-mono text-on-surface-variant">
                  <label className="flex items-center gap-2">
                    <span className="w-16 shrink-0 tabular-nums">
                      IN {formatSeconds(inSeconds)}
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(0, trimOutPct - 2)}
                      value={trimInPct}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setTrimInPct(v);
                        if (playheadPct < v) {
                          setPlayheadPct(v);
                          if (videoRef.current && Number.isFinite(videoRef.current.duration)) {
                            videoRef.current.currentTime =
                              (v / 100) * videoRef.current.duration;
                          }
                        }
                      }}
                      className="flex-1 accent-primary cursor-pointer"
                    />
                  </label>
                  <label className="flex items-center gap-2">
                    <span className="w-16 shrink-0 tabular-nums">
                      OUT {formatSeconds(outSeconds)}
                    </span>
                    <input
                      type="range"
                      min={Math.min(100, trimInPct + 2)}
                      max={100}
                      value={trimOutPct}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setTrimOutPct(v);
                        if (playheadPct > v) {
                          setPlayheadPct(v);
                          if (videoRef.current && Number.isFinite(videoRef.current.duration)) {
                            videoRef.current.currentTime =
                              (v / 100) * videoRef.current.duration;
                          }
                        }
                      }}
                      className="flex-1 accent-primary cursor-pointer"
                    />
                  </label>
                </div>

                {patchedReel && (
                  <div className="p-2.5 rounded-md bg-surface-container-low border border-outline-variant/45 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-[11px] text-on-surface tabular-nums break-words">
                      {patchedReel.segments}
                    </span>
                    <span className="font-mono text-[11px] text-win tabular-nums shrink-0">
                      ~{patchedReel.duration}
                    </span>
                  </div>
                )}
              </div>
            </article>
          </section>

          {/* Right 4 cols: Highlights & Discord Dock */}
          <aside className="lg:col-span-4 rounded-lg bg-surface-container-lowest border border-outline-variant/45 flex flex-col">
            <div className="px-4 py-3 border-b border-outline-variant/45 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="font-headline text-[14px] font-semibold text-on-surface">
                  Highlights
                </h2>
                <span className="font-mono text-[12px] text-on-surface-variant tabular-nums">
                  {matchedEvents.length}
                </span>
              </div>
              <span
                className={`text-[11px] font-mono ${
                  webhookConfigured ? 'text-secondary' : 'text-on-surface-variant'
                }`}
              >
                {webhookConfigured ? 'Discord ready' : 'Webhook not set'}
              </span>
            </div>

            {/* Event Category Checkboxes (matching Screenshot 10) */}
            <div className="px-4 py-3 border-b border-outline-variant/45 flex flex-col gap-2">
              <span className="text-[12px] font-semibold text-on-surface-variant">
                From events
              </span>
              <div className="flex flex-col gap-1">
                {CATEGORY_ORDER.map(({ key, label }) => {
                  const isOn = selectedCategories.has(key);
                  const count = categoryCounts[key];
                  return (
                    <label
                      key={key}
                      className="flex items-center justify-between gap-2 py-1 px-1.5 -mx-1.5 rounded hover:bg-surface-container-low transition-colors cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <input
                          type="checkbox"
                          checked={isOn}
                          onChange={() => toggleCategory(key)}
                          className="w-3.5 h-3.5 rounded accent-primary cursor-pointer"
                        />
                        <EventIcon
                          category={key}
                          className={`w-3.5 h-3.5 shrink-0 ${
                            key === 'deaths'
                              ? 'text-loss'
                              : key === 'kills'
                                ? 'text-win'
                                : 'text-primary-container'
                          }`}
                        />
                        <span className="text-[12px] text-on-surface font-medium truncate">
                          {label}
                        </span>
                      </span>
                      <span className="font-mono text-[12px] text-on-surface-variant tabular-nums">
                        {count}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            {/* Numbered Highlight Segments List */}
            <div className="px-4 py-3 border-b border-outline-variant/45 flex flex-col gap-2">
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-semibold text-on-surface">
                  {matchedEvents.length} {matchedEvents.length === 1 ? 'clip' : 'clips'}
                </span>
                <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                  {formatSeconds(selectedDurationSec)} selected
                </span>
              </div>

              {matchedEvents.length === 0 ? (
                <p className="text-[12px] text-on-surface-variant py-4 text-center">
                  Select an event category above to populate highlight clips.
                </p>
              ) : (
                <div className="max-h-52 overflow-y-auto flex flex-col gap-1 pr-0.5">
                  {matchedEvents.map((ev, index) => {
                    const selected = ev.id === activeEventId;
                    return (
                      <button
                        key={ev.id}
                        type="button"
                        onClick={() => handleJumpEvent(ev)}
                        className={`w-full px-2.5 py-2 rounded-md flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                          selected
                            ? 'bg-primary-tint ring-1 ring-primary/40 text-on-surface'
                            : 'hover:bg-surface-container-low text-on-surface'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="font-mono text-[11px] text-on-surface-variant tabular-nums w-4 shrink-0">
                            {index + 1}
                          </span>
                          <EventIcon
                            category={ev.category}
                            className={`w-4 h-4 shrink-0 ${
                              ev.category === 'deaths'
                                ? 'text-loss'
                                : ev.category === 'kills'
                                  ? 'text-win'
                                  : 'text-primary-container'
                            }`}
                          />
                          <div className="flex flex-col min-w-0 leading-tight">
                            <span className="text-[12px] font-medium truncate">
                              {ev.label}
                            </span>
                            <span className="font-mono text-[10px] text-on-surface-variant tabular-nums">
                              Game {ev.time} · Cue{' '}
                              {formatClock(
                                computeLeadInSeekSec(
                                  ev.videoSeconds,
                                  totalDurationSec,
                                  DEFAULT_JUMP_LEAD_IN_SEC
                                )
                              )}
                            </span>
                          </div>
                        </div>
                        <span className="font-mono text-[11px] text-on-surface-variant tabular-nums shrink-0">
                          -{DEFAULT_JUMP_LEAD_IN_SEC}s
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Bottom Title + Channel + Send to Discord CTA */}
            <div className="p-4 flex flex-col gap-3">
              {!webhookConfigured && (
                <div className="p-2.5 rounded-md bg-surface-container-low border border-outline-variant/45 text-[11px] text-on-surface-variant flex items-center justify-between gap-2">
                  <span>Add a Discord webhook URL in Settings to send.</span>
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="px-2 py-1 rounded bg-surface-container-high text-on-surface font-semibold hover:text-primary shrink-0 cursor-pointer"
                  >
                    Settings
                  </button>
                </div>
              )}

              <label className="flex flex-col gap-1">
                <span className="text-[11px] font-semibold text-on-surface-variant">
                  Clip title
                </span>
                <input
                  type="text"
                  value={clipTitle}
                  onChange={(e) => setClipTitle(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-md bg-surface-container-low border border-outline-variant text-[13px] text-on-surface focus:border-primary focus:outline-none"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[11px] font-semibold text-on-surface-variant">
                  Discord channel
                </span>
                <select
                  value={channel}
                  onChange={(e) => setChannel(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-md bg-surface-container-low border border-outline-variant text-[12px] text-on-surface focus:border-primary focus:outline-none cursor-pointer"
                >
                  {DISCORD_CHANNELS.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>

              {activeVod?.nativeFileName && (
                <label className="flex items-start gap-2.5 p-2.5 rounded-md bg-surface-container-low border border-outline-variant/45 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={attachVideo}
                    onChange={(e) => setAttachVideo(e.target.checked)}
                    className="mt-0.5 w-3.5 h-3.5 rounded accent-primary cursor-pointer shrink-0"
                  />
                  <div className="min-w-0">
                    <span className="text-[12px] font-semibold text-on-surface block">
                      Attach compressed MP4 (&lt;10 MB)
                    </span>
                    <span className="text-[11px] text-on-surface-variant block">
                      Compresses trimmed range via FFmpeg (~8.8 MB MP4) &amp; uploads to Discord
                    </span>
                  </div>
                </label>
              )}

              <button
                type="button"
                disabled={sending || !webhookConfigured}
                onClick={() => void handleSend()}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container disabled:opacity-50 disabled:cursor-not-allowed transition-colors text-[13px] font-semibold cursor-pointer"
              >
                {sending ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Send className="w-4 h-4" aria-hidden="true" />
                )}
                <span>
                  {sending
                    ? attachVideo && activeVod?.nativeFileName
                      ? 'Compressing & Uploading…'
                      : 'Sending…'
                    : attachVideo && activeVod?.nativeFileName
                      ? 'Upload Clip to Discord'
                      : 'Send to Discord'}
                </span>
              </button>
            </div>
          </aside>
        </div>
        )}
      </main>
    </div>
  );
}
