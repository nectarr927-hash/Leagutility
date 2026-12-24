import { useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpCircle,
  Download,
  FolderOpen,
  FolderSearch,
  HardDrive,
  KeyRound,
  Link2,
  Loader2,
  Monitor,
  Play,
  RefreshCw,
  Scissors,
  Send,
  Settings,
  ShieldCheck,
  Unlink,
  User,
  Video,
  Volume2,
} from 'lucide-react';
import {
  DISCORD_CHANNELS,
  FPS_MULTIPLIERS,
  RESOLUTION_SIZES,
  THEMES,
} from '../data/mockData';
import type {
  DesktopConfigStatus,
  ObsCaptureDiagnostics,
  ObsRecordingFile,
  RiotSummonerProfile,
  UpdaterStatus,
} from '../shared/riotTypes';
import type {
  AppSettings,
  EncoderOption,
  FpsOption,
  ObsStatusSnapshot,
  ResolutionOption,
  ThemeId,
} from '../types';
import { getSummonerIconUrl, useDDragonVersion } from '../utils/championIcons';
import { formatBytes } from '../utils/vodStorage';

interface SettingsViewProps {
  settings: AppSettings;
  obsStatus: ObsStatusSnapshot | null;
  linkedRiotId: string | null;
  summonerProfile: RiotSummonerProfile | null;
  apiKeyConfigured: boolean;
  desktopConfig: DesktopConfigStatus | null;
  storageUsedBytes: number;
  obsFiles: ObsRecordingFile[];
  obsFilesLoading: boolean;
  obsFilesError: string | null;
  savingApiKey: boolean;
  importingObsFile: string | null;
  lookupLoading: boolean;
  lookupError: string | null;
  testingWebhook: boolean;
  onSaveRiotApiKey: (apiKey: string) => Promise<boolean>;
  onLinkRiotAccount: (riotId: string, count: number) => Promise<void>;
  onUnlinkRiotAccount: () => void;
  onRefreshObsStatus: () => void;
  onRunStorageCleanup: () => Promise<void>;
  onScanObsFolder: (dir: string) => Promise<void>;
  onImportObsFile: (file: ObsRecordingFile, dir: string) => Promise<void>;
  onUpdateDesktopSettings: (patch: {
    obsOutputDir?: string;
    autostartEnabled?: boolean;
    globalHotkeysEnabled?: boolean;
    hotkeyRecord?: string;
    hotkeyBookmark?: string;
    overlayEnabled?: boolean;
  }) => Promise<void>;
  onUpdateSettings: (patch: Partial<AppSettings>, toastMessage?: string) => void;
  onTestWebhook: () => Promise<void>;
  updater?: UpdaterStatus | null;
  onCheckForUpdates?: () => Promise<void>;
  onInstallUpdate?: () => Promise<void>;
  requestedTab?: 'account' | 'recording' | 'desktop' | 'discord' | 'appearance' | null;
  onLaunchObsEngine?: () => Promise<void>;
  onInstallObsEngine?: () => Promise<void>;
  onStartReplayBuffer?: () => Promise<void>;
  onSaveReplayClip?: () => Promise<void>;
  diagnostics?: ObsCaptureDiagnostics | null;
  onFetchDiagnostics?: () => Promise<void>;
  testingCapture?: boolean;
  testClipStreamUrl?: string | null;
  onRunTestCapture?: () => Promise<void>;
  detectingClient?: boolean;
  onDetectRiotClient?: () => Promise<string | null>;
  onOpenObsFolder?: () => void;
  onTestOverlay?: () => Promise<void> | void;
}

const RESOLUTIONS: ResolutionOption[] = ['720p', '1080p', '1440p', '4K'];
const FPS_OPTIONS: FpsOption[] = ['30', '60', '120', '144'];
const ENCODER_OPTIONS: { id: EncoderOption; label: string }[] = [
  { id: 'auto', label: 'Auto GPU' },
  { id: 'nvenc', label: 'NVENC' },
  { id: 'amf', label: 'AMD AMF' },
  { id: 'qsv', label: 'Intel QSV' },
  { id: 'x264', label: 'x264 CPU' },
];
const REPLAY_DURATIONS = [15, 30, 60] as const;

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

