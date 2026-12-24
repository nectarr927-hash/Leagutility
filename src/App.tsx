import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bookmark, Copy, Menu, Minus, RefreshCw, Settings, Square, X, Zap } from 'lucide-react';
import { AccountBuilds } from './components/AccountBuilds';
import { BuildsView } from './components/BuildsView';
import { ClipEditor } from './components/ClipEditor';
import { GameLibrary } from './components/GameLibrary';
import { MatchReplay } from './components/MatchReplay';
import { RecordingOverlayBanner } from './components/RecordingOverlay';
import { SettingsView } from './components/SettingsView';
import { Sidebar } from './components/Sidebar';
import { Toast } from './components/Toast';
import { UpdateBanner } from './components/UpdateBanner';
import { DEFAULT_SETTINGS } from './data/mockData';
import type {
  DesktopConfigStatus,
  DesktopEventItem,
  ObsCaptureDiagnostics,
  ObsRecordingFile,
  OverlayStatePayload,
  ParsedRiotMatch,
  RiotSummonerProfile,
  UpdaterStatus,
  WorkerStatus,
} from './shared/riotTypes';
import type {
  AppSettings,
  ChampionStat,
  LocalVodMeta,
  MatchNote,
  MatchRecord,
  ObsStatusSnapshot,
  RankSnapshot,
  SavedBuild,
  SyncSource,
  ViewId,
} from './types';
import { apiFetch, getStreamUrl } from './utils/apiClient';
import { adaptParsedRiotMatch } from './utils/riotAdapter';
import { fetchLatestDDragonVersion } from './utils/championIcons';
import { startScreenCapture, type ActiveCaptureSession } from './utils/screenRecorder';
import { formatSignedOffset } from './utils/timelineSync';
import {
  playBookmarkCue,
  playRecordStartCue,
  playRecordStopCue,
} from './utils/soundCue';
import {
  deleteVod,
  enforceStorageCap,
  formatBytes,
  getVodBlob,
  listVods,
  saveVod,
  updateVodMeta,
} from './utils/vodStorage';

function matchesHotkeyEvent(e: KeyboardEvent, combo: string): boolean {
  const parts = combo
    .split('+')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) return false;
  const needCtrl = parts.includes('ctrl') || parts.includes('control');
  const needAlt = parts.includes('alt');
  const needShift = parts.includes('shift');
  if (e.ctrlKey !== needCtrl || e.altKey !== needAlt || e.shiftKey !== needShift) {
    return false;
  }
  const keyToken = parts.find(
    (p) => p !== 'ctrl' && p !== 'control' && p !== 'alt' && p !== 'shift'
  );
  if (!keyToken) return false;
  return e.key.toLowerCase() === keyToken;
}

function loadStorage<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

// One-time cleanup: purge any leftover demo Discord sent counter or auto-imported test lookup
(function purgeLeftoverTestData() {
  try {
    if (window.localStorage.getItem('leagutility_clean_v2') === 'done') return;
    window.localStorage.setItem('leagutility_discord_sent', JSON.stringify(0));
    window.localStorage.removeItem('leagutility_recorded_count');

    const rawMatches = window.localStorage.getItem('leagutility_fetched_matches');
    if (rawMatches) {
      const parsed = JSON.parse(rawMatches) as MatchRecord[];
      if (Array.isArray(parsed)) {
        const cleaned = parsed.filter(
          (m) => !String(m?.summoner ?? '').toLowerCase().includes('pobelter')
        );
        window.localStorage.setItem('leagutility_fetched_matches', JSON.stringify(cleaned));
      }
    }

    const rawProfile = window.localStorage.getItem('leagutility_riot_profile');
    if (rawProfile && rawProfile.toLowerCase().includes('pobelter')) {
      window.localStorage.removeItem('leagutility_riot_profile');
    }

    window.localStorage.setItem('leagutility_clean_v2', 'done');
  } catch {
    // Ignore storage errors
  }
})();

function isValidDiscordWebhook(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    const hosts = ['discord.com', 'discordapp.com', 'canary.discord.com', 'ptb.discord.com'];
    return (
      parsed.protocol === 'https:' &&
      hosts.includes(parsed.hostname.toLowerCase()) &&
      parsed.pathname.startsWith('/api/webhooks/')
    );
  } catch {
    return false;
  }
}

function buildChampionStatsFromMatches(
  fetchedMatches: MatchRecord[],
  loggedStats: ChampionStat[]
): ChampionStat[] {
  const map = new Map<string, ChampionStat>();

  for (const s of loggedStats) {
    const key = `${s.name.toLowerCase()}__${s.queue}`;
    map.set(key, { ...s });
  }

  for (const m of fetchedMatches) {
    const key = `${m.champion.toLowerCase()}__${m.queueKey}`;
    const existing = map.get(key);
    const isWin = m.result === 'Victory';
    const mins = Math.max(1, m.durationSeconds / 60);
    if (existing) {
      existing.wins += isWin ? 1 : 0;
      existing.losses += isWin ? 0 : 1;
      existing.cs += m.cs;
      existing.dmg += m.damageDealt ?? 0;
      existing.kills += m.kills;
      existing.mins += mins;
    } else {
      map.set(key, {
        name: m.champion,
        iconKey: m.championIconKey,
        wins: isWin ? 1 : 0,
        losses: isWin ? 0 : 1,
        cs: m.cs,
        dmg: m.damageDealt ?? 0,
        kills: m.kills,
        mins,
        queue: m.queueKey,
      });
    }
  }

  return Array.from(map.values()).sort(
    (a, b) => b.wins + b.losses - (a.wins + a.losses)
  );
}

