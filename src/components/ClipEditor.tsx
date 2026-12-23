import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Download,
  Film,
  Pause,
  Play,
  Send,
  Settings,
  Video,
} from 'lucide-react';
import { DISCORD_CHANNELS } from '../data/mockData';
import type { EventCategory, LocalVodMeta, MatchRecord, TimelineEvent } from '../types';
import { formatBytes } from '../utils/vodStorage';
import { EventIcon } from './ChampionIcon';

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
  onBackToReplay: () => void;
  onSendClip: (title: string, channel: string, description: string) => Promise<void>;
  onNotify: (msg: string) => void;
}

const CATEGORY_ORDER: { key: EventCategory; label: string }[] = [
  { key: 'kills', label: 'Kills' },
  { key: 'deaths', label: 'Deaths' },
  { key: 'baron', label: 'Baron' },
  { key: 'dragon', label: 'Dragon' },
  { key: 'grubs', label: 'Grubs' },
  { key: 'herald', label: 'Rift Herald' },
  { key: 'bookmark', label: 'F9 Marks' },
];

function formatSeconds(sec: number): string {
  const clamped = Math.max(0, Math.floor(sec));
  const m = String(Math.floor(clamped / 60)).padStart(2, '0');
  const s = String(clamped % 60).padStart(2, '0');
  return `${m}:${s}`;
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
  onBackToReplay,
  onSendClip,
  onNotify,
}: ClipEditorProps) {
  const [channel, setChannel] = useState(defaultChannel);
  const [clipTitle, setClipTitle] = useState(
    activeVod?.title ?? match?.clipTitle ?? 'Gameplay Clip'
  );
  const [selectedCategories, setSelectedCategories] = useState<Set<EventCategory>>(
    () => new Set(['kills', 'baron'])
  );
  const [trimInPct, setTrimInPct] = useState(0);
  const [trimOutPct, setTrimOutPct] = useState(100);
  const [playheadPct, setPlayheadPct] = useState(0);
  const [videoDurationSec, setVideoDurationSec] = useState(0);
  const [activeEventLabel, setActiveEventLabel] = useState('Full clip');
  const [isPlaying, setIsPlaying] = useState(false);
  const [sending, setSending] = useState(false);
  const [patchedReel, setPatchedReel] = useState<{
    segments: string;
    duration: string;
    count: number;
  } | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    setClipTitle(activeVod?.title ?? match?.clipTitle ?? 'Gameplay Clip');
    setTrimInPct(0);
    setTrimOutPct(100);
    setPlayheadPct(0);
    setVideoDurationSec(activeVod?.durationSec ?? 0);
    setActiveEventLabel(activeVod ? activeVod.title : match?.events[0]?.label ?? 'Full clip');
    setPatchedReel(null);
    setIsPlaying(false);
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.currentTime = 0;
    }
  }, [activeVod?.id, match?.id, videoUrl]);

  useEffect(() => {
    setChannel(defaultChannel);
  }, [defaultChannel]);

  const events = match?.events ?? [];
  const totalDurationSec =
    videoUrl && videoDurationSec > 0
      ? videoDurationSec
      : activeVod?.durationSec ?? match?.durationSeconds ?? 0;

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

  const inSeconds = Math.round((trimInPct / 100) * totalDurationSec);
  const outSeconds = Math.round((trimOutPct / 100) * totalDurationSec);
  const selectedDurationSec = Math.max(0, outSeconds - inSeconds);
  const playheadSeconds = Math.round((playheadPct / 100) * totalDurationSec);
  const totalDurationLabel = formatSeconds(totalDurationSec);

  if (!match && !activeVod) {
    return (
      <div className="flex-1 flex flex-col min-w-0">
        <main className="flex-1 w-full px-6 py-12 flex items-center justify-center">
          <div className="max-w-md w-full rounded-md bg-surface-container-lowest border border-outline-variant p-8 flex flex-col items-center text-center gap-3">
            <span className="inline-flex items-center justify-center w-12 h-12 rounded-md bg-surface-container-low border border-outline-variant text-on-surface-variant">
              <Film className="w-6 h-6" aria-hidden="true" />
            </span>
            <h1 className="font-headline text-[18px] font-bold text-on-surface">
              No recording ready to clip
            </h1>
            <p className="text-[13px] text-on-surface-variant">
              Record a gameplay video with F8 to trim, download, and share updates straight to your Discord webhook.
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
                onClick={onOpenSettings}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary text-[13px] font-semibold cursor-pointer"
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
      onNotify('Record a local WebM video first to preview clip playback.');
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

  const handleJumpEvent = (ev: TimelineEvent) => {
    setPlayheadPct(ev.pct);
    setActiveEventLabel(ev.label);
    const vid = videoRef.current;
    if (videoUrl && vid && Number.isFinite(vid.duration) && vid.duration > 0) {
      vid.currentTime = (ev.pct / 100) * vid.duration;
    }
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
      await onSendClip(clipTitle || 'Untitled clip', channel, embedDescription);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col min-w-0">
      <main className="flex-1 w-full px-6 py-6 pb-20 flex flex-col gap-6 max-w-[1440px]">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <button
              type="button"
              onClick={onBackToReplay}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-surface-container-lowest border border-outline-variant text-on-surface-variant hover:text-on-surface hover:border-outline transition-colors text-[13px] font-semibold cursor-pointer shrink-0 whitespace-nowrap"
            >
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              <span>Match Replay</span>
            </button>
            <div className="flex flex-col min-w-0">
              <h1 className="font-headline text-[24px] leading-[30px] tracking-tight font-bold text-on-surface truncate">
                Clip Editor · {clipTitle}
              </h1>
              <p className="font-mono text-[12px] text-on-surface-variant tabular-nums truncate">
                {formatSeconds(inSeconds)} to {formatSeconds(outSeconds)} ({formatSeconds(selectedDurationSec)})
                {activeVod ? ` · ${activeVod.resolution} ${activeVod.fps}fps · ${formatBytes(activeVod.sizeBytes)}` : ''}
              </p>
            </div>
          </div>

          {activeVod && (
            <button
              type="button"
              onClick={() => onDownloadVod(activeVod)}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-md bg-surface-container-lowest text-on-surface border border-outline-variant hover:bg-surface-container-low transition-colors text-[13px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
            >
              <Download className="w-4 h-4" aria-hidden="true" />
              <span>Download Recording</span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left 8 cols */}
          <section className="lg:col-span-8 flex flex-col gap-4">
            <article className="rounded-md bg-surface-container-lowest border border-outline-variant overflow-hidden flex flex-col">
              <div className="relative bg-surface-dim aspect-[16/9] max-h-[440px] w-full overflow-hidden flex items-center justify-center">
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
                      if (!Number.isFinite(v.duration) || v.duration <= 0) return;
                      const pct = (v.currentTime / v.duration) * 100;
                      setPlayheadPct(pct);
                      // Loop strictly between trimInPct and trimOutPct
                      if (pct >= trimOutPct) {
                        v.currentTime = (trimInPct / 100) * v.duration;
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
                    <Film className="w-10 h-10 text-on-surface-variant" aria-hidden="true" />
                    <p className="text-[13px] text-on-surface-variant max-w-sm">
                      No local WebM video selected yet. Start a screen capture to loop and trim real footage.
                    </p>
                    <button
                      type="button"
                      onClick={onToggleRecording}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-primary text-on-primary text-[12px] font-semibold cursor-pointer"
                    >
                      <Video className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{isRecording ? 'Stop Recording (F8)' : 'Record Screen (F8)'}</span>
                    </button>
                  </div>
                )}

                <div className="absolute bottom-3 left-3 px-2.5 py-1 rounded bg-surface-dim/90 text-on-surface border border-outline-variant font-mono text-[11px] font-medium tabular-nums backdrop-blur-sm pointer-events-none">
                  IN {formatSeconds(inSeconds)} · OUT {formatSeconds(outSeconds)} · {formatSeconds(selectedDurationSec)}
                </div>
              </div>

              <div className="p-4 flex flex-col gap-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => void handleTogglePlay()}
                      aria-label={isPlaying ? 'Pause clip loop' : 'Play clip loop'}
                      className="inline-flex items-center justify-center w-9 h-9 rounded-md bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container transition-colors cursor-pointer"
                    >
                      {isPlaying ? (
                        <Pause className="w-4 h-4 fill-current" aria-hidden="true" />
                      ) : (
                        <Play className="w-4 h-4 fill-current ml-0.5" aria-hidden="true" />
                      )}
                    </button>
                    <span className="font-mono text-[13px] font-medium text-on-surface tabular-nums">
                      {formatSeconds(playheadSeconds)} / {totalDurationLabel}
                    </span>
                    <span className="font-mono text-[12px] text-on-surface-variant truncate">
                      {activeEventLabel}
                    </span>
                  </div>
                  <span className="font-mono text-[12px] text-on-surface-variant tabular-nums">
                    Selected {formatSeconds(selectedDurationSec)}
                  </span>
                </div>

                {/* Trim Track */}
                <div
                  className="relative h-14 rounded-md bg-surface-container-low border border-outline-variant flex items-center px-3"
                  aria-label="Clip trim timeline"
                >
                  <div className="w-full h-6 rounded bg-surface-container relative">
                    <div
                      className="absolute top-0 bottom-0 bg-primary-tint border-x-2 border-primary pointer-events-none"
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
                      return (
                        <button
                          key={ev.id}
                          type="button"
                          title={`${ev.shortLabel} — ${ev.label}`}
                          onClick={() => handleJumpEvent(ev)}
                          className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-5 h-5 rounded-full bg-surface-container-high border border-outline-variant flex items-center justify-center hover:scale-110 transition-all cursor-pointer z-20 ${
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

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11px] font-mono text-on-surface-variant">
                  <label className="flex items-center gap-2">
                    <span className="w-16 shrink-0 tabular-nums">IN {formatSeconds(inSeconds)}</span>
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
                            videoRef.current.currentTime = (v / 100) * videoRef.current.duration;
                          }
                        }
                      }}
                      className="flex-1 accent-primary cursor-pointer"
                    />
                  </label>
                  <label className="flex items-center gap-2">
                    <span className="w-16 shrink-0 tabular-nums">OUT {formatSeconds(outSeconds)}</span>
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
                            videoRef.current.currentTime = (v / 100) * videoRef.current.duration;
                          }
                        }
                      }}
                      className="flex-1 accent-primary cursor-pointer"
                    />
                  </label>
                </div>
              </div>

              {events.length > 0 && (
                <div className="px-4 py-3 bg-surface-container-low border-t border-outline-variant flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div
                      className="flex flex-wrap items-center gap-1.5"
                      role="group"
                      aria-label="Filter match event markers"
                    >
                      {CATEGORY_ORDER.map(({ key, label }) => {
                        const isOn = selectedCategories.has(key);
                        const count = categoryCounts[key];
                        return (
                          <button
                            key={key}
                            type="button"
                            aria-pressed={isOn}
                            onClick={() => toggleCategory(key)}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border font-mono text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                              isOn
                                ? 'bg-surface-container-high text-on-surface border-primary'
                                : 'bg-surface-container-lowest text-on-surface-variant border-outline-variant hover:text-on-surface'
                            }`}
                          >
                            <EventIcon category={key} className="w-3 h-3" />
                            <span>
                              {label} ({count})
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      onClick={handleCreateHighlight}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container transition-colors text-[12px] font-semibold cursor-pointer whitespace-nowrap"
                    >
                      <Film className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Plan Highlight</span>
                    </button>
                  </div>

                  {patchedReel && (
                    <div className="p-2.5 rounded-md bg-surface-container-lowest border border-outline-variant flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-[11px] text-on-surface tabular-nums break-words">
                        {patchedReel.segments}
                      </span>
                      <span className="font-mono text-[11px] text-secondary tabular-nums shrink-0">
                        ~{patchedReel.duration}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </article>
          </section>

          {/* Right 4 cols: Discord Publisher */}
          <aside className="lg:col-span-4 bg-surface-container-lowest border border-outline-variant rounded-md p-6 flex flex-col gap-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-headline text-[18px] font-semibold text-on-surface">
                Discord Webhook
              </h2>
              <span
                className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold ${
                  webhookConfigured
                    ? 'bg-secondary-container text-on-secondary-container'
                    : 'bg-surface-container-high text-on-surface-variant'
                }`}
              >
                {webhookConfigured ? 'Configured' : 'Not set'}
              </span>
            </div>

            {!webhookConfigured && (
              <div className="p-3 rounded-md bg-surface-container-low border border-outline-variant text-[12px] text-on-surface-variant flex flex-col gap-2">
                <p>Add your Discord channel webhook URL in Settings to send real embeds.</p>
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="self-start inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-surface-container-high border border-outline-variant text-on-surface hover:border-primary text-[11px] font-semibold cursor-pointer"
                >
                  <Settings className="w-3 h-3" aria-hidden="true" />
                  <span>Open Settings</span>
                </button>
              </div>
            )}

            <label className="flex flex-col gap-1.5">
              <span className="text-[13px] font-semibold text-on-surface">Label / Channel</span>
              <select
                value={channel}
                onChange={(e) => setChannel(e.target.value)}
                className="w-full px-3 py-2 rounded-md bg-surface-container-low border border-outline-variant text-[13px] text-on-surface focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none cursor-pointer"
              >
                {DISCORD_CHANNELS.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-[13px] font-semibold text-on-surface">Clip title</span>
              <input
                type="text"
                value={clipTitle}
                onChange={(e) => setClipTitle(e.target.value)}
                className="w-full px-3 py-2 rounded-md bg-surface-container-low border border-outline-variant text-[13px] text-on-surface focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
              />
            </label>

            <div className="p-3 rounded-md bg-surface-container-low border border-outline-variant flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-on-surface-variant">
                  Embed preview
                </span>
                <span className="font-mono text-[11px] text-on-primary-tint">{channel}</span>
              </div>
              <p className="font-headline text-[15px] font-semibold text-on-surface break-words">
                {clipTitle || 'Untitled clip'}
              </p>
              <p className="font-mono text-[11px] text-on-surface-variant tabular-nums whitespace-pre-line">
                {embedDescription || 'No match metadata attached'}
              </p>
            </div>

            <button
              type="button"
              disabled={sending || !webhookConfigured}
              onClick={() => void handleSend()}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-md bg-discord text-on-discord hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed transition-opacity text-[13px] font-semibold cursor-pointer"
            >
              <Send className="w-4 h-4" aria-hidden="true" />
              <span>{sending ? 'Sending…' : 'Send to Discord'}</span>
            </button>
          </aside>
        </div>
      </main>
    </div>
  );
}
