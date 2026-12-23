import type { LocalVodMeta } from '../types';

const DB_NAME = 'leagutility_vods_db';
const DB_VERSION = 1;
const STORE_META = 'vod_meta';
const STORE_BLOBS = 'vod_blobs';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = window.indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_BLOBS)) {
        db.createObjectStore(STORE_BLOBS);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open local VOD database'));
  });
}

export async function saveVod(meta: LocalVodMeta, blob: Blob): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_META, STORE_BLOBS], 'readwrite');
    tx.objectStore(STORE_META).put(meta);
    tx.objectStore(STORE_BLOBS).put(blob, meta.id);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('Failed to save recording locally'));
    };
  });
}

export async function updateVodMeta(meta: LocalVodMeta): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_META, 'readwrite');
    tx.objectStore(STORE_META).put(meta);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('Failed to update recording metadata'));
    };
  });
}

export async function listVods(): Promise<LocalVodMeta[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_META, 'readonly');
    const req = tx.objectStore(STORE_META).getAll();
    req.onsuccess = () => {
      db.close();
      const rows = (req.result as LocalVodMeta[]) ?? [];
      rows.sort((a, b) => b.createdAt - a.createdAt);
      resolve(rows);
    };
    req.onerror = () => {
      db.close();
      reject(req.error ?? new Error('Failed to list local recordings'));
    };
  });
}

export async function getVodBlob(id: string): Promise<Blob | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BLOBS, 'readonly');
    const req = tx.objectStore(STORE_BLOBS).get(id);
    req.onsuccess = () => {
      db.close();
      resolve((req.result as Blob) ?? null);
    };
    req.onerror = () => {
      db.close();
      reject(req.error ?? new Error('Failed to load video blob'));
    };
  });
}

export async function deleteVod(id: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_META, STORE_BLOBS], 'readwrite');
    tx.objectStore(STORE_META).delete(id);
    tx.objectStore(STORE_BLOBS).delete(id);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('Failed to delete recording'));
    };
  });
}

export async function enforceStorageCap(
  capGb: number
): Promise<{ removedIds: string[]; freedBytes: number }> {
  if (!capGb || capGb <= 0) {
    return { removedIds: [], freedBytes: 0 };
  }
  const capBytes = capGb * 1024 * 1024 * 1024;
  const all = await listVods();
  let totalBytes = all.reduce((sum, v) => sum + (v.sizeBytes || 0), 0);
  if (totalBytes <= capBytes) {
    return { removedIds: [], freedBytes: 0 };
  }

  // Delete oldest unpinned recordings first
  const candidates = all
    .filter((v) => !v.pinned)
    .sort((a, b) => a.createdAt - b.createdAt);

  const removedIds: string[] = [];
  let freedBytes = 0;

  for (const vod of candidates) {
    if (totalBytes <= capBytes) break;
    await deleteVod(vod.id);
    removedIds.push(vod.id);
    freedBytes += vod.sizeBytes || 0;
    totalBytes -= vod.sizeBytes || 0;
  }

  return { removedIds, freedBytes };
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}
