import https from 'node:https';
import type { RiotIdParts, WorkerState } from '../../src/shared/riotTypes';

const LIVE_CLIENT_HOST = '127.0.0.1';
const LIVE_CLIENT_PORT = 2999;
const LIVE_CLIENT_PATH = '/liveclientdata/activeplayer';
const REQUEST_TIMEOUT_MS = 2500;

/**
 * Dedicated HTTPS agent scoped strictly to Riot's local Live Client Data API
 * on loopback (127.0.0.1:2999), which uses a self-signed TLS certificate.
 * Outbound Riot Cloud API calls never share this agent.
 */
const localhostAgent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: false,
});

interface LiveActivePlayerPayload {
  riotId?: string;
  riotIdGameName?: string;
  riotIdTagLine?: string;
  summonerName?: string;
}

export function parseRiotIdParts(payload: LiveActivePlayerPayload): RiotIdParts | null {
  if (payload.riotIdGameName && payload.riotIdTagLine) {
    const gameName = payload.riotIdGameName.trim();
    const tagLine = payload.riotIdTagLine.trim();
    if (gameName && tagLine) {
      return { gameName, tagLine, full: `${gameName}#${tagLine}` };
    }
  }

  const combined = (payload.riotId || payload.summonerName || '').trim();
  const hashIdx = combined.lastIndexOf('#');
  if (hashIdx > 0 && hashIdx < combined.length - 1) {
    const gameName = combined.slice(0, hashIdx).trim();
    const tagLine = combined.slice(hashIdx + 1).trim();
    if (gameName && tagLine) {
      return { gameName, tagLine, full: `${gameName}#${tagLine}` };
    }
  }

  return null;
}

function queryLocalActivePlayer(): Promise<LiveActivePlayerPayload | null> {
  return new Promise((resolve) => {
    const req = https.request(
      {
        hostname: LIVE_CLIENT_HOST,
        port: LIVE_CLIENT_PORT,
        path: LIVE_CLIENT_PATH,
        method: 'GET',
        agent: localhostAgent,
        timeout: REQUEST_TIMEOUT_MS,
        headers: {
          Accept: 'application/json',
        },
      },
      (res) => {
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          resolve(null);
          return;
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          if (body.length < 1_000_000) body += chunk;
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(body) as LiveActivePlayerPayload);
          } catch {
            resolve(null);
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => {
      resolve(null);
    });
    req.end();
  });
}

export interface LiveClientDetectorOptions {
  pollIntervalMs?: number;
  postGameWaitMs?: number;
  onStateChange: (
    state: WorkerState,
    activeRiotId: RiotIdParts | null,
    countdownSec: number | null
  ) => void;
  onMatchFinished: (riotId: RiotIdParts) => void;
}

export class LiveClientDetector {
  private readonly pollIntervalMs: number;
  private readonly postGameWaitMs: number;
  private readonly onStateChange: LiveClientDetectorOptions['onStateChange'];
  private readonly onMatchFinished: LiveClientDetectorOptions['onMatchFinished'];

  private pollTimer: NodeJS.Timeout | null = null;
  private postGameTimer: NodeJS.Timeout | null = null;
  private countdownTimer: NodeJS.Timeout | null = null;
  private state: WorkerState = 'STOPPED';
  private activeRiotId: RiotIdParts | null = null;
  private pollingInFlight = false;

  constructor(options: LiveClientDetectorOptions) {
    this.pollIntervalMs = options.pollIntervalMs ?? 5000;
    this.postGameWaitMs = options.postGameWaitMs ?? 8000;
    this.onStateChange = options.onStateChange;
    this.onMatchFinished = options.onMatchFinished;
  }

  public getPollIntervalMs(): number {
    return this.pollIntervalMs;
  }

  public getPostGameWaitMs(): number {
    return this.postGameWaitMs;
  }

  public start(): void {
    if (this.pollTimer) return;
    this.setState('IDLE', null, null);
    void this.pollOnce();
    this.pollTimer = setInterval(() => {
      void this.pollOnce();
    }, this.pollIntervalMs);
  }

  public stop(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.clearPostGameTimers();
    this.setState('STOPPED', null, null);
  }

  public notifyFetchComplete(nextState: WorkerState = 'IDLE'): void {
    if (!this.pollTimer) {
      this.setState('STOPPED', null, null);
      return;
    }
    this.setState(nextState, this.activeRiotId, null);
  }

  private clearPostGameTimers(): void {
    if (this.postGameTimer) {
      clearTimeout(this.postGameTimer);
      this.postGameTimer = null;
    }
    if (this.countdownTimer) {
      clearInterval(this.countdownTimer);
      this.countdownTimer = null;
    }
  }

  private setState(
    next: WorkerState,
    riotId: RiotIdParts | null,
    countdownSec: number | null
  ): void {
    this.state = next;
    this.activeRiotId = riotId;
    this.onStateChange(next, riotId, countdownSec);
  }

  private async pollOnce(): Promise<void> {
    if (this.pollingInFlight) return;
    this.pollingInFlight = true;
    try {
      const payload = await queryLocalActivePlayer();
      if (payload) {
        const parsed = parseRiotIdParts(payload);
        if (parsed) {
          this.clearPostGameTimers();
          if (this.state !== 'IN_GAME' || this.activeRiotId?.full !== parsed.full) {
            this.setState('IN_GAME', parsed, null);
          }
        }
        return;
      }

      // Endpoint unreachable: if we were IN_GAME, wait postGameWaitMs before fetching
      if (this.state === 'IN_GAME' && this.activeRiotId) {
        const finishedRiotId = this.activeRiotId;
        let remaining = Math.ceil(this.postGameWaitMs / 1000);
        this.setState('WAITING_POST_GAME', finishedRiotId, remaining);

        this.clearPostGameTimers();
        this.countdownTimer = setInterval(() => {
          remaining = Math.max(0, remaining - 1);
          if (this.state === 'WAITING_POST_GAME') {
            this.onStateChange('WAITING_POST_GAME', finishedRiotId, remaining);
          }
        }, 1000);

        this.postGameTimer = setTimeout(() => {
          this.clearPostGameTimers();
          this.onMatchFinished(finishedRiotId);
        }, this.postGameWaitMs);
      }
    } finally {
      this.pollingInFlight = false;
    }
  }
}
