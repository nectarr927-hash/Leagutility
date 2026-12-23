import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Menu, Zap } from 'lucide-react';
import { AccountBuilds } from './components/AccountBuilds';
import { ClipEditor } from './components/ClipEditor';
import { GameLibrary } from './components/GameLibrary';
import { MatchReplay } from './components/MatchReplay';
import { SettingsView } from './components/SettingsView';
import { Sidebar } from './components/Sidebar';
import { Toast } from './components/Toast';
import { UpdateBanner } from './components/UpdateBanner';
import { DEFAULT_SETTINGS } from './data/mockData';
import type {
  DesktopConfigStatus,
  DesktopEventItem,
  ObsRecordingFile,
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
  SavedBuild,
  ViewId,
} from './types';
import { apiFetch } from './utils/apiClient';
import { adaptParsedRiotMatch } from './utils/riotAdapter';
import { fetchLatestDDragonVersion } from './utils/championIcons';
import { startScreenCapture, type ActiveCaptureSession } from './utils/screenRecorder';
import {
  deleteVod,
  enforceStorageCap,
  formatBytes,
  getVodBlob,
  listVods,
  saveVod,
  updateVodMeta,
} from './utils/vodStorage';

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
      existing.kills += m.kills;
      existing.mins += mins;
    } else {
      map.set(key, {
        name: m.champion,
        iconKey: m.championIconKey,
        wins: isWin ? 1 : 0,
        losses: isWin ? 0 : 1,
        cs: m.cs,
        dmg: 0,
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
  const [activeView, setActiveView] = useState<ViewId>('library');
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

  const [vods, setVods] = useState<LocalVodMeta[]>([]);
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
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [testingWebhook, setTestingWebhook] = useState(false);

  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [liveCaptureBytes, setLiveCaptureBytes] = useState(0);

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const lastImportedMatchIdRef = useRef<string | null>(null);
  const lastWorkerStateRef = useRef<string>('IDLE');
  const autoSyncedLaunchRef = useRef(false);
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
    apiFetch('/api/updater/status')
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as UpdaterStatus;
        setUpdaterStatus(data);
      })
      .catch(() => {
        // Ignore if backend unavailable
      });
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

  // Load real local IndexedDB recordings on mount
  useEffect(() => {
    let active = true;
    listVods()
      .then((rows) => {
        if (!active) return;
        setVods(rows);
        if (rows.length > 0) setActiveVodId((curr) => curr ?? rows[0].id);
      })
      .catch(() => {
        // IndexedDB may be unavailable in restricted contexts
      });
    return () => {
      active = false;
    };
  }, []);

  // Load object URL for the active VOD and clean up old URLs to prevent memory leaks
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
  }, [activeVodId]);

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

  const activeVod = useMemo(() => {
    if (!activeVodId) return null;
    return vods.find((v) => v.id === activeVodId) ?? null;
  }, [vods, activeVodId]);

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
      if (!res.ok) return;
      const data = (await res.json()) as ObsStatusSnapshot;
      setObsStatus(data);
    } catch {
      setObsStatus(null);
    }
  }, []);

  useEffect(() => {
    void refreshObsStatus();
  }, [refreshObsStatus]);

  // Sync user's autoRecord toggle to the Express backend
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
  }, [mergeParsedMatch]);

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
    async (rawRiotId: string, count = 5) => {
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
    await handleFetchLatestMatch(target, 5);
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
    void handleFetchLatestMatch(target, 5);
  }, [
    settings.autoSyncOnLaunch,
    workerStatus?.apiKeyConfigured,
    summonerProfile,
    linkedRiotId,
    handleFetchLatestMatch,
  ]);

  // Storage cap enforcement helper
  const runStorageCleanup = useCallback(
    async (capGb: number, silentIfNone = false) => {
      try {
        const res = await enforceStorageCap(capGb);
        if (res.removedIds.length > 0) {
          const removedSet = new Set(res.removedIds);
          setVods((prev) => prev.filter((v) => !removedSet.has(v.id)));
          setActiveVodId((curr) => (curr && removedSet.has(curr) ? null : curr));
          showToast(
            `Auto-cleanup removed ${res.removedIds.length} oldest unpinned ${
              res.removedIds.length === 1 ? 'recording' : 'recordings'
            } (${formatBytes(res.freedBytes)} freed)`
          );
        } else if (!silentIfNone) {
          showToast('Storage is already within your cap.');
        }
      } catch {
        // Ignore storage errors
      }
    },
    [showToast]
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
      setVods((prev) => [meta, ...prev]);
      setActiveVodId(id);
      await runStorageCleanup(settings.storageCapGb, true);
      showToast(`Imported "${title}" to Local Recordings`);
    },
    [settings.resolution, settings.fps, settings.storageCapGb, runStorageCleanup, showToast]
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
      const next: LocalVodMeta = { ...target, pinned: !target.pinned };
      void updateVodMeta(next)
        .then(() => {
          setVods((prev) => prev.map((v) => (v.id === vodId ? next : v)));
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
      const next: LocalVodMeta = {
        ...target,
        bookmarks: [...existing, clamped].sort((a, b) => a - b),
      };
      void updateVodMeta(next)
        .then(() => {
          setVods((prev) => prev.map((v) => (v.id === vodId ? next : v)));
          const mm = String(Math.floor(clamped / 60)).padStart(2, '0');
          const ss = String(clamped % 60).padStart(2, '0');
          showToast(`Highlight bookmarked at ${mm}:${ss} (F9)`);
        })
        .catch(() => showToast('Could not save bookmark.'));
    },
    [vods, showToast]
  );

  const handleBookmarkHotkey = useCallback(() => {
    if (isRecording) {
      const sec = Math.max(0, recordingSecondsRef.current);
      liveBookmarksRef.current = [...liveBookmarksRef.current, sec];
      const mm = String(Math.floor(sec / 60)).padStart(2, '0');
      const ss = String(sec % 60).padStart(2, '0');
      showToast(`Live highlight marked at ${mm}:${ss} (F9)`);
      return;
    }
    if (activeVodId) {
      handleAddVodBookmark(activeVodId, 0);
    } else {
      showToast('Start recording (F8) or open a VOD before pressing F9');
    }
  }, [isRecording, activeVodId, handleAddVodBookmark, showToast]);

  const handleToggleRecording = useCallback(() => {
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
        };

        void saveVod(meta, result.blob)
          .then(async () => {
            setVods((prev) => [meta, ...prev]);
            setActiveVodId(id);
            if (targetMatchId) {
              setFetchedMatches((prev) =>
                prev.map((m) => (m.id === targetMatchId ? { ...m, vodId: id } : m))
              );
            }
            showToast('Recording saved locally to IndexedDB');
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
      activeCaptureRef.current = session;
      liveBookmarksRef.current = [];
      setRecordingSeconds(0);
      setLiveCaptureBytes(0);
      setIsRecording(true);
      showToast('Screen recording started (F8 stop · F9 bookmark)');
    });
  }, [settings.resolution, settings.fps, settings.storageCapGb, selectedMatchId, runStorageCleanup, showToast]);

  // Automatically start/stop recording when entering or leaving a League match
  useEffect(() => {
    const nextState = workerStatus?.state ?? 'IDLE';
    const prevState = lastWorkerStateRef.current;
    lastWorkerStateRef.current = nextState;

    if (!settings.autoRecord) return;

    if (prevState !== 'IN_GAME' && nextState === 'IN_GAME') {
      if (obsStatus?.available) {
        showToast('League game detected — OBS auto-recording started');
      } else if (window.leagutilityDesktop?.isElectron) {
        if (!activeCaptureRef.current) {
          handleToggleRecording();
        }
      } else {
        showToast(
          'League game detected — press F8 to capture, or use the Windows .exe / OBS for silent auto-record'
        );
      }
    } else if (prevState === 'IN_GAME' && nextState !== 'IN_GAME') {
      if (activeCaptureRef.current) {
        activeCaptureRef.current.stop();
        showToast('League game ended — saving local recording…');
      }
    }
  }, [workerStatus?.state, settings.autoRecord, obsStatus?.available, handleToggleRecording, showToast]);

  // Window F8 & F9 hotkeys + Tauri global fullscreen shortcut event drain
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
      if (e.key === 'F8') {
        e.preventDefault();
        handleToggleRecording();
      } else if (e.key === 'F9') {
        e.preventDefault();
        handleBookmarkHotkey();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleToggleRecording, handleBookmarkHotkey]);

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
      const updated: LocalVodMeta = { ...target, matchId };
      void updateVodMeta(updated)
        .then(() => {
          setVods((prev) => prev.map((v) => (v.id === vodId ? updated : v)));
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
    [showToast]
  );

  const handleDeleteVod = useCallback(
    (vodId: string) => {
      void deleteVod(vodId)
        .then(() => {
          setVods((prev) => {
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
    [activeVodId, showToast]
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

  const handleSendClip = async (title: string, channel: string, description: string) => {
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
      setVods((prev) =>
        prev.map((v) => {
          if (v.matchId !== matchId) return v;
          const unlinked = { ...v, matchId: undefined };
          void updateVodMeta(unlinked).catch(() => {});
          return unlinked;
        })
      );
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
    setVods((prev) =>
      prev.map((v) => {
        if (!v.matchId) return v;
        const unlinked = { ...v, matchId: undefined };
        void updateVodMeta(unlinked).catch(() => {});
        return unlinked;
      })
    );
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

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-surface text-on-surface">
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
          {isRecording ? 'STOP F8' : 'REC F8'}
        </button>
      </div>

      {/* Persistent Left Sidebar */}
      <Sidebar
        activeView={activeView}
        onNavigate={setActiveView}
        recordedCount={vods.length}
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
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      {/* Active Studio View */}
      <div className="flex-1 flex flex-col min-w-0">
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
            onSaveBuildFromMatch={handleSaveBuildFromMatch}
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
            onBackToReplay={() => setActiveView('replay')}
            onSendClip={handleSendClip}
            onNotify={showToast}
          />
        )}

        {activeView === 'account' && (
          <AccountBuilds
            latestPlayerIdentity={latestPlayerIdentity}
            summonerProfile={summonerProfile}
            championStats={championStats}
            savedBuilds={savedBuilds}
            onLogMatch={handleLogMatch}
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
          />
        )}
      </div>

      <Toast message={toastMessage} onDismiss={() => setToastMessage(null)} />
    </div>
  );
}
