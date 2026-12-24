import type { EncoderOption, SyncSource, TimelineCsPoint } from './shared/riotTypes';

export type { EncoderOption, SyncSource };

export type ViewId = 'account' | 'library' | 'clips' | 'replay' | 'builds' | 'settings';

export type ThemeId = 'midnight' | 'hextech' | 'void' | 'daylight';

export type ResolutionOption = '720p' | '1080p' | '1440p' | '4K';

export type FpsOption = '30' | '60' | '120' | '144';

export type EventCategory = 'kills' | 'deaths' | 'baron' | 'dragon' | 'grubs' | 'herald' | 'bookmark';

export interface TimelineEvent {
  id: string;
  time: string;
  seconds: number;
  pct: number;
  category: EventCategory;
  shortLabel: string;
  label: string;
  timestampMs?: number;
  isVodBookmark?: boolean;
}

export interface ScoreboardEntry {
  champion: string;
  summonerId?: string;
  iconKey: string;
  kda: string;
  damage: string;
  isPlayer?: boolean;
}

export interface ItemPurchase {
  time: string;
  name: string;
  itemId?: number;
}

export interface GraphSeries {
  delta: string;
  peak: string;
  line: string;
  area: string;
  dotX: number;
  dotY: number;
}

export type GraphMetricKey = 'gold' | 'cs' | 'xp' | 'apm';

export interface MatchRecord {
  id: string;
  queue: string;
  queueShort: string;
  queueKey: 'solo' | 'flex' | 'other';
  role: 'Top' | 'Jungle' | 'Mid' | 'Bot' | 'Support' | 'Fill';
  result: 'Victory' | 'Defeat';
  timeAgo: string;
  recordedDate: string;
  gameStartTimestamp?: number;
  gameEndTimestamp?: number;
  patch: string;
  duration: string;
  durationSeconds: number;
  champion: string;
  championIconKey: string;
  summoner: string;
  rank: string;
  kills: number;
  deaths: number;
  assists: number;
  cs: number;
  csPerMin: number;
  gold: string;
  goldEarned?: number;
  damageDealt?: number;
  kp: string;
  vision: number;
  buildSummary: string;
  opponent: string;
  opponentSummoner?: string;
  opponentIconKey: string;
  opponentKda: string;
  score: number;
  scoreHud: string;
  winrateSummary: string;
  events: TimelineEvent[];
  blueTeam: ScoreboardEntry[];
  redTeam: ScoreboardEntry[];
  matchup: {
    metric: string;
    player: string;
    opponent: string;
  }[];
  items: ItemPurchase[];
  radarPoints: string;
  graphs: Record<GraphMetricKey, GraphSeries>;
  clipTitle: string;
  clipInPct: number;
  clipOutPct: number;
  source?: 'demo' | 'riot';
  participantId?: number;
  opponentParticipantId?: number | null;
  teamPosition?: string;
  timelineCsComparison?: TimelineCsPoint[];
  itemIds?: number[];
  vodId?: string;
}

export interface LocalVodMeta {
  id: string;
  title: string;
  createdAt: number;
  durationSec: number;
  sizeBytes: number;
  mimeType: string;
  resolution: ResolutionOption;
  fps: FpsOption;
  matchId?: string;
  pinned?: boolean;
  bookmarks?: number[];
  nativeFileName?: string;
  isClip?: boolean;
  champion?: string;
  kda?: string;
  result?: string;
  syncOffsetSec?: number;
  syncSource?: SyncSource;
  recordingStartMs?: number;
  captureGameTimeSec?: number;
}

export interface ObsStatusSnapshot {
  available: boolean;
  host: string;
  port: number;
  mode: 'obs-websocket' | 'obs-sidecar' | 'browser-capture' | string;
  recording: boolean;
  replayBufferActive?: boolean;
  autoRecord: boolean;
  engineInstalled?: boolean;
  engineInstalling?: boolean;
  engineLabel?: string;
  encoder?: string;
  lastOutputPath?: string | null;
  lastClipPath?: string | null;
  message: string;
}

export interface MatchNote {
  id: number;
  matchId: string;
  eventKey: string;
  text: string;
}

export interface ChampionStat {
  name: string;
  iconKey: string;
  wins: number;
  losses: number;
  cs: number;
  dmg: number;
  kills: number;
  mins: number;
  queue: 'solo' | 'flex' | 'other';
}

export interface RankSnapshot {
  timestamp: number;
  queue: 'solo' | 'flex';
  tier: string;
  rank: string;
  lp: number;
  wins: number;
  losses: number;
}

export interface SavedBuild {
  id: number;
  champ: string;
  title: string;
  url?: string;
  startingItemIds?: number[];
  coreItemIds?: number[];
  situationalItemIds?: number[];
  runesNote?: string;
  spellsNote?: string;
  createdAt?: number;
}

export interface AppSettings {
  resolution: ResolutionOption;
  fps: FpsOption;
  encoder: EncoderOption;
  captureMic: boolean;
  replayBufferSec: number;
  webhookChannel: string;
  webhookUrl: string;
  theme: ThemeId;
  autoRecord: boolean;
  autoClipKills: boolean;
  storageCapGb: number;
  obsOutputDir: string;
  autoSyncOnLaunch: boolean;
  launchMinimized: boolean;
  globalHotkeysEnabled: boolean;
  hotkeyRecord: string;
  hotkeyBookmark: string;
  soundCuesEnabled: boolean;
  recordingOverlayEnabled: boolean;
  showSidebarSnow: boolean;
}

export interface ThemeMeta {
  id: ThemeId;
  name: string;
  description: string;
  swatches: [string, string, string];
}

declare global {
  interface Window {
    leagutilityDesktop?: {
      isElectron: boolean;
      platform: string;
      openExternal?: (url: string) => void;
    };
  }
}
