import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bookmark,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Download,
  FilePlus2,
  Film,
  ListVideo,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Scissors,
  Send,
  Sparkles,
  Trash2,
  Video,
  Wrench,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  GraphMetricKey,
  LocalVodMeta,
  MatchNote,
  MatchRecord,
  SyncSource,
} from '../types';
import { getItemName, useItemCatalog } from '../utils/itemCatalog';
import {
  buildSwimlaneClusters,
  computeLeadInSeekSec,
  DEFAULT_JUMP_LEAD_IN_SEC,
  formatClock,
  formatSignedOffset,
  resolveAutoSyncOffsetSec,
  toSyncedTimelineEvents,
  type SwimlaneId,
  type SyncedTimelineEvent,
  type TimelineCluster,
} from '../utils/timelineSync';
import { formatBytes } from '../utils/vodStorage';
import { ChampionIcon, EventIcon, ItemIcon } from './ChampionIcon';
import { ScoreRing } from './ScoreRing';

interface MatchReplayProps {
  match: MatchRecord | null;
  activeVod: LocalVodMeta | null;
  videoUrl: string | null;
  vods: LocalVodMeta[];
  notes: MatchNote[];
  webhookChannel: string;
  isRecording: boolean;
  onToggleRecording: () => void;
  onSelectVod: (vodId: string) => void;
  onAttachVod: (vodId: string) => void;
  onDownloadVod: (vod: LocalVodMeta) => void;
  onBackToLibrary: () => void;
  onOpenClipEditor: () => void;
  onSendToDiscord: (match: MatchRecord) => void;
  onDeleteMatch: (matchId: string) => void;
  onAddNote: (matchId: string, eventKey: string, text: string) => void;
  onDeleteNote: (noteId: number) => void;
  onAddVodBookmark: (vodId: string, seconds: number) => void;
  onUpdateVodSync?: (
    vodId: string,
    syncOffsetSec: number | undefined,
    syncSource: SyncSource,
    silent?: boolean
  ) => void;
  onSaveBuildFromMatch?: (match: MatchRecord) => void;
  autoClipping?: boolean;
  onAutoClipMatch?: (match: MatchRecord, vod: LocalVodMeta) => Promise<void>;
  repairingVod?: boolean;
  onRepairVod?: (vod: LocalVodMeta) => Promise<void>;
  hotkeyRecord?: string;
  hotkeyBookmark?: string;
}

const GRAPH_METRICS: {
  key: GraphMetricKey;
  label: string;
  shortLabel: string;
  description: string;
}[] = [
  { key: 'gold', label: 'Gold', shortLabel: 'Gold', description: 'Team gold & economy curve' },
  { key: 'cs', label: 'CS / min', shortLabel: 'CS/min', description: 'Creep score progression' },
  { key: 'xp', label: 'XP', shortLabel: 'XP', description: 'Experience & level curve' },
  { key: 'apm', label: 'APM', shortLabel: 'APM', description: 'Actions per minute' },
];

const ZOOM_PRESETS = [1, 2, 4, 8] as const;

const SWIMLANES: { id: SwimlaneId; label: string; emptyHint: string }[] = [
  { id: 'kills', label: 'Kills', emptyHint: 'No kills or assists' },
  { id: 'deaths', label: 'Deaths', emptyHint: 'Zero deaths' },
  { id: 'objectives', label: 'Obj', emptyHint: 'No objectives' },
  { id: 'marks', label: 'Marks', emptyHint: 'No bookmark marks' },
];

function formatSeconds(sec: number): string {
  return formatClock(sec, false);
}