export default function App() {
  const [activeView, setActiveView] = useState<ViewId>('account');
  const [selectedMatchId, setSelectedMatchId] = useState<string>('');
  const [activeVodId, setActiveVodId] = useState<string | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [settings, setSettings] = useState<AppSettings>(() => ({
    ...DEFAULT_SETTINGS,
    ...loadStorage<Partial<AppSettings>>('leagutility_settings', {}),
  }));
  const [notes, setNotes] = useState<MatchNote[]>(() =>
    loadStorage('leagutility_notes', [])
  );
  const [loggedChampStats, setLoggedChampStats] = useState<ChampionStat[]>(() =>
    loadStorage('leagutility_logged_champ_stats', [])
  );
  const [savedBuilds, setSavedBuilds] = useState<SavedBuild[]>(() =>
    loadStorage('leagutility_builds', [])
  );
  const [discordSentCount, setDiscordSentCount] = useState<number>(() =>
    loadStorage('leagutility_discord_sent', 0)
  );
  const [fetchedMatches, setFetchedMatches] = useState<MatchRecord[]>(() =>
    loadStorage('leagutility_fetched_matches', [])
  );
  const [summonerProfile, setSummonerProfile] = useState<RiotSummonerProfile | null>(() =>
    loadStorage('leagutility_riot_profile', null)
  );
  const [linkedRiotId, setLinkedRiotId] = useState<string | null>(() =>
    loadStorage('leagutility_linked_riot_id', null)
  );

  const [idbVods, setIdbVods] = useState<LocalVodMeta[]>([]);
  const [nativeVodOverrides, setNativeVodOverrides] = useState<
    Record<
      string,
      {
        matchId?: string;
        pinned?: boolean;
        bookmarks?: number[];
        syncOffsetSec?: number;
        syncSource?: SyncSource;
      }
    >
  >(() => loadStorage('leagutility_native_vod_overrides', {}));
  const [workerStatus, setWorkerStatus] = useState<WorkerStatus | null>(null);
  const [obsStatus, setObsStatus] = useState<ObsStatusSnapshot | null>(null);
  const [desktopConfig, setDesktopConfig] = useState<DesktopConfigStatus | null>(null);
  const [updaterStatus, setUpdaterStatus] = useState<UpdaterStatus | null>(null);
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<string | null>(null);
  const [obsFiles, setObsFiles] = useState<ObsRecordingFile[]>([]);
  const [obsFilesLoading, setObsFilesLoading] = useState(false);
  const [obsFilesError, setObsFilesError] = useState<string | null>(null);
  const [savingApiKey, setSavingApiKey] = useState(false);
  const [importingObsFile, setImportingObsFile] = useState<string | null>(null);
  const [exportingClip, setExportingClip] = useState(false);
  const [repairingVodId, setRepairingVodId] = useState<string | null>(null);
  const [videoReloadNonce, setVideoReloadNonce] = useState(0);
  const [rankSnapshots, setRankSnapshots] = useState<RankSnapshot[]>(() => {
    try {
      const raw = window.localStorage.getItem('leagutility_rank_snapshots_v1');
      if (!raw) return [];
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? (parsed as RankSnapshot[]) : [];
    } catch {
      return [];
    }
  });
  const [autoClipping, setAutoClipping] = useState(false);
  const [diagnostics, setDiagnostics] = useState<ObsCaptureDiagnostics | null>(null);
  const [testingCapture, setTestingCapture] = useState(false);
  const [testClipStreamUrl, setTestClipStreamUrl] = useState<string | null>(null);
  const [detectingClient, setDetectingClient] = useState(false);
  const [settingsRequestedTab, setSettingsRequestedTab] = useState<
    'account' | 'recording' | 'desktop' | 'discord' | 'appearance' | null
  >(null);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [testingWebhook, setTestingWebhook] = useState(false);

  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [liveCaptureBytes, setLiveCaptureBytes] = useState(0);
  const [browserOverlay, setBrowserOverlay] = useState<OverlayStatePayload | null>(null);

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const lastImportedMatchIdRef = useRef<string | null>(null);
  const lastWorkerStateRef = useRef<string>('IDLE');
  const autoSyncedLaunchRef = useRef(false);
  const syncedDesktopHotkeysRef = useRef(false);
  const lastObsRecordingRef = useRef(false);
  const autoScannedNativeRef = useRef(false);
  const liveBookmarksRef = useRef<number[]>([]);
  const recordingSecondsRef = useRef(0);
  const activeCaptureRef = useRef<ActiveCaptureSession | null>(null);
  const activeObjectUrlRef = useRef<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
    }, 3200);
  }, []);

  // Warm up latest Riot Data Dragon champion patch version & desktop config
  useEffect(() => {
    void fetchLatestDDragonVersion();
    apiFetch('/api/config/desktop')
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as DesktopConfigStatus;
        setDesktopConfig(data);
      })
      .catch(() => {
        // Ignore if backend unavailable
      });
    const fetchUpdaterStatus = () => {
      apiFetch('/api/updater/status')
        .then(async (res) => {
          if (!res.ok) return;
          const data = (await res.json()) as UpdaterStatus;
          setUpdaterStatus(data);
        })
        .catch(() => {
          // Ignore if backend unavailable
        });
    };
    fetchUpdaterStatus();
    const initialRetry = window.setTimeout(fetchUpdaterStatus, 6000);
    const periodicPoll = window.setInterval(fetchUpdaterStatus, 5 * 60 * 1000);
    return () => {
      window.clearTimeout(initialRetry);
      window.clearInterval(periodicPoll);
    };
  }, []);

  // Poll updater status while checking or downloading an update
  useEffect(() => {
    if (
      updaterStatus?.status !== 'checking' &&
      updaterStatus?.status !== 'downloading'
    ) {
      return;
    }
    const id = window.setInterval(() => {
      apiFetch('/api/updater/status')
        .then(async (res) => {
          if (!res.ok) return;
          const data = (await res.json()) as UpdaterStatus;
          setUpdaterStatus(data);
        })
        .catch(() => {
          // Ignore transient poll errors
        });
    }, 300);
    return () => window.clearInterval(id);
  }, [updaterStatus?.status]);

  const handleCheckForUpdates = useCallback(async () => {
    setDismissedUpdateVersion(null);
    try {
      const res = await apiFetch('/api/updater/check', { method: 'POST' });
      if (res.ok) {
        const data = (await res.json()) as UpdaterStatus;
        setUpdaterStatus(data);
        if (data.status === 'checking') {
          showToast('Checking for updates…');
        }
      }
    } catch {
      showToast('Could not reach update service');
    }
  }, [showToast]);

  const handleInstallUpdate = useCallback(async () => {
    try {
      const res = await apiFetch('/api/updater/install', { method: 'POST' });
      if (res.ok) {
        const data = (await res.json()) as UpdaterStatus;
        setUpdaterStatus(data);
      } else {
        const err = (await res.json().catch(() => null)) as { error?: string } | null;
        showToast(err?.error ?? 'Could not start update install');
      }
    } catch {
      showToast('Could not start update install');
    }
  }, [showToast]);

  // Load IndexedDB recordings on mount (fallback for browser-captured WebM VODs)
  useEffect(() => {
    let active = true;
    listVods()
      .then((rows) => {
        if (!active) return;
        setIdbVods(rows);
      })
      .catch(() => {
        // IndexedDB may be unavailable in restricted contexts
      });
    return () => {
      active = false;
    };
  }, []);

  const nativeVods = useMemo<LocalVodMeta[]>(() => {
    return obsFiles.map((file) => {
      const id = `native:${file.name}`;
      const override = nativeVodOverrides[id];
      const ext = file.name.split('.').pop()?.toLowerCase() ?? 'mp4';
      const mimeType =
        ext === 'mkv'
          ? 'video/x-matroska'
          : ext === 'webm'
            ? 'video/webm'
            : ext === 'mov'
              ? 'video/quicktime'
              : 'video/mp4';
      const cleanBase = file.name
        .replace(/^Clips\//, '')
        .replace(/\.[^.]+$/, '')
        .replace(/_/g, ' ');
      const mergedBookmarks = Array.from(
        new Set([...(file.bookmarks ?? []), ...(override?.bookmarks ?? [])])
      ).sort((a, b) => a - b);
      return {
        id,
        title: file.champion
          ? `${file.champion}${file.isClip ? ' Clip' : ''}${file.kda ? ` · ${file.kda}` : ''}`
          : cleanBase || file.name,
        createdAt: file.modifiedAt || Date.now(),
        durationSec: file.durationSec ?? 0,
        sizeBytes: file.sizeBytes,
        mimeType,
        resolution: settings.resolution,
        fps: settings.fps,
        matchId: override?.matchId ?? file.matchId ?? undefined,
        pinned: override?.pinned ?? false,
        bookmarks: mergedBookmarks.length > 0 ? mergedBookmarks : undefined,
        nativeFileName: file.name,
        isClip: Boolean(file.isClip),
        champion: file.champion ?? undefined,
        kda: file.kda ?? undefined,
        result: file.result ?? undefined,
        syncOffsetSec:
          typeof override?.syncOffsetSec === 'number'
            ? override.syncOffsetSec
            : typeof file.syncOffsetSec === 'number'
              ? file.syncOffsetSec
              : undefined,
        syncSource: override?.syncSource ?? file.syncSource ?? undefined,
        recordingStartMs:
          typeof file.recordingStartMs === 'number' ? file.recordingStartMs : undefined,
        captureGameTimeSec:
          typeof file.captureGameTimeSec === 'number' ? file.captureGameTimeSec : undefined,
      };
    });
  }, [obsFiles, nativeVodOverrides, settings.resolution, settings.fps]);

  const vods = useMemo(() => {
    return [...nativeVods, ...idbVods].sort((a, b) => b.createdAt - a.createdAt);
  }, [nativeVods, idbVods]);

  useEffect(() => {
    if (!activeVodId && vods.length > 0) {
      setActiveVodId(vods[0].id);
    }
  }, [activeVodId, vods]);

  const activeVod = useMemo(() => {
    if (!activeVodId) return null;
    return vods.find((v) => v.id === activeVodId) ?? null;
  }, [vods, activeVodId]);

  // Load stream URL (native PC disk file via HTTP Range) or object URL (IndexedDB) for the active VOD
  useEffect(() => {
    let cancelled = false;

    const revokePrevious = () => {
      if (activeObjectUrlRef.current) {
        URL.revokeObjectURL(activeObjectUrlRef.current);
        activeObjectUrlRef.current = null;
      }
    };

    if (!activeVodId) {
      revokePrevious();
      setVideoUrl(null);
      return;
    }

    if (activeVod?.nativeFileName) {
      revokePrevious();
      const params = new URLSearchParams({ name: activeVod.nativeFileName });
      const dir = settings.obsOutputDir || desktopConfig?.obsOutputDir || '';
      if (dir.trim()) params.set('dir', dir.trim());
      if (videoReloadNonce > 0) params.set('v', String(videoReloadNonce));
      setVideoUrl(getStreamUrl(`/api/recorder/obs-file?${params.toString()}`));
      return;
    }

    getVodBlob(activeVodId)
      .then((blob) => {
        if (cancelled) return;
        revokePrevious();
        if (!blob) {
          setVideoUrl(null);
          return;
        }
        const url = URL.createObjectURL(blob);
        activeObjectUrlRef.current = url;
        setVideoUrl(url);
      })
      .catch(() => {
        if (!cancelled) {
          revokePrevious();
          setVideoUrl(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeVodId, activeVod?.nativeFileName, settings.obsOutputDir, desktopConfig?.obsOutputDir, videoReloadNonce]);

  useEffect(() => {
    return () => {
      if (activeObjectUrlRef.current) {
        URL.revokeObjectURL(activeObjectUrlRef.current);
        activeObjectUrlRef.current = null;
      }
      if (activeCaptureRef.current) {
        activeCaptureRef.current.stop();
        activeCaptureRef.current = null;
      }
    };
  }, []);

  // Persist user data
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', settings.theme);
    try {
      window.localStorage.setItem('leagutility_settings', JSON.stringify(settings));
    } catch {
      // Ignore quota errors
    }
  }, [settings]);

  useEffect(() => {
    try {
      window.localStorage.setItem('leagutility_notes', JSON.stringify(notes));
    } catch {
      // Ignore
    }
  }, [notes]);

  useEffect(() => {
    try {
      window.localStorage.setItem('leagutility_logged_champ_stats', JSON.stringify(loggedChampStats));
    } catch {
      // Ignore
    }
  }, [loggedChampStats]);

  useEffect(() => {
    try {
      window.localStorage.setItem('leagutility_builds', JSON.stringify(savedBuilds));
    } catch {
      // Ignore
    }
  }, [savedBuilds]);

  useEffect(() => {
    try {
      window.localStorage.setItem('leagutility_discord_sent', JSON.stringify(discordSentCount));
    } catch {
      // Ignore
    }
  }, [discordSentCount]);

  useEffect(() => {
    try {
      window.localStorage.setItem('leagutility_fetched_matches', JSON.stringify(fetchedMatches));
    } catch {
      // Ignore
    }
  }, [fetchedMatches]);

  useEffect(() => {
    try {
      if (summonerProfile) {
        window.localStorage.setItem('leagutility_riot_profile', JSON.stringify(summonerProfile));
        // Append deduplicated LP snapshots whenever ranked standing changes or first sync occurs
        const candidates: RankSnapshot[] = [];
        const now = Date.now();
        if (summonerProfile.rankedSolo) {
          candidates.push({
            timestamp: now,
            queue: 'solo',
            tier: summonerProfile.rankedSolo.tier,
            rank: summonerProfile.rankedSolo.rank,
            lp: summonerProfile.rankedSolo.leaguePoints,
            wins: summonerProfile.rankedSolo.wins,
            losses: summonerProfile.rankedSolo.losses,
          });
        }
        if (summonerProfile.rankedFlex) {
          candidates.push({
            timestamp: now,
            queue: 'flex',
            tier: summonerProfile.rankedFlex.tier,
            rank: summonerProfile.rankedFlex.rank,
            lp: summonerProfile.rankedFlex.leaguePoints,
            wins: summonerProfile.rankedFlex.wins,
            losses: summonerProfile.rankedFlex.losses,
          });
        }
        if (candidates.length > 0) {
          setRankSnapshots((prev) => {
            let next = prev;
            for (const snap of candidates) {
              const lastForQueue = [...next].reverse().find((s) => s.queue === snap.queue);
              const unchanged =
                lastForQueue &&
                lastForQueue.tier === snap.tier &&
                lastForQueue.rank === snap.rank &&
                lastForQueue.lp === snap.lp &&
                lastForQueue.wins === snap.wins &&
                lastForQueue.losses === snap.losses;
              if (!unchanged) {
                next = [...next, snap].slice(-80);
              }
            }
            if (next !== prev) {
              try {
                window.localStorage.setItem('leagutility_rank_snapshots_v1', JSON.stringify(next));
              } catch {
                // Ignore storage quota errors
              }
            }
            return next;
          });
        }
      } else {
        window.localStorage.removeItem('leagutility_riot_profile');
      }
    } catch {
      // Ignore
    }
  }, [summonerProfile]);

  useEffect(() => {
    try {
      if (linkedRiotId) {
        window.localStorage.setItem('leagutility_linked_riot_id', JSON.stringify(linkedRiotId));
      } else {
        window.localStorage.removeItem('leagutility_linked_riot_id');
      }
    } catch {
      // Ignore
    }
  }, [linkedRiotId]);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        'leagutility_native_vod_overrides',
        JSON.stringify(nativeVodOverrides)
      );
    } catch {
      // Ignore
    }
  }, [nativeVodOverrides]);

  const storageUsedBytes = useMemo(
    () => vods.reduce((acc, v) => acc + v.sizeBytes, 0),
    [vods]
  );

  const championStats = useMemo(
    () => buildChampionStatsFromMatches(fetchedMatches, loggedChampStats),
    [fetchedMatches, loggedChampStats]
  );

  const activeMatch = useMemo(() => {
    if (fetchedMatches.length === 0) return null;
    return fetchedMatches.find((m) => m.id === selectedMatchId) ?? fetchedMatches[0];
  }, [fetchedMatches, selectedMatchId]);

  const latestPlayerIdentity = useMemo(() => {
    const first = fetchedMatches[0];
    if (!first || !first.summoner) return null;
    const idx = first.summoner.lastIndexOf('#');
    if (idx > 0 && idx < first.summoner.length - 1) {
      return {
        gameName: first.summoner.slice(0, idx),
        tagLine: first.summoner.slice(idx + 1),
      };
    }
    return { gameName: first.summoner, tagLine: 'NA1' };
  }, [fetchedMatches]);

  const webhookConfigured = useMemo(
    () => isValidDiscordWebhook(settings.webhookUrl),
    [settings.webhookUrl]
  );

  const refreshObsStatus = useCallback(async () => {
    try {
      const res = await apiFetch('/api/recorder/status');
      if (!res.ok) return null;
      const data = (await res.json()) as ObsStatusSnapshot;
      setObsStatus(data);
      return data;
    } catch {
      setObsStatus(null);
      return null;
    }
  }, []);

  useEffect(() => {
    void refreshObsStatus();
  }, [refreshObsStatus]);

  // Keep native OBS recording state synced & poll while installing or recording
  useEffect(() => {
    const wasRec = lastObsRecordingRef.current;
    const nowRec = Boolean(obsStatus?.available && obsStatus?.recording);
    lastObsRecordingRef.current = nowRec;

    if (!activeCaptureRef.current && nowRec !== isRecording) {
      setIsRecording(nowRec);
      if (nowRec) {
        setRecordingSeconds(0);
      }
    }

    if (wasRec && !nowRec) {
      const dir = settings.obsOutputDir || desktopConfig?.obsOutputDir || '';
      void apiFetch(`/api/recorder/obs-files${dir.trim() ? `?dir=${encodeURIComponent(dir.trim())}` : ''}`)
        .then(async (res) => {
          if (!res.ok) return;
          const data = (await res.json()) as { files?: ObsRecordingFile[] };
          if (Array.isArray(data.files)) setObsFiles(data.files);
        })
        .catch(() => {});

      if (settings.storageCapGb > 0) {
        const pinnedNames = nativeVods
          .filter((v) => v.pinned && v.nativeFileName)
          .map((v) => v.nativeFileName as string);
        void apiFetch('/api/recorder/cleanup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            capGb: settings.storageCapGb,
            pinnedNames,
            dir: dir.trim() || undefined,
          }),
        })
          .then(async (r) => {
            if (!r.ok) return;
            const c = (await r.json()) as { removed?: number };
            if (c.removed && c.removed > 0) {
              const res2 = await apiFetch(
                `/api/recorder/obs-files${dir.trim() ? `?dir=${encodeURIComponent(dir.trim())}` : ''}`
              );
              if (res2.ok) {
                const d2 = (await res2.json()) as { files?: ObsRecordingFile[] };
                if (Array.isArray(d2.files)) setObsFiles(d2.files);
              }
            }
          })
          .catch(() => {});
      }
    }
  }, [
    obsStatus?.available,
    obsStatus?.recording,
    isRecording,
    settings.obsOutputDir,
    settings.storageCapGb,
    desktopConfig?.obsOutputDir,
    nativeVods,
  ]);

  useEffect(() => {
    const shouldPollFast = Boolean(obsStatus?.engineInstalling);
    const shouldPollStartup = Boolean(desktopConfig?.isTauri && !obsStatus?.available);
    const shouldPollNormal = Boolean(
      desktopConfig?.isTauri || obsStatus?.recording || workerStatus?.state === 'IN_GAME'
    );
    if (!shouldPollFast && !shouldPollStartup && !shouldPollNormal) return;
    const intervalMs = shouldPollFast ? 1200 : shouldPollStartup ? 1500 : 3000;
    const id = window.setInterval(() => {
      void refreshObsStatus();
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [
    obsStatus?.engineInstalling,
    obsStatus?.available,
    obsStatus?.recording,
    desktopConfig?.isTauri,
    workerStatus?.state,
    refreshObsStatus,
  ]);

  // Sync saved custom hotkeys & overlay preference to Tauri desktop runtime once on startup
  useEffect(() => {
    if (!desktopConfig?.isTauri || syncedDesktopHotkeysRef.current) return;
    syncedDesktopHotkeysRef.current = true;
    if (
      settings.hotkeyRecord !== (desktopConfig.hotkeyRecord ?? 'F8') ||
      settings.hotkeyBookmark !== (desktopConfig.hotkeyBookmark ?? 'F9') ||
      settings.recordingOverlayEnabled !== (desktopConfig.overlayEnabled ?? true)
    ) {
      void apiFetch('/api/desktop/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hotkeyRecord: settings.hotkeyRecord,
          hotkeyBookmark: settings.hotkeyBookmark,
          overlayEnabled: settings.recordingOverlayEnabled,
        }),
      }).catch(() => {});
    }
  }, [
    desktopConfig,
    settings.hotkeyRecord,
    settings.hotkeyBookmark,
    settings.recordingOverlayEnabled,
  ]);

  // Auto-match unlinked recordings to Riot matches by timestamp proximity
  useEffect(() => {
    if (vods.length === 0 || fetchedMatches.length === 0) return;
    const matchesWithEnd = fetchedMatches.filter(
      (m) => typeof m.gameEndTimestamp === 'number' && m.gameEndTimestamp > 0
    );
    if (matchesWithEnd.length === 0) return;

    const matchOverrides: Record<string, string> = {};
    const claimedMatches = new Set<string>();
    for (const vod of vods) {
      if (vod.matchId) {
        claimedMatches.add(vod.matchId);
      }
    }

    for (const vod of vods) {
      if (vod.matchId || vod.isClip) continue;
      const candidate = matchesWithEnd.find((m) => {
        if (claimedMatches.has(m.id)) return false;
        const endTs = m.gameEndTimestamp as number;
        const timeDiff = vod.createdAt - endTs;
        const closeInTime = timeDiff >= -45_000 && timeDiff <= 150_000;
        const closeDuration =
          vod.durationSec > 0 && m.durationSeconds > 0
            ? Math.abs(vod.durationSec - m.durationSeconds) <= 120
            : true;
        return closeInTime && closeDuration;
      });
      if (candidate) {
        matchOverrides[vod.id] = candidate.id;
        claimedMatches.add(candidate.id);
      }
    }

    const entries = Object.entries(matchOverrides);
    if (entries.length === 0) return;

    const nativeEntries = entries.filter(([vid]) => vid.startsWith('native:'));
    const idbEntries = entries.filter(([vid]) => !vid.startsWith('native:'));

    if (nativeEntries.length > 0) {
      setNativeVodOverrides((prev) => {
        const next = { ...prev };
        for (const [vid, mid] of nativeEntries) {
          next[vid] = { ...next[vid], matchId: mid };
        }
        return next;
      });
    }
    if (idbEntries.length > 0) {
      setIdbVods((prev) =>
        prev.map((v) => {
          const mid = matchOverrides[v.id];
          if (!mid) return v;
          const updated = { ...v, matchId: mid };
          void updateVodMeta(updated).catch(() => {});
          return updated;
        })
      );
    }
    setFetchedMatches((prev) =>
      prev.map((m) => {
        const found = entries.find(([, mid]) => mid === m.id);
        return found && !m.vodId ? { ...m, vodId: found[0] } : m;
      })
    );
  }, [vods, fetchedMatches]);

  // Sync user's autoRecord toggle to the backend
  useEffect(() => {
    apiFetch('/api/recorder/auto-record', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: Boolean(settings.autoRecord) }),
    })
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as ObsStatusSnapshot;
        setObsStatus(data);
      })
      .catch(() => {
        // Ignore when backend offline
      });
  }, [settings.autoRecord]);

  // Sync native capture preferences (resolution, fps, encoder, mic, replay buffer, autoClipKills) to desktop OBS engine
  useEffect(() => {
    if (!desktopConfig?.isTauri && !obsStatus?.available) return;
    apiFetch('/api/recorder/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        resolution: settings.resolution,
        fps: settings.fps,
        encoder: settings.encoder,
        captureMic: settings.captureMic,
        replayBufferSec: settings.replayBufferSec,
        autoClipKills: settings.autoClipKills,
        outputDir: settings.obsOutputDir || desktopConfig?.obsOutputDir || undefined,
      }),
    })
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as ObsStatusSnapshot;
        setObsStatus(data);
      })
      .catch(() => {});
  }, [
    desktopConfig?.isTauri,
    desktopConfig?.obsOutputDir,
    obsStatus?.available,
    settings.resolution,
    settings.fps,
    settings.encoder,
    settings.captureMic,
    settings.replayBufferSec,
    settings.autoClipKills,
    settings.obsOutputDir,
  ]);

  const mergeParsedMatch = useCallback(
    (parsed: ParsedRiotMatch, announce: boolean) => {
      const adapted = adaptParsedRiotMatch(parsed);
      setFetchedMatches((prev) => {
        const filtered = prev.filter((m) => m.id !== adapted.id);
        return [adapted, ...filtered];
      });
      if (announce) {
        showToast(
          `Imported ${parsed.championName} (${parsed.totalCs} CS · ${parsed.csPerMin}/min) from Riot API`
        );
      }
      return adapted;
    },
    [showToast]
  );

  // Poll Express backend Riot worker status
  useEffect(() => {
    let active = true;
    const poll = async () => {
      try {
        const res = await apiFetch('/api/worker/status');
        if (!res.ok) return;
        const data = (await res.json()) as WorkerStatus;
        if (!active) return;
        setWorkerStatus(data);
        if (
          data.latestParsedMatch &&
          data.latestParsedMatch.matchId !== lastImportedMatchIdRef.current
        ) {
          lastImportedMatchIdRef.current = data.latestParsedMatch.matchId;
          mergeParsedMatch(data.latestParsedMatch, false);
          if (desktopConfig?.isTauri || obsStatus?.available) {
            const targetDir = settings.obsOutputDir || desktopConfig?.obsOutputDir || '';
            void apiFetch(
              `/api/recorder/obs-files${targetDir.trim() ? `?dir=${encodeURIComponent(targetDir.trim())}` : ''}`
            )
              .then(async (r) => {
                if (!r.ok) return;
                const scanned = (await r.json()) as { files?: ObsRecordingFile[] };
                if (Array.isArray(scanned.files)) setObsFiles(scanned.files);
              })
              .catch(() => {});
          }
        }
      } catch {
        // Backend offline
      }
    };
    void poll();
    const id = window.setInterval(() => {
      void poll();
    }, 5000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [
    mergeParsedMatch,
    desktopConfig?.isTauri,
    desktopConfig?.obsOutputDir,
    obsStatus?.available,
    settings.obsOutputDir,
  ]);

  const handleToggleWorker = useCallback(async () => {
    const nextEnabled = !(workerStatus?.running ?? false);
    try {
      const res = await apiFetch('/api/worker/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as WorkerStatus;
      setWorkerStatus(data);
      showToast(
        data.running
          ? 'Riot Live Client detector enabled (polling 127.0.0.1:2999)'
          : 'Riot Live Client detector paused'
      );
    } catch {
      showToast('Could not reach backend server to toggle worker.');
    }
  }, [workerStatus?.running, showToast]);

  const handleFetchLatestMatch = useCallback(
    async (rawRiotId: string, count = 20) => {
      const cleaned = rawRiotId.trim();
      if (!cleaned.includes('#')) {
        setLookupError('Enter a full Riot ID including tag line (example: YourName#NA1).');
        return;
      }
      setLookupLoading(true);
      setLookupError(null);
      try {
        const res = await apiFetch('/api/riot/recent-matches', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ riotId: cleaned, count }),
        });
        const data = (await res.json()) as {
          matches?: ParsedRiotMatch[];
          profile?: RiotSummonerProfile | null;
          error?: string;
        };
        if (!res.ok || !Array.isArray(data.matches) || data.matches.length === 0) {
          setLookupError(data.error || 'Could not fetch recent matches from Riot API.');
          return;
        }

        if (data.profile) {
          setSummonerProfile(data.profile);
          setLinkedRiotId(`${data.profile.gameName}#${data.profile.tagLine}`);
        } else {
          setLinkedRiotId(cleaned);
        }

        const adaptedList = data.matches.map((p) => adaptParsedRiotMatch(p));
        setFetchedMatches((prev) => {
          const incomingIds = new Set(adaptedList.map((m) => m.id));
          return [...adaptedList, ...prev.filter((m) => !incomingIds.has(m.id))];
        });

        lastImportedMatchIdRef.current = data.matches[0].matchId;
        setSelectedMatchId(adaptedList[0].id);
        showToast(
          `Synced ${adaptedList.length} recent ${adaptedList.length === 1 ? 'match' : 'matches'} for ${cleaned}`
        );
      } catch {
        setLookupError('Could not reach the backend server. Confirm the Express server is running.');
      } finally {
        setLookupLoading(false);
      }
    },
    [showToast]
  );

  const handleUnlinkRiotAccount = useCallback(() => {
    setSummonerProfile(null);
    setLinkedRiotId(null);
    setLookupError(null);
    showToast('Riot account unlinked');
  }, [showToast]);

  const handleSyncLinkedAccount = useCallback(async () => {
    const target = summonerProfile
      ? `${summonerProfile.gameName}#${summonerProfile.tagLine}`
      : linkedRiotId;
    if (!target) return;
    await handleFetchLatestMatch(target, 20);
  }, [summonerProfile, linkedRiotId, handleFetchLatestMatch]);

  // Auto-sync once on launch when Riot ID is linked and API key is configured
  useEffect(() => {
    if (autoSyncedLaunchRef.current) return;
    if (!settings.autoSyncOnLaunch) return;
    if (!workerStatus?.apiKeyConfigured) return;
    const target = summonerProfile
      ? `${summonerProfile.gameName}#${summonerProfile.tagLine}`
      : linkedRiotId;
    if (!target) return;
    autoSyncedLaunchRef.current = true;
    void handleFetchLatestMatch(target, 20);
  }, [
    settings.autoSyncOnLaunch,
    workerStatus?.apiKeyConfigured,
    summonerProfile,
    linkedRiotId,
    handleFetchLatestMatch,
  ]);

  // Storage cap enforcement helper (IndexedDB + native OBS disk folder)
  const runStorageCleanup = useCallback(
    async (capGb: number, silentIfNone = false) => {
      let totalRemoved = 0;
      let totalFreed = 0;
      try {
        const res = await enforceStorageCap(capGb);
        if (res.removedIds.length > 0) {
          totalRemoved += res.removedIds.length;
          totalFreed += res.freedBytes;
          const removedSet = new Set(res.removedIds);
          setIdbVods((prev) => prev.filter((v) => !removedSet.has(v.id)));
          setActiveVodId((curr) => (curr && removedSet.has(curr) ? null : curr));
        }

        if ((desktopConfig?.isTauri || obsStatus?.available) && capGb > 0) {
          const targetDir = settings.obsOutputDir || desktopConfig?.obsOutputDir || '';
          const pinnedNames = nativeVods
            .filter((v) => v.pinned && v.nativeFileName)
            .map((v) => v.nativeFileName as string);
          const nativeRes = await apiFetch('/api/recorder/cleanup', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              capGb,
              pinnedNames,
              dir: targetDir.trim() || undefined,
            }),
          });
          if (nativeRes.ok) {
            const c = (await nativeRes.json()) as { removed?: number; freedBytes?: number };
            if (c.removed && c.removed > 0) {
              totalRemoved += c.removed;
              totalFreed += c.freedBytes ?? 0;
              const qs = targetDir.trim() ? `?dir=${encodeURIComponent(targetDir.trim())}` : '';
              const rescan = await apiFetch(`/api/recorder/obs-files${qs}`);
              if (rescan.ok) {
                const d = (await rescan.json()) as { files?: ObsRecordingFile[] };
                if (Array.isArray(d.files)) setObsFiles(d.files);
              }
            }
          }
        }

        if (totalRemoved > 0) {
          showToast(
            `Auto-cleanup removed ${totalRemoved} oldest unpinned ${
              totalRemoved === 1 ? 'recording' : 'recordings'
            } (${formatBytes(totalFreed)} freed)`
          );
        } else if (!silentIfNone) {
          showToast('Storage is already within your cap.');
        }
      } catch {
        // Ignore storage errors
      }
    },
    [
      desktopConfig?.isTauri,
      desktopConfig?.obsOutputDir,
      obsStatus?.available,
      settings.obsOutputDir,
      nativeVods,
      showToast,
    ]
  );

  // Elapsed recording timer
  useEffect(() => {
    recordingSecondsRef.current = recordingSeconds;
  }, [recordingSeconds]);

  useEffect(() => {
    if (!isRecording) return;
    const id = window.setInterval(() => {
      setRecordingSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [isRecording]);

  const handleSaveRiotApiKey = useCallback(
    async (apiKey: string): Promise<boolean> => {
      setSavingApiKey(true);
      try {
        const res = await apiFetch('/api/config/riot-key', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ apiKey }),
        });
        const data = (await res.json()) as { ok?: boolean; apiKeyConfigured?: boolean; error?: string };
        if (!res.ok || !data.ok) {
          showToast(data.error || 'Could not save Riot API key.');
          return false;
        }
        setWorkerStatus((prev) => (prev ? { ...prev, apiKeyConfigured: true } : prev));
        setDesktopConfig((prev) => (prev ? { ...prev, apiKeyConfigured: true } : prev));
        showToast('Riot API key saved securely');
        return true;
      } catch {
        showToast('Could not reach local backend to save key.');
        return false;
      } finally {
        setSavingApiKey(false);
      }
    },
    [showToast]
  );

  const handleUpdateDesktopSettings = useCallback(
    async (patch: {
      obsOutputDir?: string;
      autostartEnabled?: boolean;
      globalHotkeysEnabled?: boolean;
      hotkeyRecord?: string;
      hotkeyBookmark?: string;
      overlayEnabled?: boolean;
    }) => {
      try {
        const res = await apiFetch('/api/desktop/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        });
        if (!res.ok) return;
        const data = (await res.json()) as DesktopConfigStatus;
        setDesktopConfig(data);
      } catch {
        // Ignore when offline
      }
    },
    []
  );

  const showBrowserOverlayBanner = useCallback(
    (title: string, subtitle: string, durationMs = 4500) => {
      setBrowserOverlay({
        visible: true,
        seq: Date.now(),
        kind: 'recording',
        title,
        subtitle,
        hotkeyRecord: settings.hotkeyRecord,
        hotkeyBookmark: settings.hotkeyBookmark,
        durationMs,
      });
    },
    [settings.hotkeyRecord, settings.hotkeyBookmark]
  );

  const handleTestOverlay = useCallback(async () => {
    if (desktopConfig?.isTauri) {
      try {
        const res = await apiFetch('/api/desktop/overlay', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            kind: 'recording',
            title: 'Recording Match',
            subtitle: 'Overlay active — click-through & non-focusing',
            durationMs: 4500,
            force: true,
          }),
        });
        if (res.ok) {
          showToast('Displayed 4.5s recording overlay at top-center of screen');
          return;
        }
      } catch {
        // Fall through to browser banner fallback
      }
    }
    showBrowserOverlayBanner(
      'Recording Match',
      'Preview overlay — pops over League on record start'
    );
  }, [desktopConfig?.isTauri, showBrowserOverlayBanner, showToast]);

  const handleScanObsFolder = useCallback(async (dir: string) => {
    setObsFilesLoading(true);
    setObsFilesError(null);
    try {
      const qs = dir.trim() ? `?dir=${encodeURIComponent(dir.trim())}` : '';
      const res = await apiFetch(`/api/recorder/obs-files${qs}`);
      const data = (await res.json()) as {
        dir?: string;
        exists?: boolean;
        files?: ObsRecordingFile[];
        error?: string;
      };
      if (!res.ok) {
        setObsFilesError(data.error || 'Could not scan OBS output folder.');
        setObsFiles([]);
        return;
      }
      if (!data.exists) {
        setObsFilesError(`Folder not found: ${data.dir || dir}`);
        setObsFiles([]);
        return;
      }
      const list = data.files ?? [];
      setObsFiles(list);
      if (list.length === 0) {
        setObsFilesError('No video files (.mp4, .mkv, .webm, .mov) found in that folder.');
      }
    } catch {
      setObsFilesError('Could not reach local backend to scan OBS folder.');
      setObsFiles([]);
    } finally {
      setObsFilesLoading(false);
    }
  }, []);

  // Automatically load native PC recordings on desktop launch
  useEffect(() => {
    if (autoScannedNativeRef.current) return;
    if (!desktopConfig?.isTauri && !obsStatus?.available) return;
    autoScannedNativeRef.current = true;
    const targetDir = settings.obsOutputDir || desktopConfig?.obsOutputDir || '';
    void handleScanObsFolder(targetDir);
  }, [
    desktopConfig?.isTauri,
    desktopConfig?.obsOutputDir,
    obsStatus?.available,
    settings.obsOutputDir,
    handleScanObsFolder,
  ]);

  const handleSaveImportedBlob = useCallback(
    async (title: string, blob: Blob, createdAt = Date.now()) => {
      const id = `vod_${createdAt}`;
      const meta: LocalVodMeta = {
        id,
        title,
        createdAt,
        durationSec: 0,
        sizeBytes: blob.size,
        mimeType: blob.type || 'video/mp4',
        resolution: settings.resolution,
        fps: settings.fps,
      };
      await saveVod(meta, blob);
      setIdbVods((prev) => [meta, ...prev]);
      setActiveVodId(id);
      await runStorageCleanup(settings.storageCapGb, true);
      showToast(`Imported "${title}" to Local Recordings`);
    },
    [settings.resolution, settings.fps, settings.storageCapGb, runStorageCleanup, showToast]
  );

  const handleLaunchObsEngine = useCallback(async () => {
    showToast('Starting native OBS recording engine…');
    try {
      const res = await apiFetch('/api/recorder/engine/launch', { method: 'POST' });
      if (res.ok) {
        const st = (await res.json()) as ObsStatusSnapshot;
        setObsStatus(st);
        if (st.available) {
          showToast('Native OBS engine is active in the background');
        } else {
          showToast(st.message || 'Engine started — retrying connection shortly');
        }
      }
    } catch {
      showToast('Could not launch native OBS engine.');
    }
  }, [showToast]);

  const handleInstallObsEngine = useCallback(async () => {
    showToast('Downloading portable OBS core into AppData (takes ~15-30s)…');
    void refreshObsStatus();
    try {
      const res = await apiFetch('/api/recorder/engine/bootstrap', { method: 'POST' });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        status?: ObsStatusSnapshot;
      };
      if (data.status) setObsStatus(data.status);
      if (res.ok && data.ok) {
        showToast('Headless OBS engine installed and ready!');
      } else {
        showToast(data.error || 'Engine installation failed.');
      }
    } catch {
      showToast('Could not reach local installer endpoint.');
    }
  }, [refreshObsStatus, showToast]);

  const handleStartReplayBuffer = useCallback(async () => {
    try {
      const res = await apiFetch('/api/recorder/replay-buffer/start', { method: 'POST' });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        status?: ObsStatusSnapshot;
      };
      if (data.status) setObsStatus(data.status);
      if (res.ok && data.ok) {
        showToast(
          `Instant ${settings.replayBufferSec}s Replay Buffer armed (${settings.hotkeyBookmark} to clip)`
        );
      } else {
        showToast(data.error || 'Could not start Replay Buffer.');
      }
    } catch {
      showToast('Could not reach native recording engine.');
    }
  }, [settings.replayBufferSec, settings.hotkeyBookmark, showToast]);

  const handleSaveReplayClip = useCallback(async () => {
    try {
      const res = await apiFetch('/api/recorder/replay-buffer/save', { method: 'POST' });
      const data = (await res.json()) as {
        ok?: boolean;
        clipPath?: string | null;
        error?: string;
        status?: ObsStatusSnapshot;
      };
      if (data.status) setObsStatus(data.status);
      if (res.ok && data.ok) {
        playBookmarkCue(settings.soundCuesEnabled);
        const targetDir = settings.obsOutputDir || desktopConfig?.obsOutputDir || '';
        void handleScanObsFolder(targetDir);
        showToast(
          `Saved ${settings.replayBufferSec}s highlight clip (${settings.hotkeyBookmark})`
        );
      } else {
        showToast(data.error || 'Could not save instant replay clip.');
      }
    } catch {
      showToast('Could not reach native recording engine.');
    }
  }, [
    settings.replayBufferSec,
    settings.hotkeyBookmark,
    settings.soundCuesEnabled,
    settings.obsOutputDir,
    desktopConfig?.obsOutputDir,
    handleScanObsFolder,
    showToast,
  ]);

  const handleFetchDiagnostics = useCallback(async () => {
    try {
      const res = await apiFetch('/api/recorder/diagnostics');
      if (!res.ok) return;
      const data = (await res.json()) as ObsCaptureDiagnostics;
      setDiagnostics(data);
    } catch {
      // Ignore diagnostics failure
    }
  }, []);

  const handleRunTestCapture = useCallback(async () => {
    setTestingCapture(true);
    setTestClipStreamUrl(null);
    showToast('Recording a 5-second test clip…');
    try {
      const res = await apiFetch('/api/recorder/test', { method: 'POST' });
      const data = (await res.json()) as {
        ok?: boolean;
        fileName?: string | null;
        status?: ObsStatusSnapshot;
        error?: string;
      };
      if (data.status) setObsStatus(data.status);
      if (!res.ok || !data.ok) {
        showToast(data.error || '5-second test capture failed.');
        return;
      }
      const targetDir = settings.obsOutputDir || desktopConfig?.obsOutputDir || '';
      await handleScanObsFolder(targetDir);
      if (data.fileName) {
        const params = new URLSearchParams({ name: data.fileName });
        if (targetDir.trim()) params.set('dir', targetDir.trim());
        setTestClipStreamUrl(getStreamUrl(`/api/recorder/obs-file?${params.toString()}`));
      }
      void handleFetchDiagnostics();
      showToast('5-second capture test saved! Preview below.');
    } catch {
      showToast('Could not reach native recording engine.');
    } finally {
      setTestingCapture(false);
    }
  }, [
    settings.obsOutputDir,
    desktopConfig?.obsOutputDir,
    handleScanObsFolder,
    handleFetchDiagnostics,
    showToast,
  ]);

  const handleDetectRiotClient = useCallback(async (): Promise<string | null> => {
    setDetectingClient(true);
    setLookupError(null);
    try {
      const res = await apiFetch('/api/riot/detect-client');
      const data = (await res.json()) as {
        ok?: boolean;
        riotId?: { full?: string };
        error?: string;
      };
      if (!res.ok || !data.ok || !data.riotId?.full) {
        const msg =
          data.error ||
          'No running League Client detected. Open League or enter your Riot ID manually.';
        setLookupError(msg);
        showToast(msg);
        return null;
      }
      showToast(`Detected signed-in Riot ID: ${data.riotId.full}`);
      return data.riotId.full;
    } catch {
      showToast('Could not reach backend to detect League Client.');
      return null;
    } finally {
      setDetectingClient(false);
    }
  }, [showToast]);

  const handleOpenObsFolder = useCallback(
    (nativeFileName?: string) => {
      const targetDir = settings.obsOutputDir || desktopConfig?.obsOutputDir || '';
      void apiFetch('/api/recorder/obs-file/open-folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: nativeFileName || undefined,
          dir: targetDir.trim() || undefined,
        }),
      }).catch(() => showToast('Could not open recordings folder.'));
    },
    [settings.obsOutputDir, desktopConfig?.obsOutputDir, showToast]
  );

  const handleAutoClipMatch = useCallback(
    async (match: MatchRecord, vod: LocalVodMeta) => {
      if (!vod.nativeFileName) {
        showToast('Auto-clipping requires a native OBS recording file.');
        return;
      }
      setAutoClipping(true);
      try {
        const targetDir = settings.obsOutputDir || desktopConfig?.obsOutputDir || '';
        const allowedCats = new Set(['kills', 'baron', 'dragon', 'herald', 'grubs']);
        const events = match.events
          .filter((e) => allowedCats.has(e.category))
          .map((e) => ({
            id: e.id,
            timestampMs: Math.round(e.seconds * 1000),
            seconds: e.seconds,
            category: e.category,
            shortLabel: e.shortLabel,
            label: e.label,
          }));
        if (events.length === 0) {
          showToast('No kills or major objectives found on this match timeline.');
          return;
        }
        const res = await apiFetch('/api/recorder/auto-clips', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sourceName: vod.nativeFileName,
            champion: match.champion,
            events,
            dir: targetDir.trim() || undefined,
          }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          count?: number;
          error?: string;
        };
        if (!res.ok || !data.ok) {
          showToast(data.error || 'Could not auto-clip highlights.');
          return;
        }
        await handleScanObsFolder(targetDir);
        const count = data.count ?? 0;
        showToast(
          count > 0
            ? `Extracted ${count} MP4 highlight ${count === 1 ? 'clip' : 'clips'} to Clips/`
            : 'No clips extracted (timestamps outside recording range).'
        );
      } catch {
        showToast('Could not reach backend to extract clips.');
      } finally {
        setAutoClipping(false);
      }
    },
    [settings.obsOutputDir, desktopConfig?.obsOutputDir, handleScanObsFolder, showToast]
  );

  const handleExportNativeClip = useCallback(
    async (vod: LocalVodMeta, startSec: number, endSec: number, title: string) => {
      if (!vod.nativeFileName) return;
      setExportingClip(true);
      try {
        const targetDir = settings.obsOutputDir || desktopConfig?.obsOutputDir || '';
        const res = await apiFetch('/api/recorder/clip-export', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sourceName: vod.nativeFileName,
            startSec,
            endSec,
            title,
            dir: targetDir || undefined,
          }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          clipPath?: string;
          error?: string;
        };
        if (!res.ok || !data.ok) {
          showToast(data.error || 'Could not export trimmed clip.');
          return;
        }
        await handleScanObsFolder(targetDir);
        showToast('Saved trimmed MP4 highlight to Clips/ folder');
      } catch {
        showToast('Could not export trimmed clip.');
      } finally {
        setExportingClip(false);
      }
    },
    [settings.obsOutputDir, desktopConfig?.obsOutputDir, handleScanObsFolder, showToast]
  );

  const handleImportObsFile = useCallback(
    async (file: ObsRecordingFile, dir: string) => {
      setImportingObsFile(file.name);
      try {
        const params = new URLSearchParams({ name: file.name });
        if (dir.trim()) params.set('dir', dir.trim());
        const res = await apiFetch(`/api/recorder/obs-file?${params.toString()}`);
        if (!res.ok) {
          showToast(`Could not import ${file.name}.`);
          return;
        }
        const blob = await res.blob();
        await handleSaveImportedBlob(file.name.replace(/\.[^.]+$/, ''), blob, file.modifiedAt || Date.now());
      } catch {
        showToast(`Failed to import ${file.name}.`);
      } finally {
        setImportingObsFile(null);
      }
    },
    [handleSaveImportedBlob, showToast]
  );

  const handleImportVideoFile = useCallback(
    (file: File) => {
      void handleSaveImportedBlob(
        file.name.replace(/\.[^.]+$/, '') || 'Imported Video',
        file,
        file.lastModified || Date.now()
      ).catch(() => {
        showToast('Could not save video file into browser storage.');
      });
    },
    [handleSaveImportedBlob, showToast]
  );

  const handleTogglePinVod = useCallback(
    (vodId: string) => {
      const target = vods.find((v) => v.id === vodId);
      if (!target) return;
      const nextPinned = !target.pinned;
      if (target.nativeFileName) {
        setNativeVodOverrides((prev) => ({
          ...prev,
          [vodId]: { ...prev[vodId], pinned: nextPinned },
        }));
        showToast(
          nextPinned
            ? 'Recording pinned'
            : 'Recording unpinned'
        );
        return;
      }
      const next: LocalVodMeta = { ...target, pinned: nextPinned };
      void updateVodMeta(next)
        .then(() => {
          setIdbVods((prev) => prev.map((v) => (v.id === vodId ? next : v)));
          showToast(
            next.pinned
              ? 'Recording pinned (protected from auto-cleanup)'
              : 'Recording unpinned'
          );
        })
        .catch(() => showToast('Could not update pin state.'));
    },
    [vods, showToast]
  );

  const handleAddVodBookmark = useCallback(
    (vodId: string, seconds: number) => {
      const target = vods.find((v) => v.id === vodId);
      if (!target) return;
      const clamped = Math.max(0, Math.round(seconds));
      const existing = target.bookmarks ?? [];
      if (existing.includes(clamped)) {
        showToast('Bookmark already exists at that timestamp');
        return;
      }
      const nextBookmarks = [...existing, clamped].sort((a, b) => a - b);
      if (target.nativeFileName) {
        setNativeVodOverrides((prev) => ({
          ...prev,
          [vodId]: { ...prev[vodId], bookmarks: nextBookmarks },
        }));
        const mm = String(Math.floor(clamped / 60)).padStart(2, '0');
        const ss = String(clamped % 60).padStart(2, '0');
        showToast(`Highlight bookmarked at ${mm}:${ss} (${settings.hotkeyBookmark})`);
        return;
      }
      const next: LocalVodMeta = {
        ...target,
        bookmarks: nextBookmarks,
      };
      void updateVodMeta(next)
        .then(() => {
          setIdbVods((prev) => prev.map((v) => (v.id === vodId ? next : v)));
          const mm = String(Math.floor(clamped / 60)).padStart(2, '0');
          const ss = String(clamped % 60).padStart(2, '0');
          showToast(`Highlight bookmarked at ${mm}:${ss} (${settings.hotkeyBookmark})`);
        })
        .catch(() => showToast('Could not save bookmark.'));
    },
    [vods, settings.hotkeyBookmark, showToast]
  );

  const handleUpdateVodSync = useCallback(
    (
      vodId: string,
      syncOffsetSec: number | undefined,
      syncSource: SyncSource,
      silent = false
    ) => {
      const target = vods.find((v) => v.id === vodId);
      if (!target) return;
      const cleanOffset =
        typeof syncOffsetSec === 'number' && Number.isFinite(syncOffsetSec)
          ? Math.round(syncOffsetSec * 100) / 100
          : undefined;

      if (target.nativeFileName) {
        setNativeVodOverrides((prev) => ({
          ...prev,
          [vodId]: {
            ...prev[vodId],
            syncOffsetSec: cleanOffset,
            syncSource,
          },
        }));
        const targetDir = settings.obsOutputDir || desktopConfig?.obsOutputDir || '';
        if (typeof cleanOffset === 'number') {
          void apiFetch('/api/recorder/obs-file/sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: target.nativeFileName,
              syncOffsetSec: cleanOffset,
              syncSource,
              matchId: target.matchId,
              dir: targetDir.trim() || undefined,
            }),
          }).catch(() => {
            // Keep local override even if backend route is unavailable
          });
        }
        if (!silent) {
          showToast(
            typeof cleanOffset === 'number'
              ? `Timeline synced (${formatSignedOffset(cleanOffset)})`
              : 'Reset timeline sync to automatic detection'
          );
        }
        return;
      }

      const updated: LocalVodMeta = {
        ...target,
        syncOffsetSec: cleanOffset,
        syncSource,
      };
      void updateVodMeta(updated)
        .then(() => {
          setIdbVods((prev) => prev.map((v) => (v.id === vodId ? updated : v)));
          if (!silent) {
            showToast(
              typeof cleanOffset === 'number'
                ? `Timeline synced (${formatSignedOffset(cleanOffset)})`
                : 'Reset timeline sync to automatic detection'
            );
          }
        })
        .catch(() => {
          if (!silent) showToast('Could not save timeline calibration.');
        });
    },
    [vods, settings.obsOutputDir, desktopConfig?.obsOutputDir, showToast]
  );

  const handleBookmarkHotkey = useCallback(() => {
    if (obsStatus?.available && obsStatus.replayBufferActive) {
      void handleSaveReplayClip();
      return;
    }
    if (isRecording) {
      const sec = Math.max(0, recordingSecondsRef.current);
      liveBookmarksRef.current = [...liveBookmarksRef.current, sec];
      playBookmarkCue(settings.soundCuesEnabled);
      const mm = String(Math.floor(sec / 60)).padStart(2, '0');
      const ss = String(sec % 60).padStart(2, '0');
      showToast(`Live highlight marked at ${mm}:${ss} (${settings.hotkeyBookmark})`);
      return;
    }
    showToast(
      `Start recording (${settings.hotkeyRecord}) or press Bookmark inside Replay before using ${settings.hotkeyBookmark}`
    );
  }, [
    obsStatus?.available,
    obsStatus?.replayBufferActive,
    handleSaveReplayClip,
    isRecording,
    settings.soundCuesEnabled,
    settings.hotkeyRecord,
    settings.hotkeyBookmark,
    showToast,
  ]);

  const handleToggleRecording = useCallback(() => {
    // 1. Native Windows OBS Fork / Sidecar Recording Engine (primary path on Windows)
    if (obsStatus?.available) {
      if (obsStatus.recording || isRecording) {
        void apiFetch('/api/recorder/stop', { method: 'POST' })
          .then(async (res) => {
            const data = (await res.json()) as {
              ok?: boolean;
              status?: ObsStatusSnapshot;
              error?: string;
            };
            if (data.status) setObsStatus(data.status);
            setIsRecording(false);
            setRecordingSeconds(0);
            if (res.ok && data.ok) {
              playRecordStopCue(settings.soundCuesEnabled);
              const targetDir = settings.obsOutputDir || desktopConfig?.obsOutputDir || '';
              await handleScanObsFolder(targetDir);
              showToast('Match recording saved locally');
            } else {
              showToast(data.error || 'Could not stop OBS recording.');
            }
          })
          .catch(() => showToast('Could not reach native OBS recording engine.'));
      } else {
        void apiFetch('/api/recorder/start', { method: 'POST' })
          .then(async (res) => {
            const data = (await res.json()) as {
              ok?: boolean;
              status?: ObsStatusSnapshot;
              error?: string;
            };
            if (data.status) setObsStatus(data.status);
            if (res.ok && data.ok) {
              playRecordStartCue(settings.soundCuesEnabled);
              liveBookmarksRef.current = [];
              setRecordingSeconds(0);
              setIsRecording(true);
              showToast(
                `Native OBS recording started in background (${settings.hotkeyRecord} stop · ${settings.hotkeyBookmark} clip)`
              );
            } else {
              showToast(data.error || 'Could not start OBS recording.');
            }
          })
          .catch(() => showToast('Could not reach native OBS recording engine.'));
      }
      return;
    }

    // 2. Inside Windows desktop .exe: never invoke browser getDisplayMedia popup!
    if (desktopConfig?.isTauri) {
      if (obsStatus?.engineInstalled) {
        showToast('Starting native OBS engine…');
        void apiFetch('/api/recorder/engine/launch', { method: 'POST' })
          .then(async (res) => {
            const st = res.ok ? ((await res.json()) as ObsStatusSnapshot) : null;
            if (st) setObsStatus(st);
            if (st?.available) {
              const startRes = await apiFetch('/api/recorder/start', { method: 'POST' });
              const startData = (await startRes.json()) as {
                ok?: boolean;
                status?: ObsStatusSnapshot;
                error?: string;
              };
              if (startData.status) setObsStatus(startData.status);
              if (startRes.ok && startData.ok) {
                playRecordStartCue(settings.soundCuesEnabled);
                setRecordingSeconds(0);
                setIsRecording(true);
                showToast('Native OBS recording started in background');
              }
            } else {
              showToast(
                `OBS engine launched — press ${settings.hotkeyRecord} again in a moment to record.`
              );
            }
          })
          .catch(() => showToast('Could not start native OBS engine.'));
      } else {
        setSettingsRequestedTab('recording');
        setActiveView('settings');
        showToast('Click "Install Engine" in Recording Settings for native PC capture');
      }
      return;
    }

    // 3. Browser preview fallback (Chrome / Edge / Web preview only)
    if (activeCaptureRef.current) {
      activeCaptureRef.current.stop();
      return;
    }

    const resolution = settings.resolution;
    const fps = settings.fps;
    const targetMatchId = selectedMatchId || undefined;

    void startScreenCapture({
      resolution,
      fps,
      onData: (bytes) => {
        setLiveCaptureBytes(bytes);
      },
      onEnded: (result) => {
        activeCaptureRef.current = null;
        setIsRecording(false);
        setRecordingSeconds(0);
        setLiveCaptureBytes(0);

        if (result.sizeBytes === 0) {
          showToast('Recording ended without video frames.');
          return;
        }

        const now = Date.now();
        const labelTime = new Date(now).toLocaleTimeString(undefined, {
          hour: '2-digit',
          minute: '2-digit',
        });
        const id = `vod_${now}`;
        const capturedBookmarks = [...liveBookmarksRef.current];
        liveBookmarksRef.current = [];
        const meta: LocalVodMeta = {
          id,
          title: `Gameplay Capture ${labelTime}`,
          createdAt: now,
          durationSec: result.durationSec,
          sizeBytes: result.sizeBytes,
          mimeType: result.mimeType,
          resolution,
          fps,
          matchId: targetMatchId,
          bookmarks: capturedBookmarks.length > 0 ? capturedBookmarks : undefined,
          recordingStartMs: Math.round(now - result.durationSec * 1000),
        };

        void saveVod(meta, result.blob)
          .then(async () => {
            playRecordStopCue(settings.soundCuesEnabled);
            setIdbVods((prev) => [meta, ...prev]);
            setActiveVodId(id);
            if (targetMatchId) {
              setFetchedMatches((prev) =>
                prev.map((m) => (m.id === targetMatchId ? { ...m, vodId: id } : m))
              );
            }
            showToast('Recording saved locally');
            await runStorageCleanup(settings.storageCapGb, true);
          })
          .catch(() => {
            showToast('Could not save recording to browser storage.');
          });
      },
      onError: (message) => {
        activeCaptureRef.current = null;
        setIsRecording(false);
        setRecordingSeconds(0);
        setLiveCaptureBytes(0);
        showToast(message);
      },
    }).then((session) => {
      if (!session) return;
      playRecordStartCue(settings.soundCuesEnabled);
      activeCaptureRef.current = session;
      liveBookmarksRef.current = [];
      setRecordingSeconds(0);
      setLiveCaptureBytes(0);
      setIsRecording(true);
      if (settings.recordingOverlayEnabled) {
        showBrowserOverlayBanner(
          'Recording Started',
          'Capturing browser screen preview'
        );
      }
      showToast(
        `Browser preview recording started (${settings.hotkeyRecord} stop · ${settings.hotkeyBookmark} bookmark)`
      );
    });
  }, [
    obsStatus?.available,
    obsStatus?.recording,
    obsStatus?.engineInstalled,
    desktopConfig?.isTauri,
    desktopConfig?.obsOutputDir,
    isRecording,
    settings.resolution,
    settings.fps,
    settings.storageCapGb,
    settings.obsOutputDir,
    settings.soundCuesEnabled,
    settings.recordingOverlayEnabled,
    settings.hotkeyRecord,
    settings.hotkeyBookmark,
    selectedMatchId,
    handleScanObsFolder,
    runStorageCleanup,
    showBrowserOverlayBanner,
    showToast,
  ]);

  // Automatically start/stop recording when entering or leaving a League match
  useEffect(() => {
    const nextState = workerStatus?.state ?? 'IDLE';
    const prevState = lastWorkerStateRef.current;
    lastWorkerStateRef.current = nextState;

    if (!settings.autoRecord) return;

    if (prevState !== 'IN_GAME' && nextState === 'IN_GAME') {
      if (obsStatus?.available) {
        showToast('League game detected — Native OBS auto-recording active');
      } else if (desktopConfig?.isTauri) {
        if (obsStatus?.engineInstalled) {
          showToast('League game detected — launching OBS background capture');
        }
      } else {
        showToast(
          'League game detected — use the Windows desktop app for zero-overhead background capture'
        );
      }
    } else if (prevState === 'IN_GAME' && nextState !== 'IN_GAME') {
      if (activeCaptureRef.current) {
        activeCaptureRef.current.stop();
        showToast('League game ended — saving local recording…');
      } else if (obsStatus?.available) {
        const targetDir = settings.obsOutputDir || desktopConfig?.obsOutputDir || '';
        window.setTimeout(() => {
          void handleScanObsFolder(targetDir);
        }, 2500);
      }
    }
  }, [
    workerStatus?.state,
    settings.autoRecord,
    obsStatus?.available,
    obsStatus?.engineInstalled,
    desktopConfig?.isTauri,
    desktopConfig?.obsOutputDir,
    settings.obsOutputDir,
    handleScanObsFolder,
    showToast,
  ]);

  // Window custom hotkeys + Tauri global fullscreen shortcut event drain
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
      if (matchesHotkeyEvent(e, settings.hotkeyRecord)) {
        e.preventDefault();
        handleToggleRecording();
      } else if (matchesHotkeyEvent(e, settings.hotkeyBookmark)) {
        e.preventDefault();
        handleBookmarkHotkey();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [settings.hotkeyRecord, settings.hotkeyBookmark, handleToggleRecording, handleBookmarkHotkey]);

  useEffect(() => {
    if (!desktopConfig?.isTauri || !settings.globalHotkeysEnabled) return;
    const id = window.setInterval(() => {
      apiFetch('/api/desktop/events')
        .then(async (res) => {
          if (!res.ok) return;
          const data = (await res.json()) as { events?: DesktopEventItem[] };
          for (const ev of data.events ?? []) {
            if (ev.kind === 'toggle-record') handleToggleRecording();
            if (ev.kind === 'bookmark') handleBookmarkHotkey();
          }
        })
        .catch(() => {
          // Ignore transient IPC errors
        });
    }, 350);
    return () => window.clearInterval(id);
  }, [
    desktopConfig?.isTauri,
    settings.globalHotkeysEnabled,
    handleToggleRecording,
    handleBookmarkHotkey,
  ]);

  const sendDiscordWebhook = useCallback(
    async (payload: { title: string; description: string; content?: string }): Promise<boolean> => {
      if (!isValidDiscordWebhook(settings.webhookUrl)) {
        showToast('Add a valid Discord webhook URL in Settings first.');
        return false;
      }
      try {
        const res = await apiFetch('/api/discord/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            webhookUrl: settings.webhookUrl,
            title: payload.title,
            description: payload.description,
            content: payload.content,
          }),
        });
        const data = (await res.json()) as { ok?: boolean; error?: string };
        if (!res.ok || !data.ok) {
          showToast(data.error || 'Discord webhook rejected the request.');
          return false;
        }
        setDiscordSentCount((c) => c + 1);
        return true;
      } catch {
        showToast('Could not reach backend server to send Discord webhook.');
        return false;
      }
    },
    [settings.webhookUrl, showToast]
  );

  const handleOpenReplay = (matchId: string) => {
    setSelectedMatchId(matchId);
    const linked = vods.find((v) => v.matchId === matchId);
    if (linked) setActiveVodId(linked.id);
    setActiveView('replay');
  };

  const handlePlayVod = (vodId: string) => {
    setActiveVodId(vodId);
    const vod = vods.find((v) => v.id === vodId);
    if (vod?.matchId) setSelectedMatchId(vod.matchId);
    setActiveView('replay');
  };

  const handleClipVod = (vodId: string) => {
    setActiveVodId(vodId);
    const vod = vods.find((v) => v.id === vodId);
    if (vod?.matchId) setSelectedMatchId(vod.matchId);
    setActiveView('clips');
  };

  const handleAttachVodToMatch = useCallback(
    (vodId: string, matchId: string) => {
      const target = vods.find((v) => v.id === vodId);
      if (!target) return;
      if (target.nativeFileName) {
        setNativeVodOverrides((prev) => ({
          ...prev,
          [vodId]: { ...prev[vodId], matchId },
        }));
        setFetchedMatches((prev) =>
          prev.map((m) => (m.id === matchId ? { ...m, vodId } : m))
        );
        setActiveVodId(vodId);
        showToast('Linked PC recording to match.');
        return;
      }
      const updated: LocalVodMeta = { ...target, matchId };
      void updateVodMeta(updated)
        .then(() => {
          setIdbVods((prev) => prev.map((v) => (v.id === vodId ? updated : v)));
          setFetchedMatches((prev) =>
            prev.map((m) => (m.id === matchId ? { ...m, vodId } : m))
          );
          setActiveVodId(vodId);
          showToast('Linked local recording to match.');
        })
        .catch(() => {
          showToast('Could not update recording metadata.');
        });
    },
    [vods, showToast]
  );

  const handleDownloadVod = useCallback(
    (vod: LocalVodMeta) => {
      if (vod.nativeFileName) {
        const params = new URLSearchParams({ name: vod.nativeFileName });
        const dir = settings.obsOutputDir || desktopConfig?.obsOutputDir || '';
        if (dir.trim()) params.set('dir', dir.trim());
        const a = document.createElement('a');
        a.href = getStreamUrl(`/api/recorder/obs-file?${params.toString()}`);
        a.download = vod.nativeFileName.replace(/^Clips\//, '');
        document.body.appendChild(a);
        a.click();
        a.remove();
        showToast(`Downloading ${a.download}`);
        return;
      }
      void getVodBlob(vod.id).then((blob) => {
        if (!blob) {
          showToast('Recording file could not be loaded.');
          return;
        }
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        const safeName = vod.title.replace(/[^a-z0-9-_]+/gi, '_').toLowerCase();
        a.download = `${safeName || 'leagutility_capture'}.webm`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        showToast('Downloading WebM recording');
      });
    },
    [settings.obsOutputDir, desktopConfig?.obsOutputDir, showToast]
  );

  const handleDeleteVod = useCallback(
    (vodId: string) => {
      if (vodId.startsWith('native:')) {
        const fileName = vodId.slice('native:'.length);
        const targetDir = settings.obsOutputDir || desktopConfig?.obsOutputDir || '';
        void apiFetch('/api/recorder/obs-file/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            names: [fileName],
            dir: targetDir.trim() || undefined,
          }),
        })
          .then(async (res) => {
            if (!res.ok) {
              showToast('Could not delete native recording file.');
              return;
            }
            setObsFiles((prev) => prev.filter((f) => f.name !== fileName));
            if (activeVodId === vodId) setActiveVodId(null);
            setFetchedMatches((prev) =>
              prev.map((m) => (m.vodId === vodId ? { ...m, vodId: undefined } : m))
            );
            showToast('Deleted recording from disk');
          })
          .catch(() => showToast('Could not delete recording file.'));
        return;
      }
      void deleteVod(vodId)
        .then(() => {
          setIdbVods((prev) => {
            const next = prev.filter((v) => v.id !== vodId);
            if (activeVodId === vodId) {
              setActiveVodId(next[0]?.id ?? null);
            }
            return next;
          });
          setFetchedMatches((prev) =>
            prev.map((m) => (m.vodId === vodId ? { ...m, vodId: undefined } : m))
          );
          showToast('Deleted local recording');
        })
        .catch(() => {
          showToast('Could not delete recording from browser storage.');
        });
    },
    [activeVodId, settings.obsOutputDir, desktopConfig?.obsOutputDir, showToast]
  );

  const handleBulkDeleteVods = useCallback(
    async (vodIds: string[]) => {
      const nativeNames = vodIds
        .filter((id) => id.startsWith('native:'))
        .map((id) => id.slice('native:'.length));
      const idbIds = vodIds.filter((id) => !id.startsWith('native:'));
      let deletedCount = 0;

      if (nativeNames.length > 0) {
        const targetDir = settings.obsOutputDir || desktopConfig?.obsOutputDir || '';
        try {
          const res = await apiFetch('/api/recorder/obs-file/delete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              names: nativeNames,
              dir: targetDir.trim() || undefined,
            }),
          });
          if (res.ok) {
            const d = (await res.json()) as { deleted?: string[] };
            const deletedSet = new Set(d.deleted ?? nativeNames);
            setObsFiles((prev) => prev.filter((f) => !deletedSet.has(f.name)));
            deletedCount += deletedSet.size;
          }
        } catch {
          // Continue with IDB deletions
        }
      }

      if (idbIds.length > 0) {
        const deletedIdb = new Set<string>();
        for (const id of idbIds) {
          try {
            await deleteVod(id);
            deletedIdb.add(id);
            deletedCount += 1;
          } catch {
            // Skip failed item
          }
        }
        if (deletedIdb.size > 0) {
          setIdbVods((prev) => prev.filter((v) => !deletedIdb.has(v.id)));
        }
      }

      const idSet = new Set(vodIds);
      if (activeVodId && idSet.has(activeVodId)) {
        setActiveVodId(null);
      }
      setFetchedMatches((prev) =>
        prev.map((m) => (m.vodId && idSet.has(m.vodId) ? { ...m, vodId: undefined } : m))
      );
      showToast(
        deletedCount > 0
          ? `Deleted ${deletedCount} ${deletedCount === 1 ? 'recording' : 'recordings'}`
          : 'No recordings deleted.'
      );
    },
    [activeVodId, settings.obsOutputDir, desktopConfig?.obsOutputDir, showToast]
  );

  const handleRenameVod = useCallback(
    async (vod: LocalVodMeta, newTitle: string) => {
      const cleaned = newTitle.trim();
      if (!cleaned) return;
      if (vod.nativeFileName) {
        const targetDir = settings.obsOutputDir || desktopConfig?.obsOutputDir || '';
        try {
          const res = await apiFetch('/api/recorder/obs-file/rename', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: vod.nativeFileName,
              newName: cleaned,
              dir: targetDir.trim() || undefined,
            }),
          });
          const data = (await res.json()) as { ok?: boolean; name?: string; error?: string };
          if (!res.ok || !data.ok || !data.name) {
            showToast(data.error || 'Could not rename recording file.');
            return;
          }
          const newId = `native:${data.name}`;
          setNativeVodOverrides((prev) => {
            const oldOverride = prev[vod.id];
            if (!oldOverride) return prev;
            const next = { ...prev, [newId]: oldOverride };
            delete next[vod.id];
            return next;
          });
          setFetchedMatches((prev) =>
            prev.map((m) => (m.vodId === vod.id ? { ...m, vodId: newId } : m))
          );
          if (activeVodId === vod.id) {
            setActiveVodId(newId);
          }
          await handleScanObsFolder(targetDir);
          showToast(`Renamed file to ${data.name}`);
        } catch {
          showToast('Could not rename recording file.');
        }
        return;
      }

      const updated: LocalVodMeta = { ...vod, title: cleaned };
      try {
        await updateVodMeta(updated);
        setIdbVods((prev) => prev.map((v) => (v.id === vod.id ? updated : v)));
        showToast(`Renamed recording to "${cleaned}"`);
      } catch {
        showToast('Could not rename local recording.');
      }
    },
    [activeVodId, settings.obsOutputDir, desktopConfig?.obsOutputDir, handleScanObsFolder, showToast]
  );

  const handleRepairVod = useCallback(
    async (vod: LocalVodMeta) => {
      if (!vod.nativeFileName) {
        showToast('Only local OBS recordings can be repaired with FFmpeg.');
        return;
      }
      const targetDir = settings.obsOutputDir || desktopConfig?.obsOutputDir || '';
      setRepairingVodId(vod.id);
      try {
        showToast('Checking video codec and converting for in-app preview…');
        const res = await apiFetch('/api/recorder/remux-for-preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: vod.nativeFileName,
            dir: targetDir.trim() || undefined,
          }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          name?: string;
          mode?: string;
          error?: string;
        };
        if (!res.ok || !data.ok || !data.name) {
          showToast(data.error || 'Could not convert recording for preview.');
          return;
        }
        const nextId = `native:${data.name}`;
        setNativeVodOverrides((prev) => {
          const oldOverride = prev[vod.id];
          if (!oldOverride || nextId === vod.id) return prev;
          const next = { ...prev, [nextId]: oldOverride };
          delete next[vod.id];
          return next;
        });
        if (nextId !== vod.id) {
          setFetchedMatches((prev) =>
            prev.map((m) => (m.vodId === vod.id ? { ...m, vodId: nextId } : m))
          );
        }
        if (activeVodId === vod.id) {
          setActiveVodId(nextId);
        }
        setVideoReloadNonce((n) => n + 1);
        await handleScanObsFolder(targetDir);
        showToast(
          data.mode === 'transcode'
            ? 'Converted recording to H.264 MP4 — ready to watch!'
            : 'Repaired MP4 container — ready to watch!'
        );
      } catch {
        showToast('Could not reach the repair service.');
      } finally {
        setRepairingVodId(null);
      }
    },
    [activeVodId, settings.obsOutputDir, desktopConfig?.obsOutputDir, handleScanObsFolder, showToast]
  );

  const handleQuickSendMatch = (match: MatchRecord) => {
    void sendDiscordWebhook({
      title: `${match.champion} · ${match.kills}/${match.deaths}/${match.assists} (${match.result})`,
      description: `${match.queue} · ${match.duration} · ${match.cs} CS (${match.csPerMin.toFixed(1)}/m) vs ${match.opponent} (${match.opponentKda}) · Patch ${match.patch}`,
      content: `${settings.webhookChannel} match update`,
    }).then((ok) => {
      if (ok) showToast(`Posted ${match.champion} match summary to Discord`);
    });
  };

  const handleSendClip = async (
    title: string,
    channel: string,
    description: string,
    videoClip?: { sourceName: string; startSec: number; endSec: number }
  ) => {
    if (videoClip) {
      if (!isValidDiscordWebhook(settings.webhookUrl)) {
        showToast('Add a valid Discord webhook URL in Settings first.');
        return;
      }
      const targetDir = settings.obsOutputDir || desktopConfig?.obsOutputDir || '';
      try {
        const res = await apiFetch('/api/discord/send-clip', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            webhookUrl: settings.webhookUrl,
            title,
            description,
            content: `${channel} clip`,
            sourceName: videoClip.sourceName,
            startSec: videoClip.startSec,
            endSec: videoClip.endSec,
            dir: targetDir.trim() || undefined,
          }),
        });
        const data = (await res.json()) as { ok?: boolean; sizeBytes?: number; error?: string };
        if (!res.ok || !data.ok) {
          showToast(data.error || 'Could not upload compressed clip to Discord.');
          return;
        }
        setDiscordSentCount((c) => c + 1);
        showToast(
          `Uploaded "${title}" (${formatBytes(data.sizeBytes ?? 0)}) to Discord!`
        );
      } catch {
        showToast('Could not reach backend to upload video clip.');
      }
      return;
    }

    const ok = await sendDiscordWebhook({
      title,
      description,
      content: `${channel} clip update`,
    });
    if (ok) showToast(`Posted "${title}" update to Discord`);
  };

  const handleTestWebhook = async () => {
    setTestingWebhook(true);
    try {
      const ok = await sendDiscordWebhook({
        title: 'Leagutility Webhook Connected',
        description: `Test message sent from ${settings.webhookChannel} (${settings.resolution} ${settings.fps}fps preset).`,
      });
      if (ok) showToast('Test message delivered to Discord!');
    } finally {
      setTestingWebhook(false);
    }
  };

  const handleDeleteMatch = useCallback(
    (matchId: string) => {
      setFetchedMatches((prev) => {
        const next = prev.filter((m) => m.id !== matchId);
        if (selectedMatchId === matchId) {
          setSelectedMatchId(next[0]?.id ?? '');
        }
        return next;
      });
      setNotes((prev) => prev.filter((n) => n.matchId !== matchId));
      setIdbVods((prev) =>
        prev.map((v) => {
          if (v.matchId !== matchId) return v;
          const unlinked = { ...v, matchId: undefined };
          void updateVodMeta(unlinked).catch(() => {});
          return unlinked;
        })
      );
      setNativeVodOverrides((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const [vid, ov] of Object.entries(next)) {
          if (ov.matchId === matchId) {
            next[vid] = { ...ov, matchId: undefined };
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      if (activeView === 'replay' && selectedMatchId === matchId) {
        setActiveView('library');
      }
      showToast('Removed match from history');
    },
    [selectedMatchId, activeView, showToast]
  );

  const handleClearAllMatches = useCallback(() => {
    setFetchedMatches([]);
    setSelectedMatchId('');
    setNotes([]);
    setIdbVods((prev) =>
      prev.map((v) => {
        if (!v.matchId) return v;
        const unlinked = { ...v, matchId: undefined };
        void updateVodMeta(unlinked).catch(() => {});
        return unlinked;
      })
    );
    setNativeVodOverrides((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const [vid, ov] of Object.entries(next)) {
        if (ov.matchId) {
          next[vid] = { ...ov, matchId: undefined };
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    showToast('Cleared match history');
  }, [showToast]);

  const handleAddNote = (matchId: string, eventKey: string, text: string) => {
    setNotes((prev) => [{ id: Date.now(), matchId, eventKey, text }, ...prev]);
    showToast(`Attached note to ${eventKey}`);
  };

  const handleDeleteNote = (noteId: number) => {
    setNotes((prev) => prev.filter((n) => n.id !== noteId));
  };

  const handleLogMatch = (entry: {
    result: 'W' | 'L';
    champion: string;
    cs: number;
    dmg: number;
    kills: number;
    mins: number;
  }) => {
    setLoggedChampStats((prev) => {
      const idx = prev.findIndex(
        (c) => c.name.toLowerCase() === entry.champion.toLowerCase() && c.queue === 'solo'
      );
      if (idx >= 0) {
        const next = [...prev];
        const curr = next[idx];
        next[idx] = {
          ...curr,
          wins: entry.result === 'W' ? curr.wins + 1 : curr.wins,
          losses: entry.result === 'L' ? curr.losses + 1 : curr.losses,
          cs: curr.cs + entry.cs,
          dmg: curr.dmg + entry.dmg,
          kills: curr.kills + entry.kills,
          mins: curr.mins + entry.mins,
        };
        return next;
      }
      return [
        ...prev,
        {
          name: entry.champion,
          iconKey: 'swords',
          wins: entry.result === 'W' ? 1 : 0,
          losses: entry.result === 'L' ? 1 : 0,
          cs: entry.cs,
          dmg: entry.dmg,
          kills: entry.kills,
          mins: entry.mins,
          queue: 'solo',
        },
      ];
    });
    showToast(`Logged ${entry.result === 'W' ? 'win' : 'loss'} on ${entry.champion}`);
  };

  const handleSaveBuild = (build: SavedBuild) => {
    const exists = savedBuilds.some((b) => b.id === build.id);
    setSavedBuilds((prev) =>
      exists ? prev.map((b) => (b.id === build.id ? build : b)) : [build, ...prev]
    );
    showToast(exists ? `Updated ${build.champ} build` : `Saved ${build.champ} build`);
  };

  const handleSaveBuildFromMatch = (match: MatchRecord) => {
    const coreItemIds = match.items
      .map((item) => item.itemId)
      .filter((id): id is number => typeof id === 'number' && id > 0)
      .slice(0, 6);

    const build: SavedBuild = {
      id: Date.now(),
      champ: match.champion,
      title: `${match.champion} · ${match.kills}/${match.deaths}/${match.assists} Build`,
      coreItemIds,
      createdAt: Date.now(),
    };
    setSavedBuilds((prev) => [build, ...prev]);
    showToast(`Saved ${match.champion} build from match`);
  };

  const handleDeleteBuild = (id: number) => {
    setSavedBuilds((prev) => prev.filter((b) => b.id !== id));
  };

  const handleUpdateSettings = (patch: Partial<AppSettings>, toastMsg?: string) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    if (toastMsg) showToast(toastMsg);
  };

  const [windowMaximized, setWindowMaximized] = useState(false);

  const handleWindowAction = useCallback(
    async (action: 'minimize' | 'toggle-maximize' | 'close' | 'drag') => {
      if (desktopConfig?.isTauri) {
        try {
          const res = await apiFetch('/api/desktop/window', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action }),
          });
          if (res.ok) {
            const data = (await res.json()) as { maximized?: boolean };
            if (typeof data.maximized === 'boolean') {
              setWindowMaximized(data.maximized);
            }
          }
        } catch {
          // Ignore transient window IPC failures
        }
        return;
      }

      if (action === 'toggle-maximize') {
        try {
          if (document.fullscreenElement) {
            await document.exitFullscreen();
            setWindowMaximized(false);
          } else {
            await document.documentElement.requestFullscreen();
            setWindowMaximized(true);
          }
        } catch {
          showToast('Maximize is handled by the Leagutility Windows desktop app');
        }
      } else if (action === 'minimize') {
        showToast('Minimize is active in the Leagutility Windows desktop app');
      } else if (action === 'close') {
        showToast('Close minimizes to the system tray in the Windows desktop app');
      }
    },
    [desktopConfig?.isTauri, showToast]
  );

  return (
    <div className="min-h-screen flex flex-col bg-surface-dim text-on-surface">
      {/* Desktop Top Utility Bar & Integrated Window Controls */}
      <div
        data-tauri-drag-region
        onMouseDown={(e) => {
          if (
            e.button === 0 &&
            desktopConfig?.isTauri &&
            !(e.target as HTMLElement).closest('button, input, select, a, kbd')
          ) {
            void handleWindowAction('drag');
          }
        }}
        onDoubleClick={(e) => {
          if (!(e.target as HTMLElement).closest('button, input, select, a, kbd')) {
            void handleWindowAction('toggle-maximize');
          }
        }}
        className="hidden lg:flex h-11 pl-3 pr-0 items-center justify-between gap-4 shrink-0 bg-surface-dim select-none"
      >
        <div className="flex items-center gap-4 min-w-0">
          <button
            type="button"
            onClick={() => setActiveView('account')}
            className="w-52 px-2 flex items-center gap-2 text-on-surface cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary rounded shrink-0"
          >
            <span className="inline-flex items-center justify-center w-6 h-6 rounded bg-primary text-on-primary shrink-0">
              <Zap className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
            </span>
            <span className="font-headline text-[14px] font-bold tracking-wider uppercase text-on-surface whitespace-nowrap">
              Leagutility
            </span>
          </button>

          <button
            type="button"
            onClick={() => void handleToggleWorker()}
            title="Toggle automatic match detector"
            className="inline-flex items-center gap-2 px-2 py-1 rounded text-[12px] text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low transition-colors cursor-pointer whitespace-nowrap"
          >
            <span
              className={`inline-block w-2 h-2 rounded-full shrink-0 ${
                workerStatus?.state === 'IN_GAME'
                  ? 'bg-secondary animate-pulse'
                  : workerStatus?.running
                    ? 'border border-on-surface-variant'
                    : 'bg-outline'
              }`}
            />
            <span>
              {!workerStatus
                ? 'Connecting…'
                : workerStatus.state === 'IN_GAME'
                  ? `In game · ${workerStatus.activeRiotId?.gameName ?? 'League'}`
                  : workerStatus.state === 'WAITING_POST_GAME'
                    ? `Syncing in ${workerStatus.postGameCountdownSec ?? 8}s`
                    : workerStatus.running
                      ? 'Waiting for a game'
                      : 'Detector paused'}
            </span>
          </button>

          <div className="flex items-center gap-2 text-[12px]">
            <button
              type="button"
              onClick={handleToggleRecording}
              className={`inline-flex items-center gap-1.5 px-2 py-1 rounded transition-colors cursor-pointer whitespace-nowrap ${
                isRecording
                  ? 'bg-error-container text-on-error-container'
                  : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low'
              }`}
            >
              <kbd className="px-1.5 py-0.5 rounded bg-surface-container border border-outline-variant font-mono text-[10px] text-on-surface">
                {settings.hotkeyRecord}
              </kbd>
              <span>{isRecording ? 'Stop' : 'Record'}</span>
            </button>

            <button
              type="button"
              onClick={handleBookmarkHotkey}
              className="inline-flex items-center gap-1.5 px-2 py-1 rounded text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low transition-colors cursor-pointer whitespace-nowrap"
            >
              <kbd className="px-1.5 py-0.5 rounded bg-surface-container border border-outline-variant font-mono text-[10px] text-on-surface">
                {settings.hotkeyBookmark}
              </kbd>
              <span className="inline-flex items-center gap-1">
                <Bookmark className="w-3 h-3" aria-hidden="true" />
                <span>
                  {obsStatus?.available && obsStatus.replayBufferActive
                    ? `Clip ${settings.replayBufferSec}s`
                    : 'Mark'}
                </span>
              </span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0 h-full">
          {linkedRiotId && (
            <button
              type="button"
              disabled={lookupLoading}
              onClick={() => void handleSyncLinkedAccount()}
              title={`Sync ${linkedRiotId}`}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[12px] text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${lookupLoading ? 'animate-spin text-primary' : ''}`}
                aria-hidden="true"
              />
              <span className="font-mono text-[11px]">{linkedRiotId}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveView('settings')}
            aria-label="Open Settings"
            title="Settings"
            className="p-1.5 rounded text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low transition-colors cursor-pointer mr-1"
          >
            <Settings className="w-4 h-4" aria-hidden="true" />
          </button>

          {/* Integrated Window Controls (Minimize / Maximize / Close) */}
          <div className="flex items-center h-full border-l border-outline-variant/50 pl-1">
            <button
              type="button"
              onClick={() => void handleWindowAction('minimize')}
              aria-label="Minimize window"
              title="Minimize"
              className="h-full w-11 inline-flex items-center justify-center text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high transition-colors cursor-pointer"
            >
              <Minus className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => void handleWindowAction('toggle-maximize')}
              aria-label={windowMaximized ? 'Restore window size' : 'Maximize window'}
              title={windowMaximized ? 'Restore' : 'Maximize'}
              className="h-full w-11 inline-flex items-center justify-center text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high transition-colors cursor-pointer"
            >
              {windowMaximized ? (
                <Copy className="w-3 h-3" aria-hidden="true" />
              ) : (
                <Square className="w-3 h-3" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              onClick={() => void handleWindowAction('close')}
              aria-label="Close window"
              title="Close (minimizes to tray)"
              className="h-full w-11 inline-flex items-center justify-center text-on-surface-variant hover:bg-error hover:text-on-error transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      {/* Mobile Header Bar */}
      <div className="lg:hidden sticky top-0 z-40 px-4 py-3 bg-surface-container-lowest border-b border-outline-variant flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            aria-label="Open navigation"
            className="p-1.5 rounded-md text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low"
          >
            <Menu className="w-5 h-5" aria-hidden="true" />
          </button>
          <span className="inline-flex items-center justify-center w-6 h-6 rounded bg-primary text-on-primary">
            <Zap className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
          </span>
          <span className="font-headline text-[16px] font-bold text-on-surface">
            Leagutility
          </span>
        </div>
        <button
          type="button"
          onClick={handleToggleRecording}
          className={`px-2.5 py-1 rounded font-mono text-[11px] font-medium border ${
            isRecording
              ? 'border-error bg-error-container text-on-error-container'
              : 'border-outline-variant bg-surface-container-low text-on-surface'
          }`}
        >
          {isRecording ? `STOP ${settings.hotkeyRecord}` : `REC ${settings.hotkeyRecord}`}
        </button>
      </div>

      <div className="flex-1 flex min-w-0">
        {/* Persistent Left Sidebar */}
        <Sidebar
          activeView={activeView}
          onNavigate={setActiveView}
          clipsBadgeCount={vods.filter((v) => v.isClip || !v.matchId).length}
          storageUsedBytes={storageUsedBytes}
          storageCapGb={settings.storageCapGb}
          liveCaptureBytes={liveCaptureBytes}
          discordSentCount={discordSentCount}
          isRecording={isRecording}
          recordingSeconds={recordingSeconds}
          onToggleRecording={handleToggleRecording}
          workerStatus={workerStatus}
          obsStatus={obsStatus}
          onToggleWorker={() => void handleToggleWorker()}
          theme={settings.theme}
          showSidebarSnow={settings.showSidebarSnow}
          hotkeyRecord={settings.hotkeyRecord}
          mobileOpen={mobileMenuOpen}
          onCloseMobile={() => setMobileMenuOpen(false)}
        />

        {/* Active Studio View (Inset Desktop Surface matching reference screenshots) */}
        <div className="relative z-10 flex-1 flex flex-col min-w-0 lg:mr-2 lg:mb-2 lg:rounded-xl bg-surface lg:border lg:border-outline-variant/40 lg:shadow-[var(--studio-panel-shadow)] overflow-hidden">
          <UpdateBanner
            updater={updaterStatus}
            dismissedVersion={dismissedUpdateVersion}
            onInstall={() => void handleInstallUpdate()}
            onDismiss={(version) => setDismissedUpdateVersion(version)}
            onRetryCheck={() => void handleCheckForUpdates()}
          />
        {activeView === 'library' && (
          <GameLibrary
            matches={fetchedMatches}
            vods={vods}
            isRecording={isRecording}
            linkedRiotId={linkedRiotId}
            summonerProfile={summonerProfile}
            lookupLoading={lookupLoading}
            obsDir={settings.obsOutputDir || desktopConfig?.obsOutputDir || ''}
            hotkeyRecord={settings.hotkeyRecord}
            onSyncAccount={handleSyncLinkedAccount}
            onOpenSettings={() => setActiveView('settings')}
            onToggleRecording={handleToggleRecording}
            onOpenReplay={handleOpenReplay}
            onOpenClips={() => setActiveView('clips')}
            onQuickSend={handleQuickSendMatch}
            onDeleteMatch={handleDeleteMatch}
            onClearAllMatches={handleClearAllMatches}
            onPlayVod={handlePlayVod}
            onClipVod={handleClipVod}
            onDownloadVod={handleDownloadVod}
            onDeleteVod={handleDeleteVod}
            onBulkDeleteVods={handleBulkDeleteVods}
            onRenameVod={handleRenameVod}
            onOpenFolder={handleOpenObsFolder}
            onTogglePinVod={handleTogglePinVod}
            onImportVideoFile={handleImportVideoFile}
            onAttachVodToMatch={handleAttachVodToMatch}
          />
        )}

        {activeView === 'replay' && (
          <MatchReplay
            match={activeMatch}
            activeVod={activeVod}
            videoUrl={videoUrl}
            vods={vods}
            notes={notes}
            webhookChannel={settings.webhookChannel}
            isRecording={isRecording}
            onToggleRecording={handleToggleRecording}
            onSelectVod={setActiveVodId}
            onAttachVod={(vodId) => {
              if (activeMatch) handleAttachVodToMatch(vodId, activeMatch.id);
            }}
            onDownloadVod={handleDownloadVod}
            onBackToLibrary={() => setActiveView('library')}
            onOpenClipEditor={() => setActiveView('clips')}
            onSendToDiscord={handleQuickSendMatch}
            onDeleteMatch={handleDeleteMatch}
            onAddNote={handleAddNote}
            onDeleteNote={handleDeleteNote}
            onAddVodBookmark={handleAddVodBookmark}
            onUpdateVodSync={handleUpdateVodSync}
            onSaveBuildFromMatch={handleSaveBuildFromMatch}
            autoClipping={autoClipping}
            onAutoClipMatch={handleAutoClipMatch}
            repairingVod={repairingVodId === activeVod?.id}
            onRepairVod={handleRepairVod}
            hotkeyRecord={settings.hotkeyRecord}
            hotkeyBookmark={settings.hotkeyBookmark}
          />
        )}

        {activeView === 'clips' && (
          <ClipEditor
            match={activeMatch}
            activeVod={activeVod}
            videoUrl={videoUrl}
            defaultChannel={settings.webhookChannel}
            webhookConfigured={webhookConfigured}
            isRecording={isRecording}
            onToggleRecording={handleToggleRecording}
            onOpenSettings={() => setActiveView('settings')}
            onDownloadVod={handleDownloadVod}
            onExportNativeClip={handleExportNativeClip}
            exportingClip={exportingClip}
            onBackToReplay={() => setActiveView('replay')}
            onSendClip={handleSendClip}
            onNotify={showToast}
            hotkeyRecord={settings.hotkeyRecord}
            hotkeyBookmark={settings.hotkeyBookmark}
            vods={vods}
            matches={fetchedMatches}
            obsDir={settings.obsOutputDir || desktopConfig?.obsOutputDir || ''}
            onSelectVod={setActiveVodId}
            onAttachVodToMatch={handleAttachVodToMatch}
            onRenameVod={handleRenameVod}
            onOpenFolder={handleOpenObsFolder}
            onDeleteVod={handleDeleteVod}
            onImportVideoFile={handleImportVideoFile}
            repairingVodId={repairingVodId}
            onRepairVod={handleRepairVod}
          />
        )}

        {activeView === 'account' && (
          <AccountBuilds
            latestPlayerIdentity={latestPlayerIdentity}
            summonerProfile={summonerProfile}
            matches={fetchedMatches}
            rankSnapshots={rankSnapshots}
            championStats={championStats}
            onLogMatch={handleLogMatch}
            onOpenReplay={handleOpenReplay}
            onOpenGames={() => setActiveView('library')}
          />
        )}

        {activeView === 'builds' && (
          <BuildsView
            savedBuilds={savedBuilds}
            onSaveBuild={handleSaveBuild}
            onDeleteBuild={handleDeleteBuild}
          />
        )}

        {activeView === 'settings' && (
          <SettingsView
            settings={settings}
            obsStatus={obsStatus}
            linkedRiotId={linkedRiotId}
            summonerProfile={summonerProfile}
            apiKeyConfigured={Boolean(workerStatus?.apiKeyConfigured || desktopConfig?.apiKeyConfigured)}
            desktopConfig={desktopConfig}
            storageUsedBytes={storageUsedBytes}
            obsFiles={obsFiles}
            obsFilesLoading={obsFilesLoading}
            obsFilesError={obsFilesError}
            savingApiKey={savingApiKey}
            importingObsFile={importingObsFile}
            lookupLoading={lookupLoading}
            lookupError={lookupError}
            testingWebhook={testingWebhook}
            onSaveRiotApiKey={handleSaveRiotApiKey}
            onLinkRiotAccount={handleFetchLatestMatch}
            onUnlinkRiotAccount={handleUnlinkRiotAccount}
            onRefreshObsStatus={() => void refreshObsStatus()}
            onRunStorageCleanup={() => runStorageCleanup(settings.storageCapGb, false)}
            onScanObsFolder={handleScanObsFolder}
            onImportObsFile={handleImportObsFile}
            onUpdateDesktopSettings={handleUpdateDesktopSettings}
            onUpdateSettings={(patch, msg) => {
              handleUpdateSettings(patch, msg);
              if (typeof patch.storageCapGb === 'number' && patch.storageCapGb > 0) {
                void runStorageCleanup(patch.storageCapGb, true);
              }
            }}
            onTestWebhook={handleTestWebhook}
            updater={updaterStatus}
            onCheckForUpdates={handleCheckForUpdates}
            onInstallUpdate={handleInstallUpdate}
            requestedTab={settingsRequestedTab}
            onLaunchObsEngine={handleLaunchObsEngine}
            onInstallObsEngine={handleInstallObsEngine}
            onStartReplayBuffer={handleStartReplayBuffer}
            onSaveReplayClip={handleSaveReplayClip}
            diagnostics={diagnostics}
            onFetchDiagnostics={handleFetchDiagnostics}
            testingCapture={testingCapture}
            testClipStreamUrl={testClipStreamUrl}
            onRunTestCapture={handleRunTestCapture}
            detectingClient={detectingClient}
            onDetectRiotClient={handleDetectRiotClient}
            onOpenObsFolder={() => handleOpenObsFolder()}
            onTestOverlay={handleTestOverlay}
          />
        )}
        </div>
      </div>

      <RecordingOverlayBanner payload={browserOverlay} />
      <Toast message={toastMessage} onDismiss={() => setToastMessage(null)} />
    </div>
  );
}
