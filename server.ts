import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ObsRecorderBridge } from './server/recorder/obsBridge';
import { RiotApiError } from './server/riot/riotApiClient';
import { RiotMatchWorker } from './server/riot/worker';
import type { RiotLookupRequest } from './src/shared/riotTypes';

const PORT = Number(process.env.PORT || 3000);
const isProd = process.env.NODE_ENV === 'production';

const obsBridge = new ObsRecorderBridge();

const worker = new RiotMatchWorker({
  onGameStart: (riotId) => {
    if (!obsBridge.isAutoRecordEnabled()) return;
    console.log(
      `[leagutility] League game detected${riotId ? ` for ${riotId.full}` : ''}. Attempting OBS auto-record...`
    );
    void obsBridge.startRecording().then((res) => {
      if (res.ok) {
        console.log('[leagutility] OBS auto-recording started.');
      } else {
        console.log(`[leagutility] OBS auto-record skipped: ${res.error}`);
      }
    });
  },
  onGameEnd: () => {
    if (!obsBridge.isRecording()) return;
    console.log('[leagutility] League game ended. Stopping OBS auto-recording...');
    void obsBridge.stopRecording().then((res) => {
      if (res.ok) {
        console.log(
          `[leagutility] OBS auto-recording stopped.${res.outputPath ? ` Saved: ${res.outputPath}` : ''}`
        );
      }
    });
  },
});

if (process.env.RIOT_WORKER_ENABLED !== 'false') {
  worker.start();
}

function parseLookupInput(body: RiotLookupRequest): { gameName: string; tagLine: string } | null {
  if (typeof body.gameName === 'string' && typeof body.tagLine === 'string') {
    const g = body.gameName.trim();
    const t = body.tagLine.trim();
    if (g && t) return { gameName: g, tagLine: t };
  }
  if (typeof body.riotId === 'string') {
    const raw = body.riotId.trim();
    const idx = raw.lastIndexOf('#');
    if (idx > 0 && idx < raw.length - 1) {
      const g = raw.slice(0, idx).trim();
      const t = raw.slice(idx + 1).trim();
      if (g && t) return { gameName: g, tagLine: t };
    }
  }
  return null;
}

const ALLOWED_DISCORD_HOSTS = new Set(['discord.com', 'discordapp.com', 'canary.discord.com', 'ptb.discord.com']);

function validateDiscordWebhookUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (!ALLOWED_DISCORD_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    if (!parsed.pathname.startsWith('/api/webhooks/')) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function resolveDistDir(): string {
  if (process.env.LEAGUTILITY_DIST_DIR) {
    return path.resolve(process.env.LEAGUTILITY_DIST_DIR);
  }
  return path.resolve(process.cwd(), 'dist');
}

const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.webm', '.mov']);

function isLoopbackRequest(req: Request): boolean {
  const addr = (req.socket.remoteAddress || '').toLowerCase();
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

let configuredObsOutputDir = (process.env.OBS_OUTPUT_DIR || '').trim();

function resolveObsOutputDir(override?: unknown): string {
  const raw = typeof override === 'string' && override.trim() ? override.trim() : configuredObsOutputDir;
  if (raw) return path.resolve(raw);
  const videosLeag = path.join(os.homedir(), 'Videos', 'Leagutility');
  if (fs.existsSync(videosLeag)) return path.resolve(videosLeag);
  return path.resolve(path.join(os.homedir(), 'Videos'));
}

function getVideoMime(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.webm':
      return 'video/webm';
    case '.mkv':
      return 'video/x-matroska';
    case '.mov':
      return 'video/quicktime';
    default:
      return 'video/mp4';
  }
}

function persistRiotApiKeyToEnv(apiKey: string): void {
  const envPath = path.resolve(process.cwd(), '.env');
  let lines: string[] = [];
  if (fs.existsSync(envPath)) {
    lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  }
  let replaced = false;
  const nextLines = lines.map((line) => {
    if (/^\s*RIOT_API_KEY\s*=/.test(line)) {
      replaced = true;
      return `RIOT_API_KEY="${apiKey}"`;
    }
    return line;
  });
  if (!replaced) {
    nextLines.push(`RIOT_API_KEY="${apiKey}"`);
  }
  const output = nextLines.filter((l, i, arr) => i < arr.length - 1 || l !== '').join('\n') + '\n';
  fs.writeFileSync(envPath, output, { encoding: 'utf8', mode: 0o600 });
}

async function createServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  // Riot live worker status
  app.get('/api/worker/status', (_req: Request, res: Response) => {
    res.json(worker.getStatus());
  });

  // Start or stop localhost polling worker
  app.post('/api/worker/toggle', (req: Request, res: Response) => {
    const desired =
      typeof req.body?.enabled === 'boolean' ? req.body.enabled : !worker.getStatus().running;
    if (desired) {
      worker.start();
    } else {
      worker.stop();
    }
    res.json(worker.getStatus());
  });

  // Local OBS WebSocket readiness & recording state probe
  app.get('/api/recorder/status', async (_req: Request, res: Response) => {
    const status = await obsBridge.getStatus();
    res.json(status);
  });

  // Toggle automatic recording on League game start
  app.post('/api/recorder/auto-record', async (req: Request, res: Response) => {
    const enabled =
      typeof req.body?.enabled === 'boolean'
        ? req.body.enabled
        : !obsBridge.isAutoRecordEnabled();
    obsBridge.setAutoRecord(enabled);
    const status = await obsBridge.getStatus();
    res.json(status);
  });

  // Trigger local OBS WebSocket recording start
  app.post('/api/recorder/start', async (_req: Request, res: Response) => {
    const result = await obsBridge.startRecording();
    if (!result.ok) {
      res.status(409).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, status: await obsBridge.getStatus() });
  });

  // Trigger local OBS WebSocket recording stop
  app.post('/api/recorder/stop', async (_req: Request, res: Response) => {
    const result = await obsBridge.stopRecording();
    if (!result.ok) {
      res.status(409).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, outputPath: result.outputPath, status: await obsBridge.getStatus() });
  });

  let configuredHotkeyRecord = 'F8';
  let configuredHotkeyBookmark = 'F9';
  let configuredOverlayEnabled = true;

  // Desktop capability & configuration snapshot
  app.get('/api/config/desktop', (req: Request, res: Response) => {
    res.json({
      apiKeyConfigured: worker.getStatus().apiKeyConfigured,
      canWriteApiKey: isLoopbackRequest(req),
      obsOutputDir: resolveObsOutputDir(),
      isTauri: false,
      autostartEnabled: false,
      globalHotkeysEnabled: true,
      hotkeyRecord: configuredHotkeyRecord,
      hotkeyBookmark: configuredHotkeyBookmark,
      overlayEnabled: configuredOverlayEnabled,
    });
  });

  // In-app Riot API key setup (strictly loopback-only, never echoes key back)
  app.post('/api/config/riot-key', (req: Request, res: Response) => {
    if (!isLoopbackRequest(req)) {
      res.status(403).json({
        error: 'Riot API keys can only be saved directly on the local desktop app.',
        code: 'LOOPBACK_ONLY',
      });
      return;
    }
    const rawKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';
    const cleaned = rawKey.replace(/^['"]|['"]$/g, '').trim();
    if (!cleaned || cleaned.length < 10 || cleaned.length > 256 || /[\s\r\n"'`]/.test(cleaned)) {
      res.status(400).json({
        error: 'Enter a valid Riot API key (no spaces or quotes).',
        code: 'INVALID_API_KEY',
      });
      return;
    }
    try {
      process.env.RIOT_API_KEY = cleaned;
      persistRiotApiKeyToEnv(cleaned);
      res.json({ ok: true, apiKeyConfigured: true });
    } catch {
      res.status(500).json({
        error: 'Could not save the Riot API key to your local .env file.',
        code: 'KEY_SAVE_FAILED',
      });
    }
  });

  // Update desktop preferences (OBS output folder, hotkeys & overlay)
  app.post('/api/desktop/settings', (req: Request, res: Response) => {
    if (!isLoopbackRequest(req)) {
      res.status(403).json({ error: 'Desktop settings are local-only.', code: 'LOOPBACK_ONLY' });
      return;
    }
    if (typeof req.body?.obsOutputDir === 'string') {
      configuredObsOutputDir = req.body.obsOutputDir.trim();
    }
    if (typeof req.body?.hotkeyRecord === 'string' && req.body.hotkeyRecord.trim()) {
      configuredHotkeyRecord = req.body.hotkeyRecord.trim();
    }
    if (typeof req.body?.hotkeyBookmark === 'string' && req.body.hotkeyBookmark.trim()) {
      configuredHotkeyBookmark = req.body.hotkeyBookmark.trim();
    }
    if (typeof req.body?.overlayEnabled === 'boolean') {
      configuredOverlayEnabled = req.body.overlayEnabled;
    }
    res.json({
      apiKeyConfigured: worker.getStatus().apiKeyConfigured,
      canWriteApiKey: true,
      obsOutputDir: resolveObsOutputDir(),
      isTauri: false,
      autostartEnabled: false,
      globalHotkeysEnabled: Boolean(req.body?.globalHotkeysEnabled ?? true),
      hotkeyRecord: configuredHotkeyRecord,
      hotkeyBookmark: configuredHotkeyBookmark,
      overlayEnabled: configuredOverlayEnabled,
    });
  });

  // Global hotkey event queue (populated natively in Tauri Rust core)
  app.get('/api/desktop/events', (_req: Request, res: Response) => {
    res.json({ events: [] });
  });

  app.get('/api/desktop/overlay', (_req: Request, res: Response) => {
    res.json({
      visible: false,
      seq: 0,
      kind: 'recording',
      title: 'Recording Match',
      subtitle: 'Auto-capturing League gameplay',
      hotkeyRecord: configuredHotkeyRecord,
      hotkeyBookmark: configuredHotkeyBookmark,
      durationMs: 4500,
    });
  });

  app.post('/api/desktop/overlay', (req: Request, res: Response) => {
    const title =
      typeof req.body?.title === 'string' && req.body.title.trim()
        ? req.body.title.trim()
        : 'Recording Match';
    const subtitle =
      typeof req.body?.subtitle === 'string' && req.body.subtitle.trim()
        ? req.body.subtitle.trim()
        : 'Auto-capturing League gameplay';
    const durationMs =
      typeof req.body?.durationMs === 'number' && Number.isFinite(req.body.durationMs)
        ? Math.min(12000, Math.max(1500, req.body.durationMs))
        : 4500;
    res.json({
      ok: true,
      overlay: {
        visible: true,
        seq: Date.now(),
        kind: typeof req.body?.kind === 'string' ? req.body.kind : 'recording',
        title,
        subtitle,
        hotkeyRecord: configuredHotkeyRecord,
        hotkeyBookmark: configuredHotkeyBookmark,
        durationMs,
      },
    });
  });

  app.post('/api/desktop/window', (_req: Request, res: Response) => {
    res.json({ ok: false, desktopOnly: true });
  });

  // Auto-updater status (active natively in signed Tauri v2 Windows releases)
  const webUpdaterStatus = {
    currentVersion: '1.0.0',
    configured: false,
    status: 'unsupported',
    availableVersion: null,
    notes: null,
    downloadedBytes: 0,
    totalBytes: null,
    error: null,
  };

  app.get('/api/updater/status', (_req: Request, res: Response) => {
    res.json(webUpdaterStatus);
  });

  app.post('/api/updater/check', (_req: Request, res: Response) => {
    res.json(webUpdaterStatus);
  });

  app.post('/api/updater/install', (_req: Request, res: Response) => {
    res.status(400).json({
      error: 'Automatic updates run inside the signed Windows desktop app.',
      code: 'UPDATER_UNSUPPORTED',
    });
  });

  // Headless engine launch & bootstrap endpoints (active in Windows Tauri desktop build)
  app.post('/api/recorder/engine/launch', async (_req: Request, res: Response) => {
    res.json(await obsBridge.getStatus());
  });

  app.post('/api/recorder/engine/bootstrap', async (_req: Request, res: Response) => {
    res.status(400).json({
      ok: false,
      error: 'Native OBS background engine installer is only available in the Windows desktop app.',
      status: await obsBridge.getStatus(),
    });
  });

  app.post('/api/recorder/replay-buffer/start', async (_req: Request, res: Response) => {
    res.status(409).json({
      ok: false,
      error: 'Replay Buffer requires the Windows desktop OBS engine.',
    });
  });

  app.post('/api/recorder/replay-buffer/save', async (_req: Request, res: Response) => {
    res.status(409).json({
      ok: false,
      error: 'Instant 30s Replay Buffer clips require the Windows desktop OBS engine.',
    });
  });

  app.post('/api/recorder/settings', async (_req: Request, res: Response) => {
    res.json(await obsBridge.getStatus());
  });

  app.post('/api/recorder/clip-export', (_req: Request, res: Response) => {
    res.status(400).json({
      error: 'Native FFmpeg clip trimming is available in the Windows desktop app.',
      code: 'CLIP_EXPORT_FAILED',
    });
  });

  app.get('/api/recorder/diagnostics', async (_req: Request, res: Response) => {
    const obsStatus = await obsBridge.getStatus();
    res.json({
      gpuEncoder: 'auto',
      obsRunning: obsStatus.available,
      gameAudioActive: obsStatus.available,
      gameAudioMuted: false,
      micActive: false,
      micMuted: false,
      leagueRunning: worker.getStatus().state === 'IN_GAME',
      leagueWindowMode: 'Unknown',
      ffmpegAvailable: false,
    });
  });

  app.post('/api/recorder/test', (_req: Request, res: Response) => {
    res.status(400).json({
      ok: false,
      error: 'The 5-second native OBS capture test runs inside the Windows desktop app.',
      code: 'DESKTOP_ONLY',
    });
  });

  app.post('/api/recorder/auto-clips', (_req: Request, res: Response) => {
    res.status(400).json({
      ok: false,
      error: 'Native FFmpeg highlight extraction runs inside the Windows desktop app.',
      code: 'DESKTOP_ONLY',
    });
  });

  app.post('/api/recorder/cleanup', (req: Request, res: Response) => {
    if (!isLoopbackRequest(req)) {
      res.status(403).json({ error: 'Local desktop only.', code: 'LOOPBACK_ONLY' });
      return;
    }
    const capGb = Number(req.body?.capGb) || 0;
    const pinned = Array.isArray(req.body?.pinnedNames)
      ? (req.body.pinnedNames as unknown[]).filter((n): n is string => typeof n === 'string')
      : [];
    const baseDir = resolveObsOutputDir(req.body?.dir);
    if (capGb <= 0 || !fs.existsSync(baseDir)) {
      res.json({ ok: true, removed: 0, freedBytes: 0 });
      return;
    }
    const maxBytes = capGb * 1024 * 1024 * 1024;
    let totalBytes = 0;
    const candidates: { full: string; size: number; mtimeMs: number }[] = [];
    for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
      if (!entry.isFile() || !VIDEO_EXTS.has(path.extname(entry.name).toLowerCase())) continue;
      const full = path.join(baseDir, entry.name);
      const st = fs.statSync(full);
      totalBytes += st.size;
      if (!pinned.includes(entry.name) && !entry.name.startsWith('Clip_')) {
        candidates.push({ full, size: st.size, mtimeMs: st.mtimeMs });
      }
    }
    candidates.sort((a, b) => a.mtimeMs - b.mtimeMs);
    let removed = 0;
    let freedBytes = 0;
    for (const item of candidates) {
      if (totalBytes <= maxBytes) break;
      try {
        fs.unlinkSync(item.full);
        const manifest = `${item.full}.leagutility.json`;
        if (fs.existsSync(manifest)) fs.unlinkSync(manifest);
        totalBytes -= item.size;
        freedBytes += item.size;
        removed += 1;
      } catch {
        // Ignore locked file
      }
    }
    res.json({ ok: true, removed, freedBytes });
  });

  app.post('/api/recorder/obs-file/delete', (req: Request, res: Response) => {
    if (!isLoopbackRequest(req)) {
      res.status(403).json({ error: 'Local desktop only.', code: 'LOOPBACK_ONLY' });
      return;
    }
    const names = Array.isArray(req.body?.names) ? (req.body.names as unknown[]) : [];
    const baseDir = resolveObsOutputDir(req.body?.dir);
    const deleted: string[] = [];
    for (const raw of names.slice(0, 60)) {
      if (typeof raw !== 'string') continue;
      const segments = raw.trim().replace(/\\/g, '/').split('/').filter(Boolean);
      const valid = segments.length === 1 || (segments.length === 2 && segments[0] === 'Clips');
      if (!valid || segments.some((s) => s === '..' || s === '.')) continue;
      const full = path.resolve(baseDir, ...segments);
      if (!full.startsWith(baseDir + path.sep) || !VIDEO_EXTS.has(path.extname(full).toLowerCase())) continue;
      if (fs.existsSync(full)) {
        try {
          fs.unlinkSync(full);
          const manifest = `${full}.leagutility.json`;
          if (fs.existsSync(manifest)) fs.unlinkSync(manifest);
          deleted.push(raw);
        } catch {
          // Ignore locked file
        }
      }
    }
    res.json({ ok: true, deleted });
  });

  app.post('/api/recorder/obs-file/rename', (req: Request, res: Response) => {
    if (!isLoopbackRequest(req)) {
      res.status(403).json({ error: 'Local desktop only.', code: 'LOOPBACK_ONLY' });
      return;
    }
    const rawName: string =
      typeof req.body?.name === 'string' ? req.body.name.trim().replace(/\\/g, '/') : '';
    const rawNew: string = typeof req.body?.newName === 'string' ? req.body.newName.trim() : '';
    const segments: string[] = rawName.split('/').filter(Boolean);
    const valid = segments.length === 1 || (segments.length === 2 && segments[0] === 'Clips');
    if (!rawName || !valid || segments.some((s: string) => s === '..' || s === '.')) {
      res.status(400).json({ error: 'Invalid recording file name.', code: 'INVALID_FILENAME' });
      return;
    }
    const safeStem = rawNew.replace(/[^a-zA-Z0-9 _-]+/g, '_').trim().slice(0, 80);
    if (!safeStem) {
      res.status(400).json({ error: 'Enter a valid file name.', code: 'INVALID_FILENAME' });
      return;
    }
    const baseDir = resolveObsOutputDir(req.body?.dir);
    const src = path.resolve(baseDir, ...segments);
    const ext = path.extname(src).toLowerCase();
    if (!src.startsWith(baseDir + path.sep) || !VIDEO_EXTS.has(ext) || !fs.existsSync(src)) {
      res.status(404).json({ error: 'Recording file not found.', code: 'NOT_FOUND' });
      return;
    }
    const dest = path.join(path.dirname(src), `${safeStem}${ext}`);
    if (fs.existsSync(dest)) {
      res.status(409).json({ error: 'A file with that name already exists.', code: 'FILE_EXISTS' });
      return;
    }
    try {
      fs.renameSync(src, dest);
      const oldManifest = `${src}.leagutility.json`;
      if (fs.existsSync(oldManifest)) fs.renameSync(oldManifest, `${dest}.leagutility.json`);
      const nextRel = segments[0] === 'Clips' ? `Clips/${safeStem}${ext}` : `${safeStem}${ext}`;
      res.json({ ok: true, name: nextRel });
    } catch {
      res.status(500).json({ error: 'Could not rename the file.', code: 'RENAME_FAILED' });
    }
  });

  app.post('/api/recorder/obs-file/open-folder', (_req: Request, res: Response) => {
    res.json({ ok: false, desktopOnly: true });
  });

  app.post('/api/recorder/remux-for-preview', (_req: Request, res: Response) => {
    res.status(400).json({
      ok: false,
      error: 'Repairing or converting recordings to H.264 MP4 runs natively inside the Windows desktop app using FFmpeg.',
      code: 'DESKTOP_ONLY',
    });
  });

  app.get('/api/riot/detect-client', (_req: Request, res: Response) => {
    const activeId = worker.getStatus().activeRiotId;
    if (activeId) {
      res.json({ ok: true, riotId: activeId });
      return;
    }
    res.status(404).json({
      ok: false,
      error: 'Auto-detecting the signed-in League client runs natively inside the Windows desktop app.',
      code: 'CLIENT_NOT_DETECTED',
    });
  });

  app.post('/api/discord/send-clip', (_req: Request, res: Response) => {
    res.status(400).json({
      ok: false,
      error: 'Direct MP4 compression & upload uses FFmpeg inside the Windows desktop app.',
      code: 'DESKTOP_ONLY',
    });
  });

  // List video recordings inside the configured OBS output folder + Clips subfolder (loopback-only)
  app.get('/api/recorder/obs-files', (req: Request, res: Response) => {
    if (!isLoopbackRequest(req)) {
      res.status(403).json({
        error: 'OBS folder scanning is only available on the local desktop app.',
        code: 'LOOPBACK_ONLY',
      });
      return;
    }
    const baseDir = resolveObsOutputDir(req.query.dir);
    if (!fs.existsSync(baseDir)) {
      res.json({ dir: baseDir, exists: false, files: [] });
      return;
    }
    try {
      const scanDir = (dirPath: string, prefix: string, isClipDir: boolean) => {
        if (!fs.existsSync(dirPath)) return [];
        const entries = fs.readdirSync(dirPath, { withFileTypes: true });
        return entries
          .filter((e) => e.isFile() && VIDEO_EXTS.has(path.extname(e.name).toLowerCase()))
          .map((e) => {
            const full = path.join(dirPath, e.name);
            const stat = fs.statSync(full);
            let manifest: Record<string, unknown> | null = null;
            const manifestPath = `${full}.leagutility.json`;
            if (fs.existsSync(manifestPath)) {
              try {
                manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
              } catch {
                manifest = null;
              }
            }
            const relName = prefix ? `${prefix}/${e.name}` : e.name;
            const isClip =
              isClipDir || e.name.toLowerCase().startsWith('replay') || e.name.toLowerCase().includes('clip');
            return {
              name: relName,
              sizeBytes: stat.size,
              modifiedAt: stat.mtimeMs,
              isClip,
              matchId: typeof manifest?.matchId === 'string' ? manifest.matchId : null,
              champion: typeof manifest?.champion === 'string' ? manifest.champion : null,
              kda: typeof manifest?.kda === 'string' ? manifest.kda : null,
              result: typeof manifest?.result === 'string' ? manifest.result : null,
              durationSec: typeof manifest?.durationSec === 'number' ? manifest.durationSec : null,
              syncOffsetSec: typeof manifest?.syncOffsetSec === 'number' ? manifest.syncOffsetSec : null,
              syncSource: typeof manifest?.syncSource === 'string' ? manifest.syncSource : null,
              recordingStartMs:
                typeof manifest?.recordingStartMs === 'number' ? manifest.recordingStartMs : null,
              captureGameTimeSec:
                typeof manifest?.captureGameTimeSec === 'number' ? manifest.captureGameTimeSec : null,
              bookmarks: Array.isArray(manifest?.bookmarks)
                ? (manifest.bookmarks as number[]).filter((n) => typeof n === 'number')
                : [],
            };
          });
      };

      const files = [
        ...scanDir(baseDir, '', false),
        ...scanDir(path.join(baseDir, 'Clips'), 'Clips', true),
      ]
        .sort((a, b) => b.modifiedAt - a.modifiedAt)
        .slice(0, 80);
      res.json({ dir: baseDir, exists: true, files });
    } catch {
      res.status(500).json({ error: 'Could not read OBS output folder.', code: 'OBS_DIR_ERROR' });
    }
  });

  app.post('/api/recorder/obs-file/sync', (req: Request, res: Response) => {
    if (!isLoopbackRequest(req)) {
      res.status(403).json({
        error: 'Recording sync settings can only be modified locally.',
        code: 'LOOPBACK_ONLY',
      });
      return;
    }
    const rawName = typeof req.body?.name === 'string' ? req.body.name.trim().replace(/\\/g, '/') : '';
    const segments: string[] = rawName.split('/').filter(Boolean);
    const validPath =
      segments.length === 1 || (segments.length === 2 && segments[0] === 'Clips');
    if (!rawName || !validPath || segments.some((s: string) => s === '..' || s === '.')) {
      res.status(400).json({ error: 'Invalid recording file name.', code: 'INVALID_FILENAME' });
      return;
    }
    const ext = path.extname(rawName).toLowerCase();
    if (!VIDEO_EXTS.has(ext)) {
      res.status(400).json({ error: 'Unsupported video file type.', code: 'UNSUPPORTED_TYPE' });
      return;
    }
    const syncOffsetSec = Number(req.body?.syncOffsetSec);
    if (!Number.isFinite(syncOffsetSec)) {
      res.status(400).json({ error: 'Invalid sync offset value.', code: 'INVALID_OFFSET' });
      return;
    }
    const syncSource =
      typeof req.body?.syncSource === 'string' && req.body.syncSource.trim()
        ? req.body.syncSource.trim()
        : 'manual';
    const matchId =
      typeof req.body?.matchId === 'string' && req.body.matchId.trim()
        ? req.body.matchId.trim()
        : '';

    const baseDir = resolveObsOutputDir(req.body?.dir);
    const resolved = path.resolve(baseDir, ...segments);
    if (!resolved.startsWith(baseDir + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Recording file not found.', code: 'NOT_FOUND' });
      return;
    }
    const manifestPath = `${resolved}.leagutility.json`;
    let manifest: Record<string, unknown> = {
      matchId,
      queue: 'Recording',
      champion: '',
      result: '',
      kda: '',
      cs: 0,
      durationSec: 0,
      events: [],
      bookmarks: [],
    };
    if (fs.existsSync(manifestPath)) {
      try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
      } catch {
        // Rewrite corrupted sidecar
      }
    }
    if (matchId) manifest.matchId = matchId;
    const roundedOffset = Math.round(syncOffsetSec * 100) / 100;
    manifest.syncOffsetSec = roundedOffset;
    manifest.syncSource = syncSource;
    try {
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
      res.json({ ok: true, syncOffsetSec: roundedOffset });
    } catch {
      res.status(500).json({ error: 'Could not write recording sync metadata.', code: 'SYNC_SAVE_FAILED' });
    }
  });

  // Stream a single video file from the OBS output folder with strict path confinement and HTTP Range support
  app.get('/api/recorder/obs-file', (req: Request, res: Response) => {
    if (!isLoopbackRequest(req)) {
      res.status(403).json({
        error: 'OBS recording imports are only available on the local desktop app.',
        code: 'LOOPBACK_ONLY',
      });
      return;
    }
    const rawName = typeof req.query.name === 'string' ? req.query.name.trim().replace(/\\/g, '/') : '';
    const segments = rawName.split('/').filter(Boolean);
    const validPath =
      segments.length === 1 || (segments.length === 2 && segments[0] === 'Clips');
    if (!rawName || !validPath || segments.some((s) => s === '..' || s === '.')) {
      res.status(400).json({ error: 'Invalid recording file name.', code: 'INVALID_FILENAME' });
      return;
    }
    const ext = path.extname(rawName).toLowerCase();
    if (!VIDEO_EXTS.has(ext)) {
      res.status(400).json({ error: 'Unsupported video file type.', code: 'UNSUPPORTED_TYPE' });
      return;
    }
    const baseDir = resolveObsOutputDir(req.query.dir);
    const resolved = path.resolve(baseDir, ...segments);
    if (!resolved.startsWith(baseDir + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Recording file not found.', code: 'NOT_FOUND' });
      return;
    }

    const stat = fs.statSync(resolved);
    const totalSize = stat.size;
    const etag = `"${totalSize}-${Math.floor(stat.mtimeMs)}"`;
    const mime = getVideoMime(ext);
    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : '';

    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('Accept-Ranges', 'bytes');

    if (!rangeHeader && req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }

    if (rangeHeader.startsWith('bytes=')) {
      const rangeVal = rangeHeader.slice('bytes='.length).trim();
      const dashIdx = rangeVal.indexOf('-');
      if (dashIdx === -1 || totalSize === 0) {
        res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
        return;
      }
      const startStr = rangeVal.slice(0, dashIdx).trim();
      const endStr = rangeVal.slice(dashIdx + 1).trim();

      let start: number;
      let requestedEnd: number;

      if (!startStr && endStr) {
        // Suffix range: bytes=-N
        const suffix = Number(endStr);
        if (!Number.isFinite(suffix) || suffix <= 0) {
          res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
          return;
        }
        start = Math.max(0, totalSize - Math.floor(suffix));
        requestedEnd = totalSize - 1;
      } else {
        start = Number(startStr);
        if (!Number.isFinite(start) || start < 0 || start >= totalSize) {
          res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
          return;
        }
        start = Math.floor(start);
        if (endStr) {
          const parsedEnd = Number(endStr);
          if (!Number.isFinite(parsedEnd) || parsedEnd < start) {
            res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
            return;
          }
          requestedEnd = Math.min(Math.floor(parsedEnd), totalSize - 1);
        } else {
          requestedEnd = Math.min(start + 8 * 1024 * 1024 - 1, totalSize - 1);
        }
      }

      const end = Math.min(Math.max(start, requestedEnd), totalSize - 1);
      const chunkSize = end - start + 1;
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
      res.setHeader('Content-Length', String(chunkSize));
      res.setHeader('Content-Type', mime);
      fs.createReadStream(resolved, { start, end, highWaterMark: 256 * 1024 }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', String(totalSize));
    res.setHeader('Content-Type', mime);
    fs.createReadStream(resolved, { highWaterMark: 256 * 1024 }).pipe(res);
  });

  // Real Discord webhook proxy (strictly allowlisted to Discord webhook HTTPS URLs)
  app.post('/api/discord/send', async (req: Request, res: Response) => {
    const webhookUrl = validateDiscordWebhookUrl(req.body?.webhookUrl);
    if (!webhookUrl) {
      res.status(400).json({
        error: 'Enter a valid Discord webhook URL (https://discord.com/api/webhooks/...) in Settings.',
        code: 'INVALID_WEBHOOK_URL',
      });
      return;
    }

    const content = typeof req.body?.content === 'string' ? req.body.content.slice(0, 1800) : '';
    const title = typeof req.body?.title === 'string' ? req.body.title.slice(0, 240) : '';
    const description =
      typeof req.body?.description === 'string' ? req.body.description.slice(0, 1000) : '';

    if (!content && !title && !description) {
      res.status(400).json({ error: 'Message content cannot be empty.', code: 'EMPTY_MESSAGE' });
      return;
    }

    const payload: Record<string, unknown> = {
      username: 'Leagutility',
    };
    if (content) payload.content = content;
    if (title || description) {
      payload.embeds = [
        {
          title: title || 'Leagutility Update',
          description: description || undefined,
          color: 0x6366f1,
          timestamp: new Date().toISOString(),
        },
      ];
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const upstream = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));

      if (!upstream.ok) {
        res.status(upstream.status >= 400 && upstream.status < 500 ? 400 : 502).json({
          error: `Discord webhook rejected the request (HTTP ${upstream.status}).`,
          code: 'DISCORD_REJECTED',
        });
        return;
      }

      res.json({ ok: true });
    } catch {
      res.status(502).json({
        error: 'Could not reach Discord webhook endpoint. Check your URL and connection.',
        code: 'DISCORD_NETWORK_ERROR',
      });
    }
  });

  // Manual Riot ID multi-match lookup + SUMMONER-V4 profile icon
  app.post('/api/riot/recent-matches', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as RiotLookupRequest;
    const parsedInput = parseLookupInput(body);
    if (!parsedInput) {
      res.status(400).json({
        error: 'Enter a Riot ID in the format GameName#TAG (for example, YourName#NA1).',
        code: 'INVALID_RIOT_ID',
      });
      return;
    }

    const requestedCount = typeof body.count === 'number' ? body.count : 20;
    const safeCount = Math.min(20, Math.max(1, Math.floor(requestedCount)));

    try {
      const result = await worker.lookupRecentMatches(
        parsedInput.gameName,
        parsedInput.tagLine,
        safeCount
      );
      res.json(result);
    } catch (err) {
      if (err instanceof RiotApiError) {
        res.status(err.status).json({
          error: err.message,
          code: err.code,
        });
        return;
      }
      const message =
        err instanceof Error
          ? err.message
          : 'Unexpected server error while querying Riot API.';
      res.status(500).json({
        error: message,
        code: 'INTERNAL_ERROR',
      });
    }
  });

  // Manual Riot ID single latest match lookup (kept for compatibility)
  app.post('/api/riot/latest-match', async (req: Request, res: Response) => {
    const parsedInput = parseLookupInput((req.body ?? {}) as RiotLookupRequest);
    if (!parsedInput) {
      res.status(400).json({
        error: 'Enter a Riot ID in the format GameName#TAG (for example, YourName#NA1).',
        code: 'INVALID_RIOT_ID',
      });
      return;
    }

    try {
      const match = await worker.lookupLatestMatch(parsedInput.gameName, parsedInput.tagLine);
      res.json({ match });
    } catch (err) {
      if (err instanceof RiotApiError) {
        res.status(err.status).json({
          error: err.message,
          code: err.code,
        });
        return;
      }
      const message =
        err instanceof Error
          ? err.message
          : 'Unexpected server error while querying Riot API.';
      res.status(500).json({
        error: message,
        code: 'INTERNAL_ERROR',
      });
    }
  });

  // Mount Vite middleware in dev, static dist/ in production & Electron desktop
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = resolveDistDir();
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  const host = process.env.HOST || (isProd ? '127.0.0.1' : '0.0.0.0');
  app.listen(PORT, host, () => {
    console.log(`[leagutility] Server running on http://${host}:${PORT}`);
    console.log(
      `[leagutility] Riot worker ${worker.getStatus().running ? 'active' : 'paused'} | RIOT_API_KEY configured: ${worker.getStatus().apiKeyConfigured} | Auto-record: ${obsBridge.isAutoRecordEnabled()}`
    );
  });
}

createServer().catch((err) => {
  console.error('[leagutility] Failed to start server:', err);
  process.exit(1);
});
