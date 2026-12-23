import { useEffect, useState } from 'react';

const FALLBACK_DDRAGON_VERSION = '16.24.1';
const STORAGE_KEY = 'leagutility_ddragon_version';

const SPECIAL_CHAMPION_KEYS: Record<string, string> = {
  aurelionsol: 'AurelionSol',
  belveth: 'Belveth',
  chogath: 'Chogath',
  drmundo: 'DrMundo',
  fiddlesticks: 'Fiddlesticks',
  jarvaniv: 'JarvanIV',
  kaisa: 'Kaisa',
  khazix: 'Khazix',
  kogmaw: 'KogMaw',
  ksante: 'KSante',
  leblanc: 'Leblanc',
  leesin: 'LeeSin',
  masteryi: 'MasterYi',
  missfortune: 'MissFortune',
  monkeyking: 'MonkeyKing',
  wukong: 'MonkeyKing',
  nunuwillump: 'Nunu',
  nunu: 'Nunu',
  reksai: 'RekSai',
  renataglasc: 'Renata',
  renata: 'Renata',
  tahmkench: 'TahmKench',
  twistedfate: 'TwistedFate',
  velkoz: 'Velkoz',
  xinzhao: 'XinZhao',
};

let cachedVersion: string = (() => {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved && /^\d+\.\d+\.\d+$/.test(saved)) return saved;
  } catch {
    // Ignore storage errors
  }
  return FALLBACK_DDRAGON_VERSION;
})();

let inflightVersionFetch: Promise<string> | null = null;
const versionListeners = new Set<(ver: string) => void>();

export function getCachedDDragonVersion(): string {
  return cachedVersion;
}

export function fetchLatestDDragonVersion(): Promise<string> {
  if (inflightVersionFetch) return inflightVersionFetch;
  inflightVersionFetch = fetch('https://ddragon.leagueoflegends.com/api/versions.json')
    .then(async (res) => {
      if (!res.ok) return cachedVersion;
      const list = (await res.json()) as unknown;
      if (Array.isArray(list) && typeof list[0] === 'string' && /^\d+\.\d+\.\d+$/.test(list[0])) {
        cachedVersion = list[0];
        try {
          window.localStorage.setItem(STORAGE_KEY, cachedVersion);
        } catch {
          // Ignore storage errors
        }
        versionListeners.forEach((fn) => fn(cachedVersion));
      }
      return cachedVersion;
    })
    .catch(() => cachedVersion);
  return inflightVersionFetch;
}

export function useDDragonVersion(): string {
  const [version, setVersion] = useState<string>(cachedVersion);

  useEffect(() => {
    versionListeners.add(setVersion);
    void fetchLatestDDragonVersion();
    return () => {
      versionListeners.delete(setVersion);
    };
  }, []);

  return version;
}

export function resolveDDragonChampionKey(rawName: string): string {
  const stripped = rawName.replace(/\s*\(You\)\s*$/i, '').trim();
  if (!stripped) return '';

  const normalized = stripped.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (SPECIAL_CHAMPION_KEYS[normalized]) {
    return SPECIAL_CHAMPION_KEYS[normalized];
  }

  // Strip spaces, apostrophes, periods, ampersands while preserving Riot PascalCase
  return stripped.replace(/[^a-zA-Z0-9]/g, '');
}

export function getChampionPortraitUrl(rawName: string, version = cachedVersion): string | null {
  const key = resolveDDragonChampionKey(rawName);
  if (!key) return null;
  return `https://ddragon.leagueoflegends.com/cdn/${version}/img/champion/${key}.png`;
}

export function getSummonerIconUrl(profileIconId: number, version = cachedVersion): string {
  return `https://ddragon.leagueoflegends.com/cdn/${version}/img/profileicon/${profileIconId}.png`;
}

export function getItemIconUrl(itemId: number, version = cachedVersion): string {
  return `https://ddragon.leagueoflegends.com/cdn/${version}/img/item/${itemId}.png`;
}

export function getChampionInitials(rawName: string): string {
  const cleaned = rawName.replace(/\s*\(You\)\s*$/i, '').trim();
  if (!cleaned) return '?';
  const parts = cleaned.split(/\s+/);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}
