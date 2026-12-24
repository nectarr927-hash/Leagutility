import 'dotenv/config';
import type {
  ParsedRiotMatch,
  RiotIdParts,
  RiotSummonerProfile,
  WorkerState,
  WorkerStatus,
} from '../../src/shared/riotTypes';
import { LiveClientDetector } from './liveClientDetector';
import { parseRiotMatchData } from './matchParser';
import {
  getAccountByRiotId,
  getLatestMatchId,
  getMatchSummary,
  getMatchTimeline,
  getRecentMatchIds,
  getSummonerProfileByPuuid,
  RIOT_ROUTING_HOST,
  RiotApiError,
} from './riotApiClient';

export async function fetchLatestParsedMatch(
  gameName: string,
  tagLine: string
): Promise<ParsedRiotMatch> {
  // Step 2a: Resolve Riot ID -> PUUID (ACCOUNT-V1)
  const account = await getAccountByRiotId(gameName, tagLine);

  // Step 2b: Resolve latest matchId (MATCH-V5) on the player's regional cluster
  const matchId = await getLatestMatchId(account.puuid, account.tagLine);

  // Step 2c: Fetch match summary & timeline in parallel (with 3s retry-once on 404/5xx)
  const [summary, timeline] = await Promise.all([
    getMatchSummary(matchId),
    getMatchTimeline(matchId),
  ]);

  // Step 3: Parse CS, lane opponent, and 3-minute interval CS comparison array
  return parseRiotMatchData(account, summary, timeline);
}

export async function fetchRecentParsedMatches(
  gameName: string,
  tagLine: string,
  count = 20
): Promise<{ matches: ParsedRiotMatch[]; profile: RiotSummonerProfile | null }> {
  const account = await getAccountByRiotId(gameName, tagLine);

  const [matchIds, summonerMeta] = await Promise.all([
    getRecentMatchIds(account.puuid, count, account.tagLine),
    getSummonerProfileByPuuid(account.puuid, account.tagLine),
  ]);

  const profile: RiotSummonerProfile | null = summonerMeta
    ? {
        gameName: account.gameName,
        tagLine: account.tagLine,
        puuid: account.puuid,
        profileIconId: summonerMeta.profileIconId,
        summonerLevel: summonerMeta.summonerLevel,
        platform: summonerMeta.platform,
        rankedSolo: summonerMeta.rankedSolo,
        rankedFlex: summonerMeta.rankedFlex,
      }
    : null;

  const matches: ParsedRiotMatch[] = [];
  // Fetch in small sequential steps to stay comfortably under Riot dev key rate limits
  for (const matchId of matchIds) {
    try {
      const [summary, timeline] = await Promise.all([
        getMatchSummary(matchId),
        getMatchTimeline(matchId),
      ]);
      matches.push(parseRiotMatchData(account, summary, timeline));
    } catch (err) {
      // Skip individual corrupted/unavailable matches unless all fail
      console.warn(`[riot-worker] Skipping match ${matchId}:`, err instanceof Error ? err.message : err);
    }
  }

  if (matches.length === 0) {
    throw new RiotApiError(
      'Could not load any match details for this Riot ID. Please try again shortly.',
      502,
      'MATCH_FETCH_FAILED'
    );
  }

  return { matches, profile };
}

export class RiotMatchWorker {
  private readonly detector: LiveClientDetector;
  private state: WorkerState = 'STOPPED';
  private running = false;
  private activeRiotId: RiotIdParts | null = null;
  private lastMatchId: string | null = null;
  private lastError: string | null = null;
  private lastUpdated = new Date().toISOString();
  private postGameCountdownSec: number | null = null;
  private latestParsedMatch: ParsedRiotMatch | null = null;
  private fetchInFlight = false;

  private lastState: WorkerState = 'STOPPED';
  private readonly onGameStart?: (riotId: RiotIdParts | null) => void;
  private readonly onGameEnd?: (riotId: RiotIdParts | null) => void;

  constructor(options?: {
    pollIntervalMs?: number;
    postGameWaitMs?: number;
    onGameStart?: (riotId: RiotIdParts | null) => void;
    onGameEnd?: (riotId: RiotIdParts | null) => void;
  }) {
    this.onGameStart = options?.onGameStart;
    this.onGameEnd = options?.onGameEnd;

    this.detector = new LiveClientDetector({
      pollIntervalMs: options?.pollIntervalMs ?? 5000,
      postGameWaitMs: options?.postGameWaitMs ?? 8000,
      onStateChange: (nextState, riotId, countdownSec) => {
        if (this.fetchInFlight && nextState !== 'STOPPED') return;
        const prevState = this.lastState;
        this.lastState = nextState;
        this.state = nextState;
        this.activeRiotId = riotId;
        this.postGameCountdownSec = countdownSec;
        this.lastUpdated = new Date().toISOString();

        if (prevState !== 'IN_GAME' && nextState === 'IN_GAME') {
          this.onGameStart?.(riotId);
        } else if (prevState === 'IN_GAME' && nextState !== 'IN_GAME') {
          this.onGameEnd?.(riotId);
        }
      },
      onMatchFinished: (riotId) => {
        void this.handleMatchFinished(riotId);
      },
    });
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.lastError = null;
    this.detector.start();
  }

