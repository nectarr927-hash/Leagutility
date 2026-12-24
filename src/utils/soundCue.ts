// Synthesizes subtle, low-latency Web Audio API chimes so players get instant
// feedback when pressing global hotkeys while fullscreen in League of Legends.

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx) {
    try {
      sharedAudioCtx = new Ctx();
    } catch {
      return null;
    }
  }
  if (sharedAudioCtx.state === 'suspended') {
    void sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

function playTone(
  freq: number,
  startOffsetSec: number,
  durationSec: number,
  gainPeak = 0.08,
  type: OscillatorType = 'sine'
) {
  const ctx = getAudioContext();
  if (!ctx) return;
  const now = ctx.currentTime + startOffsetSec;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + durationSec + 0.02);
}

export function playRecordStartCue(enabled = true): void {
  if (!enabled) return;
  playTone(587.33, 0, 0.11, 0.07); // D5
  playTone(880.0, 0.09, 0.16, 0.08); // A5
}

export function playRecordStopCue(enabled = true): void {
  if (!enabled) return;
  playTone(783.99, 0, 0.11, 0.07); // G5
  playTone(523.25, 0.09, 0.18, 0.07); // C5
}

export function playBookmarkCue(enabled = true): void {
  if (!enabled) return;
  playTone(987.77, 0, 0.09, 0.07, 'triangle'); // B5
  playTone(1318.51, 0.08, 0.15, 0.08, 'triangle'); // E6
}
