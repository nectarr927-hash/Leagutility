import type { LocalVodMeta, MatchRecord, SyncSource, TimelineEvent } from '../types';

export const DEFAULT_JUMP_LEAD_IN_SEC = 6;

export type SwimlaneId = 'kills' | 'deaths' | 'objectives' | 'marks';

export interface SyncedTimelineEvent extends TimelineEvent {
  videoSeconds: number;
  gameSeconds: number;
}

export interface TimelineCluster {
  id: string;
  lane: SwimlaneId;
  centerPct: number;
  centerSec: number;
  leadEvent: SyncedTimelineEvent;
  items: SyncedTimelineEvent[];
}

export interface AutoSyncResolution {
  offsetSec: number;
  source: SyncSource;
  label: string;
}

export function formatClock(sec: number, showTenths = false): string {
  const safe = Number.isFinite(sec) ? Math.max(0, sec) : 0;
  const whole = Math.floor(safe);
  const m = String(Math.floor(whole / 60)).padStart(2, '0');
  const s = String(whole % 60).padStart(2, '0');
  if (!showTenths) return `${m}:${s}`;
  const tenths = Math.floor((safe - whole) * 10);
  return `${m}:${s}.${tenths}`;
}

export function formatSignedOffset(sec: number): string {
  const rounded = Math.round(sec * 10) / 10;
  if (Math.abs(rounded) < 0.05) return '0.0s';
  const sign = rounded > 0 ? '+' : '-';
  return `${sign}${Math.abs(rounded).toFixed(1)}s`;
}

export function computeLeadInSeekSec(
  targetVideoSec: number,
  durationSec: number,
  leadInSec = DEFAULT_JUMP_LEAD_IN_SEC
): number {
  const cue = Math.max(0, targetVideoSec - leadInSec);
  if (Number.isFinite(durationSec) && durationSec > 0) {
    return Math.min(durationSec, cue);
  }
  return cue;
}

export function resolveAutoSyncOffsetSec(
  match: MatchRecord | null,
  vod: LocalVodMeta | null,
  measuredVideoDurationSec = 0,
  ignoreManualOverride = false
): AutoSyncResolution {
  if (!vod) {
    return { offsetSec: 0, source: 'auto', label: 'No VOD' };
  }

  if (
    !ignoreManualOverride &&
    vod.syncSource === 'manual' &&
    typeof vod.syncOffsetSec === 'number' &&
    Number.isFinite(vod.syncOffsetSec)
  ) {
    return {
      offsetSec: Math.round(vod.syncOffsetSec * 100) / 100,
      source: 'manual',
      label: 'Calibrated',
    };
  }

  if (
    vod.syncSource === 'live-clock' &&
    typeof vod.syncOffsetSec === 'number' &&
    Number.isFinite(vod.syncOffsetSec)
  ) {
    return {
      offsetSec: Math.round(vod.syncOffsetSec * 100) / 100,
      source: 'live-clock',
      label: 'Live Sync',
    };
  }

  const videoDuration =
    measuredVideoDurationSec > 0 ? measuredVideoDurationSec : vod.durationSec;

  if (match) {
    const matchStartMs =
      match.gameStartTimestamp ??
      (match.gameEndTimestamp && match.durationSeconds > 0
        ? match.gameEndTimestamp - match.durationSeconds * 1000
        : undefined);

    const vodStartMs =
      vod.recordingStartMs ??
      (vod.createdAt > 0 && videoDuration > 0
        ? vod.createdAt - videoDuration * 1000
        : undefined);

    if (matchStartMs && vodStartMs) {
      const diffSec = (matchStartMs - vodStartMs) / 1000;
      if (Number.isFinite(diffSec) && Math.abs(diffSec) <= 600) {
        return {
          offsetSec: Math.round(diffSec * 10) / 10,
          source: 'timestamp-diff',
          label: 'Auto-Matched',
        };
      }
    }

    if (
      videoDuration > 0 &&
      match.durationSeconds > 0 &&
      videoDuration > match.durationSeconds + 3 &&
      videoDuration - match.durationSeconds <= 180
    ) {
      const padSec = Math.round((videoDuration - match.durationSeconds) * 10) / 10;
      return {
        offsetSec: padSec,
        source: 'duration-fallback',
        label: 'Auto Padding',
      };
    }
  }

  if (
    typeof vod.syncOffsetSec === 'number' &&
    Number.isFinite(vod.syncOffsetSec) &&
    Math.abs(vod.syncOffsetSec) >= 0.1
  ) {
    return {
      offsetSec: Math.round(vod.syncOffsetSec * 100) / 100,
      source: vod.syncSource ?? 'auto',
      label: 'Auto',
    };
  }

  return { offsetSec: 0, source: 'auto', label: '0s Auto' };
}

