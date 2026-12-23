import { useEffect, useRef } from 'react';
import {
  BarChart3,
  Gamepad2,
  Scissors,
  Settings,
  User,
  X,
  Zap,
} from 'lucide-react';
import type { WorkerStatus } from '../shared/riotTypes';
import type { ObsStatusSnapshot, ThemeId, ViewId } from '../types';
import { formatBytes } from '../utils/vodStorage';

interface SidebarProps {
  activeView: ViewId;
  onNavigate: (view: ViewId) => void;
  recordedCount: number;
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
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const NAV_ITEMS: { id: ViewId; label: string; icon: typeof Gamepad2 }[] = [
  { id: 'library', label: 'Games', icon: Gamepad2 },
  { id: 'replay', label: 'Match Replay', icon: BarChart3 },
  { id: 'clips', label: 'Clips & Discord', icon: Scissors },
  { id: 'account', label: 'Account & Builds', icon: User },
  { id: 'settings', label: 'Settings', icon: Settings },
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
    const flakes = Array.from({ length: 48 }, (_, i) => ({
      x: ((i * 37) % w) + Math.random() * 8,
      y: Math.random() * h,
      r: 0.65 + Math.random() * 1.25,
      vy: 0.28 + Math.random() * 0.45,
      vx: (Math.random() - 0.5) * 0.14,
      alpha: 0.25 + Math.random() * 0.65,
      sway: 0.18 + Math.random() * 0.25,
      phase: Math.random() * Math.PI * 2,
    }));

    const flakeRgb =
      theme === 'daylight'
        ? '148, 163, 184'
        : theme === 'void'
          ? '239, 236, 230'
          : theme === 'hextech'
            ? '210, 224, 240'
            : '226, 232, 240';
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
        const topFade = Math.min(1, Math.max(0, f.y / 38));
        const bottomFade = f.y > h - 22 ? Math.max(0, (h - f.y) / 22) : 1;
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
    <aside className="relative overflow-hidden w-60 shrink-0 h-full min-h-screen bg-surface-container-lowest border-r border-outline-variant flex flex-col justify-between p-4 select-none">
      <div className="flex flex-col gap-6">
        {/* Brand */}
        <div className="flex items-center justify-between gap-2 px-1.5">
          <button
            type="button"
            onClick={() => {
              onNavigate('library');
              onCloseMobile();
            }}
            className="flex items-center gap-2 text-on-surface cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary rounded"
          >
            <span className="inline-flex items-center justify-center w-7 h-7 rounded-md bg-primary text-on-primary shrink-0">
              <Zap className="w-4 h-4 fill-current" aria-hidden="true" />
            </span>
            <span className="font-headline text-[18px] font-bold tracking-tight text-on-surface whitespace-nowrap">
              Leagutility
            </span>
          </button>
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close navigation"
            className="lg:hidden p-1 rounded text-on-surface-variant hover:text-on-surface"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Library Nav */}
        <nav aria-label="Library sections" className="flex flex-col gap-1">
          <span className="px-2.5 pb-1.5 text-[11px] font-semibold tracking-wider text-on-surface-variant">
            LIBRARY
          </span>
          {NAV_ITEMS.map((item) => {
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
                className={`flex items-center gap-2.5 px-2.5 py-2 rounded-md text-left transition-colors duration-100 cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                  isActive
                    ? 'bg-primary-tint text-on-primary-tint font-semibold'
                    : 'text-on-surface-variant hover:bg-surface-container-low hover:text-on-surface font-medium'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="text-[13px] leading-[18px]">{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Real Storage & Counters */}
        <div className="flex flex-col gap-3 px-2 pt-4 border-t border-outline-variant">
          <span className="text-[11px] font-semibold tracking-wide text-on-surface-variant">
            Storage
          </span>
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2 text-[12px]">
              <span className="text-on-surface">Recordings</span>
              <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                {capBytes > 0
                  ? `${formatBytes(totalBytes)} / ${storageCapGb} GB`
                  : `${formatBytes(totalBytes)} · Unlimited`}
              </span>
            </div>
            {capBytes > 0 && (
              <div className="w-full h-1.5 rounded-full bg-surface-container-high overflow-hidden">
                <div
                  className={`h-full rounded-full transition-[width] duration-200 ${
                    storageNearCap ? 'bg-error' : 'bg-primary'
                  }`}
                  style={{ width: `${barPct}%` }}
                />
              </div>
            )}
            <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
              {recordedCount} {recordedCount === 1 ? 'saved VOD' : 'saved VODs'}
              {capBytes > 0 ? ` · ${barPct}% used` : ''}
            </span>
          </div>

          <div className="flex flex-col gap-1.5 pt-2 border-t border-outline-variant">
            <div className="flex items-center justify-between">
              <span className="text-[12px] text-on-surface-variant">Discord shared</span>
              <span className="font-mono text-[12px] font-medium text-on-primary-tint tabular-nums">
                {discordSentCount}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Live Recorder Controls */}
      <div className="relative flex flex-col gap-2 pt-4 border-t border-outline-variant mt-6">
        {showSidebarSnow && (
          <canvas
            ref={canvasRef}
            width={208}
            height={176}
            className="pointer-events-none absolute -top-36 left-0 w-full h-44"
            aria-hidden="true"
          />
        )}

        {/* Match Detector Toggle */}
        <div className="relative z-10 px-2.5 py-2 rounded-md bg-surface-container-low border border-outline-variant flex items-center justify-between gap-2">
          <div className="flex flex-col min-w-0">
            <span className="text-[11px] font-semibold text-on-surface leading-tight truncate">
              Match detector
            </span>
            <span className="font-mono text-[10px] text-on-surface-variant leading-tight truncate tabular-nums">
              {!workerStatus
                ? 'Connecting…'
                : workerStatus.state === 'IN_GAME'
                  ? `In game · ${workerStatus.activeRiotId?.gameName ?? ''}`
                  : workerStatus.state === 'WAITING_POST_GAME'
                    ? `Syncing in ${workerStatus.postGameCountdownSec ?? 8}s`
                    : workerStatus.state === 'FETCHING'
                      ? 'Updating stats'
                      : workerStatus.state === 'ERROR'
                        ? 'Sync issue'
                        : workerStatus.running
                          ? 'Watching for games'
                          : 'Paused'}
            </span>
          </div>
          <button
            type="button"
            onClick={onToggleWorker}
            className={`px-2 py-0.5 rounded border font-mono text-[10px] font-medium transition-colors cursor-pointer shrink-0 ${
              workerStatus?.running
                ? 'border-primary bg-primary-tint text-on-primary-tint'
                : 'border-outline-variant bg-surface-container-high text-on-surface-variant hover:text-on-surface'
            }`}
          >
            {workerStatus?.running ? 'On' : 'Off'}
          </button>
        </div>

        <button
          type="button"
          onClick={onToggleRecording}
          className={`relative w-full text-left p-2.5 rounded-md bg-surface-container-low border transition-colors ${
            showSidebarSnow ? 'snow-card-frost' : ''
          } flex items-center justify-between gap-2 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
            isRecording ? 'border-error' : 'border-outline-variant hover:border-primary'
          }`}
        >
          {/* Optional snowbank cap */}
          {showSidebarSnow && (
            <svg
              viewBox="0 0 208 20"
              preserveAspectRatio="none"
              className="pointer-events-none absolute -top-3 left-0 w-full h-5"
              aria-hidden="true"
            >
              <defs>
                <linearGradient id="snowGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#FFFFFF" stopOpacity={theme === 'daylight' ? 0.9 : 0.96} />
                  <stop
                    offset="65%"
                    stopColor={theme === 'daylight' ? '#CBD5E1' : '#E2E8F0'}
                    stopOpacity={theme === 'daylight' ? 0.6 : 0.88}
                  />
                  <stop offset="100%" stopColor="#CBD5E1" stopOpacity="0" />
                </linearGradient>
                <filter id="snowGlow" x="-10%" y="-30%" width="120%" height="160%">
                  <feGaussianBlur stdDeviation="1.4" />
                </filter>
              </defs>
              <path
                d="M0,15 C10,5 24,3 42,8 C58,12 72,5 94,9 C114,12 132,4 156,7 C174,9 192,4 208,14 L208,18 L0,18 Z"
                fill="#FFFFFF"
                fillOpacity={theme === 'daylight' ? 0.55 : 0.45}
                filter="url(#snowGlow)"
              />
              <path
                d="M2,13 C12,5 26,4 44,8 C60,11 76,6 96,9 C116,12 134,5 156,8 C174,10 192,5 206,13 L206,16 L2,16 Z"
                fill="url(#snowGrad)"
              />
            </svg>
          )}

          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`inline-block w-2 h-2 rounded-full shrink-0 ${
                isRecording ? 'bg-error animate-pulse' : 'bg-secondary'
              }`}
            />
            <div className="flex flex-col min-w-0">
              <span className="text-[12px] font-semibold text-on-surface leading-tight truncate">
                {isRecording ? 'Stop Capture' : 'Record Screen'}
              </span>
              <span
                className={`text-[11px] leading-tight truncate font-mono tabular-nums ${
                  isRecording ? 'text-error' : 'text-on-primary-tint'
                }`}
              >
                {isRecording
                  ? `${formatElapsed(recordingSeconds)} · ${formatBytes(liveCaptureBytes)}`
                  : 'Ready to capture'}
              </span>
            </div>
          </div>
          <span className="px-1.5 py-0.5 rounded bg-surface-container-high font-mono text-[11px] font-medium text-on-surface shrink-0">
            F8
          </span>
        </button>

        <div className="px-1.5 flex items-center justify-between font-mono text-[10px] text-on-surface-variant tabular-nums">
          <span>
            {obsStatus?.available
              ? 'OBS Ready'
              : window.leagutilityDesktop?.isElectron
                ? 'Desktop App'
                : 'Browser Capture'}
          </span>
          <span>{obsStatus?.autoRecord === false ? 'Auto-Rec Off' : 'Auto-Rec On'}</span>
        </div>
      </div>
    </aside>
  );

  return (
    <>
      {/* Desktop persistent sidebar */}
      <div className="hidden lg:block sticky top-0 h-screen shrink-0">{sidebarContent}</div>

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