function parseDamageValue(raw: string): number {
  const clean = raw.trim().toLowerCase();
  if (!clean) return 0;
  if (clean.endsWith('k')) {
    const n = parseFloat(clean.slice(0, -1));
    return Number.isFinite(n) ? n * 1000 : 0;
  }
  const n = parseFloat(clean.replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
}

export function MatchReplay({
  match,
  activeVod,
  videoUrl,
  vods,
  notes,
  webhookChannel,
  isRecording,
  onToggleRecording,
  onSelectVod,
  onAttachVod,
  onDownloadVod,
  onBackToLibrary,
  onOpenClipEditor,
  onSendToDiscord,
  onDeleteMatch,
  onAddNote,
  onDeleteNote,
  onAddVodBookmark,
  onUpdateVodSync,
  onSaveBuildFromMatch,
  autoClipping,
  onAutoClipMatch,
  repairingVod,
  onRepairVod,
  hotkeyRecord = 'F8',
  hotkeyBookmark = 'F9',
}: MatchReplayProps) {
  const { items: itemCatalog } = useItemCatalog();
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [activeEventId, setActiveEventId] = useState<string | null>(null);
  const [activeEventLabel, setActiveEventLabel] = useState('Ready');
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [videoDurationSec, setVideoDurationSec] = useState<number>(0);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [graphMetric, setGraphMetric] = useState<GraphMetricKey>('gold');
  const [metricMenuOpen, setMetricMenuOpen] = useState(false);
  const [hoverGraphPct, setHoverGraphPct] = useState<number | null>(null);
  const [showMomentsList, setShowMomentsList] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<'stats' | 'notes' | 'discord'>('stats');
  const [eventFilter, setEventFilter] = useState<
    'all' | 'kills' | 'deaths' | 'objectives' | 'marks'
  >('all');
  const [noteEventKey, setNoteEventKey] = useState('Game');
  const [noteText, setNoteText] = useState('');

  // Zoom, Pan, Clustering & Precision Scrubbing state
  const [zoomLevel, setZoomLevel] = useState<number>(1);
  const [panStartSec, setPanStartSec] = useState<number>(0);
  const [trackWidthPx, setTrackWidthPx] = useState<number>(760);
  const [openClusterId, setOpenClusterId] = useState<string | null>(null);
  const [hoverTrackSec, setHoverTrackSec] = useState<number | null>(null);
  const [hoverTrackPct, setHoverTrackPct] = useState<number | null>(null);

  const noteInputRef = useRef<HTMLTextAreaElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const timelineContainerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const metricMenuRef = useRef<HTMLDivElement | null>(null);
  const isScrubbingRef = useRef(false);
  const pendingSeekSecRef = useRef<number | null>(null);
  const seekRafRef = useRef<number | null>(null);

  useEffect(() => {
    setCurrentTimeSec(0);
    setVideoDurationSec(activeVod?.durationSec ?? 0);
    setVideoError(null);
    setIsPlaying(false);
    setIsBuffering(false);
    setGraphMetric('gold');
    setMetricMenuOpen(false);
    setNoteEventKey('Game');
    setZoomLevel(1);
    setPanStartSec(0);
    setOpenClusterId(null);
    setActiveEventId(match?.events[0]?.id ?? null);
    setActiveEventLabel(
      match?.events[0]?.label ?? (activeVod ? activeVod.title : 'Ready')
    );
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.currentTime = 0;
    }
  }, [match?.id, activeVod?.id, videoUrl]);

  // Measure timeline width accurately for dynamic proximity clustering
  useEffect(() => {
    const el = trackRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const updateWidth = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setTrackWidthPx(w);
    };
    updateWidth();
    const observer = new ResizeObserver(() => updateWidth());
    observer.observe(el);
    return () => observer.disconnect();
  }, [match?.id, activeVod?.id]);

  // Close dropdowns/popovers on outside click
  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (metricMenuRef.current && !metricMenuRef.current.contains(e.target as Node)) {
        setMetricMenuOpen(false);
      }
      if (
        timelineContainerRef.current &&
        !timelineContainerRef.current.contains(e.target as Node)
      ) {
        setOpenClusterId(null);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, []);

  // High-frequency smooth playhead updates via rAF while playing real HTML5 video
  useEffect(() => {
    if (!isPlaying || !videoUrl) return;
    let rafId = 0;
    const tick = () => {
      const vid = videoRef.current;
      if (vid && !isScrubbingRef.current && Number.isFinite(vid.currentTime)) {
        setCurrentTimeSec(vid.currentTime);
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying, videoUrl]);

  const autoSync = useMemo(
    () => resolveAutoSyncOffsetSec(match, activeVod, videoDurationSec),
    [match, activeVod, videoDurationSec]
  );
  const syncOffsetSec = autoSync.offsetSec;

  const effectiveDurationSec = useMemo(() => {
    if (videoUrl && videoDurationSec > 0) return videoDurationSec;
    if (activeVod?.durationSec && activeVod.durationSec > 0) return activeVod.durationSec;
    if (match?.durationSeconds && match.durationSeconds > 0) {
      return match.durationSeconds + Math.max(0, syncOffsetSec);
    }
    return 0;
  }, [videoUrl, videoDurationSec, activeVod?.durationSec, match?.durationSeconds, syncOffsetSec]);

  // Fallback timer only if no real video element is loaded (telemetry-only replay browsing)
  useEffect(() => {
    if (!isPlaying || videoUrl || effectiveDurationSec <= 0) return;
    const id = window.setInterval(() => {
      setCurrentTimeSec((prev) => {
        const next = prev + 0.1;
        if (next >= effectiveDurationSec) {
          setIsPlaying(false);
          return effectiveDurationSec;
        }
        return next;
      });
    }, 100);
    return () => window.clearInterval(id);
  }, [isPlaying, videoUrl, effectiveDurationSec]);

  // Viewport calculation for zoomed timeline [viewStartSec, viewEndSec]
  const viewSpanSec = useMemo(() => {
    if (effectiveDurationSec <= 0) return 1;
    return Math.max(10, effectiveDurationSec / Math.max(1, zoomLevel));
  }, [effectiveDurationSec, zoomLevel]);

  const viewStartSec = useMemo(() => {
    if (zoomLevel <= 1 || effectiveDurationSec <= viewSpanSec) return 0;
    return Math.min(Math.max(0, panStartSec), effectiveDurationSec - viewSpanSec);
  }, [zoomLevel, effectiveDurationSec, viewSpanSec, panStartSec]);

  const viewEndSec = useMemo(
    () => Math.min(effectiveDurationSec || viewSpanSec, viewStartSec + viewSpanSec),
    [effectiveDurationSec, viewSpanSec, viewStartSec]
  );

  const rawEvents = useMemo(() => {
    const base = match?.events ?? [];
    const marks = (activeVod?.bookmarks ?? []).map((sec, idx) => ({
      id: `bm-${activeVod?.id}-${sec}-${idx}`,
      time: formatSeconds(sec),
      seconds: sec,
      pct: Math.min(100, Math.max(0, (sec / Math.max(1, effectiveDurationSec)) * 100)),
      category: 'bookmark' as const,
      shortLabel: `${formatSeconds(sec)} Mark`,
      label: `${hotkeyBookmark} highlight mark at ${formatSeconds(sec)}`,
      isVodBookmark: true,
    }));
    return [...base, ...marks];
  }, [match?.events, activeVod?.bookmarks, activeVod?.id, effectiveDurationSec, hotkeyBookmark]);

  const syncedEvents = useMemo(
    () => toSyncedTimelineEvents(rawEvents, syncOffsetSec, effectiveDurationSec),
    [rawEvents, syncOffsetSec, effectiveDurationSec]
  );

  const swimlaneClusters = useMemo(
    () => buildSwimlaneClusters(syncedEvents, viewStartSec, viewEndSec, trackWidthPx, 22),
    [syncedEvents, viewStartSec, viewEndSec, trackWidthPx]
  );

  const filteredEvents = useMemo(() => {
    return syncedEvents.filter((ev) => {
      if (eventFilter === 'all') return true;
      if (eventFilter === 'kills') return ev.category === 'kills';
      if (eventFilter === 'deaths') return ev.category === 'deaths';
      if (eventFilter === 'marks') return ev.category === 'bookmark';
      return (
        ev.category === 'baron' ||
        ev.category === 'dragon' ||
        ev.category === 'herald' ||
        ev.category === 'grubs'
      );
    });
  }, [syncedEvents, eventFilter]);

  const activeRiotEvent = useMemo(() => {
    const selected = syncedEvents.find((e) => e.id === activeEventId && !e.isVodBookmark);
    if (selected) return selected;
    return syncedEvents.find((e) => !e.isVodBookmark) ?? null;
  }, [syncedEvents, activeEventId]);

  const matchNotes = useMemo(
    () => (match ? notes.filter((n) => n.matchId === match.id) : []),
    [notes, match]
  );

  const maxTeamDamage = useMemo(() => {
    if (!match) return 1;
    const vals = [...match.blueTeam, ...match.redTeam].map((p) => parseDamageValue(p.damage));
    return Math.max(1, ...vals);
  }, [match]);

  const seekToSeconds = useCallback(
    (targetSec: number, centerPanIfOffscreen = false) => {
      const clamped = Math.min(
        effectiveDurationSec > 0 ? effectiveDurationSec : Number.POSITIVE_INFINITY,
        Math.max(0, targetSec)
      );
      setCurrentTimeSec(clamped);
      const vid = videoRef.current;
      if (videoUrl && vid && Number.isFinite(vid.duration) && vid.duration > 0) {
        vid.currentTime = Math.min(vid.duration, Math.max(0, clamped));
      }
      if (centerPanIfOffscreen && zoomLevel > 1 && effectiveDurationSec > viewSpanSec) {
        const margin = viewSpanSec * 0.08;
        if (clamped < viewStartSec + margin || clamped > viewEndSec - margin) {
          const nextStart = Math.min(
            Math.max(0, clamped - viewSpanSec * 0.35),
            effectiveDurationSec - viewSpanSec
          );
          setPanStartSec(nextStart);
        }
      }
    },
    [effectiveDurationSec, videoUrl, zoomLevel, viewSpanSec, viewStartSec, viewEndSec]
  );

  const handleTogglePlay = useCallback(async () => {
    const vid = videoRef.current;
    if (videoUrl && vid) {
      if (vid.paused) {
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
      return;
    }
    setIsPlaying((p) => !p);
  }, [videoUrl]);

  const handleJumpToEvent = useCallback(
    (ev: SyncedTimelineEvent) => {
      const cueSec = computeLeadInSeekSec(
        ev.videoSeconds,
        effectiveDurationSec,
        DEFAULT_JUMP_LEAD_IN_SEC
      );
      seekToSeconds(cueSec, true);
      setActiveEventId(ev.id);
      setOpenClusterId(null);
      setActiveEventLabel(
        `${ev.shortLabel} · Cue @ ${formatClock(cueSec)} (-${DEFAULT_JUMP_LEAD_IN_SEC}s)`
      );
    },
    [effectiveDurationSec, seekToSeconds]
  );

  const handleSyncToEvent = useCallback(
    (ev: SyncedTimelineEvent) => {
      if (!activeVod || !onUpdateVodSync || ev.isVodBookmark) return;
      const newOffset = currentTimeSec - ev.gameSeconds;
      onUpdateVodSync(activeVod.id, newOffset, 'manual', false);
      setActiveEventId(ev.id);
      setOpenClusterId(null);
      setActiveEventLabel(
        `Calibrated to ${ev.shortLabel} (${formatSignedOffset(newOffset)})`
      );
    },
    [activeVod, onUpdateVodSync, currentTimeSec]
  );

  const handleNudgeSync = useCallback(
    (deltaSec: number) => {
      if (!activeVod || !onUpdateVodSync) return;
      const next = Math.round((syncOffsetSec + deltaSec) * 100) / 100;
      onUpdateVodSync(activeVod.id, next, 'manual', true);
      seekToSeconds(Math.max(0, currentTimeSec + deltaSec));
    },
    [activeVod, onUpdateVodSync, syncOffsetSec, currentTimeSec, seekToSeconds]
  );

  const handleResetAutoSync = useCallback(() => {
    if (!activeVod || !onUpdateVodSync) return;
    const autoFresh = resolveAutoSyncOffsetSec(match, activeVod, videoDurationSec, true);
    onUpdateVodSync(activeVod.id, autoFresh.offsetSec, autoFresh.source, false);
  }, [activeVod, onUpdateVodSync, match, videoDurationSec]);

  const handleApplyZoom = useCallback(
    (nextZoom: number, anchorSec = currentTimeSec) => {
      const clampedZoom = Math.min(8, Math.max(1, nextZoom));
      setZoomLevel(clampedZoom);
      if (clampedZoom <= 1 || effectiveDurationSec <= 0) {
        setPanStartSec(0);
        return;
      }
      const nextSpan = Math.max(10, effectiveDurationSec / clampedZoom);
      const fracInView =
        viewSpanSec > 0 ? Math.min(1, Math.max(0, (anchorSec - viewStartSec) / viewSpanSec)) : 0.5;
      const nextStart = Math.min(
        Math.max(0, anchorSec - fracInView * nextSpan),
        Math.max(0, effectiveDurationSec - nextSpan)
      );
      setPanStartSec(nextStart);
    },
    [currentTimeSec, effectiveDurationSec, viewSpanSec, viewStartSec]
  );

  // Replay keyboard shortcuts (Space play/pause, arrows seek, [ / ] jump prev/next moment)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (isInput) return;

      if (e.code === 'Space') {
        e.preventDefault();
        void handleTogglePlay();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const step = e.shiftKey ? 1 : 5;
        seekToSeconds(currentTimeSec - step, true);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        const step = e.shiftKey ? 1 : 5;
        seekToSeconds(currentTimeSec + step, true);
      } else if (e.key === '[' && filteredEvents.length > 0) {
        e.preventDefault();
        const prev = [...filteredEvents]
          .reverse()
          .find((ev) => ev.videoSeconds < currentTimeSec + 4);
        handleJumpToEvent(prev ?? filteredEvents[filteredEvents.length - 1]);
      } else if (e.key === ']' && filteredEvents.length > 0) {
        e.preventDefault();
        const next = filteredEvents.find((ev) => ev.videoSeconds > currentTimeSec + 7);
        handleJumpToEvent(next ?? filteredEvents[0]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleTogglePlay, seekToSeconds, currentTimeSec, filteredEvents, handleJumpToEvent]);

  const clientXToTimeline = useCallback(
    (clientX: number): { sec: number; pctInView: number } | null => {
      const el = trackRef.current;
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return null;
      const pctInView = Math.min(100, Math.max(0, ((clientX - rect.left) / rect.width) * 100));
      const sec = viewStartSec + (pctInView / 100) * viewSpanSec;
      return {
        sec: Math.min(effectiveDurationSec > 0 ? effectiveDurationSec : sec, Math.max(0, sec)),
        pctInView,
      };
    },
    [viewStartSec, viewSpanSec, effectiveDurationSec]
  );

  const scheduleScrubSeek = useCallback(
    (sec: number) => {
      setCurrentTimeSec(sec);
      pendingSeekSecRef.current = sec;
      if (seekRafRef.current !== null) return;
      seekRafRef.current = window.requestAnimationFrame(() => {
        seekRafRef.current = null;
        const target = pendingSeekSecRef.current;
        if (target === null) return;
        const vid = videoRef.current;
        if (videoUrl && vid && Number.isFinite(vid.duration) && vid.duration > 0) {
          vid.currentTime = Math.min(vid.duration, Math.max(0, target));
        }
      });
    },
    [videoUrl]
  );

  const handleTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    isScrubbingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = clientXToTimeline(e.clientX);
    if (!pt) return;
    setHoverTrackSec(pt.sec);
    setHoverTrackPct(pt.pctInView);
    scheduleScrubSeek(pt.sec);
  };

  const handleTrackPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const pt = clientXToTimeline(e.clientX);
    if (!pt) return;
    setHoverTrackSec(pt.sec);
    setHoverTrackPct(pt.pctInView);
    if (isScrubbingRef.current) {
      scheduleScrubSeek(pt.sec);
    }
  };

  const handleTrackPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isScrubbingRef.current) return;
    isScrubbingRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const pt = clientXToTimeline(e.clientX);
    if (pt) {
      seekToSeconds(pt.sec);
      const nearest = syncedEvents.reduce<SyncedTimelineEvent | null>((best, ev) => {
        if (!best) return ev;
        return Math.abs(ev.videoSeconds - pt.sec) < Math.abs(best.videoSeconds - pt.sec)
          ? ev
          : best;
      }, null);
      if (nearest && Math.abs(nearest.videoSeconds - pt.sec) <= viewSpanSec * 0.03) {
        setActiveEventId(nearest.id);
        setActiveEventLabel(nearest.label);
      } else {
        setActiveEventLabel(`Playback ${formatClock(pt.sec)}`);
      }
    }
  };

  const currentSeconds = Math.floor(currentTimeSec);
  const durationLabel = formatSeconds(effectiveDurationSec);
  const playheadPctInView =
    viewSpanSec > 0 ? ((currentTimeSec - viewStartSec) / viewSpanSec) * 100 : 0;
  const playheadVisibleInView = playheadPctInView >= 0 && playheadPctInView <= 100;

  const hoverNearbyEvent = useMemo(() => {
    if (hoverTrackSec === null) return null;
    const thresholdSec = Math.max(4, viewSpanSec * 0.025);
    return syncedEvents.reduce<SyncedTimelineEvent | null>((best, ev) => {
      const dist = Math.abs(ev.videoSeconds - hoverTrackSec);
      if (dist > thresholdSec) return best;
      if (!best) return ev;
      return dist < Math.abs(best.videoSeconds - hoverTrackSec) ? ev : best;
    }, null);
  }, [hoverTrackSec, viewSpanSec, syncedEvents]);

  if (!match && !activeVod) {
    return (
      <div className="flex-1 flex flex-col min-w-0">
        <main className="flex-1 w-full px-6 py-12 flex items-center justify-center">
          <div className="max-w-md w-full rounded-lg bg-surface-container-lowest border border-outline-variant p-8 flex flex-col items-center text-center gap-3">
            <span className="inline-flex items-center justify-center w-12 h-12 rounded-lg bg-surface-container-low border border-outline-variant text-on-surface-variant">
              <Film className="w-6 h-6" aria-hidden="true" />
            </span>
            <h1 className="font-headline text-[18px] font-bold text-on-surface">
              No replay or recording selected
            </h1>
            <p className="text-[13px] text-on-surface-variant">
              Record a gameplay video with {hotkeyRecord} or import a match from the Riot API inside Game Library to inspect replays and telemetry.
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
                onClick={onBackToLibrary}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary text-[13px] font-semibold cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                <span>Go to Library</span>
              </button>
            </div>
          </div>
        </main>
      </div>
    );
  }

  const isWin = match ? match.result === 'Victory' : true;
  const activeGraph = match ? match.graphs[graphMetric] : null;
  const activeMetricMeta =
    GRAPH_METRICS.find((m) => m.key === graphMetric) ?? GRAPH_METRICS[0];

  const handleAttachNoteFromTimeline = () => {
    if (!match) return;
    const timeStr = formatSeconds(currentSeconds);
    const exactMatch = filteredEvents.find((e) => Math.abs(e.videoSeconds - currentSeconds) <= 4);
    if (exactMatch) {
      setNoteEventKey(exactMatch.shortLabel);
    } else {
      setNoteEventKey(`@${timeStr}`);
    }
    setInspectorTab('notes');
    window.setTimeout(() => noteInputRef.current?.focus(), 40);
  };

  const handleSubmitNote = (e: React.FormEvent) => {
    e.preventDefault();
    if (!match) return;
    const trimmed = noteText.trim();
    if (!trimmed) return;
    onAddNote(match.id, noteEventKey, trimmed);
    setNoteText('');
  };

  const renderTeamRoster = (
    title: string,
    titleColorClass: string,
    roster: MatchRecord['blueTeam'],
    barColorClass: string
  ) => (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between text-[12px]">
        <span className={`font-semibold ${titleColorClass}`}>{title}</span>
        <div className="flex items-center gap-5 font-mono text-[10px] uppercase tracking-wide text-on-surface-variant">
          <span>K/D/A</span>
          <span className="w-20 text-right">Damage</span>
        </div>
      </div>
      <div className="flex flex-col divide-y divide-outline-variant/60">
        {roster.map((player, idx) => {
          const dmgNum = parseDamageValue(player.damage);
          const dmgPct = Math.max(4, Math.min(100, Math.round((dmgNum / maxTeamDamage) * 100)));
          return (
            <div
              key={`${player.champion}-${idx}`}
              className={`py-1.5 px-1.5 -mx-1.5 rounded flex items-center justify-between gap-2 ${
                player.isPlayer ? 'bg-primary-tint/60' : ''
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <ChampionIcon
                  championName={player.champion}
                  className={`w-7 h-7 border shrink-0 ${
                    player.isPlayer ? 'border-primary' : 'border-outline-variant'
                  }`}
                  roundedClass="rounded"
                />
                <div className="flex flex-col min-w-0 leading-tight">
                  <span
                    className={`text-[12px] truncate ${
                      player.isPlayer
                        ? 'text-on-surface font-semibold'
                        : 'text-on-surface font-medium'
                    }`}
                  >
                    {player.summonerId || player.champion}
                  </span>
                  {player.summonerId && (
                    <span className="text-[10px] text-on-surface-variant truncate">
                      {player.champion}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <span className="font-mono text-[11px] font-medium text-on-surface tabular-nums">
                  {player.kda}
                </span>
                <div className="w-20 flex items-center justify-end gap-1.5">
                  <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                    {player.damage}
                  </span>
                  <div className="w-8 h-1 rounded-full bg-surface-container-highest overflow-hidden shrink-0">
                    <div
                      className={`h-full rounded-full ${barColorClass}`}
                      style={{ width: `${dmgPct}%` }}
                    />
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );

  return (
    <div className="flex-1 flex flex-col min-w-0">
      {/* Compact Studio Header */}
      <header className="px-5 py-3 border-b border-outline-variant/45 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBackToLibrary}
            aria-label="Back to Game Library"
            className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-surface-container-low border border-outline-variant text-on-surface-variant hover:text-on-surface hover:border-outline transition-colors cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          </button>
          <div className="flex flex-col min-w-0">
            <h1 className="font-headline text-[17px] leading-[22px] tracking-tight font-bold text-on-surface truncate">
              {match ? match.queue : activeVod?.title}
            </h1>
            <p className="text-[12px] text-on-surface-variant tabular-nums truncate">
              {match ? (
                <>
                  <span className={isWin ? 'text-win font-medium' : 'text-loss font-medium'}>
                    {match.result}
                  </span>
                  {' · '}
                  {match.champion}
                  {' · '}
                  <span className="font-mono">
                    {match.kills} / {match.deaths} / {match.assists}
                  </span>
                  {' · '}
                  {match.duration}
                  {' · '}
                  Patch {match.patch}
                </>
              ) : activeVod ? (
                `${formatSeconds(activeVod.durationSec)} · ${formatBytes(activeVod.sizeBytes)} · ${activeVod.resolution} ${activeVod.fps}fps`
              ) : null}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          {match && (
            <button
              type="button"
              onClick={() => onSendToDiscord(match)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container transition-colors text-[12px] font-semibold cursor-pointer whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Share to Discord</span>
            </button>
          )}
          <button
            type="button"
            onClick={onOpenClipEditor}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary transition-colors text-[12px] font-semibold cursor-pointer whitespace-nowrap"
          >
            <Scissors className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Clip Editor</span>
          </button>
          {match && activeVod?.nativeFileName && onAutoClipMatch && (
            <button
              type="button"
              disabled={Boolean(autoClipping)}
              onClick={() => void onAutoClipMatch(match, activeVod)}
              title="Extract MP4 highlight clips around kills and major objectives into Clips/"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary disabled:opacity-50 transition-colors text-[12px] font-semibold cursor-pointer whitespace-nowrap"
            >
              {autoClipping ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
              )}
              <span>{autoClipping ? 'Auto-Clipping…' : 'Auto-Clip Kills'}</span>
            </button>
          )}
          {activeVod && (
            <button
              type="button"
              onClick={() => onDownloadVod(activeVod)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary transition-colors text-[12px] font-semibold cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Export</span>
            </button>
          )}
          {match && (
            <button
              type="button"
              onClick={() => onDeleteMatch(match.id)}
              aria-label="Delete match from history"
              title="Delete match"
              className="inline-flex items-center justify-center p-1.5 rounded-lg bg-surface-container-low border border-outline-variant text-on-surface-variant hover:text-error hover:border-error transition-colors cursor-pointer"
            >
              <Trash2 className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </header>

      <main className="flex-1 w-full px-5 py-4 pb-16 max-w-[1600px]">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* Left 8 cols */}
          <section
            className={
              match
                ? 'lg:col-span-8 flex flex-col gap-3'
                : 'lg:col-span-12 flex flex-col gap-3'
            }
          >
            {/* Video Player + Dual Event Track + Scrubber */}
            <article className="rounded-lg bg-surface-container-lowest border border-outline-variant/45 overflow-hidden flex flex-col">
              <div className="relative bg-black aspect-video max-h-[460px] w-full overflow-hidden flex items-center justify-center">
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
                        if (v && !isScrubbingRef.current && Number.isFinite(v.currentTime)) {
                          setCurrentTimeSec(v.currentTime);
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
                        const fileExt =
                          activeVod?.nativeFileName?.split('.').pop()?.toUpperCase() ?? '';
                        const detail = err?.message?.trim() ? ` (${err.message.trim()})` : '';
                        let reason =
                          `Could not decode this video inside WebView2 (unsupported codec such as HEVC/AV1 or incomplete MP4 header)${detail}.`;
                        if (fileExt === 'MKV') {
                          reason =
                            `MKV containers cannot play directly in WebView2${detail}. Click Repair / Convert below to remux it to playable H.264 MP4.`;
                        } else if (err?.code === MediaError.MEDIA_ERR_NETWORK) {
                          reason =
                            `Local video stream was interrupted (MEDIA_ERR_NETWORK)${detail}. Check that the file is not moved or locked.`;
                        } else if (err?.code === MediaError.MEDIA_ERR_DECODE) {
                          reason =
                            `Video decoding failed (MEDIA_ERR_DECODE)${detail}. Click Repair / Convert below to rebuild a WebView2-compatible H.264 MP4.`;
                        } else if (err?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED) {
                          reason =
                            `Codec or container is not supported in WebView2 (MEDIA_ERR_SRC_NOT_SUPPORTED — often fragmented MP4 or HEVC)${detail}. Click Repair / Convert below.`;
                        }
                        setVideoError(reason);
                      }}
                      onTimeUpdate={(e) => {
                        const v = e.currentTarget;
                        if (!isScrubbingRef.current && Number.isFinite(v.currentTime)) {
                          setCurrentTimeSec(v.currentTime);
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
                        aria-label="Play replay"
                        className="absolute inset-0 m-auto w-14 h-14 rounded-full bg-black/65 border border-white/15 text-white flex items-center justify-center hover:bg-primary/90 transition-colors cursor-pointer"
                      >
                        <Play className="w-6 h-6 fill-current ml-0.5" aria-hidden="true" />
                      </button>
                    )}
                  </>
                ) : videoError ? (
                  <div className="p-8 flex flex-col items-center justify-center text-center gap-2.5 max-w-md">
                    <Film className="w-8 h-8 text-error" aria-hidden="true" />
                    <p className="font-headline text-[14px] font-semibold text-on-surface">
                      Playback unavailable in preview
                    </p>
                    <p className="text-[12px] text-on-surface-variant leading-relaxed">
                      {videoError}
                    </p>
                    {activeVod && (
                      <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                        {activeVod.nativeFileName && onRepairVod && (
                          <button
                            type="button"
                            disabled={Boolean(repairingVod)}
                            onClick={() => void onRepairVod(activeVod)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container disabled:opacity-60 text-[12px] font-semibold cursor-pointer"
                          >
                            {repairingVod ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <Wrench className="w-3.5 h-3.5" aria-hidden="true" />
                            )}
                            <span>
                              {repairingVod
                                ? 'Converting to H.264 MP4…'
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
                          <span>Open / Export File</span>
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="p-8 flex flex-col items-center justify-center text-center gap-3">
                    <span className="inline-flex items-center justify-center w-12 h-12 rounded-lg bg-surface-container-low border border-outline-variant/45 text-on-surface-variant">
                      <Video className="w-6 h-6" aria-hidden="true" />
                    </span>
                    <div className="flex flex-col gap-1 max-w-md">
                      <p className="font-headline text-[15px] font-semibold text-on-surface">
                        No local recording attached
                      </p>
                      <p className="text-[12px] text-on-surface-variant">
                        Riot API returns match telemetry and CS timelines only. Record your screen with {hotkeyRecord} or attach an existing local capture below.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={onToggleRecording}
                        className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-[12px] font-semibold cursor-pointer ${
                          isRecording
                            ? 'bg-error-container text-on-error-container border border-error'
                            : 'bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container'
                        }`}
                      >
                        <Video className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{isRecording ? `Stop Recording (${hotkeyRecord})` : `Record Screen (${hotkeyRecord})`}</span>
                      </button>
                      {vods.length > 0 && match && (
                        <select
                          aria-label="Attach existing recording"
                          defaultValue=""
                          onChange={(e) => {
                            if (e.target.value) onAttachVod(e.target.value);
                          }}
                          className="px-3 py-2 rounded-lg bg-surface-container-low border border-outline-variant font-mono text-[12px] text-on-surface cursor-pointer"
                        >
                          <option value="" disabled>
                            Attach local VOD…
                          </option>
                          {vods.map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.title} ({formatSeconds(v.durationSec)})
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  </div>
                )}

                {match && videoUrl && (
                  <div className="absolute top-3 right-3 px-2.5 py-1 rounded bg-surface-dim/90 text-on-surface border border-outline-variant font-mono text-[11px] font-medium tabular-nums backdrop-blur-sm pointer-events-none">
                    {match.scoreHud}
                  </div>
                )}
              </div>

              {/* 4-Lane Swimlane Timeline + Calibration + Zoom & Precision Scrubber */}
              <div
                ref={timelineContainerRef}
                className="px-4 py-3 border-t border-outline-variant/45 flex flex-col gap-2.5 bg-surface-container-lowest"
              >
                {/* Inline Clock Sync & Zoom Bar */}
                {effectiveDurationSec > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-outline-variant/35">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className="font-mono text-[11px] text-on-surface-variant tabular-nums"
                        title="Game clock alignment offset relative to recording start"
                      >
                        Sync{' '}
                        <span className="text-on-surface font-semibold">
                          {formatSignedOffset(syncOffsetSec)}
                        </span>{' '}
                        · {autoSync.label}
                      </span>

                      {activeVod && onUpdateVodSync && match && (
                        <>
                          <div className="inline-flex items-center rounded bg-surface-container-low border border-outline-variant/45 overflow-hidden">
                            {([-1, -0.5, 0.5, 1] as const).map((delta) => (
                              <button
                                key={delta}
                                type="button"
                                onClick={() => handleNudgeSync(delta)}
                                title={`Nudge match markers ${delta > 0 ? `+${delta}s` : `${delta}s`}`}
                                className="px-1.5 py-0.5 font-mono text-[10px] text-on-surface-variant hover:text-on-surface hover:bg-surface-container transition-colors cursor-pointer tabular-nums border-r last:border-r-0 border-outline-variant/35"
                              >
                                {delta > 0 ? `+${delta}s` : `${delta}s`}
                              </button>
                            ))}
                          </div>

                          <button
                            type="button"
                            disabled={!activeRiotEvent}
                            onClick={() => activeRiotEvent && handleSyncToEvent(activeRiotEvent)}
                            title={
                              activeRiotEvent
                                ? `Align ${activeRiotEvent.shortLabel} (${activeRiotEvent.time}) to current video frame`
                                : 'Select a Riot event to calibrate'
                            }
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-surface-container-low border border-outline-variant/60 hover:border-primary text-[10.5px] font-medium text-on-surface disabled:opacity-45 transition-colors cursor-pointer"
                          >
                            <Crosshair className="w-3 h-3 text-primary" aria-hidden="true" />
                            <span>Sync Here</span>
                          </button>

                          {(Math.abs(syncOffsetSec) >= 0.1 || activeVod.syncSource === 'manual') && (
                            <button
                              type="button"
                              onClick={handleResetAutoSync}
                              title="Recompute automatic alignment"
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] font-mono text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low transition-colors cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3" aria-hidden="true" />
                              <span>Auto</span>
                            </button>
                          )}
                        </>
                      )}
                    </div>

                    {/* Zoom & Pan Controls */}
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={zoomLevel <= 1}
                        onClick={() => handleApplyZoom(zoomLevel / 2)}
                        aria-label="Zoom out timeline"
                        className="p-1 rounded bg-surface-container-low border border-outline-variant/45 text-on-surface-variant hover:text-on-surface disabled:opacity-40 cursor-pointer"
                      >
                        <ZoomOut className="w-3 h-3" aria-hidden="true" />
                      </button>
                      <div
                        className="inline-flex items-center rounded bg-surface-container-low border border-outline-variant/45 overflow-hidden"
                        role="group"
                        aria-label="Timeline zoom level"
                      >
                        {ZOOM_PRESETS.map((z) => (
                          <button
                            key={z}
                            type="button"
                            onClick={() => handleApplyZoom(z)}
                            className={`px-1.5 py-0.5 font-mono text-[10px] tabular-nums transition-colors cursor-pointer ${
                              zoomLevel === z
                                ? 'bg-primary-tint text-on-primary-tint font-semibold'
                                : 'text-on-surface-variant hover:text-on-surface'
                            }`}
                          >
                            {z}×
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        disabled={zoomLevel >= 8}
                        onClick={() => handleApplyZoom(zoomLevel * 2)}
                        aria-label="Zoom in timeline"
                        className="p-1 rounded bg-surface-container-low border border-outline-variant/45 text-on-surface-variant hover:text-on-surface disabled:opacity-40 cursor-pointer"
                      >
                        <ZoomIn className="w-3 h-3" aria-hidden="true" />
                      </button>

                      {zoomLevel > 1 && effectiveDurationSec > viewSpanSec && (
                        <div className="hidden sm:flex items-center gap-1.5 pl-1">
                          <input
                            type="range"
                            aria-label="Pan zoomed timeline"
                            min={0}
                            max={Math.max(0.1, effectiveDurationSec - viewSpanSec)}
                            step={0.25}
                            value={viewStartSec}
                            onChange={(e) => setPanStartSec(Number(e.target.value))}
                            className="w-24 accent-primary cursor-pointer"
                          />
                          <span className="font-mono text-[10px] text-on-surface-variant tabular-nums">
                            {formatClock(viewStartSec)}–{formatClock(viewEndSec)}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* 4 Separated Swimlanes (Kills / Deaths / Objectives / Bookmarks) */}
                {syncedEvents.length > 0 && (
                  <div className="flex flex-col gap-1">
                    {SWIMLANES.map((lane) => {
                      const clusters = swimlaneClusters[lane.id];
                      const laneAccentText =
                        lane.id === 'kills'
                          ? 'text-win'
                          : lane.id === 'deaths'
                            ? 'text-loss'
                            : lane.id === 'marks'
                              ? 'text-on-primary-tint'
                              : 'text-on-surface-variant';
                      return (
                        <div
                          key={lane.id}
                          className="grid grid-cols-[44px_1fr] items-center gap-2"
                        >
                          <span
                            className={`font-mono text-[10px] uppercase tracking-wide font-semibold ${laneAccentText} truncate`}
                          >
                            {lane.label}
                          </span>
                          <div className="relative h-7 rounded bg-surface-container-low/60 border border-outline-variant/35">
                            {playheadVisibleInView && (
                              <div
                                className="absolute top-0 bottom-0 w-px bg-primary/75 pointer-events-none z-10"
                                style={{ left: `${playheadPctInView}%` }}
                              />
                            )}
                            {clusters.length === 0 ? (
                              <span className="absolute inset-0 flex items-center px-2.5 text-[10px] text-on-surface-variant/50 pointer-events-none">
                                {lane.emptyHint}
                              </span>
                            ) : (
                              clusters.map((cluster: TimelineCluster) => {
                                const isSingle = cluster.items.length === 1;
                                const lead = cluster.leadEvent;
                                const isOpen = openClusterId === cluster.id;
                                const isClusterActive = cluster.items.some(
                                  (item) => item.id === activeEventId
                                );

                                const badgeStyle =
                                  lead.category === 'deaths'
                                    ? 'bg-loss/20 border-loss/70 text-loss'
                                    : lead.category === 'kills'
                                      ? 'bg-win/20 border-win/70 text-win'
                                      : lead.category === 'bookmark'
                                        ? 'bg-primary-tint border-primary/70 text-on-primary-tint'
                                        : lead.category === 'baron'
                                          ? 'bg-primary-tint border-primary-container/70 text-primary-container'
                                          : 'bg-surface-container-high border-outline-variant text-on-surface';

                                if (isSingle) {
                                  return (
                                    <button
                                      key={cluster.id}
                                      type="button"
                                      title={`${lead.shortLabel} — ${lead.label} (jumps -${DEFAULT_JUMP_LEAD_IN_SEC}s)`}
                                      onClick={() => handleJumpToEvent(lead)}
                                      className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-5 h-5 rounded-full border flex items-center justify-center hover:scale-115 transition-transform cursor-pointer z-20 ${badgeStyle} ${
                                        isClusterActive ? 'ring-2 ring-primary scale-115' : ''
                                      }`}
                                      style={{ left: `${cluster.centerPct}%` }}
                                    >
                                      <EventIcon category={lead.category} className="w-2.5 h-2.5" />
                                    </button>
                                  );
                                }

                                const popoverLeftPct = Math.min(84, Math.max(16, cluster.centerPct));

                                return (
                                  <div
                                    key={cluster.id}
                                    className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 z-30"
                                    style={{ left: `${cluster.centerPct}%` }}
                                  >
                                    <button
                                      type="button"
                                      aria-expanded={isOpen}
                                      title={`${cluster.items.length} nearby events around ${formatClock(cluster.centerSec)} — click to inspect`}
                                      onClick={() =>
                                        setOpenClusterId((prev) =>
                                          prev === cluster.id ? null : cluster.id
                                        )
                                      }
                                      className={`h-5 px-1.5 rounded-full border font-mono text-[10px] font-bold tabular-nums flex items-center gap-0.5 hover:scale-105 transition-transform cursor-pointer shadow-sm ${badgeStyle} ${
                                        isClusterActive || isOpen ? 'ring-2 ring-primary' : ''
                                      }`}
                                    >
                                      <EventIcon category={lead.category} className="w-2.5 h-2.5" />
                                      <span>×{cluster.items.length}</span>
                                    </button>

                                    {isOpen && (
                                      <div
                                        className="fixed sm:absolute bottom-full mb-1.5 w-72 rounded-lg bg-surface-container-high border border-outline-variant shadow-2xl p-1.5 z-50"
                                        style={{
                                          left: `${popoverLeftPct}%`,
                                          transform: 'translateX(-50%)',
                                        }}
                                      >
                                        <div className="px-2 py-1 border-b border-outline-variant/45 flex items-center justify-between text-[10.5px] font-mono text-on-surface-variant">
                                          <span>
                                            {cluster.items.length} {lane.label.toLowerCase()} nearby
                                          </span>
                                          <button
                                            type="button"
                                            onClick={() => setOpenClusterId(null)}
                                            aria-label="Close cluster"
                                            className="hover:text-on-surface cursor-pointer"
                                          >
                                            <X className="w-3 h-3" aria-hidden="true" />
                                          </button>
                                        </div>
                                        <div className="max-h-44 overflow-y-auto divide-y divide-outline-variant/35 mt-0.5">
                                          {cluster.items.map((item) => (
                                            <div
                                              key={`cluster-item-${item.id}`}
                                              className="px-2 py-1.5 flex items-center justify-between gap-2 hover:bg-surface-container rounded"
                                            >
                                              <button
                                                type="button"
                                                onClick={() => handleJumpToEvent(item)}
                                                className="flex items-center gap-2 min-w-0 text-left flex-1 cursor-pointer"
                                              >
                                                <EventIcon
                                                  category={item.category}
                                                  className={`w-3.5 h-3.5 shrink-0 ${laneAccentText}`}
                                                />
                                                <div className="min-w-0 flex-1">
                                                  <div className="text-[11.5px] font-medium text-on-surface truncate">
                                                    {item.label}
                                                  </div>
                                                  <div className="font-mono text-[10px] text-on-surface-variant tabular-nums">
                                                    Game {item.time} · VOD{' '}
                                                    {formatClock(item.videoSeconds)}
                                                  </div>
                                                </div>
                                              </button>
                                              <div className="flex items-center gap-1 shrink-0">
                                                {!item.isVodBookmark &&
                                                  activeVod &&
                                                  onUpdateVodSync && (
                                                    <button
                                                      type="button"
                                                      onClick={() => handleSyncToEvent(item)}
                                                      title="Align clock to this event at current frame"
                                                      className="px-1.5 py-0.5 rounded bg-surface-container-low border border-outline-variant font-mono text-[9.5px] text-on-surface-variant hover:text-on-surface hover:border-primary cursor-pointer"
                                                    >
                                                      Sync
                                                    </button>
                                                  )}
                                                <button
                                                  type="button"
                                                  onClick={() => handleJumpToEvent(item)}
                                                  className="px-1.5 py-0.5 rounded bg-primary-tint border border-primary/40 font-mono text-[9.5px] text-on-primary-tint cursor-pointer"
                                                >
                                                  -{DEFAULT_JUMP_LEAD_IN_SEC}s
                                                </button>
                                              </div>
                                            </div>
                                          ))}
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                );
                              })
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Precision Pointer-Capture Scrubbing Bar */}
                <div className="grid grid-cols-[44px_1fr] items-center gap-2">
                  <span className="font-mono text-[10px] text-on-surface-variant tabular-nums">
                    {formatClock(currentTimeSec, zoomLevel > 1)}
                  </span>
                  <div
                    ref={trackRef}
                    onPointerDown={handleTrackPointerDown}
                    onPointerMove={handleTrackPointerMove}
                    onPointerUp={handleTrackPointerUp}
                    onPointerCancel={handleTrackPointerUp}
                    onPointerLeave={() => {
                      if (!isScrubbingRef.current) {
                        setHoverTrackSec(null);
                        setHoverTrackPct(null);
                      }
                    }}
                    className="relative w-full h-5 flex items-center cursor-pointer group touch-none select-none"
                    aria-label="Precision replay timeline scrubber"
                  >
                    <div className="w-full h-1.5 rounded-full bg-surface-container-high overflow-hidden">
                      <div
                        className="h-full bg-primary-container rounded-full"
                        style={{
                          width: `${
                            playheadVisibleInView
                              ? playheadPctInView
                              : currentTimeSec > viewEndSec
                                ? 100
                                : 0
                          }%`,
                        }}
                      />
                    </div>
                    {playheadVisibleInView && (
                      <div
                        className="absolute -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-on-surface border-2 border-primary shadow pointer-events-none"
                        style={{ left: `${playheadPctInView}%` }}
                      />
                    )}
                    {hoverTrackSec !== null && hoverTrackPct !== null && (
                      <>
                        <div
                          className="absolute top-0 bottom-0 w-px bg-on-surface-variant/60 pointer-events-none"
                          style={{ left: `${hoverTrackPct}%` }}
                        />
                        <div
                          className="absolute -top-7 -translate-x-1/2 px-2 py-0.5 rounded bg-surface-container-high border border-outline-variant font-mono text-[10px] text-on-surface tabular-nums whitespace-nowrap pointer-events-none shadow-md z-40"
                          style={{ left: `${Math.min(92, Math.max(8, hoverTrackPct))}%` }}
                        >
                          VOD {formatClock(hoverTrackSec, zoomLevel > 1)}
                          {match
                            ? ` · Game ${formatClock(Math.max(0, hoverTrackSec - syncOffsetSec))}`
                            : ''}
                          {hoverNearbyEvent ? ` · ${hoverNearbyEvent.shortLabel}` : ''}
                        </div>
                      </>
                    )}
                  </div>
                </div>

                {/* Transport & Actions Row */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <div className="flex items-center gap-3 min-w-0">
                    <button
                      type="button"
                      onClick={() => void handleTogglePlay()}
                      aria-label={isPlaying ? 'Pause replay' : 'Play replay'}
                      className="inline-flex items-center justify-center w-7 h-7 rounded-md text-on-surface hover:bg-surface-container-low transition-colors cursor-pointer shrink-0"
                    >
                      {isPlaying ? (
                        <Pause className="w-4 h-4 fill-current" aria-hidden="true" />
                      ) : (
                        <Play className="w-4 h-4 fill-current ml-0.5" aria-hidden="true" />
                      )}
                    </button>
                    <span className="font-mono text-[12px] text-on-surface tabular-nums shrink-0">
                      {formatClock(currentTimeSec, zoomLevel > 1)}{' '}
                      <span className="text-on-surface-variant">/ {durationLabel}</span>
                    </span>
                    <span className="hidden sm:inline text-[12px] text-on-surface-variant truncate">
                      {activeEventLabel}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 flex-wrap">
                    {vods.length > 1 && (
                      <select
                        aria-label="Switch active recording"
                        value={activeVod?.id ?? ''}
                        onChange={(e) => onSelectVod(e.target.value)}
                        className="px-2 py-1 rounded bg-surface-container-low border border-outline-variant font-mono text-[11px] text-on-surface cursor-pointer max-w-[160px]"
                      >
                        {vods.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.title}
                          </option>
                        ))}
                      </select>
                    )}

                    <button
                      type="button"
                      onClick={onOpenClipEditor}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] font-medium text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low transition-colors cursor-pointer"
                    >
                      <Scissors className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Clip</span>
                    </button>

                    {syncedEvents.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowMomentsList((s) => !s)}
                        aria-expanded={showMomentsList}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] font-medium transition-colors cursor-pointer ${
                          showMomentsList
                            ? 'text-on-surface bg-surface-container-low'
                            : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low'
                        }`}
                      >
                        <ListVideo className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Highlights</span>
                      </button>
                    )}

                    {activeVod && (
                      <button
                        type="button"
                        onClick={() => onAddVodBookmark(activeVod.id, currentTimeSec)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary font-mono text-[11px] transition-colors cursor-pointer"
                        title={`Bookmark current timestamp (${hotkeyBookmark})`}
                      >
                        <Bookmark className="w-3 h-3" aria-hidden="true" />
                        <span>Mark ({hotkeyBookmark})</span>
                      </button>
                    )}

                    {match && (
                      <button
                        type="button"
                        onClick={handleAttachNoteFromTimeline}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary font-mono text-[11px] transition-colors cursor-pointer"
                      >
                        <FilePlus2 className="w-3 h-3" aria-hidden="true" />
                        <span>+ Note</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Clickable Timeline Moments List */}
                {syncedEvents.length > 0 && showMomentsList && (
                  <div className="flex flex-col gap-2 pt-2 border-t border-outline-variant/45">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div
                        className="flex flex-wrap items-center gap-1"
                        role="group"
                        aria-label="Filter timeline bookmarks"
                      >
                        {(
                          [
                            { id: 'all', label: `All (${syncedEvents.length})` },
                            { id: 'kills', label: 'Kills' },
                            { id: 'deaths', label: 'Deaths' },
                            { id: 'objectives', label: 'Objectives' },
                            { id: 'marks', label: `${hotkeyBookmark} Marks` },
                          ] as const
                        ).map((tab) => (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => setEventFilter(tab.id)}
                            className={`px-2 py-0.5 rounded font-mono text-[11px] transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                              eventFilter === tab.id
                                ? 'bg-primary-tint text-on-primary-tint border border-primary/50 font-medium'
                                : 'text-on-surface-variant hover:text-on-surface border border-transparent'
                            }`}
                          >
                            {tab.label}
                          </button>
                        ))}
                      </div>
                      <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                        {filteredEvents.length}{' '}
                        {filteredEvents.length === 1 ? 'moment' : 'moments'} · clicks cue -
                        {DEFAULT_JUMP_LEAD_IN_SEC}s
                      </span>
                    </div>

                    {filteredEvents.length === 0 ? (
                      <p className="text-[12px] text-on-surface-variant py-2 px-1">
                        No moments match this filter.
                      </p>
                    ) : (
                      <div
                        role="list"
                        aria-label="Clickable timeline moments"
                        className="max-h-40 overflow-y-auto divide-y divide-outline-variant/45 rounded-md bg-surface-container-low border border-outline-variant/45"
                      >
                        {filteredEvents.map((ev) => {
                          const isActive = activeEventId === ev.id;
                          const cueSec = computeLeadInSeekSec(
                            ev.videoSeconds,
                            effectiveDurationSec,
                            DEFAULT_JUMP_LEAD_IN_SEC
                          );
                          const accentText =
                            ev.category === 'kills'
                              ? 'text-win'
                              : ev.category === 'deaths'
                                ? 'text-loss'
                                : ev.category === 'baron' || ev.category === 'bookmark'
                                  ? 'text-on-primary-tint'
                                  : 'text-on-surface-variant';
                          return (
                            <div
                              key={`list-${ev.id}`}
                              className={`px-3 py-1.5 flex items-center justify-between gap-2 transition-colors duration-150 ${
                                isActive
                                  ? 'bg-primary-tint text-on-primary-tint'
                                  : 'hover:bg-surface-container text-on-surface'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => handleJumpToEvent(ev)}
                                className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer"
                              >
                                <span
                                  className={`shrink-0 ${
                                    isActive ? 'text-on-primary-tint' : accentText
                                  }`}
                                >
                                  <EventIcon category={ev.category} className="w-3.5 h-3.5" />
                                </span>
                                <span className="font-mono text-[11px] tabular-nums text-on-surface-variant shrink-0">
                                  {ev.time}
                                </span>
                                <span className="text-[12px] font-medium truncate">
                                  {ev.label}
                                </span>
                              </button>
                              <div className="flex items-center gap-1.5 shrink-0">
                                {!ev.isVodBookmark && activeVod && onUpdateVodSync && (
                                  <button
                                    type="button"
                                    onClick={() => handleSyncToEvent(ev)}
                                    title="Align this event with current video frame"
                                    className="px-1.5 py-0.5 rounded bg-surface-container-high/70 border border-outline-variant/60 font-mono text-[10px] text-on-surface-variant hover:text-on-surface hover:border-primary cursor-pointer"
                                  >
                                    Sync Here
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleJumpToEvent(ev)}
                                  className="font-mono text-[11px] text-on-surface-variant hover:text-on-surface tabular-nums cursor-pointer"
                                >
                                  Cue {formatClock(cueSec)}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </article>

            {/* Telemetry Graph Card (with Ascent-style metric dropdown selector) */}
            {match && activeGraph && (() => {
              const matchDur = Math.max(1, match.durationSeconds);
              const matchPlayheadSec = Math.min(
                matchDur,
                Math.max(0, currentTimeSec - syncOffsetSec)
              );
              const matchPlayheadPct = (matchPlayheadSec / matchDur) * 100;
              return (
                <article className="rounded-lg bg-surface-container-lowest border border-outline-variant/45 p-4 flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="text-[13px] font-semibold text-on-surface">
                        {activeMetricMeta.label}
                      </span>
                      <span
                        className={`font-mono text-[13px] font-semibold tabular-nums ${
                          activeGraph.delta.startsWith('-') ? 'text-loss' : 'text-win'
                        }`}
                      >
                        {activeGraph.delta}
                      </span>
                      <span className="font-mono text-[12px] text-on-surface-variant tabular-nums truncate">
                        {activeGraph.peak}
                      </span>
                    </div>

                    {/* Metric Dropdown Menu */}
                    <div className="relative" ref={metricMenuRef}>
                      <button
                        type="button"
                        onClick={() => setMetricMenuOpen((o) => !o)}
                        aria-expanded={metricMenuOpen}
                        aria-label="Select telemetry graph metric"
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-surface-container-low border border-outline-variant text-[12px] font-semibold text-on-surface hover:border-outline transition-colors cursor-pointer"
                      >
                        <span>{activeMetricMeta.shortLabel}</span>
                        <ChevronDown className="w-3.5 h-3.5 text-on-surface-variant" aria-hidden="true" />
                      </button>

                      {metricMenuOpen && (
                        <div
                          role="menu"
                          className="absolute right-0 bottom-full mb-1.5 w-64 rounded-lg bg-surface-container-high border border-outline-variant/45 shadow-2xl p-1.5 z-30"
                        >
                          <div className="px-2.5 py-1 text-[11px] font-medium text-on-surface-variant">
                            Graph
                          </div>
                          {GRAPH_METRICS.map((m) => {
                            const selected = graphMetric === m.key;
                            return (
                              <button
                                key={m.key}
                                type="button"
                                role="menuitemradio"
                                aria-checked={selected}
                                onClick={() => {
                                  setGraphMetric(m.key);
                                  setMetricMenuOpen(false);
                                }}
                                className="w-full px-2.5 py-1.5 rounded-md text-left hover:bg-surface-bright/60 flex items-center justify-between gap-2 transition-colors cursor-pointer"
                              >
                                <div className="min-w-0">
                                  <div className="text-[12px] font-semibold text-on-surface">
                                    {m.shortLabel}
                                  </div>
                                  <div className="text-[11px] text-on-surface-variant truncate">
                                    {m.description}
                                  </div>
                                </div>
                                {selected && (
                                  <Check className="w-3.5 h-3.5 text-on-surface shrink-0" aria-hidden="true" />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Interactive Telemetry Chart */}
                  <div
                    className="relative cursor-crosshair"
                    onMouseMove={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      const pct = Math.min(100, Math.max(0, ((e.clientX - rect.left) / rect.width) * 100));
                      setHoverGraphPct(pct);
                    }}
                    onMouseLeave={() => setHoverGraphPct(null)}
                    onClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      const pct = Math.min(100, Math.max(0, ((e.clientX - rect.left) / rect.width) * 100));
                      const targetMatchSec = (pct / 100) * matchDur;
                      seekToSeconds(Math.max(0, targetMatchSec + syncOffsetSec), true);
                    }}
                  >
                    <svg
                      viewBox="0 0 600 90"
                      className="w-full h-28"
                      aria-label="Match telemetry graph over time"
                    >
                      <line
                        x1="0"
                        y1="24"
                        x2="600"
                        y2="24"
                        stroke="var(--color-outline-variant)"
                        strokeWidth="0.75"
                        strokeDasharray="3 3"
                      />
                      <line
                        x1="0"
                        y1="56"
                        x2="600"
                        y2="56"
                        stroke="var(--color-outline-variant)"
                        strokeWidth="0.75"
                        strokeDasharray="3 3"
                      />
                      <path
                        d={activeGraph.area}
                        transform="scale(1, 1.2)"
                        fill={
                          graphMetric === 'gold' && activeGraph.delta.startsWith('-')
                            ? 'var(--color-loss)'
                            : 'var(--color-primary)'
                        }
                        fillOpacity="0.16"
                      />
                      <path
                        d={activeGraph.line}
                        transform="scale(1, 1.2)"
                        fill="none"
                        stroke={
                          graphMetric === 'gold' && activeGraph.delta.startsWith('-')
                            ? 'var(--color-loss)'
                            : 'var(--color-primary-container)'
                        }
                        strokeWidth="1.75"
                      />
                      {/* Active Playhead Vertical Line */}
                      <line
                        x1={matchPlayheadPct * 6}
                        y1="0"
                        x2={matchPlayheadPct * 6}
                        y2="90"
                        stroke="var(--color-primary-container)"
                        strokeWidth="1.25"
                      />
                      {hoverGraphPct !== null && (
                        <line
                          x1={hoverGraphPct * 6}
                          y1="0"
                          x2={hoverGraphPct * 6}
                          y2="90"
                          stroke="var(--color-on-surface-variant)"
                          strokeWidth="1"
                          strokeDasharray="2 2"
                        />
                      )}
                      <circle
                        cx={activeGraph.dotX}
                        cy={activeGraph.dotY * 1.2}
                        r="3.5"
                        fill="var(--color-primary-container)"
                      />
                    </svg>

                    {hoverGraphPct !== null && (
                      <div
                        className="absolute top-1 -translate-x-1/2 px-2 py-0.5 rounded bg-surface-container-high border border-outline-variant font-mono text-[10px] text-on-surface tabular-nums pointer-events-none shadow"
                        style={{ left: `${Math.min(92, Math.max(8, hoverGraphPct))}%` }}
                      >
                        {formatSeconds(Math.round((hoverGraphPct / 100) * matchDur))}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between font-mono text-[11px] text-on-surface-variant tabular-nums">
                    {[0.2, 0.4, 0.6, 0.8, 1].map((frac) => (
                      <span key={frac}>{formatSeconds(Math.round(match.durationSeconds * frac))}</span>
                    ))}
                  </div>
                </article>
              );
            })()}

            {/* 3-Minute CS Interval Comparison */}
            {match?.timelineCsComparison && match.timelineCsComparison.length > 0 && (
              <article className="rounded-lg bg-surface-container-lowest border border-outline-variant/45 overflow-hidden">
                <div className="px-4 py-3 border-b border-outline-variant/45 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-headline text-[14px] font-semibold text-on-surface">
                      3-Minute CS Interval Comparison
                    </h2>
                    <p className="text-[12px] text-on-surface-variant">
                      {match.champion} vs {match.opponent}
                      {match.teamPosition ? ` · ${match.teamPosition}` : ''}
                    </p>
                  </div>
                  <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                    Every 3 minutes
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-outline-variant/45 bg-surface-container-low text-[11px] font-semibold text-on-surface-variant">
                        <th className="px-4 py-2">Minute</th>
                        <th className="px-3 py-2 text-right">{match.champion} CS</th>
                        <th className="px-3 py-2 text-right">{match.opponent} CS</th>
                        <th className="px-4 py-2 text-right">CS Diff</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-outline-variant/45 font-mono text-[12px] tabular-nums">
                      {match.timelineCsComparison.map((row) => (
                        <tr
                          key={row.minute}
                          className="hover:bg-surface-container-low transition-colors"
                        >
                          <td className="px-4 py-2 text-on-surface-variant">{row.minute}:00</td>
                          <td className="px-3 py-2 text-right text-on-surface">{row.playerCs}</td>
                          <td className="px-3 py-2 text-right text-on-surface-variant">
                            {row.opponentCs}
                          </td>
                          <td
                            className={`px-4 py-2 text-right font-medium ${
                              row.diff > 0
                                ? 'text-win'
                                : row.diff < 0
                                  ? 'text-loss'
                                  : 'text-on-surface-variant'
                            }`}
                          >
                            {row.diff > 0 ? `+${row.diff}` : row.diff}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </article>
            )}
          </section>

          {/* Right 4 cols: Docked Inspector */}
          {match && (
            <aside className="lg:col-span-4 rounded-lg bg-surface-container-lowest border border-outline-variant/45 flex flex-col">
              {/* Underline Tab Strip */}
              <div
                role="tablist"
                aria-label="Inspector tabs"
                className="px-4 pt-3 flex items-center gap-6 border-b border-outline-variant/45"
              >
                {(
                  [
                    { id: 'stats', label: 'Stats' },
                    { id: 'notes', label: `Notes (${matchNotes.length})` },
                    { id: 'discord', label: 'Discord' },
                  ] as const
                ).map((t) => {
                  const active = inspectorTab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setInspectorTab(t.id)}
                      className={`pb-2.5 border-b-2 text-[13px] font-semibold transition-colors cursor-pointer whitespace-nowrap -mb-[1px] ${
                        active
                          ? 'border-primary text-on-surface'
                          : 'border-transparent text-on-surface-variant hover:text-on-surface'
                      }`}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>

              {inspectorTab === 'stats' && (
                <div className="p-4 flex flex-col gap-5">
                  {/* Player Header + Circular ScoreRing */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <ChampionIcon
                        championName={match.champion}
                        className="w-10 h-10 border border-outline-variant/45 shrink-0"
                        roundedClass="rounded-md"
                      />
                      <div className="min-w-0">
                        <h2 className="font-headline text-[14px] font-semibold text-on-surface truncate">
                          {match.summoner}
                        </h2>
                        <p className="text-[12px] text-on-surface-variant truncate">
                          {match.champion} · {match.role} · {match.rank}
                        </p>
                      </div>
                    </div>
                    <ScoreRing score={match.score} isWin={isWin} size={42} />
                  </div>

                  {/* Unboxed 4-column summary metrics */}
                  <div className="grid grid-cols-4 gap-2">
                    <div>
                      <span className="block text-[11px] text-on-surface-variant">CS</span>
                      <span className="font-mono text-[14px] font-semibold text-on-surface tabular-nums">
                        {match.cs}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-on-surface-variant">Gold</span>
                      <span className="font-mono text-[14px] font-semibold text-on-surface tabular-nums">
                        {match.gold}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-on-surface-variant">KP</span>
                      <span className="font-mono text-[14px] font-semibold text-on-surface tabular-nums">
                        {match.kp}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-on-surface-variant">Vision</span>
                      <span className="font-mono text-[14px] font-semibold text-on-surface tabular-nums">
                        {match.vision}
                      </span>
                    </div>
                  </div>

                  {/* Violet 5-Axis Radar Chart */}
                  <div className="flex items-center justify-center">
                    <svg
                      viewBox="0 0 210 150"
                      className="w-52 h-36"
                      aria-label="Performance radar chart"
                    >
                      <polygon
                        points="105,20 162,56 140,122 70,122 48,56"
                        fill="none"
                        stroke="var(--color-outline-variant)"
                        strokeWidth="1"
                      />
                      <polygon
                        points="105,40 140,63 127,104 83,104 70,63"
                        fill="none"
                        stroke="var(--color-outline-variant)"
                        strokeWidth="1"
                      />
                      <line
                        x1="105"
                        y1="20"
                        x2="105"
                        y2="76"
                        stroke="var(--color-outline-variant)"
                        strokeWidth="0.75"
                      />
                      <polygon
                        points={match.radarPoints}
                        fill="var(--color-primary)"
                        fillOpacity="0.34"
                        stroke="var(--color-primary-container)"
                        strokeWidth="1.5"
                      />
                      <text
                        x="105"
                        y="12"
                        textAnchor="middle"
                        fill="var(--color-on-surface-variant)"
                        fontSize="9.5"
                      >
                        Damage
                      </text>
                      <text
                        x="170"
                        y="58"
                        textAnchor="start"
                        fill="var(--color-on-surface-variant)"
                        fontSize="9.5"
                      >
                        Survive
                      </text>
                      <text
                        x="148"
                        y="138"
                        textAnchor="middle"
                        fill="var(--color-on-surface-variant)"
                        fontSize="9.5"
                      >
                        Gold
                      </text>
                      <text
                        x="62"
                        y="138"
                        textAnchor="middle"
                        fill="var(--color-on-surface-variant)"
                        fontSize="9.5"
                      >
                        Vision
                      </text>
                      <text
                        x="40"
                        y="58"
                        textAnchor="end"
                        fill="var(--color-on-surface-variant)"
                        fontSize="9.5"
                      >
                        CS
                      </text>
                    </svg>
                  </div>

                  {/* Team Scoreboards with Mini Damage Bars */}
                  <div className="flex flex-col gap-4 pt-1 border-t border-outline-variant/45">
                    {renderTeamRoster(
                      `${isWin ? 'Victory' : 'Defeat'} · Blue Team`,
                      isWin ? 'text-win' : 'text-loss',
                      match.blueTeam,
                      'bg-primary-container'
                    )}
                    {renderTeamRoster(
                      `${isWin ? 'Defeat' : 'Victory'} · Red Team`,
                      isWin ? 'text-loss' : 'text-win',
                      match.redTeam,
                      isWin ? 'bg-loss/80' : 'bg-win/80'
                    )}
                  </div>

                  {/* Lane Matchup */}
                  <div className="flex flex-col gap-1.5 pt-2 border-t border-outline-variant/45">
                    <div className="flex items-center justify-between gap-2 text-[12px]">
                      <span className="font-semibold text-on-surface shrink-0">Lane Matchup</span>
                      <div className="flex items-center gap-1.5 text-on-surface-variant min-w-0">
                        <ChampionIcon
                          championName={match.champion}
                          className="w-5 h-5 border border-primary/50 shrink-0"
                        />
                        <span className="truncate">
                          {match.champion} vs {match.opponent}
                          {match.opponentSummoner ? ` (${match.opponentSummoner})` : ''}
                        </span>
                        <ChampionIcon
                          championName={match.opponent}
                          className="w-5 h-5 border border-outline-variant/45 shrink-0"
                        />
                      </div>
                    </div>
                    {match.matchup.map((row) => (
                      <div
                        key={row.metric}
                        className="flex items-center justify-between font-mono text-[12px] tabular-nums"
                      >
                        <span className={isWin ? 'text-win' : 'text-loss'}>{row.player}</span>
                        <span className="text-on-surface-variant">{row.metric}</span>
                        <span className="text-on-surface-variant">{row.opponent}</span>
                      </div>
                    ))}
                  </div>

                  {/* Final Items + Save Build */}
                  {match.items.length > 0 && (
                    <div className="flex flex-col gap-2 pt-2 border-t border-outline-variant/45">
                      <div className="flex items-center justify-between gap-2 text-[12px]">
                        <div className="flex items-baseline gap-2">
                          <span className="font-semibold text-on-surface">Final Items</span>
                          <span className="font-mono text-[11px] text-on-surface-variant">
                            {match.items.length} items
                          </span>
                        </div>
                        {onSaveBuildFromMatch && (
                          <button
                            type="button"
                            onClick={() => onSaveBuildFromMatch(match)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-surface-container-low border border-outline-variant hover:border-primary text-[11px] font-semibold text-on-surface transition-colors cursor-pointer whitespace-nowrap shrink-0"
                          >
                            <BookmarkPlus className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Save Build</span>
                          </button>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {match.items.map((item, idx) => (
                          <ItemIcon
                            key={`${item.itemId ?? item.name}-${idx}`}
                            itemId={item.itemId}
                            label={
                              item.itemId
                                ? getItemName(item.itemId, itemCatalog)
                                : item.name
                            }
                            className="w-8 h-8"
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {inspectorTab === 'notes' && (
                <div className="p-4 flex flex-col gap-4">
                  <form onSubmit={handleSubmitNote} className="flex flex-col gap-2.5">
                    <label className="flex flex-col gap-1">
                      <span className="text-[12px] font-semibold text-on-surface-variant">
                        Attach to Timestamp or Game
                      </span>
                      <select
                        value={noteEventKey}
                        onChange={(e) => setNoteEventKey(e.target.value)}
                        className="w-full px-2.5 py-2 rounded-md bg-surface-container-low border border-outline-variant text-[12px] text-on-surface focus:border-primary focus:outline-none"
                      >
                        <option value="Game">General Game Note</option>
                        <option value={`@${formatSeconds(currentSeconds)}`}>
                          Current time ({formatSeconds(currentSeconds)})
                        </option>
                        {syncedEvents.map((ev) => (
                          <option key={ev.id} value={ev.shortLabel}>
                            {ev.shortLabel} ({ev.label})
                          </option>
                        ))}
                      </select>
                    </label>
                    <textarea
                      ref={noteInputRef}
                      rows={3}
                      value={noteText}
                      onChange={(e) => setNoteText(e.target.value)}
                      placeholder="Write a review note for this moment..."
                      className="w-full px-3 py-2 rounded-md bg-surface-container-low border border-outline-variant text-[13px] text-on-surface placeholder:text-on-surface-variant focus:border-primary focus:outline-none resize-none"
                    />
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container transition-colors text-[12px] font-semibold cursor-pointer"
                      >
                        <FilePlus2 className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Attach Note</span>
                      </button>
                    </div>
                  </form>

                  <div className="flex flex-col gap-2">
                    {matchNotes.length === 0 ? (
                      <p className="text-[12px] text-on-surface-variant py-6 text-center">
                        No notes for this match yet.
                      </p>
                    ) : (
                      matchNotes.map((n) => (
                        <div
                          key={n.id}
                          className="p-2.5 rounded-md bg-surface-container-low border border-outline-variant/45 flex flex-col gap-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="px-1.5 py-0.5 rounded border font-mono text-[11px] font-medium bg-surface-container-high text-on-surface-variant border-outline-variant">
                              {n.eventKey}
                            </span>
                            <button
                              type="button"
                              onClick={() => onDeleteNote(n.id)}
                              aria-label="Delete note"
                              className="text-on-surface-variant hover:text-error transition-colors cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          </div>
                          <p className="text-[12px] leading-relaxed text-on-surface">{n.text}</p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}

              {inspectorTab === 'discord' && (
                <div className="p-4 flex flex-col gap-3">
                  <p className="text-[13px] text-on-surface-variant">
                    Post this match summary straight to your configured Discord webhook.
                  </p>
                  <div className="p-3 rounded-md bg-surface-container-low border border-outline-variant/45 flex flex-col gap-1">
                    <span className="font-mono text-[11px] text-on-primary-tint">
                      {webhookChannel}
                    </span>
                    <span className="font-headline text-[15px] font-semibold text-on-surface">
                      {match.champion} · {match.kills}/{match.deaths}/{match.assists} · {match.result}
                    </span>
                    <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                      {match.cs} CS ({match.csPerMin.toFixed(1)}) · {match.duration} · Score{' '}
                      {match.score.toFixed(1)}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onSendToDiscord(match)}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container transition-colors text-[13px] font-semibold cursor-pointer"
                  >
                    <Send className="w-4 h-4" aria-hidden="true" />
                    <span>Post Match to Discord</span>
                  </button>
                </div>
              )}
            </aside>
          )}
        </div>
      </main>
    </div>
  );
}
