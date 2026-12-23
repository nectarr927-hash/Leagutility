import { useEffect, useState } from 'react';
import { getCachedDDragonVersion, useDDragonVersion } from './championIcons';

export interface ItemCatalogEntry {
  id: number;
  name: string;
  gold: number;
  plaintext: string;
}

export type ItemCatalogMap = Record<number, ItemCatalogEntry>;

interface CachedPayload {
  version: string;
  items: ItemCatalogMap;
}

const STORAGE_KEY = 'leagutility_item_catalog_v1';

let memoryCache: CachedPayload | null = (() => {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedPayload;
    if (parsed && typeof parsed.version === 'string' && parsed.items) {
      return parsed;
    }
  } catch {
    // Ignore storage errors
  }
  return null;
})();

let inflightFetch: Promise<ItemCatalogMap> | null = null;
let inflightVersion: string | null = null;
const listeners = new Set<(items: ItemCatalogMap) => void>();

interface RawDDragonItem {
  name?: string;
  plaintext?: string;
  gold?: {
    total?: number;
    purchasable?: boolean;
  };
  maps?: Record<string, boolean>;
  tags?: string[];
  requiredAlly?: string;
  hideFromAll?: boolean;
}

function parseItemCatalog(rawData: Record<string, RawDDragonItem>): ItemCatalogMap {
  const result: ItemCatalogMap = {};
  const seenNames = new Map<string, number>();

  for (const [idStr, item] of Object.entries(rawData)) {
    const id = Number(idStr);
    if (!Number.isFinite(id) || id <= 0) continue;
    const name = (item.name ?? '').trim();
    if (!name) continue;
    if (item.hideFromAll) continue;
    if (item.maps && item.maps['11'] === false) continue;
    if (item.gold?.purchasable === false) continue;
    if (item.requiredAlly) continue;

    // Exclude trinkets (Ward slot) from the standard build item picker
    const tags = item.tags ?? [];
    if (tags.includes('Trinket') && (item.gold?.total ?? 0) === 0) continue;

    const gold = typeof item.gold?.total === 'number' ? Math.max(0, item.gold.total) : 0;
    const entry: ItemCatalogEntry = {
      id,
      name,
      gold,
      plaintext: (item.plaintext ?? '').trim(),
    };

    // Always store by ID so Match Replay / saved build lookups resolve every item ID
    result[id] = entry;
    seenNames.set(name.toLowerCase(), id);
  }

  return result;
}

export function fetchItemCatalog(version = getCachedDDragonVersion()): Promise<ItemCatalogMap> {
  if (memoryCache && memoryCache.version === version && Object.keys(memoryCache.items).length > 0) {
    return Promise.resolve(memoryCache.items);
  }
  if (inflightFetch && inflightVersion === version) {
    return inflightFetch;
  }

  inflightVersion = version;
  inflightFetch = fetch(`https://ddragon.leagueoflegends.com/cdn/${version}/data/en_US/item.json`)
    .then(async (res) => {
      if (!res.ok) return memoryCache?.items ?? {};
      const json = (await res.json()) as { data?: Record<string, RawDDragonItem> };
      const parsed = json?.data ? parseItemCatalog(json.data) : {};
      if (Object.keys(parsed).length > 0) {
        memoryCache = { version, items: parsed };
        try {
          window.localStorage.setItem(STORAGE_KEY, JSON.stringify(memoryCache));
        } catch {
          // Ignore quota errors
        }
        listeners.forEach((fn) => fn(parsed));
      }
      return parsed;
    })
    .catch(() => memoryCache?.items ?? {})
    .finally(() => {
      inflightFetch = null;
      inflightVersion = null;
    });

  return inflightFetch;
}

export function useItemCatalog(): { items: ItemCatalogMap; loading: boolean } {
  const version = useDDragonVersion();
  const [items, setItems] = useState<ItemCatalogMap>(() => memoryCache?.items ?? {});
  const [loading, setLoading] = useState<boolean>(
    () => !(memoryCache && memoryCache.version === version && Object.keys(memoryCache.items).length > 0)
  );

  useEffect(() => {
    listeners.add(setItems);
    const hasCurrent =
      memoryCache && memoryCache.version === version && Object.keys(memoryCache.items).length > 0;
    if (hasCurrent) {
      setItems(memoryCache!.items);
      setLoading(false);
    } else {
      setLoading(true);
      void fetchItemCatalog(version).then((data) => {
        setItems(data);
        setLoading(false);
      });
    }
    return () => {
      listeners.delete(setItems);
    };
  }, [version]);

  return { items, loading };
}

export function getItemName(itemId: number | undefined, catalog: ItemCatalogMap): string {
  if (!itemId) return 'Unknown Item';
  return catalog[itemId]?.name ?? `Item #${itemId}`;
}

export function sumItemGold(itemIds: number[] | undefined, catalog: ItemCatalogMap): number {
  if (!itemIds || itemIds.length === 0) return 0;
  return itemIds.reduce((sum, id) => sum + (catalog[id]?.gold ?? 0), 0);
}

export function formatGold(gold: number): string {
  return `${gold.toLocaleString()}g`;
}

export function searchCatalogItems(
  query: string,
  catalog: ItemCatalogMap,
  limit = 24
): ItemCatalogEntry[] {
  const q = query.trim().toLowerCase();
  const dedup = new Map<string, ItemCatalogEntry>();

  for (const entry of Object.values(catalog)) {
    const key = entry.name.toLowerCase();
    // Skip duplicate Arena/mode variants by preferring standard priced item
    if (!dedup.has(key)) {
      dedup.set(key, entry);
    }
  }

  const list = Array.from(dedup.values());
  const filtered = q
    ? list.filter(
        (item) =>
          item.name.toLowerCase().includes(q) ||
          item.plaintext.toLowerCase().includes(q)
      )
    : list;

  // Sort: exact prefix matches first, then higher-tier completed items when browsing empty query
  filtered.sort((a, b) => {
    if (q) {
      const aStarts = a.name.toLowerCase().startsWith(q) ? 0 : 1;
      const bStarts = b.name.toLowerCase().startsWith(q) ? 0 : 1;
      if (aStarts !== bStarts) return aStarts - bStarts;
      return a.name.localeCompare(b.name);
    }
    if (b.gold !== a.gold) return b.gold - a.gold;
    return a.name.localeCompare(b.name);
  });

  return filtered.slice(0, limit);
}
