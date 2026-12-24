export type WorkerState =
  | 'STOPPED'
  | 'IDLE'
  | 'IN_GAME'
  | 'WAITING_POST_GAME'
  | 'FETCHING'
  | 'ERROR';

export interface RiotIdParts {
  gameName: string;
  tagLine: string;
  full: string;
}

export interface TimelineCsPoint {
  minute: number;
  playerCs: number;
  opponentCs: number;
  diff: number;
}

export interface ParsedTimelineEvent {
  id: string;
  timestampMs: number;
  seconds: number;
  category: 'kills' | 'deaths' | 'baron' | 'dragon' | 'grubs' | 'herald';
  shortLabel: string;
  label: string;
}

export interface RankedQueueSnapshot {
  queueType: 'RANKED_SOLO_5x5' | 'RANKED_FLEX_SR';
  tier: string;
  rank: string;
  leaguePoints: number;
  wins: number;
  losses: number;
}

export interface ParsedParticipantSummary {
  participantId: number;
  puuid: string;
  teamId: number;
  championName: string;
  riotIdGameName: string;
  riotIdTagLine: string;
  teamPosition: string;
  kills: number;
  deaths: number;
  assists: number;
  totalDamageDealtToChampions: number;
  totalCs: number;
  goldEarned: number;
  visionScore: number;
  win: boolean;
  isPlayer: boolean;
}

export interface ParsedRiotMatch {
  matchId: string;
  queueId: number;
  queueLabel: string;
  queueShort: string;
  gameDurationSec: number;
  gameDurationLabel: string;
  gameStartTimestamp?: number;
  gameEndTimestamp: number;
  patch: string;
  gameName: string;
  tagLine: string;
  puuid: string;
  participantId: number;
  opponentParticipantId: number | null;
  teamPosition: string;
  roleLabel: 'Top' | 'Jungle' | 'Mid' | 'Bot' | 'Support' | 'Fill';
  championName: string;
  opponentChampionName: string;
  opponentKda: string;
  result: 'Victory' | 'Defeat';
  kills: number;
  deaths: number;
  assists: number;
  totalCs: number;
  csPerMin: number;
  opponentTotalCs: number;
  opponentCsPerMin: number;
  goldEarned: number;
  opponentGoldEarned: number;
  damageDealt: number;
  opponentDamageDealt: number;
  visionScore: number;
  opponentVisionScore: number;
  killParticipationPct: number;
  score: number;
  itemIds: number[];
  itemNames: string[];
  teamKillsBlue: number;
  teamKillsRed: number;
  participants: ParsedParticipantSummary[];
  timelineCsComparison: TimelineCsPoint[];
  timelineEvents: ParsedTimelineEvent[];
  goldSeries: number[];
  csSeries: number[];
  xpSeries: number[];
}

export interface WorkerStatus {
  state: WorkerState;
  running: boolean;
  apiKeyConfigured: boolean;
  routingCluster: string;
  pollIntervalMs: number;
  postGameWaitMs: number;
  activeRiotId: RiotIdParts | null;
  lastMatchId: string | null;
  lastError: string | null;
  lastUpdated: string;
  postGameCountdownSec: number | null;
  latestParsedMatch: ParsedRiotMatch | null;
}

export interface RiotSummonerProfile {
  gameName: string;
  tagLine: string;
  puuid: string;
  profileIconId: number;
  summonerLevel: number;
  platform: string;
  rankedSolo?: RankedQueueSnapshot | null;
  rankedFlex?: RankedQueueSnapshot | null;
}

export type EncoderOption = 'auto' | 'nvenc' | 'amf' | 'qsv' | 'x264';

export type SyncSource = 'live-clock' | 'timestamp-diff' | 'duration-fallback' | 'manual' | 'auto';

export interface ObsRecordingFile {
  name: string;
  sizeBytes: number;
  modifiedAt: number;
  isClip?: boolean;
  matchId?: string | null;
  champion?: string | null;
  kda?: string | null;
  result?: string | null;
  durationSec?: number | null;
  bookmarks?: number[];
  syncOffsetSec?: number | null;
  syncSource?: SyncSource | null;
  recordingStartMs?: number | null;
  captureGameTimeSec?: number | null;
}

export interface DesktopConfigStatus {
  apiKeyConfigured: boolean;
  canWriteApiKey: boolean;
  obsOutputDir: string;
  isTauri: boolean;
  autostartEnabled: boolean;
  globalHotkeysEnabled: boolean;
  hotkeyRecord?: string;
  hotkeyBookmark?: string;
  overlayEnabled?: boolean;
}

export interface OverlayStatePayload {
  visible: boolean;
  seq: number;
  kind: string;
  title: string;
  subtitle: string;
  hotkeyRecord: string;
  hotkeyBookmark: string;
  durationMs: number;
}

export interface ObsCaptureDiagnostics {
  gpuEncoder: string;
  obsRunning: boolean;
  gameAudioActive: boolean;
  gameAudioMuted: boolean;
  micActive: boolean;
  micMuted: boolean;
  leagueRunning: boolean;
  leagueWindowMode: 'Borderless' | 'Fullscreen' | 'Windowed' | 'Unknown' | 'NotRunning';
  ffmpegAvailable: boolean;
}

export interface DesktopEventItem {
  kind: 'toggle-record' | 'bookmark';
  timestampMs: number;
}

export interface RiotLookupRequest {
  riotId?: string;
  gameName?: string;
  tagLine?: string;
  count?: number;
}

export type UpdaterState =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'error'
  | 'unconfigured'
  | 'unsupported';

export interface UpdaterStatus {
  currentVersion: string;
  configured: boolean;
  status: UpdaterState;
  availableVersion: string | null;
  notes: string | null;
  downloadedBytes: number;
  totalBytes: number | null;
  error: string | null;
}