  public stop(): void {
    this.running = false;
    this.postGameCountdownSec = null;
    this.detector.stop();
  }

  public getStatus(): WorkerStatus {
    return {
      state: this.state,
      running: this.running,
      apiKeyConfigured: Boolean((process.env.RIOT_API_KEY || '').trim()),
      routingCluster: RIOT_ROUTING_HOST,
      pollIntervalMs: this.detector.getPollIntervalMs(),
      postGameWaitMs: this.detector.getPostGameWaitMs(),
      activeRiotId: this.activeRiotId,
      lastMatchId: this.lastMatchId,
      lastError: this.lastError,
      lastUpdated: this.lastUpdated,
      postGameCountdownSec: this.postGameCountdownSec,
      latestParsedMatch: this.latestParsedMatch,
    };
  }

  public async lookupLatestMatch(
    gameName: string,
    tagLine: string
  ): Promise<ParsedRiotMatch> {
    this.fetchInFlight = true;
    this.state = 'FETCHING';
    this.lastError = null;
    this.postGameCountdownSec = null;
    this.lastUpdated = new Date().toISOString();

    try {
      const parsed = await fetchLatestParsedMatch(gameName, tagLine);
      this.lastError = null;
      this.state = this.running ? 'IDLE' : 'STOPPED';
      this.lastUpdated = new Date().toISOString();
      this.detector.notifyFetchComplete(this.state);
      return parsed;
    } catch (err) {
      const message =
        err instanceof RiotApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Unexpected error while fetching match data from Riot API.';
      this.lastError = message;
      this.state = 'ERROR';
      this.lastUpdated = new Date().toISOString();
      this.detector.notifyFetchComplete(this.running ? 'IDLE' : 'STOPPED');
      throw err;
    } finally {
      this.fetchInFlight = false;
    }
  }

  public async lookupRecentMatches(
    gameName: string,
    tagLine: string,
    count = 20
  ): Promise<{ matches: ParsedRiotMatch[]; profile: RiotSummonerProfile | null }> {
    this.fetchInFlight = true;
    this.state = 'FETCHING';
    this.lastError = null;
    this.postGameCountdownSec = null;
    this.lastUpdated = new Date().toISOString();

    try {
      const result = await fetchRecentParsedMatches(gameName, tagLine, count);
      this.lastError = null;
      this.state = this.running ? 'IDLE' : 'STOPPED';
      this.lastUpdated = new Date().toISOString();
      this.detector.notifyFetchComplete(this.state);
      return result;
    } catch (err) {
      const message =
        err instanceof RiotApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Unexpected error while fetching match history from Riot API.';
      this.lastError = message;
      this.state = 'ERROR';
      this.lastUpdated = new Date().toISOString();
      this.detector.notifyFetchComplete(this.running ? 'IDLE' : 'STOPPED');
      throw err;
    } finally {
      this.fetchInFlight = false;
    }
  }

  private async handleMatchFinished(riotId: RiotIdParts): Promise<void> {
    if (this.fetchInFlight) return;
    console.log(`[riot-worker] Match ended for ${riotId.full}. Fetching latest match...`);
    try {
      const parsed = await this.lookupLatestMatch(riotId.gameName, riotId.tagLine);
      this.latestParsedMatch = parsed;
      this.lastMatchId = parsed.matchId;
      console.log(
        `[riot-worker] Parsed ${parsed.matchId} (${parsed.championName} vs ${parsed.opponentChampionName}) — ${parsed.totalCs} CS (${parsed.csPerMin}/min)`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[riot-worker] Failed to fetch match for ${riotId.full}: ${msg}`);
    }
  }
}

// Standalone Windows CLI entry point: `npx tsx server/riot/worker.ts`
const isDirectRun =
  typeof process.argv[1] === 'string' &&
  /worker\.(ts|js|cjs|mjs)$/.test(process.argv[1]);

if (isDirectRun) {
  const worker = new RiotMatchWorker();
  console.log('[riot-worker] Starting standalone League Live Client detector...');
  console.log('[riot-worker] Polling https://127.0.0.1:2999/liveclientdata/activeplayer every 5s');
  console.log(
    `[riot-worker] Routing cluster: ${RIOT_ROUTING_HOST} | RIOT_API_KEY configured: ${Boolean(
      (process.env.RIOT_API_KEY || '').trim()
    )}`
  );
  worker.start();

  const shutdown = () => {
    console.log('\n[riot-worker] Stopping worker...');
    worker.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