export function SettingsView({
  settings,
  obsStatus,
  linkedRiotId,
  summonerProfile,
  apiKeyConfigured,
  desktopConfig,
  storageUsedBytes,
  obsFiles,
  obsFilesLoading,
  obsFilesError,
  savingApiKey,
  importingObsFile,
  lookupLoading,
  lookupError,
  testingWebhook,
  onSaveRiotApiKey,
  onLinkRiotAccount,
  onUnlinkRiotAccount,
  onRefreshObsStatus,
  onRunStorageCleanup,
  onScanObsFolder,
  onImportObsFile,
  onUpdateDesktopSettings,
  onUpdateSettings,
  onTestWebhook,
  updater,
  onCheckForUpdates,
  onInstallUpdate,
  requestedTab,
  onLaunchObsEngine,
  onInstallObsEngine,
  onStartReplayBuffer,
  onSaveReplayClip,
  diagnostics,
  onFetchDiagnostics,
  testingCapture,
  testClipStreamUrl,
  onRunTestCapture,
  detectingClient,
  onDetectRiotClient,
  onOpenObsFolder,
  onTestOverlay,
}: SettingsViewProps) {
  const ddVersion = useDDragonVersion();
  const [activeTab, setActiveTab] = useState<
    'account' | 'recording' | 'desktop' | 'discord' | 'appearance'
  >(requestedTab ?? 'account');

  useEffect(() => {
    if (requestedTab) {
      setActiveTab(requestedTab);
    }
  }, [requestedTab]);

  useEffect(() => {
    if (activeTab === 'recording') {
      void onFetchDiagnostics?.();
    }
  }, [activeTab, onFetchDiagnostics]);

  const [riotIdInput, setRiotIdInput] = useState('');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [obsDirDraft, setObsDirDraft] = useState(
    settings.obsOutputDir || desktopConfig?.obsOutputDir || ''
  );
  useEffect(() => {
    const nextDefault = settings.obsOutputDir || desktopConfig?.obsOutputDir || '';
    if (nextDefault) {
      setObsDirDraft((prev) => (prev ? prev : nextDefault));
    }
  }, [settings.obsOutputDir, desktopConfig?.obsOutputDir]);
  const [syncCount, setSyncCount] = useState(20);
  const [iconFailed, setIconFailed] = useState(false);
  useEffect(() => {
    setIconFailed(false);
  }, [summonerProfile?.profileIconId]);
  const [capturingKeyFor, setCapturingKeyFor] = useState<'record' | 'bookmark' | null>(null);

  useEffect(() => {
    if (!capturingKeyFor) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setCapturingKeyFor(null);
        return;
      }
      if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
      const parts: string[] = [];
      if (e.ctrlKey) parts.push('Ctrl');
      if (e.altKey) parts.push('Alt');
      if (e.shiftKey) parts.push('Shift');
      const rawKey = e.key.length === 1 ? e.key.toUpperCase() : e.key;
      const allowedKey = /^F([1-9]|1[0-2])$/.test(rawKey)
        ? rawKey
        : /^[A-Z0-9]$/.test(rawKey)
          ? rawKey
          : ['Insert', 'Home', 'End', 'PageUp', 'PageDown', 'Pause', 'ScrollLock'].includes(rawKey)
            ? rawKey
            : null;
      if (!allowedKey) return;
      parts.push(allowedKey);
      const combo = parts.join('+');
      if (capturingKeyFor === 'record') {
        onUpdateSettings({ hotkeyRecord: combo }, `Record hotkey set to ${combo}`);
        void onUpdateDesktopSettings({ hotkeyRecord: combo });
      } else {
        onUpdateSettings({ hotkeyBookmark: combo }, `Bookmark hotkey set to ${combo}`);
        void onUpdateDesktopSettings({ hotkeyBookmark: combo });
      }
      setCapturingKeyFor(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [capturingKeyFor, onUpdateSettings, onUpdateDesktopSettings]);

  const estMbPerMin = Math.round(
    RESOLUTION_SIZES[settings.resolution] * FPS_MULTIPLIERS[settings.fps]
  );
  const activeThemeMeta =
    THEMES.find((t) => t.id === settings.theme) ?? THEMES[0];
  const webhookValid = isValidDiscordWebhook(settings.webhookUrl);
  const isLinked = Boolean(linkedRiotId || summonerProfile);

  return (
    <div className="flex-1 flex flex-col min-w-0">
      <header className="px-6 py-4 border-b border-outline-variant/45 bg-surface flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <Settings className="w-5 h-5 text-on-surface-variant" aria-hidden="true" />
          <h1 className="font-headline text-[24px] leading-[30px] tracking-tight font-bold text-on-surface">
            Settings
          </h1>
        </div>
        <span className="px-3 py-1 rounded-md bg-surface-container-low border border-outline-variant font-mono text-[12px] text-on-surface tabular-nums">
          {settings.resolution} · {settings.fps} FPS · ~{estMbPerMin} MB/min
        </span>
      </header>

      <main className="flex-1 px-6 py-6 pb-20 flex flex-col gap-5 max-w-5xl w-full">
        <div
          role="tablist"
          aria-label="Settings categories"
          className="flex flex-wrap items-center gap-1 p-1 rounded-md bg-surface-container-low border border-outline-variant w-fit max-w-full"
        >
          {(
            [
              { id: 'account', label: 'Account & API' },
              { id: 'recording', label: 'Recording & Storage' },
              { id: 'desktop', label: 'Desktop & Hotkeys' },
              { id: 'discord', label: 'Discord' },
              { id: 'appearance', label: 'Appearance' },
            ] as const
          ).map((tab) => {
            const isSelected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-1.5 rounded text-[12px] font-semibold transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0 ${
                  isSelected
                    ? 'bg-surface-container-high text-on-surface border border-primary'
                    : 'text-on-surface-variant hover:text-on-surface border border-transparent'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* 0. Linked Riot Account */}
        {activeTab === 'account' && (
        <section className="rounded-md bg-surface-container-lowest border border-outline-variant/45 p-6 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-headline text-[18px] font-semibold text-on-surface">
                Riot Account
              </h2>
              <p className="text-[12px] text-on-surface-variant mt-0.5">
                {apiKeyConfigured
                  ? 'Link your Riot ID once to sync your summoner icon, stats, and recent matches.'
                  : 'Set RIOT_API_KEY in Secrets (or local .env) to enable Riot account linking.'}
              </p>
            </div>
            <span
              className={`px-2 py-0.5 rounded font-mono text-[11px] font-medium ${
                isLinked
                  ? 'bg-secondary-container text-on-secondary-container'
                  : 'bg-surface-container-high text-on-surface-variant'
              }`}
            >
              {isLinked ? 'Linked' : 'Not linked'}
            </span>
          </div>

          {isLinked ? (
            <div className="p-3.5 rounded-md bg-surface-container-low border border-outline-variant flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0">
                {summonerProfile && !iconFailed ? (
                  <img
                    src={getSummonerIconUrl(summonerProfile.profileIconId, ddVersion)}
                    alt={`${summonerProfile.gameName}#${summonerProfile.tagLine}`}
                    referrerPolicy="no-referrer"
                    onError={() => setIconFailed(true)}
                    className="w-11 h-11 rounded-md object-cover border border-outline-variant shrink-0"
                  />
                ) : (
                  <div className="w-11 h-11 rounded-md bg-surface-container-high border border-outline-variant flex items-center justify-center shrink-0">
                    <User className="w-5 h-5 text-on-surface-variant" aria-hidden="true" />
                  </div>
                )}
                <div className="min-w-0">
                  <p className="font-headline text-[15px] font-semibold text-on-surface truncate">
                    {summonerProfile
                      ? `${summonerProfile.gameName}#${summonerProfile.tagLine}`
                      : linkedRiotId}
                  </p>
                  <p className="font-mono text-[11px] text-on-surface-variant">
                    {summonerProfile
                      ? `${summonerProfile.platform} · Level ${summonerProfile.summonerLevel}`
                      : 'Ready to sync matches'}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <select
                  aria-label="Matches to sync"
                  value={syncCount}
                  onChange={(e) => setSyncCount(Number(e.target.value))}
                  className="px-2.5 py-1.5 rounded-md bg-surface-container-lowest border border-outline-variant font-mono text-[12px] text-on-surface cursor-pointer"
                >
                  <option value={1}>1 game</option>
                  <option value={5}>5 games</option>
                  <option value={10}>10 games</option>
                  <option value={20}>20 games</option>
                </select>
                <button
                  type="button"
                  disabled={lookupLoading}
                  onClick={() => {
                    const target =
                      summonerProfile
                        ? `${summonerProfile.gameName}#${summonerProfile.tagLine}`
                        : linkedRiotId ?? '';
                    if (target) void onLinkRiotAccount(target, syncCount);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container disabled:opacity-50 text-[12px] font-semibold cursor-pointer"
                >
                  {lookupLoading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>{lookupLoading ? 'Syncing…' : 'Sync Matches'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIconFailed(false);
                    onUnlinkRiotAccount();
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-surface-container-lowest border border-outline-variant text-on-surface-variant hover:text-error hover:border-error text-[12px] font-semibold cursor-pointer"
                >
                  <Unlink className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Unlink</span>
                </button>
              </div>
            </div>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setIconFailed(false);
                void onLinkRiotAccount(riotIdInput, syncCount);
              }}
              className="flex flex-col sm:flex-row sm:items-center gap-2.5"
            >
              <input
                type="text"
                value={riotIdInput}
                onChange={(e) => setRiotIdInput(e.target.value)}
                placeholder="YourName#NA1"
                aria-label="Riot ID"
                className="flex-1 px-3 py-2 rounded-md bg-surface-container-low border border-outline-variant font-mono text-[13px] text-on-surface placeholder:text-on-surface-variant focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
              />
              {onDetectRiotClient && (
                <button
                  type="button"
                  disabled={Boolean(detectingClient)}
                  onClick={async () => {
                    const detected = await onDetectRiotClient();
                    if (detected) setRiotIdInput(detected);
                  }}
                  title="Read your signed-in Riot ID automatically from the running League Client"
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary disabled:opacity-50 text-[12px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
                >
                  {detectingClient ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>{detectingClient ? 'Detecting…' : 'Detect from Client'}</span>
                </button>
              )}
              <select
                aria-label="Matches to import on link"
                value={syncCount}
                onChange={(e) => setSyncCount(Number(e.target.value))}
                className="px-2.5 py-2 rounded-md bg-surface-container-low border border-outline-variant font-mono text-[12px] text-on-surface cursor-pointer"
              >
                <option value={1}>1 game</option>
                <option value={5}>5 games</option>
                <option value={10}>10 games</option>
                <option value={20}>20 games</option>
              </select>
              <button
                type="submit"
                disabled={lookupLoading || !riotIdInput.trim()}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-md bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container disabled:opacity-50 text-[13px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
              >
                {lookupLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Link2 className="w-4 h-4" aria-hidden="true" />
                )}
                <span>{lookupLoading ? 'Linking…' : 'Link Account'}</span>
              </button>
            </form>
          )}

          {lookupError && (
            <div
              role="alert"
              className="flex items-start gap-2 px-3 py-2 rounded-md bg-error-container border border-error/30 text-on-error-container text-[12px]"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{lookupError}</span>
            </div>
          )}

          {/* In-app Riot API Key Setup */}
          <div className="pt-3 border-t border-outline-variant flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <KeyRound className="w-3.5 h-3.5 text-on-surface-variant" aria-hidden="true" />
                <span className="text-[12px] font-semibold text-on-surface">
                  Riot API Key
                </span>
                <span className="font-mono text-[11px] text-on-surface-variant">
                  · {apiKeyConfigured ? 'Configured' : 'Not set'}
                </span>
              </div>
              {desktopConfig && !desktopConfig.canWriteApiKey && (
                <span className="text-[11px] text-on-surface-variant">
                  Local desktop app writes this straight to your PC config
                </span>
              )}
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!apiKeyInput.trim()) return;
                const ok = await onSaveRiotApiKey(apiKeyInput);
                if (ok) setApiKeyInput('');
              }}
              className="flex flex-col sm:flex-row sm:items-center gap-2"
            >
              <input
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder={
                  apiKeyConfigured
                    ? 'Enter a new RGAPI key to replace current key'
                    : 'RGAPI-xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'
                }
                aria-label="Riot API key"
                autoComplete="off"
                className="flex-1 px-3 py-2 rounded-md bg-surface-container-low border border-outline-variant font-mono text-[12px] text-on-surface placeholder:text-on-surface-variant focus:border-primary focus:outline-none"
              />
              <button
                type="submit"
                disabled={savingApiKey || !apiKeyInput.trim()}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-md bg-surface-container-high border border-outline-variant text-on-surface hover:border-primary disabled:opacity-50 text-[12px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
              >
                {savingApiKey && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                <span>{savingApiKey ? 'Saving…' : 'Save Key'}</span>
              </button>
            </form>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-outline-variant">
            <div className="min-w-0">
              <p className="text-[13px] font-semibold text-on-surface">
                Auto-sync matches on launch &amp; post-game
              </p>
              <p className="text-[12px] text-on-surface-variant">
                Quietly refreshes your recent matches and ranked LP when Leagutility opens or after a match finishes.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.autoSyncOnLaunch}
              onClick={() =>
                onUpdateSettings(
                  { autoSyncOnLaunch: !settings.autoSyncOnLaunch },
                  `Auto-sync ${!settings.autoSyncOnLaunch ? 'enabled' : 'disabled'}`
                )
              }
              className={`inline-flex items-center px-3 py-1.5 rounded-md border font-mono text-[12px] font-semibold transition-colors cursor-pointer shrink-0 ${
                settings.autoSyncOnLaunch
                  ? 'bg-primary-tint border-primary text-on-primary-tint'
                  : 'bg-surface-container-high border-outline-variant text-on-surface-variant hover:text-on-surface'
              }`}
            >
              {settings.autoSyncOnLaunch ? 'ON' : 'OFF'}
            </button>
          </div>
        </section>
        )}

        {/* 1. Native OBS Recording Engine */}
        {activeTab === 'recording' && (
        <>
        <section className="rounded-md bg-surface-container-lowest border border-outline-variant/45 p-6 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-headline text-[18px] font-semibold text-on-surface">
                Native Recording Engine (OBS Core)
              </h2>
              <p className="text-[12px] text-on-surface-variant mt-0.5">
                {obsStatus?.message ?? 'Checking local OBS recording engine (127.0.0.1:4455)…'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <span
                className={`px-2 py-0.5 rounded font-mono text-[11px] font-medium ${
                  obsStatus?.available
                    ? 'bg-secondary-container text-on-secondary-container'
                    : obsStatus?.engineInstalled
                      ? 'bg-primary-tint text-on-primary-tint'
                      : 'bg-surface-container-high text-on-surface-variant'
                }`}
              >
                {obsStatus?.engineInstalling
                  ? 'Installing Engine…'
                  : obsStatus?.available
                    ? obsStatus.engineLabel || 'OBS Engine Active'
                    : obsStatus?.engineInstalled
                      ? 'Engine Ready (Stopped)'
                      : desktopConfig?.isTauri
                        ? 'Not Installed'
                        : 'Web Preview'}
              </span>

              {!obsStatus?.available && !obsStatus?.engineInstalled && desktopConfig?.isTauri && onInstallObsEngine && (
                <button
                  type="button"
                  disabled={Boolean(obsStatus?.engineInstalling)}
                  onClick={() => void onInstallObsEngine()}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container disabled:opacity-50 text-[12px] font-semibold cursor-pointer"
                >
                  {obsStatus?.engineInstalling ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>{obsStatus?.engineInstalling ? 'Installing…' : 'Install Engine'}</span>
                </button>
              )}

              {!obsStatus?.available && obsStatus?.engineInstalled && onLaunchObsEngine && (
                <button
                  type="button"
                  onClick={() => void onLaunchObsEngine()}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container text-[12px] font-semibold cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Launch Engine</span>
                </button>
              )}

              {obsStatus?.available && !obsStatus.replayBufferActive && onStartReplayBuffer && (
                <button
                  type="button"
                  onClick={() => void onStartReplayBuffer()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-surface-container-low border border-outline-variant text-[12px] text-on-surface hover:border-primary cursor-pointer"
                >
                  <Scissors className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Enable Replay Buffer</span>
                </button>
              )}

              {obsStatus?.available && obsStatus.replayBufferActive && onSaveReplayClip && (
                <button
                  type="button"
                  onClick={() => void onSaveReplayClip()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-primary-tint border border-primary text-[12px] font-semibold text-on-primary-tint cursor-pointer"
                >
                  <Scissors className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Save {settings.replayBufferSec}s Clip ({settings.hotkeyBookmark})</span>
                </button>
              )}

              {obsStatus?.available && onRunTestCapture && (
                <button
                  type="button"
                  disabled={Boolean(testingCapture) || Boolean(obsStatus?.recording)}
                  onClick={() => void onRunTestCapture()}
                  title="Record a 5-second test clip right now to verify video & audio"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-surface-container-low border border-outline-variant text-[12px] font-semibold text-on-surface hover:border-primary disabled:opacity-50 cursor-pointer"
                >
                  {testingCapture ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Video className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                  )}
                  <span>{testingCapture ? 'Recording 5s Test…' : 'Run 5s Test'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  onRefreshObsStatus();
                  void onFetchDiagnostics?.();
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-surface-container-low border border-outline-variant text-[12px] text-on-surface hover:border-primary cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Re-check</span>
              </button>
            </div>
          </div>

          {diagnostics && (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2 p-3 rounded-md bg-surface-container-low border border-outline-variant">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-on-surface-variant mr-1">
                  <ShieldCheck className="w-3.5 h-3.5 text-secondary" aria-hidden="true" />
                  Pre-Flight:
                </span>
                <span className="px-2 py-0.5 rounded bg-surface-container-lowest border border-outline-variant font-mono text-[11px] text-on-surface">
                  Encoder: {diagnostics.gpuEncoder}
                </span>
                <span
                  className={`px-2 py-0.5 rounded border font-mono text-[11px] ${
                    diagnostics.obsRunning
                      ? 'bg-secondary-container/40 border-secondary/40 text-on-secondary-container'
                      : 'bg-surface-container-lowest border-outline-variant text-on-surface-variant'
                  }`}
                >
                  OBS: {diagnostics.obsRunning ? 'Running' : 'Stopped'}
                </span>
                <span
                  className={`px-2 py-0.5 rounded border font-mono text-[11px] ${
                    diagnostics.gameAudioMuted
                      ? 'bg-error-container/50 border-error/40 text-on-error-container'
                      : diagnostics.gameAudioActive
                        ? 'bg-secondary-container/40 border-secondary/40 text-on-secondary-container'
                        : 'bg-surface-container-lowest border-outline-variant text-on-surface-variant'
                  }`}
                >
                  Desktop Audio: {diagnostics.gameAudioMuted ? 'Muted' : diagnostics.gameAudioActive ? 'Active' : 'Unknown'}
                </span>
                <span
                  className={`px-2 py-0.5 rounded border font-mono text-[11px] ${
                    diagnostics.micMuted || !diagnostics.micActive
                      ? 'bg-surface-container-lowest border-outline-variant text-on-surface-variant'
                      : 'bg-secondary-container/40 border-secondary/40 text-on-secondary-container'
                  }`}
                >
                  Mic: {diagnostics.micMuted ? 'Muted' : diagnostics.micActive ? 'Active' : 'Off'}
                </span>
                <span
                  className={`px-2 py-0.5 rounded border font-mono text-[11px] ${
                    diagnostics.ffmpegAvailable
                      ? 'bg-secondary-container/40 border-secondary/40 text-on-secondary-container'
                      : 'bg-error-container/50 border-error/40 text-on-error-container'
                  }`}
                >
                  FFmpeg: {diagnostics.ffmpegAvailable ? 'Ready' : 'Missing'}
                </span>
                <span
                  className={`px-2 py-0.5 rounded border font-mono text-[11px] ${
                    diagnostics.leagueWindowMode === 'Fullscreen'
                      ? 'bg-error-container/60 border-error/50 text-on-error-container'
                      : diagnostics.leagueWindowMode === 'Borderless'
                        ? 'bg-secondary-container/40 border-secondary/40 text-on-secondary-container'
                        : 'bg-surface-container-lowest border-outline-variant text-on-surface-variant'
                  }`}
                >
                  League: {diagnostics.leagueWindowMode}
                </span>
              </div>

              {diagnostics.leagueWindowMode === 'Fullscreen' && (
                <div
                  role="alert"
                  className="flex items-start gap-2 px-3 py-2 rounded-md bg-error-container/60 border border-error/40 text-on-error-container text-[12px]"
                >
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>
                    League of Legends is set to Fullscreen in <span className="font-mono">game.cfg</span>. Switch League to <strong>Borderless</strong> (ALT+ENTER or Video Settings) so Game Capture &amp; overlays hook cleanly without black frames.
                  </span>
                </div>
              )}
            </div>
          )}

          {testClipStreamUrl && (
            <div className="p-3 rounded-md bg-surface-container-low border border-outline-variant flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-semibold text-on-surface">
                  5-Second Capture Test Preview
                </span>
                <span className="font-mono text-[11px] text-secondary">
                  Confirm video &amp; audio play smoothly
                </span>
              </div>
              <video
                src={testClipStreamUrl}
                controls
                playsInline
                className="w-full max-w-md aspect-video rounded bg-black border border-outline-variant"
              />
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-md bg-surface-container-low border border-outline-variant">
            <div className="min-w-0">
              <p className="text-[13px] font-semibold text-on-surface">
                Auto-record League games on start
              </p>
              <p className="text-[12px] text-on-surface-variant">
                Runs quietly in the background using hardware Game Capture on League of Legends.exe and links post-game stats automatically.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.autoRecord}
              onClick={() =>
                onUpdateSettings(
                  { autoRecord: !settings.autoRecord },
                  `Auto-record ${!settings.autoRecord ? 'enabled' : 'disabled'}`
                )
              }
              className={`inline-flex items-center px-3 py-1.5 rounded-md border font-mono text-[12px] font-semibold transition-colors cursor-pointer shrink-0 ${
                settings.autoRecord
                  ? 'bg-primary-tint border-primary text-on-primary-tint'
                  : 'bg-surface-container-high border-outline-variant text-on-surface-variant hover:text-on-surface'
              }`}
            >
              {settings.autoRecord ? 'ON' : 'OFF'}
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-1">
            <div className="flex flex-col gap-2">
              <span className="text-[12px] font-semibold text-on-surface-variant">
                Capture Resolution
              </span>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {RESOLUTIONS.map((res) => {
                  const active = settings.resolution === res;
                  return (
                    <button
                      key={res}
                      type="button"
                      onClick={() =>
                        onUpdateSettings(
                          { resolution: res },
                          `Recording resolution set to ${res}`
                        )
                      }
                      className={`px-3 py-2 rounded-md border font-mono text-[12px] transition-colors cursor-pointer ${
                        active
                          ? 'bg-primary-tint border-primary text-on-primary-tint font-medium'
                          : 'bg-surface-container-low border-outline-variant text-on-surface-variant hover:text-on-surface'
                      }`}
                    >
                      {res}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <span className="text-[12px] font-semibold text-on-surface-variant">
                Frame Rate (FPS)
              </span>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {FPS_OPTIONS.map((fps) => {
                  const active = settings.fps === fps;
                  return (
                    <button
                      key={fps}
                      type="button"
                      onClick={() =>
                        onUpdateSettings({ fps }, `Frame rate set to ${fps} FPS`)
                      }
                      className={`px-3 py-2 rounded-md border font-mono text-[12px] transition-colors cursor-pointer whitespace-nowrap ${
                        active
                          ? 'bg-primary-tint border-primary text-on-primary-tint font-medium'
                          : 'bg-surface-container-low border-outline-variant text-on-surface-variant hover:text-on-surface'
                      }`}
                    >
                      {fps} FPS
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2 border-t border-outline-variant">
            <div className="flex flex-col gap-2">
              <span className="text-[12px] font-semibold text-on-surface-variant">
                Hardware Video Encoder
              </span>
              <div className="flex flex-wrap gap-2">
                {ENCODER_OPTIONS.map((enc) => {
                  const active = settings.encoder === enc.id;
                  return (
                    <button
                      key={enc.id}
                      type="button"
                      onClick={() =>
                        onUpdateSettings({ encoder: enc.id }, `Encoder set to ${enc.label}`)
                      }
                      className={`px-3 py-1.5 rounded-md border font-mono text-[12px] transition-colors cursor-pointer whitespace-nowrap ${
                        active
                          ? 'bg-primary-tint border-primary text-on-primary-tint font-medium'
                          : 'bg-surface-container-low border-outline-variant text-on-surface-variant hover:text-on-surface'
                      }`}
                    >
                      {enc.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <span className="text-[12px] font-semibold text-on-surface-variant block">
                    Instant Replay Clip Length ({settings.hotkeyBookmark})
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  {REPLAY_DURATIONS.map((sec) => {
                    const active = settings.replayBufferSec === sec;
                    return (
                      <button
                        key={sec}
                        type="button"
                        onClick={() =>
                          onUpdateSettings({ replayBufferSec: sec }, `Replay clip length set to ${sec}s`)
                        }
                        className={`px-2.5 py-1 rounded-md border font-mono text-[12px] transition-colors cursor-pointer ${
                          active
                            ? 'bg-primary-tint border-primary text-on-primary-tint font-medium'
                            : 'bg-surface-container-low border-outline-variant text-on-surface-variant hover:text-on-surface'
                        }`}
                      >
                        {sec}s
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 pt-1">
                <span className="text-[12px] font-semibold text-on-surface-variant">
                  Record Microphone Audio
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.captureMic}
                  onClick={() =>
                    onUpdateSettings(
                      { captureMic: !settings.captureMic },
                      `Microphone capture ${!settings.captureMic ? 'enabled' : 'muted'}`
                    )
                  }
                  className={`inline-flex items-center px-3 py-1 rounded-md border font-mono text-[12px] font-semibold transition-colors cursor-pointer shrink-0 ${
                    settings.captureMic
                      ? 'bg-primary-tint border-primary text-on-primary-tint'
                      : 'bg-surface-container-high border-outline-variant text-on-surface-variant hover:text-on-surface'
                  }`}
                >
                  {settings.captureMic ? 'ON' : 'OFF'}
                </button>
              </div>

              <div className="flex items-center justify-between gap-3 pt-1">
                <div>
                  <span className="text-[12px] font-semibold text-on-surface-variant block">
                    Auto-clip kills &amp; multikills after each match
                  </span>
                  <span className="text-[11px] text-on-surface-variant">
                    Automatically saves short MP4 highlights into Clips/ when a match ends
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.autoClipKills}
                  onClick={() =>
                    onUpdateSettings(
                      { autoClipKills: !settings.autoClipKills },
                      `Auto-clip kills ${!settings.autoClipKills ? 'enabled' : 'disabled'}`
                    )
                  }
                  className={`inline-flex items-center px-3 py-1 rounded-md border font-mono text-[12px] font-semibold transition-colors cursor-pointer shrink-0 ${
                    settings.autoClipKills
                      ? 'bg-primary-tint border-primary text-on-primary-tint'
                      : 'bg-surface-container-high border-outline-variant text-on-surface-variant hover:text-on-surface'
                  }`}
                >
                  {settings.autoClipKills ? 'ON' : 'OFF'}
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* 1b. Storage Cap, Auto-Cleanup & OBS Output Folder */}
        <section className="rounded-md bg-surface-container-lowest border border-outline-variant/45 p-6 flex flex-col gap-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <HardDrive className="w-4 h-4 text-on-surface-variant" aria-hidden="true" />
              <div>
                <h2 className="font-headline text-[18px] font-semibold text-on-surface">
                  Storage Cap &amp; OBS Imports
                </h2>
                <p className="text-[12px] text-on-surface-variant mt-0.5">
                  Automatically remove oldest unpinned recordings when over your limit, or import clips from OBS.
                </p>
              </div>
            </div>
            <span className="font-mono text-[12px] text-on-surface tabular-nums">
              {formatBytes(storageUsedBytes)}
              {settings.storageCapGb > 0 ? ` / ${settings.storageCapGb} GB` : ' (Unlimited)'}
            </span>
          </div>

          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Disk space cap">
                {[0, 5, 10, 25, 50].map((cap) => {
                  const active = settings.storageCapGb === cap;
                  return (
                    <button
                      key={cap}
                      type="button"
                      onClick={() =>
                        onUpdateSettings(
                          { storageCapGb: cap },
                          cap === 0 ? 'Storage cap turned off' : `Storage cap set to ${cap} GB`
                        )
                      }
                      className={`px-3 py-1.5 rounded-md border font-mono text-[12px] transition-colors cursor-pointer ${
                        active
                          ? 'bg-primary-tint border-primary text-on-primary-tint font-medium'
                          : 'bg-surface-container-low border-outline-variant text-on-surface-variant hover:text-on-surface'
                      }`}
                    >
                      {cap === 0 ? 'Off' : `${cap} GB`}
                    </button>
                  );
                })}
              </div>
              {settings.storageCapGb > 0 && (
                <button
                  type="button"
                  onClick={() => void onRunStorageCleanup()}
                  className="px-3 py-1.5 rounded-md bg-surface-container-low border border-outline-variant text-[12px] text-on-surface hover:border-primary font-semibold cursor-pointer"
                >
                  Run Cleanup
                </button>
              )}
            </div>
            {settings.storageCapGb > 0 && (
              <div className="w-full h-1.5 rounded-full bg-surface-container-high overflow-hidden">
                <div
                  className="h-full bg-primary rounded-full transition-[width] duration-150"
                  style={{
                    width: `${Math.min(
                      100,
                      (storageUsedBytes / (settings.storageCapGb * 1024 * 1024 * 1024)) * 100
                    )}%`,
                  }}
                />
              </div>
            )}
          </div>

          <div className="pt-3 border-t border-outline-variant flex flex-col gap-3">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <input
                type="text"
                value={obsDirDraft}
                onChange={(e) => setObsDirDraft(e.target.value)}
                placeholder={desktopConfig?.obsOutputDir || 'C:\\Users\\You\\Videos\\Leagutility'}
                aria-label="OBS output folder path"
                className="flex-1 px-3 py-2 rounded-md bg-surface-container-low border border-outline-variant font-mono text-[12px] text-on-surface placeholder:text-on-surface-variant focus:border-primary focus:outline-none"
              />
              <button
                type="button"
                disabled={obsFilesLoading}
                onClick={() => {
                  const target = obsDirDraft.trim() || desktopConfig?.obsOutputDir || '';
                  onUpdateSettings({ obsOutputDir: target });
                  void onUpdateDesktopSettings({ obsOutputDir: target });
                  void onScanObsFolder(target);
                }}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-md bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container disabled:opacity-50 text-[12px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
              >
                {obsFilesLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <FolderSearch className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>Scan OBS Folder</span>
              </button>
              {onOpenObsFolder && (
                <button
                  type="button"
                  onClick={onOpenObsFolder}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary text-[12px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
                >
                  <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Open Folder</span>
                </button>
              )}
            </div>

            {obsFilesError && (
              <p className="text-[12px] text-error">{obsFilesError}</p>
            )}

            {obsFiles.length > 0 && (
              <div className="flex flex-col divide-y divide-outline-variant border-t border-outline-variant">
                {obsFiles.map((file) => (
                  <div
                    key={file.name}
                    className="py-2.5 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="font-mono text-[12px] text-on-surface truncate">
                        {file.name}
                      </p>
                      <p className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                        {formatBytes(file.sizeBytes)} · {new Date(file.modifiedAt).toLocaleString()}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={importingObsFile === file.name}
                      onClick={() =>
                        void onImportObsFile(
                          file,
                          obsDirDraft.trim() || desktopConfig?.obsOutputDir || ''
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary disabled:opacity-50 text-[12px] font-semibold cursor-pointer"
                    >
                      {importingObsFile === file.name ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      <span>{importingObsFile === file.name ? 'Importing…' : 'Import'}</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
        </>
        )}

        {/* 1c. Windows Desktop Options */}
        {activeTab === 'desktop' && (
        <>
        <section className="rounded-md bg-surface-container-lowest border border-outline-variant/45 p-6 flex flex-col gap-3">
          <div>
            <h2 className="font-headline text-[18px] font-semibold text-on-surface">
              Windows Desktop
            </h2>
            <p className="text-[12px] text-on-surface-variant mt-0.5">
              {desktopConfig?.isTauri
                ? 'Active natively in the Tauri v2 + WebView2 desktop app.'
                : 'These options activate automatically once you build and run the Windows .exe.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 py-2 border-t border-outline-variant">
            <div className="min-w-0">
              <p className="text-[13px] font-semibold text-on-surface">
                Launch minimized to tray on Windows startup
              </p>
              <p className="text-[12px] text-on-surface-variant">
                Starts quietly in the system tray when you sign in to Windows.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.launchMinimized}
              onClick={() => {
                const next = !settings.launchMinimized;
                onUpdateSettings(
                  { launchMinimized: next },
                  `Start on login ${next ? 'enabled' : 'disabled'}`
                );
                void onUpdateDesktopSettings({ autostartEnabled: next });
              }}
              className={`inline-flex items-center px-3 py-1.5 rounded-md border font-mono text-[12px] font-semibold transition-colors cursor-pointer shrink-0 ${
                settings.launchMinimized
                  ? 'bg-primary-tint border-primary text-on-primary-tint'
                  : 'bg-surface-container-high border-outline-variant text-on-surface-variant hover:text-on-surface'
              }`}
            >
              {settings.launchMinimized ? 'ON' : 'OFF'}
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 py-2 border-t border-outline-variant">
            <div className="min-w-0">
              <p className="text-[13px] font-semibold text-on-surface">
                Global {settings.hotkeyRecord} &amp; {settings.hotkeyBookmark} hotkeys in fullscreen
              </p>
              <p className="text-[12px] text-on-surface-variant">
                Press {settings.hotkeyRecord} to start/stop recording and {settings.hotkeyBookmark} to bookmark or save a clip while League is fullscreen.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.globalHotkeysEnabled}
              onClick={() => {
                const next = !settings.globalHotkeysEnabled;
                onUpdateSettings(
                  { globalHotkeysEnabled: next },
                  `Global hotkeys ${next ? 'enabled' : 'disabled'}`
                );
                void onUpdateDesktopSettings({ globalHotkeysEnabled: next });
              }}
              className={`inline-flex items-center px-3 py-1.5 rounded-md border font-mono text-[12px] font-semibold transition-colors cursor-pointer shrink-0 ${
                settings.globalHotkeysEnabled
                  ? 'bg-primary-tint border-primary text-on-primary-tint'
                  : 'bg-surface-container-high border-outline-variant text-on-surface-variant hover:text-on-surface'
              }`}
            >
              {settings.globalHotkeysEnabled ? 'ON' : 'OFF'}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 py-3 border-t border-outline-variant">
            <div className="flex flex-col gap-1.5">
              <span className="text-[12px] font-semibold text-on-surface-variant">
                Start / Stop Recording Hotkey
              </span>
              <div className="flex items-center gap-2">
                <select
                  aria-label="Start or stop recording hotkey"
                  value={settings.hotkeyRecord}
                  onChange={(e) => {
                    const val = e.target.value;
                    onUpdateSettings({ hotkeyRecord: val }, `Record hotkey set to ${val}`);
                    void onUpdateDesktopSettings({ hotkeyRecord: val });
                  }}
                  className="flex-1 px-3 py-1.5 rounded-md bg-surface-container-low border border-outline-variant font-mono text-[12px] text-on-surface focus:border-primary focus:outline-none cursor-pointer"
                >
                  {Array.from(
                    new Set([
                      settings.hotkeyRecord,
                      'F6',
                      'F7',
                      'F8',
                      'F9',
                      'F10',
                      'F11',
                      'F12',
                      'Ctrl+F8',
                      'Alt+R',
                    ])
                  ).map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() =>
                    setCapturingKeyFor((curr) => (curr === 'record' ? null : 'record'))
                  }
                  className={`px-3 py-1.5 rounded-md border font-mono text-[11px] font-semibold cursor-pointer whitespace-nowrap ${
                    capturingKeyFor === 'record'
                      ? 'bg-primary-tint border-primary text-on-primary-tint'
                      : 'bg-surface-container-low border-outline-variant text-on-surface hover:border-primary'
                  }`}
                >
                  {capturingKeyFor === 'record' ? 'Press key…' : 'Set Key'}
                </button>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-[12px] font-semibold text-on-surface-variant">
                Highlight Bookmark / Instant Clip Hotkey
              </span>
              <div className="flex items-center gap-2">
                <select
                  aria-label="Highlight bookmark hotkey"
                  value={settings.hotkeyBookmark}
                  onChange={(e) => {
                    const val = e.target.value;
                    onUpdateSettings({ hotkeyBookmark: val }, `Bookmark hotkey set to ${val}`);
                    void onUpdateDesktopSettings({ hotkeyBookmark: val });
                  }}
                  className="flex-1 px-3 py-1.5 rounded-md bg-surface-container-low border border-outline-variant font-mono text-[12px] text-on-surface focus:border-primary focus:outline-none cursor-pointer"
                >
                  {Array.from(
                    new Set([
                      settings.hotkeyBookmark,
                      'F6',
                      'F7',
                      'F8',
                      'F9',
                      'F10',
                      'F11',
                      'F12',
                      'Ctrl+F9',
                      'Alt+C',
                    ])
                  ).map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() =>
                    setCapturingKeyFor((curr) => (curr === 'bookmark' ? null : 'bookmark'))
                  }
                  className={`px-3 py-1.5 rounded-md border font-mono text-[11px] font-semibold cursor-pointer whitespace-nowrap ${
                    capturingKeyFor === 'bookmark'
                      ? 'bg-primary-tint border-primary text-on-primary-tint'
                      : 'bg-surface-container-low border-outline-variant text-on-surface hover:border-primary'
                  }`}
                >
                  {capturingKeyFor === 'bookmark' ? 'Press key…' : 'Set Key'}
                </button>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 py-2 border-t border-outline-variant">
            <div className="min-w-0 flex items-center gap-2.5">
              <Volume2 className="w-4 h-4 text-on-surface-variant shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <p className="text-[13px] font-semibold text-on-surface">
                  Hotkey audio sound cues
                </p>
                <p className="text-[12px] text-on-surface-variant">
                  Play a subtle chime when recording starts, stops, or marks a highlight clip.
                </p>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.soundCuesEnabled}
              onClick={() =>
                onUpdateSettings(
                  { soundCuesEnabled: !settings.soundCuesEnabled },
                  `Sound cues ${!settings.soundCuesEnabled ? 'enabled' : 'muted'}`
                )
              }
              className={`inline-flex items-center px-3 py-1.5 rounded-md border font-mono text-[12px] font-semibold transition-colors cursor-pointer shrink-0 ${
                settings.soundCuesEnabled
                  ? 'bg-primary-tint border-primary text-on-primary-tint'
                  : 'bg-surface-container-high border-outline-variant text-on-surface-variant hover:text-on-surface'
              }`}
            >
              {settings.soundCuesEnabled ? 'ON' : 'OFF'}
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 py-2 border-t border-outline-variant">
            <div className="min-w-0 flex items-center gap-2.5">
              <Monitor className="w-4 h-4 text-on-surface-variant shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <p className="text-[13px] font-semibold text-on-surface">
                  Recording indicator overlay over League
                </p>
                <p className="text-[12px] text-on-surface-variant">
                  Pops up a compact click-through banner at the top of your screen for a few seconds when recording starts (works best with League in Borderless mode).
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {onTestOverlay && (
                <button
                  type="button"
                  onClick={() => void onTestOverlay()}
                  className="px-2.5 py-1.5 rounded-md bg-surface-container-low border border-outline-variant text-[12px] font-semibold text-on-surface hover:border-primary cursor-pointer"
                >
                  Test Overlay
                </button>
              )}
              <button
                type="button"
                role="switch"
                aria-checked={settings.recordingOverlayEnabled}
                onClick={() => {
                  const next = !settings.recordingOverlayEnabled;
                  onUpdateSettings(
                    { recordingOverlayEnabled: next },
                    `In-game recording overlay ${next ? 'enabled' : 'disabled'}`
                  );
                  void onUpdateDesktopSettings({ overlayEnabled: next });
                }}
                className={`inline-flex items-center px-3 py-1.5 rounded-md border font-mono text-[12px] font-semibold transition-colors cursor-pointer shrink-0 ${
                  settings.recordingOverlayEnabled
                    ? 'bg-primary-tint border-primary text-on-primary-tint'
                    : 'bg-surface-container-high border-outline-variant text-on-surface-variant hover:text-on-surface'
                }`}
              >
                {settings.recordingOverlayEnabled ? 'ON' : 'OFF'}
              </button>
            </div>
          </div>
        </section>

        <section className="rounded-md bg-surface-container-lowest border border-outline-variant/45 p-6 flex flex-col gap-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-headline text-[18px] font-semibold text-on-surface">
                App Updates
              </h2>
              <p className="text-[12px] text-on-surface-variant mt-0.5">
                Current version:{' '}
                <span className="font-mono text-on-surface tabular-nums">
                  v{updater?.currentVersion ?? '1.0.0'}
                </span>
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {updater?.status === 'available' && onInstallUpdate && (
                <button
                  type="button"
                  onClick={() => void onInstallUpdate()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container text-[12px] font-semibold cursor-pointer transition-colors"
                >
                  <ArrowUpCircle className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Update &amp; Restart</span>
                </button>
              )}

              {onCheckForUpdates && (
                <button
                  type="button"
                  disabled={
                    !updater?.configured ||
                    updater.status === 'checking' ||
                    updater.status === 'downloading' ||
                    updater.status === 'ready'
                  }
                  onClick={() => void onCheckForUpdates()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-surface-container-low border border-outline-variant text-on-surface hover:border-primary disabled:opacity-50 disabled:cursor-not-allowed text-[12px] font-semibold cursor-pointer transition-colors"
                >
                  {updater?.status === 'checking' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>
                    {updater?.status === 'checking' ? 'Checking…' : 'Check for Updates'}
                  </span>
                </button>
              )}
            </div>
          </div>

          <div className="pt-3 border-t border-outline-variant flex flex-col gap-2">
            {(!updater || updater.status === 'unsupported') && (
              <p className="text-[12px] text-on-surface-variant">
                Automatic updates run inside the signed Windows desktop app via GitHub Releases.
              </p>
            )}
            {updater?.status === 'unconfigured' && (
              <p className="text-[12px] text-on-surface-variant">
                Automatic updates aren&apos;t configured in this build yet. See{' '}
                <span className="font-mono text-on-surface">AUTO_UPDATES_GUIDE.md</span> to connect
                signed GitHub Releases.
              </p>
            )}
            {updater?.status === 'idle' && (
              <p className="text-[12px] text-on-surface-variant">
                Checks automatically on launch against signed GitHub Releases.
              </p>
            )}
            {updater?.status === 'checking' && (
              <p className="text-[12px] text-on-surface-variant">
                Checking GitHub Releases for a newer version…
              </p>
            )}
            {updater?.status === 'up-to-date' && (
              <p className="text-[12px] text-secondary font-medium">
                You&apos;re up to date on v{updater.currentVersion}.
              </p>
            )}
            {updater?.status === 'available' && (
              <div className="flex flex-col gap-1">
                <p className="text-[12px] text-primary font-semibold">
                  Version v{updater.availableVersion} is ready to install.
                </p>
                {updater.notes && (
                  <p className="text-[12px] text-on-surface-variant whitespace-pre-line">
                    {updater.notes}
                  </p>
                )}
              </div>
            )}
            {updater?.status === 'downloading' && (
              <div className="flex flex-col gap-1.5 max-w-md">
                <div className="flex items-baseline justify-between gap-2 text-[12px]">
                  <span className="text-on-surface font-medium">
                    Downloading v{updater.availableVersion}…
                  </span>
                  <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                    {updater.totalBytes && updater.totalBytes > 0
                      ? `${Math.min(100, Math.round((updater.downloadedBytes / updater.totalBytes) * 100))}%`
                      : formatBytes(updater.downloadedBytes)}
                  </span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-surface-container-high overflow-hidden">
                  <div
                    className="h-full rounded-full bg-primary transition-[width] duration-150"
                    style={{
                      width: `${
                        updater.totalBytes && updater.totalBytes > 0
                          ? Math.min(100, Math.round((updater.downloadedBytes / updater.totalBytes) * 100))
                          : 25
                      }%`,
                    }}
                  />
                </div>
              </div>
            )}
            {updater?.status === 'ready' && (
              <p className="text-[12px] text-primary font-medium">
                Installing update and restarting…
              </p>
            )}
            {updater?.status === 'error' && updater.error && (
              <p className="text-[12px] text-error flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{updater.error}</span>
              </p>
            )}
          </div>
        </section>
        </>
        )}

        {/* 2. Discord Webhook */}
        {activeTab === 'discord' && (
        <section className="rounded-md bg-surface-container-lowest border border-outline-variant/45 p-6 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-headline text-[18px] font-semibold text-on-surface">
                Discord Webhook
              </h2>
              <p className="text-[12px] text-on-surface-variant mt-0.5">
                Paste a real Discord channel webhook URL to send match summaries and clip updates
              </p>
            </div>
            <span
              className={`px-2 py-0.5 rounded font-mono text-[11px] font-medium ${
                webhookValid
                  ? 'bg-secondary-container text-on-secondary-container'
                  : 'bg-surface-container-high text-on-surface-variant'
              }`}
            >
              {webhookValid ? 'Configured' : 'Not set'}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
            <label className="md:col-span-4 flex flex-col gap-1.5">
              <span className="text-[12px] font-semibold text-on-surface-variant">
                Channel Label
              </span>
              <select
                value={settings.webhookChannel}
                onChange={(e) =>
                  onUpdateSettings(
                    { webhookChannel: e.target.value },
                    `Default channel label switched to ${e.target.value}`
                  )
                }
                className="px-3 py-2 rounded-md bg-surface-container-low border border-outline-variant text-[13px] text-on-surface focus:border-primary focus:outline-none cursor-pointer"
              >
                {DISCORD_CHANNELS.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="md:col-span-6 flex flex-col gap-1.5">
              <span className="text-[12px] font-semibold text-on-surface-variant">
                Webhook URL
              </span>
              <input
                type="url"
                value={settings.webhookUrl}
                onChange={(e) => onUpdateSettings({ webhookUrl: e.target.value })}
                placeholder="https://discord.com/api/webhooks/..."
                className="px-3 py-2 rounded-md bg-surface-container-low border border-outline-variant font-mono text-[12px] text-on-surface placeholder:text-on-surface-variant focus:border-primary focus:outline-none"
              />
            </label>

            <div className="md:col-span-2">
              <button
                type="button"
                disabled={testingWebhook || !webhookValid}
                onClick={() => void onTestWebhook()}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md bg-discord text-on-discord hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed transition-opacity text-[13px] font-semibold cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{testingWebhook ? 'Sending…' : 'Test'}</span>
              </button>
            </div>
          </div>

          {!webhookValid && settings.webhookUrl.trim() !== '' && (
            <p className="text-[12px] text-error">
              Must be an HTTPS URL on discord.com or discordapp.com starting with /api/webhooks/.
            </p>
          )}
        </section>
        )}

        {/* 3. Appearance & Themes */}
        {activeTab === 'appearance' && (
        <section className="rounded-md bg-surface-container-lowest border border-outline-variant/45 p-6 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-headline text-[18px] font-semibold text-on-surface">
                Appearance &amp; Themes
              </h2>
              <p className="text-[12px] text-on-surface-variant mt-0.5">
                Switch between curated color palettes for Leagutility
              </p>
            </div>
            <span className="font-mono text-[12px] text-on-primary-tint">
              {activeThemeMeta.name}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {THEMES.map((t) => {
              const active = settings.theme === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() =>
                    onUpdateSettings(
                      { theme: t.id as ThemeId },
                      `Theme switched to ${t.name}`
                    )
                  }
                  className={`text-left p-4 rounded-md bg-surface-container-low border flex flex-col gap-3 transition-colors cursor-pointer ${
                    active
                      ? 'border-primary'
                      : 'border-outline-variant hover:border-outline'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 w-full">
                    <span className="font-headline text-[14px] font-semibold text-on-surface">
                      {t.name}
                    </span>
                    {active && (
                      <span className="px-1.5 py-0.5 rounded bg-primary-tint text-on-primary-tint font-mono text-[10px] font-semibold shrink-0">
                        Active
                      </span>
                    )}
                  </div>
                  <svg
                    viewBox="0 0 120 28"
                    className="w-full h-7 rounded border border-outline-variant overflow-hidden"
                    aria-hidden="true"
                  >
                    <rect x="0" y="0" width="40" height="28" fill={t.swatches[0]} />
                    <rect x="40" y="0" width="40" height="28" fill={t.swatches[1]} />
                    <rect x="80" y="0" width="40" height="28" fill={t.swatches[2]} />
                  </svg>
                  <span className="text-[12px] text-on-surface-variant leading-snug">
                    {t.description}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-outline-variant">
            <div className="min-w-0">
              <p className="text-[13px] font-semibold text-on-surface">
                Sidebar snow effect
              </p>
              <p className="text-[12px] text-on-surface-variant">
                Show the animated snowfall and frosted cap on the sidebar record button.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings.showSidebarSnow}
              onClick={() =>
                onUpdateSettings(
                  { showSidebarSnow: !settings.showSidebarSnow },
                  `Sidebar snow ${!settings.showSidebarSnow ? 'enabled' : 'hidden'}`
                )
              }
              className={`inline-flex items-center px-3 py-1.5 rounded-md border font-mono text-[12px] font-semibold transition-colors cursor-pointer shrink-0 ${
                settings.showSidebarSnow
                  ? 'bg-primary-tint border-primary text-on-primary-tint'
                  : 'bg-surface-container-high border-outline-variant text-on-surface-variant hover:text-on-surface'
              }`}
            >
              {settings.showSidebarSnow ? 'ON' : 'OFF'}
            </button>
          </div>
        </section>
        )}
      </main>
    </div>
  );
}
