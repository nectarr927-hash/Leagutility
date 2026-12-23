export const RIOT_ROUTING_HOST = 'americas.api.riotgames.com';
const RIOT_BASE_URL = `https://${RIOT_ROUTING_HOST}`;
const RETRY_DELAY_MS = 3000;
const CLOUD_TIMEOUT_MS = 10_000;

export class RiotApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'RiotApiError';
    this.status = status;
    this.code = code;
  }
}

export interface RiotAccountResponse {
  puuid: string;
  gameName: string;
  tagLine: string;
}

export interface RiotParticipant {
  participantId: number;
  puuid: string;
  teamId: number;
  championName: string;
  riotIdGameName?: string;
  riotIdTagline?: string;
  summonerName?: string;
  teamPosition?: string;
  individualPosition?: string;
  kills: number;
  deaths: number;
  assists: number;
  totalMinionsKilled: number;
  neutralMinionsKilled: number;
  goldEarned: number;
  totalDamageDealtToChampions: number;
  visionScore: number;
  win: boolean;
  item0?: number;
  item1?: number;
  item2?: number;
  item3?: number;
  item4?: number;
  item5?: number;
  challenges?: {
    killParticipation?: number;
  };
}

export interface RiotMatchSummaryResponse {
  metadata: {
    matchId: string;
    participants: string[];
  };
  info: {
    queueId: number;
    gameDuration: number;
    gameEndTimestamp?: number;
    gameVersion?: string;
    participants: RiotParticipant[];
  };
}

export interface RiotTimelineParticipantFrame {
  participantId: number;
  minionsKilled: number;
  jungleMinionsKilled: number;
  totalGold: number;
  xp: number;
  level: number;
}

export interface RiotTimelineEvent {
  type: string;
  timestamp: number;
  killerId?: number;
  victimId?: number;
  assistingParticipantIds?: number[];
  monsterType?: string;
  monsterSubType?: string;
  killerTeamId?: number;
}

export interface RiotTimelineFrame {
  timestamp: number;
  participantFrames: Record<string, RiotTimelineParticipantFrame>;
  events?: RiotTimelineEvent[];
}

export interface RiotMatchTimelineResponse {
  metadata: {
    matchId: string;
  };
  info: {
    frameInterval?: number;
    frames: RiotTimelineFrame[];
  };
}

function getApiKey(): string {
  const raw = (process.env.RIOT_API_KEY || '').trim();
  const key = raw.replace(/^['"]|['"]$/g, '').trim();
  if (!key) {
    throw new RiotApiError(
      'RIOT_API_KEY is not configured on the server. Add your Riot developer key to Secrets (or local .env) and try again.',
      503,
      'MISSING_API_KEY'
    );
  }
  return key;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function validateRiotIdInput(
  gameNameRaw: string,
  tagLineRaw: string
): { gameName: string; tagLine: string } {
  const gameName = gameNameRaw.trim();
  const tagLine = tagLineRaw.trim();

  if (!gameName || gameName.length > 32) {
    throw new RiotApiError(
      'Enter a valid Riot game name (1–32 characters).',
      400,
      'INVALID_RIOT_ID'
    );
  }
  if (!tagLine || tagLine.length > 16 || !/^[a-zA-Z0-9]+$/.test(tagLine)) {
    throw new RiotApiError(
      'Enter a valid Riot tag line (letters and numbers, 1–16 characters).',
      400,
      'INVALID_RIOT_ID'
    );
  }
  return { gameName, tagLine };
}

export function validateMatchId(matchId: string): string {
  const clean = matchId.trim();
  if (!/^[A-Z0-9]+_[0-9]+$/.test(clean)) {
    throw new RiotApiError(
      'Received an unexpected match ID format from Riot API.',
      502,
      'INVALID_MATCH_ID'
    );
  }
  return clean;
}

async function riotFetchJson<T>(path: string, retryOnNotIndexed = false): Promise<T> {
  const apiKey = getApiKey();
  const url = `${RIOT_BASE_URL}${path}`;

  const doRequest = async (): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CLOUD_TIMEOUT_MS);
    try {
      return await fetch(url, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          'X-Riot-Token': apiKey,
          Accept: 'application/json',
        },
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new RiotApiError(
          'Riot API request timed out. Please try again in a moment.',
          504,
          'TIMEOUT'
        );
      }
      throw new RiotApiError(
        'Could not reach Riot API servers. Check your network connection.',
        502,
        'NETWORK_ERROR'
      );
    } finally {
      clearTimeout(timer);
    }
  };

  let res = await doRequest();

  if (retryOnNotIndexed && (res.status === 404 || res.status >= 500)) {
    await sleep(RETRY_DELAY_MS);
    res = await doRequest();
  }

  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new RiotApiError(
        'Riot API rejected the request (invalid or expired RIOT_API_KEY). Update your key in Secrets or .env.',
        res.status,
        'UNAUTHORIZED'
      );
    }
    if (res.status === 404) {
      throw new RiotApiError(
        'No matching Riot account or match was found on the Americas cluster.',
        404,
        'NOT_FOUND'
      );
    }
    if (res.status === 429) {
      throw new RiotApiError(
        'Riot API rate limit reached. Wait a few seconds and try again.',
        429,
        'RATE_LIMITED'
      );
    }
    throw new RiotApiError(
      `Riot API returned an unexpected status (${res.status}).`,
      res.status,
      'UPSTREAM_ERROR'
    );
  }

  return (await res.json()) as T;
}