export function getEventLane(ev: TimelineEvent): SwimlaneId {
  if (ev.category === 'kills') return 'kills';
  if (ev.category === 'deaths') return 'deaths';
  if (ev.category === 'bookmark') return 'marks';
  return 'objectives';
}

export function toSyncedTimelineEvents(
  events: TimelineEvent[],
  syncOffsetSec: number,
  durationSec: number
): SyncedTimelineEvent[] {
  const maxDur = durationSec > 0 ? durationSec : Number.POSITIVE_INFINITY;
  return events
    .map((ev) => {
      const gameSeconds =
        typeof ev.timestampMs === 'number' && ev.timestampMs > 0
          ? ev.timestampMs / 1000
          : ev.seconds;
      const rawVideoSeconds = ev.isVodBookmark ? ev.seconds : gameSeconds + syncOffsetSec;
      const videoSeconds = Math.min(maxDur, Math.max(0, rawVideoSeconds));
      return {
        ...ev,
        gameSeconds,
        videoSeconds,
      };
    })
    .sort((a, b) => a.videoSeconds - b.videoSeconds);
}

export function buildSwimlaneClusters(
  events: SyncedTimelineEvent[],
  viewStartSec: number,
  viewEndSec: number,
  trackWidthPx: number,
  minClusterGapPx = 22
): Record<SwimlaneId, TimelineCluster[]> {
  const grouped: Record<SwimlaneId, TimelineCluster[]> = {
    kills: [],
    deaths: [],
    objectives: [],
    marks: [],
  };
  const spanSec = Math.max(0.5, viewEndSec - viewStartSec);
  const safeWidth = Math.max(240, trackWidthPx);

  const byLane: Record<SwimlaneId, SyncedTimelineEvent[]> = {
    kills: [],
    deaths: [],
    objectives: [],
    marks: [],
  };
  for (const ev of events) {
    if (ev.videoSeconds < viewStartSec - 0.5 || ev.videoSeconds > viewEndSec + 0.5) {
      continue;
    }
    byLane[getEventLane(ev)].push(ev);
  }

  for (const lane of ['kills', 'deaths', 'objectives', 'marks'] as const) {
    const list = byLane[lane];
    let currentCluster: {
      items: SyncedTimelineEvent[];
      lastPx: number;
      pxSum: number;
      secSum: number;
    } | null = null;

    for (const ev of list) {
      const pct = Math.min(100, Math.max(0, ((ev.videoSeconds - viewStartSec) / spanSec) * 100));
      const px = (pct / 100) * safeWidth;

      if (currentCluster && px - currentCluster.lastPx < minClusterGapPx) {
        currentCluster.items.push(ev);
        currentCluster.lastPx = px;
        currentCluster.pxSum += px;
        currentCluster.secSum += ev.videoSeconds;
      } else {
        if (currentCluster) {
          const avgPx = currentCluster.pxSum / currentCluster.items.length;
          const centerSec = currentCluster.secSum / currentCluster.items.length;
          const centerPct = Math.min(99, Math.max(1, (avgPx / safeWidth) * 100));
          grouped[lane].push({
            id: `${lane}-${currentCluster.items[0].id}`,
            lane,
            centerPct,
            centerSec,
            leadEvent: currentCluster.items[0],
            items: currentCluster.items,
          });
        }
        currentCluster = {
          items: [ev],
          lastPx: px,
          pxSum: px,
          secSum: ev.videoSeconds,
        };
      }
    }

    if (currentCluster) {
      const avgPx = currentCluster.pxSum / currentCluster.items.length;
      const centerSec = currentCluster.secSum / currentCluster.items.length;
      const centerPct = Math.min(99, Math.max(1, (avgPx / safeWidth) * 100));
      grouped[lane].push({
        id: `${lane}-${currentCluster.items[0].id}`,
        lane,
        centerPct,
        centerSec,
        leadEvent: currentCluster.items[0],
        items: currentCluster.items,
      });
    }
  }

  return grouped;
}
