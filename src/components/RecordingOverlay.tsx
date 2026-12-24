import { useEffect, useRef, useState } from 'react';
import type { OverlayStatePayload } from '../shared/riotTypes';
import { apiFetch } from '../utils/apiClient';

declare global {
  interface Window {
    __LEAGUTILITY_SET_OVERLAY__?: (payload: OverlayStatePayload) => void;
    __LEAGUTILITY_HIDE_OVERLAY__?: (seq?: number) => void;
  }
}

interface OverlayCardProps {
  payload: OverlayStatePayload;
  visible: boolean;
  progressPct: number;
}

function OverlayCard({ payload, visible, progressPct }: OverlayCardProps) {
  const clampedPct = Math.max(0, Math.min(100, progressPct));

  return (
    <div
      className={`w-[344px] max-w-[calc(100vw-16px)] rounded-xl bg-[#0e1017]/92 border border-white/14 shadow-[0_14px_34px_rgba(0,0,0,0.68)] backdrop-blur-md overflow-hidden transition-all duration-250 ease-out select-none pointer-events-none ${
        visible ? 'opacity-100 translate-y-0 scale-100' : 'opacity-0 -translate-y-2.5 scale-95'
      }`}
      role="status"
      aria-live="polite"
    >
      <div className="px-3.5 py-2.5 flex items-center gap-3">
        <div className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-rose-500/16 border border-rose-500/40 shrink-0">
          <span className="relative flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75" />
            <span className="relative inline-flex rounded-full h-2 w-2 bg-rose-500" />
          </span>
          <span className="font-mono text-[10px] font-bold tracking-wider text-rose-300 leading-none">
            REC
          </span>
        </div>

        <div className="min-w-0 flex-1">
          <p className="font-headline text-[13px] font-semibold text-white leading-tight truncate">
            {payload.title}
          </p>
          <p className="text-[11px] text-slate-300/85 leading-tight mt-0.5 truncate">
            {payload.subtitle}
          </p>
        </div>

        <div className="flex flex-col items-end gap-1 shrink-0 font-mono text-[10px] text-slate-300">
          <span className="px-1.5 py-0.5 rounded bg-white/8 border border-white/10 leading-none">
            {payload.hotkeyRecord} Stop
          </span>
          <span className="px-1.5 py-0.5 rounded bg-white/8 border border-white/10 leading-none">
            {payload.hotkeyBookmark} Clip
          </span>
        </div>
      </div>

      <svg
        className="block w-full h-[2.5px] bg-white/8"
        viewBox="0 0 100 2"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="luOverlayBarGrad" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#f43f5e" />
            <stop offset="55%" stopColor="#d946ef" />
            <stop offset="100%" stopColor="#8b5cf6" />
          </linearGradient>
        </defs>
        <rect x="0" y="0" height="2" width={clampedPct} fill="url(#luOverlayBarGrad)" />
      </svg>
    </div>
  );
}

export function RecordingOverlayWindow() {
  const [payload, setPayload] = useState<OverlayStatePayload>({
    visible: false,
    seq: 0,
    kind: 'recording',
    title: 'Recording Match',
    subtitle: 'Auto-capturing League gameplay',
    hotkeyRecord: 'F8',
    hotkeyBookmark: 'F9',
    durationMs: 4500,
  });
  const [showing, setShowing] = useState(false);
  const [progressPct, setProgressPct] = useState(100);
  const activeSeqRef = useRef(0);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    document.documentElement.dataset.overlay = '1';
    return () => {
      delete document.documentElement.dataset.overlay;
    };
  }, []);

  useEffect(() => {
    const startBarAnimation = (durationMs: number, seq: number) => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
      const startTs = performance.now();
      const total = Math.max(1200, durationMs);
      setProgressPct(100);

      const step = (now: number) => {
        if (activeSeqRef.current !== seq) return;
        const elapsed = now - startTs;
        const nextPct = Math.max(0, 100 - (elapsed / total) * 100);
        setProgressPct(nextPct);
        if (elapsed < total) {
          rafRef.current = window.requestAnimationFrame(step);
        }
      };
      rafRef.current = window.requestAnimationFrame(step);
    };

    const applyPayload = (next: OverlayStatePayload) => {
      activeSeqRef.current = next.seq;
      setPayload(next);
      if (next.visible) {
        window.requestAnimationFrame(() => {
          if (activeSeqRef.current === next.seq) {
            setShowing(true);
            startBarAnimation(next.durationMs || 4500, next.seq);
          }
        });
      } else {
        setShowing(false);
      }
    };

    window.__LEAGUTILITY_SET_OVERLAY__ = applyPayload;
    window.__LEAGUTILITY_HIDE_OVERLAY__ = (seq?: number) => {
      if (typeof seq === 'number' && seq !== activeSeqRef.current) return;
      setShowing(false);
    };

    void apiFetch('/api/desktop/overlay')
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as OverlayStatePayload;
        if (data?.visible && data.seq > activeSeqRef.current) {
          applyPayload(data);
        }
      })
      .catch(() => {});

    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
      delete window.__LEAGUTILITY_SET_OVERLAY__;
      delete window.__LEAGUTILITY_HIDE_OVERLAY__;
    };
  }, []);

  return (
    <div className="w-screen h-screen bg-transparent flex items-start justify-center pt-1.5 px-2 overflow-hidden pointer-events-none">
      <OverlayCard payload={payload} visible={showing} progressPct={progressPct} />
    </div>
  );
}

interface RecordingOverlayBannerProps {
  payload: OverlayStatePayload | null;
}

export function RecordingOverlayBanner({ payload }: RecordingOverlayBannerProps) {
  const [showing, setShowing] = useState(false);
  const [progressPct, setProgressPct] = useState(100);
  const activeSeqRef = useRef(0);

  useEffect(() => {
    if (!payload || !payload.visible) {
      setShowing(false);
      return;
    }

    const seq = payload.seq;
    activeSeqRef.current = seq;
    setShowing(false);
    setProgressPct(100);

    let rafId = 0;
    const total = Math.max(1200, payload.durationMs || 4500);
    const startTs = performance.now();

    const frameId = window.requestAnimationFrame(() => {
      if (activeSeqRef.current !== seq) return;
      setShowing(true);
      const step = (now: number) => {
        if (activeSeqRef.current !== seq) return;
        const elapsed = now - startTs;
        const nextPct = Math.max(0, 100 - (elapsed / total) * 100);
        setProgressPct(nextPct);
        if (elapsed < total) {
          rafId = window.requestAnimationFrame(step);
        }
      };
      rafId = window.requestAnimationFrame(step);
    });

    const hideTimer = window.setTimeout(() => {
      if (activeSeqRef.current === seq) {
        setShowing(false);
      }
    }, total);

    return () => {
      window.cancelAnimationFrame(frameId);
      if (rafId) window.cancelAnimationFrame(rafId);
      window.clearTimeout(hideTimer);
    };
  }, [payload]);

  if (!payload) return null;

  return (
    <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[75] pointer-events-none">
      <OverlayCard payload={payload} visible={showing} progressPct={progressPct} />
    </div>
  );
}