const PLATFORM_BY_TAG: Record<string, string> = {
  NA1: 'na1',
  NA: 'na1',
  BR1: 'br1',
  BR: 'br1',
  LA1: 'la1',
  LAN: 'la1',
  LA2: 'la2',
  LAS: 'la2',
  OC1: 'oc1',
  OCE: 'oc1',
};

const ALLOWED_PLATFORM_HOSTS = new Set(['na1', 'br1', 'la1', 'la2', 'oc1']);

export interface RiotSummonerV4Response {
  id?: string;
  profileIconId: number;
  summonerLevel: number;
  puuid: string;
}

interface RiotLeagueEntryResponse {
  queueType: string;
  tier: string;
  rank: string;
  leaguePoints: number;
  wins: number;
  losses: number;
}

export interface RankedQueueMeta {
  queueType: 'RANKED_SOLO_5x5' | 'RANKED_FLEX_SR';
  tier: string;
  rank: string;
  leaguePoints: number;
  wins: number;
  losses: number;
}

async function getLeagueEntriesBySummonerId(
  platform: string,
  summonerId: string,
  apiKey: string
): Promise<{ rankedSolo: RankedQueueMeta | null; rankedFlex: RankedQueueMeta | null }> {
  if (!ALLOWED_PLATFORM_HOSTS.has(platform) || !summonerId.trim()) {
    return { rankedSolo: null, rankedFlex: null };
  }
  const url = `https://${platform}.api.riotgames.com/lol/league/v4/entries/by-summoner/${encodeURIComponent(summonerId.trim())}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CLOUD_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'X-Riot-Token': apiKey,
        Accept: 'application/json',
      },
    });
    if (!res.ok) return { rankedSolo: null, rankedFlex: null };
    const entries = (await res.json()) as RiotLeagueEntryResponse[];
    if (!Array.isArray(entries)) return { rankedSolo: null, rankedFlex: null };

    const soloRaw = entries.find((e) => e.queueType === 'RANKED_SOLO_5x5');
    const flexRaw = entries.find((e) => e.queueType === 'RANKED_FLEX_SR');

    const toMeta = (
      raw: RiotLeagueEntryResponse | undefined,
      qt: 'RANKED_SOLO_5x5' | 'RANKED_FLEX_SR'
    ): RankedQueueMeta | null => {
      if (!raw || typeof raw.tier !== 'string' || typeof raw.rank !== 'string') return null;
      return {
        queueType: qt,
        tier: raw.tier,
        rank: raw.rank,
        leaguePoints: Number(raw.leaguePoints) || 0,
        wins: Number(raw.wins) || 0,
        losses: Number(raw.losses) || 0,
      };
    };

    return {
      rankedSolo: toMeta(soloRaw, 'RANKED_SOLO_5x5'),
      rankedFlex: toMeta(flexRaw, 'RANKED_FLEX_SR'),
    };
  } catch {
    return { rankedSolo: null, rankedFlex: null };
  } finally {
    clearTimeout(timer);
  }
}

export async function getSummonerProfileByPuuid(
  puuid: string,
  tagLine: string
): Promise<{
  profileIconId: number;
  summonerLevel: number;
  platform: string;
  rankedSolo: RankedQueueMeta | null;
  rankedFlex: RankedQueueMeta | null;
} | null> {
  const cleanPuuid = puuid.trim();
  if (!cleanPuuid || cleanPuuid.length > 128) return null;

  const upperTag = tagLine.trim().toUpperCase();
  const platform = PLATFORM_BY_TAG[upperTag] ?? 'na1';
  if (!ALLOWED_PLATFORM_HOSTS.has(platform)) return null;

  const apiKey = getApiKey();
  const url = `https://${platform}.api.riotgames.com/lol/summoner/v4/summoners/by-puuid/${encodeURIComponent(cleanPuuid)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CLOUD_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'X-Riot-Token': apiKey,
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as RiotSummonerV4Response;
    if (typeof data.profileIconId !== 'number' || typeof data.summonerLevel !== 'number') {
      return null;
    }

    const ranked =
      typeof data.id === 'string' && data.id.trim()
        ? await getLeagueEntriesBySummonerId(platform, data.id, apiKey)
        : { rankedSolo: null, rankedFlex: null };

    return {
      profileIconId: data.profileIconId,
      summonerLevel: data.summonerLevel,
      platform: platform.toUpperCase(),
      rankedSolo: ranked.rankedSolo,
      rankedFlex: ranked.rankedFlex,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function getAccountByRiotId(
  gameNameRaw: string,
  tagLineRaw: string
): Promise<RiotAccountResponse> {
  const { gameName, tagLine } = validateRiotIdInput(gameNameRaw, tagLineRaw);
  const path = `/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}`;
  return riotFetchJson<RiotAccountResponse>(path, false);
}

export async function getRecentMatchIds(puuid: string, count = 5): Promise<string[]> {
  const cleanPuuid = puuid.trim();
  if (!cleanPuuid || cleanPuuid.length > 128) {
    throw new RiotApiError('Invalid player PUUID received from Riot API.', 502, 'INVALID_PUUID');
  }
  const safeCount = Math.min(10, Math.max(1, Math.floor(count || 5)));
  const path = `/lol/match/v5/matches/by-puuid/${encodeURIComponent(cleanPuuid)}/ids?start=0&count=${safeCount}`;
  const ids = await riotFetchJson<string[]>(path, true);
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new RiotApiError(
      'No recent matches found for this Riot ID on the Americas cluster.',
      404,
      'NO_MATCHES'
    );
  }
  return ids.map((id) => validateMatchId(id));
}

export async function getLatestMatchId(puuid: string): Promise<string> {
  const ids = await getRecentMatchIds(puuid, 1);
  return ids[0];
}

export async function getMatchSummary(matchId: string): Promise<RiotMatchSummaryResponse> {
  const validId = validateMatchId(matchId);
  return riotFetchJson<RiotMatchSummaryResponse>(`/lol/match/v5/matches/${encodeURIComponent(validId)}`, true);
}

export async function getMatchTimeline(matchId: string): Promise<RiotMatchTimelineResponse> {
  const validId = validateMatchId(matchId);
  return riotFetchJson<RiotMatchTimelineResponse>(
    `/lol/match/v5/matches/${encodeURIComponent(validId)}/timeline`,
    true
  );
}
