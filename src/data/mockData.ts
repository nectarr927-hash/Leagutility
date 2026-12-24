import type { AppSettings, ThemeMeta } from '../types';

export const DEFAULT_SETTINGS: AppSettings = {
  resolution: '1080p',
  fps: '60',
  encoder: 'auto',
  captureMic: true,
  replayBufferSec: 30,
  webhookChannel: '#duo-queue-clips',
  webhookUrl: '',
  theme: 'midnight',
  autoRecord: true,
  autoClipKills: false,
  storageCapGb: 25,
  obsOutputDir: '',
  autoSyncOnLaunch: true,
  launchMinimized: false,
  globalHotkeysEnabled: true,
  hotkeyRecord: 'F8',
  hotkeyBookmark: 'F9',
  soundCuesEnabled: true,
  recordingOverlayEnabled: true,
  showSidebarSnow: true,
};

export const DISCORD_CHANNELS = [
  { value: '#duo-queue-clips', label: '#duo-queue-clips (Personal)' },
  { value: '#pentakills-hall', label: '#pentakills-hall (Clash Team)' },
  { value: '#ranked-highlights', label: '#ranked-highlights (Flex Squad)' },
  { value: '#vod-review', label: '#vod-review (Coach)' },
] as const;

export const RESOLUTION_SIZES: Record<AppSettings['resolution'], number> = {
  '720p': 7,
  '1080p': 14,
  '1440p': 24,
  '4K': 48,
};

export const FPS_MULTIPLIERS: Record<AppSettings['fps'], number> = {
  '30': 0.6,
  '60': 1,
  '120': 1.65,
  '144': 1.9,
};

export const THEMES: ThemeMeta[] = [
  {
    id: 'midnight',
    name: 'Studio Dark',
    description: 'Deep carbon slate with sharp violet accents',
    swatches: ['#0E0F13', '#17181F', '#7C3AED'],
  },
  {
    id: 'hextech',
    name: 'Slate Blue',
    description: 'Deep carbon-slate inspired by classic dark IDEs',
    swatches: ['#0D1117', '#161C26', '#2563EB'],
  },
  {
    id: 'void',
    name: 'Warm Charcoal',
    description: 'Matte neutral dark with muted amber highlights',
    swatches: ['#10100F', '#1A1A18', '#E59324'],
  },
  {
    id: 'daylight',
    name: 'Crisp Light',
    description: 'Soft paper canvas with pure white surfaces',
    swatches: ['#F4F4F6', '#FFFFFF', '#6D28D9'],
  },
];
