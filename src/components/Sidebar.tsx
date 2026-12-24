import { useEffect, useRef } from 'react';
import {
  BarChart3,
  Gamepad2,
  HardDrive,
  Scissors,
  Settings,
  Swords,
  User,
  X,
} from 'lucide-react';
import type { WorkerStatus } from '../shared/riotTypes';
import type { ObsStatusSnapshot, ThemeId, ViewId } from '../types';
import { formatBytes } from '../utils/vodStorage';

interface SidebarProps {
  activeView: ViewId;
  onNavigate: (view: ViewId) => void;
  recordedCount: number;
  clipsBadgeCount?: number;
  storageUsedBytes: number;
  storageCapGb: number;
  liveCaptureBytes: number;
  discordSentCount: number;
  isRecording: boolean;
  recordingSeconds: number;
  onToggleRecording: () => void;
  workerStatus: WorkerStatus | null;
  obsStatus: ObsStatusSnapshot | null;
  onToggleWorker: () => void;
  theme: ThemeId;
  showSidebarSnow: boolean;
  hotkeyRecord?: string;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const PRIMARY_NAV: { id: ViewId; label: string; icon: typeof Gamepad2 }[] = [
  { id: 'library', label: 'Games', icon: Gamepad2 },
  { id: 'clips', label: 'Clips', icon: Scissors },
  { id: 'replay', label: 'Replay', icon: BarChart3 },
  { id: 'account', label: 'Account & Builds', icon: User },
];

function formatElapsed(sec: number): string {
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

export function Sidebar({
  activeView,
  onNavigate,
  recordedCount,
  clipsBadgeCount = 0,
  storageUsedBytes,
  storageCapGb,
  liveCaptureBytes,
  discordSentCount,
  isRecording,
  recordingSeconds,
  onToggleRecording,
  workerStatus,
  obsStatus,
  onToggleWorker,
  theme,
  showSidebarSnow,
  hotkeyRecord = 'F8',
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!showSidebarSnow) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const w = canvas.width;
    const h = canvas.height;
    const flakes = Array.from({ length: 42 }, (_, i) => ({
      x: ((i * 37) % w) + Math.random() * 8,
      y: Math.random() * h,
      r: 0.65 + Math.random() * 1.15,
      vy: 0.26 + Math.random() * 0.42,
      vx: (Math.random() - 0.5) * 0.14,
      alpha: 0.22 + Math.random() * 0.55,
      sway: 0.16 + Math.random() * 0.22,
      phase: Math.random() * Math.PI * 2,
    }));

    const flakeRgb =
      theme === 'daylight'
        ? '148, 163, 184'
        : theme === 'void'
          ? '239, 236, 230'
          : theme === 'hextech'
            ? '210, 224, 240'
            : '216, 212, 242';
    let t = 0;
    let rafId = 0;

    function drawFrame(advance: boolean) {
      if (!ctx) return;
      ctx.clearRect(0, 0, w, h);
      for (const f of flakes) {
        if (advance) {
          f.y += f.vy;
          f.x += f.vx + Math.sin(t * 0.018 + f.phase) * f.sway;
          if (f.y > h + 2) {
            f.y = -2;
            f.x = Math.random() * w;
          }
          if (f.x < -2) f.x = w + 2;
          if (f.x > w + 2) f.x = -2;
        }
        const topFade = Math.min(1, Math.max(0, f.y / 36));
        const bottomFade = f.y > h - 20 ? Math.max(0, (h - f.y) / 20) : 1;
        ctx.fillStyle = `rgba(${flakeRgb}, ${(f.alpha * topFade * bottomFade).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }
      t += 1;
    }

    drawFrame(false);
    if (!prefersReduced) {
      const tick = () => {
        drawFrame(true);
        rafId = window.requestAnimationFrame(tick);
      };
      rafId = window.requestAnimationFrame(tick);
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [theme, showSidebarSnow]);

  const totalBytes = storageUsedBytes + liveCaptureBytes;
  const capBytes = storageCapGb > 0 ? storageCapGb * 1024 * 1024 * 1024 : 0;
  const barPct =
    capBytes > 0
      ? Math.min(100, Math.max(totalBytes > 0 ? 3 : 0, Math.round((totalBytes / capBytes) * 100)))
      : 0;
  const storageNearCap = capBytes > 0 && totalBytes / capBytes >= 0.85;

  const sidebarContent = (
    <aside className="relative overflow-hidden w-56 shrink-0 h-full bg-surface-dim flex flex-col justify-between px-3 py-3 select-none">
      <div className="flex flex-col gap-5">
        {/* Mobile header close */}
        <div className="lg:hidden flex items-center justify-between gap-2 px-1.5 pt-1">
          <span className="font-headline text-[15px] font-bold tracking-wide text-on-surface">
            LEAGUTILITY
          </span>
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close navigation"
            className="p-1 rounded text-on-surface-variant hover:text-on-surface cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Top Primary Navigation */}
        <nav aria-label="Primary navigation" className="flex flex-col gap-0.5">
          {PRIMARY_NAV.map((item) => {
            const Icon = item.icon;
            const isActive = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onNavigate(item.id);
                  onCloseMobile();
                }}
                aria-current={isActive ? 'page' : undefined}
                className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-left transition-colors duration-100 cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                  isActive
                    ? 'bg-surface-container-high text-on-surface font-medium'
                    : 'text-on-surface-variant hover:bg-surface-container-low/80 hover:text-on-surface font-medium'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon
                    className={`w-4 h-4 shrink-0 ${isActive ? 'text-primary-container' : ''}`}
                    aria-hidden="true"
                  />
                  <span className="text-[13px] leading-[18px]">{item.label}</span>
                </span>
                {item.id === 'clips' && clipsBadgeCount > 0 && (
                  <span
                    className="px-1.5 py-0.5 rounded bg-primary-tint border border-primary/40 font-mono text-[10px] font-semibold leading-none text-on-primary-tint tabular-nums"
                    aria-label={`${clipsBadgeCount} clips and unlinked recordings`}
                  >
                    {clipsBadgeCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Library shortcut matching reference sidebar */}
        <div className="flex flex-col gap-1 pt-2">
          <span className="px-2.5 pb-1 text-[11px] font-medium text-on-surface-variant/80">
            Your games
          </span>
          <button
            type="button"
            onClick={() => {
              onNavigate('library');
              onCloseMobile();
            }}
            className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-md text-left transition-colors duration-100 cursor-pointer whitespace-nowrap ${
              activeView === 'library'
                ? 'text-on-surface bg-surface-container-low/60'
                : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low/50'
            }`}
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <Swords className="w-4 h-4 shrink-0 text-on-surface-variant" aria-hidden="true" />
              <span className="text-[13px] font-medium truncate">League of Legends</span>
            </span>
            {recordedCount > 0 && (
              <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                {recordedCount}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Bottom Stack */}
      <div className="relative flex flex-col gap-2 pt-3 mt-4">
        {showSidebarSnow && (
          <canvas
            ref={canvasRef}
            width={200}
            height={160}
            className="pointer-events-none absolute -top-32 left-0 w-full h-40"
            aria-hidden="true"
          />
        )}

        {/* Mobile-only worker & capture shortcut */}
        <div className="lg:hidden relative z-10 px-2.5 py-2 rounded-md bg-surface-container-low border border-outline-variant flex items-center justify-between gap-2">
          <span className="text-[11px] text-on-surface-variant truncate">
            {workerStatus?.running ? 'Watching for games' : 'Detector paused'}
          </span>
          <button
            type="button"
            onClick={onToggleWorker}
            className="px-2 py-0.5 rounded bg-surface-container-high font-mono text-[10px] text-on-surface cursor-pointer"
          >
            {workerStatus?.running ? 'On' : 'Off'}
          </button>
        </div>

        {/* Record Toggle Button */}
        <button
          type="button"
          onClick={onToggleRecording}
          className={`relative z-10 w-full text-left px-2.5 py-2 rounded-md bg-surface-container-low border transition-colors ${
            showSidebarSnow ? 'snow-card-frost' : ''
          } flex items-center justify-between gap-2 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
            isRecording ? 'border-error' : 'border-outline-variant hover:border-primary/70'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`inline-block w-2 h-2 rounded-full shrink-0 ${
                isRecording ? 'bg-error animate-pulse' : 'bg-secondary'
              }`}
            />
            <div className="flex flex-col min-w-0">
              <span className="text-[12px] font-medium text-on-surface leading-tight truncate">
                {isRecording
                  ? 'Stop Capture'
                  : obsStatus?.available
                    ? 'Record Match'
                    : 'Record Screen'}
              </span>
              <span className="text-[10px] leading-tight truncate font-mono tabular-nums text-on-surface-variant">
                {isRecording
                  ? `${formatElapsed(recordingSeconds)}${
                      liveCaptureBytes > 0 ? ` · ${formatBytes(liveCaptureBytes)}` : ' · OBS active'
                    }`
                  : obsStatus?.available
                    ? obsStatus.replayBufferActive
                      ? 'OBS · Replay ON'
                      : 'OBS engine ready'
                    : obsStatus?.engineInstalled
                      ? `OBS ready · ${hotkeyRecord}`
                      : `Press ${hotkeyRecord}`}
              </span>
            </div>
          </div>
          <span className="px-1.5 py-0.5 rounded bg-surface-container-high font-mono text-[10px] font-medium text-on-surface-variant shrink-0">
            {hotkeyRecord}
          </span>
        </button>

        {/* Clean Storage Footer Row matching reference */}
        <div className="px-2.5 pt-2 flex flex-col gap-1.5 border-t border-outline-variant/60">
          <div className="flex items-center justify-between gap-2 text-[12px]">
            <span className="flex items-center gap-2 text-on-surface-variant">
              <HardDrive className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Storage</span>
            </span>
            <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
              {capBytes > 0 ? `${formatBytes(totalBytes)} / ${storageCapGb} GB` : formatBytes(totalBytes)}
            </span>
          </div>
          {capBytes > 0 && (
            <div className="w-full h-1 rounded-full bg-surface-container-high overflow-hidden">
              <div
                className={`h-full rounded-full transition-[width] duration-200 ${
                  storageNearCap ? 'bg-error' : 'bg-primary'
                }`}
                style={{ width: `${barPct}%` }}
              />
            </div>
          )}
          {discordSentCount > 0 && (
            <div className="flex items-center justify-between text-[11px] text-on-surface-variant">
              <span>Discord shared</span>
              <span className="font-mono tabular-nums">{discordSentCount}</span>
            </div>
          )}
        </div>

        {/* Settings Footer Link */}
        <button
          type="button"
          onClick={() => {
            onNavigate('settings');
            onCloseMobile();
          }}
          aria-current={activeView === 'settings' ? 'page' : undefined}
          className={`flex items-center gap-2.5 px-2.5 py-2 rounded-md text-left transition-colors duration-100 cursor-pointer whitespace-nowrap ${
            activeView === 'settings'
              ? 'bg-surface-container-high text-on-surface font-medium'
              : 'text-on-surface-variant hover:bg-surface-container-low/80 hover:text-on-surface font-medium'
          }`}
        >
          <Settings className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span className="text-[13px] leading-[18px]">Settings</span>
        </button>
      </div>
    </aside>
  );

  return (
    <>
      {/* Desktop persistent sidebar */}
      <div className="hidden lg:block sticky top-11 h-[calc(100vh-2.75rem)] shrink-0">
        {sidebarContent}
      </div>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-[1px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-10 h-full shadow-2xl">{sidebarContent}</div>
        </div>
      )}
    </>
  );
}
