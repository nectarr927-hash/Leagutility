import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bookmark,
  BookmarkPlus,
  Download,
  FilePlus2,
  Film,
  Pause,
  Play,
  Scissors,
  Send,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import type {
  GraphMetricKey,
  LocalVodMeta,
  MatchNote,
  MatchRecord,
  TimelineEvent,
} from '../types';
import { getItemName, useItemCatalog } from '../utils/itemCatalog';
import { formatBytes } from '../utils/vodStorage';
import { ChampionIcon, EventIcon, ItemIcon } from './ChampionIcon';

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
  onSaveBuildFromMatch?: (match: MatchRecord) => void;
}

function formatSeconds(sec: number): string {
  const clamped = Math.max(0, Math.floor(sec));
  const m = String(Math.floor(clamped / 60)).padStart(2, '0');
  const s = String(clamped % 60).padStart(2, '0');
  return `${m}:${s}`;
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
  onSaveBuildFromMatch,
}: MatchReplayProps) {
  const { items: itemCatalog } = useItemCatalog();
  const [scrubberPct, setScrubberPct] = useState(0);
  const [activeEventLabel, setActiveEventLabel] = useState('Ready');
  const [isPlaying, setIsPlaying] = useState(false);
  const [videoDurationSec, setVideoDurationSec] = useState<number>(0);
  const [graphMetric, setGraphMetric] = useState<GraphMetricKey>('gold');
  const [inspectorTab, setInspectorTab] = useState<'stats' | 'notes' | 'discord'>('stats');
  const [eventFilter, setEventFilter] = useState<'all' | 'kills' | 'deaths' | 'objectives' | 'marks'>('all');
  const [noteEventKey, setNoteEventKey] = useState('Game');
  const [noteText, setNoteText] = useState('');

  const noteInputRef = useRef<HTMLTextAreaElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    setScrubberPct(0);
    setVideoDurationSec(activeVod?.durationSec ?? 0);
    setIsPlaying(false);
    setGraphMetric('gold');
    setNoteEventKey('Game');
    setActiveEventLabel(
      match?.events[0]?.label ?? (activeVod ? activeVod.title : 'Ready')
    );
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.currentTime = 0;
    }
  }, [match?.id, activeVod?.id, videoUrl]);

  // Fallback timer only if no real video element is loaded (telemetry-only replay browsing)
  useEffect(() => {
    if (!isPlaying || videoUrl) return;
    const id = window.setInterval(() => {
      setScrubberPct((prev) => {
        if (prev >= 100) {
          setIsPlaying(false);
          return 100;
        }
        return Number((prev + 0.35).toFixed(2));
      });
    }, 100);
    return () => window.clearInterval(id);
  }, [isPlaying, videoUrl]);

  const effectiveDurationSec =
    videoUrl && videoDurationSec > 0
      ? videoDurationSec
      : activeVod?.durationSec ?? match?.durationSeconds ?? 0;

  const currentSeconds = Math.round((scrubberPct / 100) * effectiveDurationSec);
  const durationLabel = formatSeconds(effectiveDurationSec);

  const matchNotes = useMemo(
    () => (match ? notes.filter((n) => n.matchId === match.id) : []),
    [notes, match]
  );

  if (!match && !activeVod) {
    return (
      <div className="flex-1 flex flex-col min-w-0">
        <main className="flex-1 w-full px-6 py-12 flex items-center justify-center">
          <div className="max-w-md w-full rounded-md bg-surface-container-lowest border border-outline-variant p-8 flex flex-col items-center text-center gap-3">
            <span className="inline-flex items-center justify-center w-12 h-12 rounded-md bg-surface-container-low border border-outline-variant text-on-surface-variant">
              <Film className="w-6 h-6" aria-hidden="true" />
            </span>
            <h1 className="font-headline text-[18px] font-bold text-on-surface">
              No replay or recording selected
            </h1>
            <p className="text-[13px] text-on-surface-variant">
              Record a gameplay video with F8 or import a match from the Riot API inside Game Library to inspect replays and telemetry.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
              <button
                type="button"
                onClick={onToggleRecording}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container text-[13px] font-semibold cursor-pointer"
              >
                <Video className="w-4 h-4" aria-hidden="true" />
                <span>{isRecording ? 'Stop Recording (F8)' : 'Record Screen (F8)'}</span>
              </button>
              <button
                type="button"
                onClick={onBackToLibrary}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary text-[13px] font-semibold cursor-pointer"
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
  const allEvents: TimelineEvent[] = [
    ...(match?.events ?? []),
    ...(activeVod?.bookmarks ?? []).map((sec, idx) => ({
      id: `bm-${activeVod?.id}-${sec}-${idx}`,
      time: formatSeconds(sec),
      seconds: sec,
      pct: Math.min(98, Math.max(2, Math.round((sec / Math.max(1, effectiveDurationSec)) * 100))),
      category: 'bookmark' as const,
      shortLabel: `${formatSeconds(sec)} Mark`,
      label: `F9 highlight mark at ${formatSeconds(sec)}`,
    })),
  ].sort((a, b) => a.seconds - b.seconds);

  const events = allEvents.filter((ev) => {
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

  const handleTogglePlay = async () => {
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
  };

  const seekToPct = (pct: number) => {
    const clamped = Math.min(100, Math.max(0, pct));
    setScrubberPct(clamped);
    const vid = videoRef.current;
    if (videoUrl && vid && Number.isFinite(vid.duration) && vid.duration > 0) {
      vid.currentTime = (clamped / 100) * vid.duration;
    }
  };

  const handleJumpToEvent = (ev: TimelineEvent) => {
    seekToPct(ev.pct);
    setActiveEventLabel(ev.label);
  };

  const handleTrackClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!trackRef.current) return;
    const rect = trackRef.current.getBoundingClientRect();
    const pct = Math.min(100, Math.max(0, ((e.clientX - rect.left) / rect.width) * 100));
    seekToPct(pct);
    const nearest = events.reduce<TimelineEvent | null>((best, ev) => {
      if (!best) return ev;
      return Math.abs(ev.pct - pct) < Math.abs(best.pct - pct) ? ev : best;
    }, null);
    if (nearest && Math.abs(nearest.pct - pct) <= 4) {
      setActiveEventLabel(nearest.label);
    } else {
      setActiveEventLabel(`Playback ${formatSeconds(Math.round((pct / 100) * effectiveDurationSec))}`);
    }
  };

  const handleAttachNoteFromTimeline = () => {
    if (!match) return;
    const timeStr = formatSeconds(currentSeconds);
    const exactMatch = events.find((e) => e.shortLabel.startsWith(timeStr));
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

  return (
    <div className="flex-1 flex flex-col min-w-0">
      <main className="flex-1 w-full px-6 py-6 pb-20 flex flex-col gap-4 max-w-[1440px]">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <button
              type="button"
              onClick={onBackToLibrary}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-surface-container-lowest border border-outline-variant text-on-surface-variant hover:text-on-surface hover:border-outline transition-colors text-[13px] font-semibold cursor-pointer shrink-0 whitespace-nowrap"
            >
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              <span>Library</span>
            </button>
            <div className="flex flex-col min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="font-headline text-[24px] leading-[30px] tracking-tight font-bold text-on-surface truncate">
                  {match ? `${match.queueShort} · ${match.champion}` : activeVod?.title}
                </h1>
                {match && (
                  <span
                    className={`inline-flex items-center px-2 py-0.5 rounded text-[12px] font-semibold ${
                      isWin
                        ? 'bg-secondary-container text-on-secondary-container'
                        : 'bg-error-container text-on-error-container'
                    }`}
                  >
                    {match.result}
                  </span>
                )}
              </div>
              <p className="font-mono text-[12px] text-on-surface-variant tabular-nums truncate">
                {match
                  ? `${match.kills} / ${match.deaths} / ${match.assists} · ${match.duration} · Patch ${match.patch}`
                  : activeVod
                    ? `${formatSeconds(activeVod.durationSec)} · ${formatBytes(activeVod.sizeBytes)} · ${activeVod.resolution} ${activeVod.fps}fps`
                    : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            {activeVod && (
              <button
                type="button"
                onClick={() => onDownloadVod(activeVod)}
                className="inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-md bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary transition-colors text-[13px] font-semibold cursor-pointer whitespace-nowrap"
              >
                <Download className="w-4 h-4" aria-hidden="true" />
                <span>Download</span>
              </button>
            )}
            <button
              type="button"
              onClick={onOpenClipEditor}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-md bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container transition-colors text-[13px] font-semibold cursor-pointer whitespace-nowrap"
            >
              <Scissors className="w-4 h-4" aria-hidden="true" />
              <span>Open Clipper</span>
            </button>
            {match && (
              <>
                <button
                  type="button"
                  onClick={() => onSendToDiscord(match)}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-md bg-surface-container-low border border-outline-variant text-on-surface hover:bg-surface-container-high transition-colors text-[13px] font-semibold cursor-pointer whitespace-nowrap"
                >
                  <Send className="w-4 h-4" aria-hidden="true" />
                  <span>Send to Discord</span>
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteMatch(match.id)}
                  aria-label="Delete match from history"
                  title="Delete match"
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md bg-surface-container-low border border-outline-variant text-on-surface-variant hover:text-error hover:border-error transition-colors text-[13px] font-semibold cursor-pointer whitespace-nowrap"
                >
                  <Trash2 className="w-4 h-4" aria-hidden="true" />
                  <span>Delete</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Studio Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* Left 8 cols */}
          <section className={match ? 'lg:col-span-8 flex flex-col gap-4' : 'lg:col-span-12 flex flex-col gap-4'}>
            <article className="rounded-md bg-surface-container-lowest border border-outline-variant overflow-hidden flex flex-col">
              <div className="relative bg-surface-dim aspect-[16/9] max-h-[460px] w-full overflow-hidden flex items-center justify-center">
                {videoUrl ? (
                  <video
                    ref={videoRef}
                    src={videoUrl}
                    playsInline
                    onLoadedMetadata={(e) => {
                      const d = e.currentTarget.duration;
                      if (Number.isFinite(d) && d > 0) setVideoDurationSec(d);
                    }}
                    onTimeUpdate={(e) => {
                      const v = e.currentTarget;
                      if (Number.isFinite(v.duration) && v.duration > 0) {
                        setScrubberPct((v.currentTime / v.duration) * 100);
                      }
                    }}
                    onPlay={() => setIsPlaying(true)}
                    onPause={() => setIsPlaying(false)}
                    onEnded={() => setIsPlaying(false)}
                    onClick={() => void handleTogglePlay()}
                    className="w-full h-full object-contain bg-black cursor-pointer"
                  />
                ) : (
                  <div className="p-8 flex flex-col items-center justify-center text-center gap-3">
                    <span className="inline-flex items-center justify-center w-12 h-12 rounded-md bg-surface-container-low border border-outline-variant text-on-surface-variant">
                      <Video className="w-6 h-6" aria-hidden="true" />
                    </span>
                    <div className="flex flex-col gap-1 max-w-md">
                      <p className="font-headline text-[16px] font-semibold text-on-surface">
                        No local recording attached
                      </p>
                      <p className="text-[12px] text-on-surface-variant">
                        Riot API returns match telemetry and CS timelines only. Record your screen with F8 or attach an existing local WebM capture below.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={onToggleRecording}
                        className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md text-[12px] font-semibold cursor-pointer ${
                          isRecording
                            ? 'bg-error-container text-on-error-container border border-error'
                            : 'bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container'
                        }`}
                      >
                        <Video className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{isRecording ? 'Stop Recording (F8)' : 'Record Screen (F8)'}</span>
                      </button>
                      {vods.length > 0 && match && (
                        <select
                          aria-label="Attach existing recording"
                          defaultValue=""
                          onChange={(e) => {
                            if (e.target.value) onAttachVod(e.target.value);
                          }}
                          className="px-3 py-2 rounded-md bg-surface-container-low border border-outline-variant font-mono text-[12px] text-on-surface cursor-pointer"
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

              {/* Scrubber & Controls */}
              <div className="px-4 py-3 border-t border-outline-variant flex flex-col gap-2.5">
                <div
                  ref={trackRef}
                  onClick={handleTrackClick}
                  className="relative w-full h-7 flex items-center cursor-pointer"
                  aria-label="Replay timeline with event markers"
                >
                  <div className="w-full h-1.5 rounded-full bg-surface-container-high overflow-hidden">
                    <div
                      className="h-full bg-primary rounded-full transition-[width] duration-75"
                      style={{ width: `${scrubberPct}%` }}
                    />
                  </div>
                  {events.map((ev) => {
                    const isActive = activeEventLabel === ev.label;
                    const colorClass =
                      ev.category === 'kills'
                        ? 'text-secondary'
                        : ev.category === 'deaths'
                          ? 'text-error'
                          : ev.category === 'baron'
                            ? 'bg-primary-tint text-on-primary-tint border-primary'
                            : 'text-on-surface-variant hover:text-on-surface';
                    return (
                      <button
                        key={ev.id}
                        type="button"
                        title={`${ev.shortLabel} — ${ev.label}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleJumpToEvent(ev);
                        }}
                        className={`absolute -translate-x-1/2 w-5 h-5 rounded-full bg-surface-container-high border flex items-center justify-center hover:scale-110 transition-transform cursor-pointer ${
                          ev.category === 'baron' ? 'border-primary bg-primary-tint text-on-primary-tint' : 'border-outline-variant'
                        } ${colorClass} ${isActive ? 'ring-2 ring-primary scale-110' : ''}`}
                        style={{ left: `${ev.pct}%` }}
                      >
                        <EventIcon category={ev.category} className="w-3 h-3" />
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => void handleTogglePlay()}
                      aria-label={isPlaying ? 'Pause replay' : 'Play replay'}
                      className="inline-flex items-center justify-center w-8 h-8 rounded-md bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container transition-colors cursor-pointer"
                    >
                      {isPlaying ? (
                        <Pause className="w-4 h-4 fill-current" aria-hidden="true" />
                      ) : (
                        <Play className="w-4 h-4 fill-current ml-0.5" aria-hidden="true" />
                      )}
                    </button>
                    <span className="font-mono text-[12px] text-on-surface tabular-nums">
                      {formatSeconds(currentSeconds)} / {durationLabel}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 min-w-0">
                    {vods.length > 1 && (
                      <select
                        aria-label="Switch active recording"
                        value={activeVod?.id ?? ''}
                        onChange={(e) => onSelectVod(e.target.value)}
                        className="px-2 py-1 rounded bg-surface-container-low border border-outline-variant font-mono text-[11px] text-on-surface cursor-pointer max-w-[180px]"
                      >
                        {vods.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.title}
                          </option>
                        ))}
                      </select>
                    )}
                    <span className="font-mono text-[12px] text-on-surface-variant tabular-nums truncate">
                      {activeEventLabel}
                    </span>
                    {activeVod && (
                      <button
                        type="button"
                        onClick={() => onAddVodBookmark(activeVod.id, currentSeconds)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded bg-surface-container-high border border-outline-variant text-on-surface hover:border-primary font-mono text-[11px] transition-colors cursor-pointer shrink-0"
                        title="Bookmark current timestamp (F9)"
                      >
                        <Bookmark className="w-3 h-3" aria-hidden="true" />
                        <span>Mark (F9)</span>
                      </button>
                    )}
                    {match && (
                      <button
                        type="button"
                        onClick={handleAttachNoteFromTimeline}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded bg-surface-container-high border border-outline-variant text-on-surface hover:border-primary font-mono text-[11px] transition-colors cursor-pointer shrink-0"
                      >
                        <FilePlus2 className="w-3 h-3" aria-hidden="true" />
                        <span>+ Note</span>
                      </button>
                    )}
                  </div>
                </div>

                {allEvents.length > 0 && (
                  <div className="flex flex-col gap-2 pt-2 border-t border-outline-variant">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div
                        className="flex flex-wrap items-center gap-1"
                        role="group"
                        aria-label="Filter timeline bookmarks"
                      >
                        {(
                          [
                            { id: 'all', label: `All (${allEvents.length})` },
                            { id: 'kills', label: 'Kills' },
                            { id: 'deaths', label: 'Deaths' },
                            { id: 'objectives', label: 'Objectives' },
                            { id: 'marks', label: 'F9 Marks' },
                          ] as const
                        ).map((tab) => (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => setEventFilter(tab.id)}
                            className={`px-2 py-1 rounded font-mono text-[11px] transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                              eventFilter === tab.id
                                ? 'bg-primary-tint text-on-primary-tint border border-primary font-medium'
                                : 'text-on-surface-variant hover:text-on-surface border border-transparent'
                            }`}
                          >
                            {tab.label}
                          </button>
                        ))}
                      </div>
                      <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                        {events.length} {events.length === 1 ? 'moment' : 'moments'}
                      </span>
                    </div>

                    {events.length === 0 ? (
                      <p className="text-[12px] text-on-surface-variant py-2 px-1">
                        No moments match this filter.
                      </p>
                    ) : (
                      <div
                        role="list"
                        aria-label="Clickable timeline moments"
                        className="max-h-44 overflow-y-auto divide-y divide-outline-variant rounded-md bg-surface-container-low border border-outline-variant"
                      >
                        {events.map((ev) => {
                          const isActive = activeEventLabel === ev.label;
                          const accentText =
                            ev.category === 'kills'
                              ? 'text-secondary'
                              : ev.category === 'deaths'
                                ? 'text-error'
                                : ev.category === 'baron' || ev.category === 'bookmark'
                                  ? 'text-on-primary-tint'
                                  : 'text-on-surface-variant';
                          return (
                            <button
                              key={`list-${ev.id}`}
                              type="button"
                              onClick={() => handleJumpToEvent(ev)}
                              className={`w-full px-3 py-2 flex items-center justify-between gap-3 text-left transition-colors duration-150 cursor-pointer ${
                                isActive
                                  ? 'bg-primary-tint text-on-primary-tint'
                                  : 'hover:bg-surface-container text-on-surface'
                              }`}
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span className={`shrink-0 ${isActive ? 'text-on-primary-tint' : accentText}`}>
                                  <EventIcon category={ev.category} className="w-3.5 h-3.5" />
                                </span>
                                <span className="font-mono text-[11px] tabular-nums text-on-surface-variant shrink-0">
                                  {ev.time}
                                </span>
                                <span className="text-[12px] font-medium truncate">
                                  {ev.label}
                                </span>
                              </div>
                              <span className="font-mono text-[11px] text-on-surface-variant shrink-0">
                                Jump
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </article>

            {/* Telemetry Graph (when match data exists) */}
            {match && activeGraph && (
              <article className="rounded-md bg-surface-container-lowest border border-outline-variant p-4 flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-3 flex-wrap">
                    <div
                      role="tablist"
                      aria-label="Telemetry graph metric"
                      className="inline-flex items-center gap-1 p-1 rounded-md bg-surface-container-low border border-outline-variant"
                    >
                      {(['gold', 'cs', 'xp', 'apm'] as GraphMetricKey[]).map((key) => (
                        <button
                          key={key}
                          type="button"
                          role="tab"
                          aria-selected={graphMetric === key}
                          onClick={() => setGraphMetric(key)}
                          className={`px-2.5 py-1 rounded font-mono text-[12px] font-medium transition-colors cursor-pointer ${
                            graphMetric === key
                              ? 'bg-primary-tint text-on-primary-tint'
                              : 'text-on-surface-variant hover:text-on-surface'
                          }`}
                        >
                          {key === 'gold' ? 'Gold' : key.toUpperCase()}
                        </button>
                      ))}
                    </div>
                    <span
                      className={`font-mono text-[13px] font-medium tabular-nums ${
                        activeGraph.delta.startsWith('-') ? 'text-error' : 'text-secondary'
                      }`}
                    >
                      {activeGraph.delta}
                    </span>
                  </div>
                  <span className="font-mono text-[12px] text-on-surface-variant tabular-nums">
                    {activeGraph.peak}
                  </span>
                </div>

                <svg viewBox="0 0 600 72" className="w-full h-24" aria-label="Match telemetry graph over time">
                  <line
                    x1="0"
                    y1="60"
                    x2="600"
                    y2="60"
                    stroke="var(--color-outline-variant)"
                    strokeWidth="1"
                    strokeDasharray="4 4"
                  />
                  <path d={activeGraph.area} fill="var(--color-primary)" fillOpacity="0.22" />
                  <path d={activeGraph.line} fill="none" stroke="var(--color-primary-container)" strokeWidth="2" />
                  <circle cx={activeGraph.dotX} cy={activeGraph.dotY} r="4" fill="var(--color-secondary)" />
                </svg>

                <div className="flex items-center justify-between font-mono text-[11px] text-on-surface-variant tabular-nums">
                  <span>0:00</span>
                  <span>10:00</span>
                  <span>20:00</span>
                  <span>30:00</span>
                  <span>{formatSeconds(match.durationSeconds)}</span>
                </div>
              </article>
            )}

            {match?.timelineCsComparison && match.timelineCsComparison.length > 0 && (
              <article className="rounded-md bg-surface-container-lowest border border-outline-variant overflow-hidden">
                <div className="px-4 py-3 border-b border-outline-variant flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-headline text-[15px] font-semibold text-on-surface">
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
                      <tr className="border-b border-outline-variant bg-surface-container-low text-[11px] font-semibold text-on-surface-variant">
                        <th className="px-4 py-2">Minute</th>
                        <th className="px-3 py-2 text-right">{match.champion} CS</th>
                        <th className="px-3 py-2 text-right">{match.opponent} CS</th>
                        <th className="px-4 py-2 text-right">CS Diff</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-outline-variant font-mono text-[12px] tabular-nums">
                      {match.timelineCsComparison.map((row) => (
                        <tr key={row.minute} className="hover:bg-surface-container-low transition-colors">
                          <td className="px-4 py-2 text-on-surface-variant">{row.minute}:00</td>
                          <td className="px-3 py-2 text-right text-on-surface">{row.playerCs}</td>
                          <td className="px-3 py-2 text-right text-on-surface-variant">{row.opponentCs}</td>
                          <td
                            className={`px-4 py-2 text-right font-medium ${
                              row.diff > 0
                                ? 'text-secondary'
                                : row.diff < 0
                                  ? 'text-error'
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

          {/* Right 4 cols: Inspector (only when a Riot match is loaded) */}
          {match && (
            <aside className="lg:col-span-4 rounded-md bg-surface-container-lowest border border-outline-variant p-4 flex flex-col gap-4">
              <div
                role="tablist"
                aria-label="Inspector tabs"
                className="flex items-center gap-5 border-b border-outline-variant"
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
                <div className="flex flex-col gap-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <ChampionIcon
                        championName={match.champion}
                        className="w-10 h-10 border border-primary/50"
                        roundedClass="rounded-md"
                      />
                      <div className="min-w-0">
                        <h2 className="font-headline text-[15px] font-semibold text-on-surface truncate">
                          {match.champion} · {match.summoner}
                        </h2>
                        <p className="text-[12px] text-on-surface-variant truncate">
                          {match.role} · {match.rank} · {match.winrateSummary}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`inline-flex items-center justify-center w-10 h-10 rounded-full border-2 font-mono text-[13px] font-semibold tabular-nums shrink-0 ${
                        isWin ? 'border-secondary text-secondary' : 'border-error text-error'
                      }`}
                    >
                      {match.score.toFixed(1)}
                    </span>
                  </div>

                  <div className="grid grid-cols-4 gap-2 text-center p-2.5 rounded-md bg-surface-container-low border border-outline-variant">
                    <div>
                      <span className="block text-[11px] text-on-surface-variant">CS</span>
                      <span className="font-mono text-[13px] font-medium text-on-surface tabular-nums">
                        {match.cs}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-on-surface-variant">Gold</span>
                      <span className="font-mono text-[13px] font-medium text-on-surface tabular-nums">
                        {match.gold}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-on-surface-variant">KP</span>
                      <span className="font-mono text-[13px] font-medium text-on-surface tabular-nums">
                        {match.kp}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-on-surface-variant">Vision</span>
                      <span className="font-mono text-[13px] font-medium text-on-surface tabular-nums">
                        {match.vision}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center justify-center py-0.5">
                    <svg viewBox="0 0 200 146" className="w-48 h-36" aria-label="Performance radar chart">
                      <polygon
                        points="100,20 155,55 135,120 65,120 45,55"
                        fill="none"
                        stroke="var(--color-outline-variant)"
                        strokeWidth="1"
                      />
                      <polygon
                        points="100,40 135,62 122,102 78,102 65,62"
                        fill="none"
                        stroke="var(--color-outline-variant)"
                        strokeWidth="1"
                      />
                      <polygon
                        points={match.radarPoints}
                        fill="var(--color-primary)"
                        fillOpacity="0.32"
                        stroke="var(--color-primary-container)"
                        strokeWidth="1.5"
                      />
                      <text x="100" y="12" textAnchor="middle" fill="var(--color-on-surface-variant)" fontSize="9.5">
                        Damage
                      </text>
                      <text x="163" y="57" textAnchor="start" fill="var(--color-on-surface-variant)" fontSize="9.5">
                        Taken
                      </text>
                      <text x="142" y="135" textAnchor="middle" fill="var(--color-on-surface-variant)" fontSize="9.5">
                        Gold
                      </text>
                      <text x="58" y="135" textAnchor="middle" fill="var(--color-on-surface-variant)" fontSize="9.5">
                        Vision
                      </text>
                      <text x="37" y="57" textAnchor="end" fill="var(--color-on-surface-variant)" fontSize="9.5">
                        CS
                      </text>
                    </svg>
                  </div>

                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between text-[12px] font-semibold text-secondary">
                      <span>{isWin ? 'Victory' : 'Defeat'} · Blue Team</span>
                      <span className="font-mono text-[11px] font-medium text-on-surface-variant">
                        K/D/A · DMG
                      </span>
                    </div>
                    <div className="flex flex-col divide-y divide-outline-variant rounded-md bg-surface-container-low border border-outline-variant text-[12px] overflow-hidden">
                      {match.blueTeam.map((player, idx) => (
                        <div
                          key={`${player.champion}-${idx}`}
                          className={`px-2.5 py-1.5 flex items-center justify-between gap-2 ${
                            player.isPlayer ? 'bg-primary-tint' : ''
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <ChampionIcon
                              championName={player.champion}
                              className={`w-6 h-6 border shrink-0 ${
                                player.isPlayer ? 'border-primary' : 'border-outline-variant'
                              }`}
                            />
                            <div className="flex flex-col min-w-0 leading-tight">
                              <span
                                className={`truncate ${
                                  player.isPlayer
                                    ? 'text-on-primary-tint font-semibold'
                                    : 'text-on-surface'
                                }`}
                              >
                                {player.champion}
                              </span>
                              {player.summonerId && (
                                <span
                                  className={`font-mono text-[10px] truncate ${
                                    player.isPlayer ? 'text-on-primary-tint/80' : 'text-on-surface-variant'
                                  }`}
                                >
                                  {player.summonerId}
                                </span>
                              )}
                            </div>
                          </div>
                          <span
                            className={`font-mono text-[11px] tabular-nums shrink-0 ${
                              player.isPlayer ? 'text-on-primary-tint font-medium' : 'text-on-surface-variant'
                            }`}
                          >
                            {player.kda} · {player.damage}
                          </span>
                        </div>
                      ))}
                    </div>

                    <div className="flex items-center justify-between text-[12px] font-semibold text-error pt-1">
                      <span>{isWin ? 'Defeat' : 'Victory'} · Red Team</span>
                      <span className="font-mono text-[11px] font-medium text-on-surface-variant">
                        K/D/A · DMG
                      </span>
                    </div>
                    <div className="flex flex-col divide-y divide-outline-variant rounded-md bg-surface-container-low border border-outline-variant text-[12px] overflow-hidden">
                      {match.redTeam.map((player, idx) => (
                        <div
                          key={`${player.champion}-${idx}`}
                          className={`px-2.5 py-1.5 flex items-center justify-between gap-2 ${
                            player.isPlayer ? 'bg-primary-tint' : ''
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <ChampionIcon
                              championName={player.champion}
                              className={`w-6 h-6 border shrink-0 ${
                                player.isPlayer ? 'border-primary' : 'border-outline-variant'
                              }`}
                            />
                            <div className="flex flex-col min-w-0 leading-tight">
                              <span
                                className={`truncate ${
                                  player.isPlayer
                                    ? 'text-on-primary-tint font-semibold'
                                    : 'text-on-surface'
                                }`}
                              >
                                {player.champion}
                              </span>
                              {player.summonerId && (
                                <span
                                  className={`font-mono text-[10px] truncate ${
                                    player.isPlayer ? 'text-on-primary-tint/80' : 'text-on-surface-variant'
                                  }`}
                                >
                                  {player.summonerId}
                                </span>
                              )}
                            </div>
                          </div>
                          <span
                            className={`font-mono text-[11px] tabular-nums shrink-0 ${
                              player.isPlayer ? 'text-on-primary-tint font-medium' : 'text-on-surface-variant'
                            }`}
                          >
                            {player.kda} · {player.damage}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-col gap-1.5 pt-1">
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
                          className="w-5 h-5 border border-outline-variant shrink-0"
                        />
                      </div>
                    </div>
                    {match.matchup.map((row) => (
                      <div
                        key={row.metric}
                        className="flex items-center justify-between font-mono text-[12px] tabular-nums"
                      >
                        <span className={isWin ? 'text-secondary' : 'text-error'}>{row.player}</span>
                        <span className="text-on-surface-variant">{row.metric}</span>
                        <span className="text-on-surface-variant">{row.opponent}</span>
                      </div>
                    ))}
                  </div>

                  {match.items.length > 0 && (
                    <div className="flex flex-col gap-2 pt-1">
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
                <div className="flex flex-col gap-4">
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
                        {events.map((ev) => (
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
                          className="p-2.5 rounded-md bg-surface-container-low border border-outline-variant flex flex-col gap-1.5"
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
                <div className="flex flex-col gap-3">
                  <p className="text-[13px] text-on-surface-variant">
                    Post this match summary straight to your configured Discord webhook.
                  </p>
                  <div className="p-3 rounded-md bg-surface-container-low border border-outline-variant flex flex-col gap-1">
                    <span className="font-mono text-[11px] text-on-primary-tint">
                      {webhookChannel}
                    </span>
                    <span className="font-headline text-[15px] font-semibold text-on-surface">
                      {match.champion} · {match.kills}/{match.deaths}/{match.assists} · {match.result}
                    </span>
                    <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                      {match.cs} CS ({match.csPerMin.toFixed(1)}) · {match.duration} · Score {match.score.toFixed(1)}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onSendToDiscord(match)}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md bg-discord text-on-discord hover:opacity-90 transition-opacity text-[13px] font-semibold cursor-pointer"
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
