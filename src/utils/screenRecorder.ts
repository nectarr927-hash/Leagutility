import type { FpsOption, ResolutionOption } from '../types';

const RESOLUTION_CONSTRAINTS: Record<ResolutionOption, { width: number; height: number }> = {
  '720p': { width: 1280, height: 720 },
  '1080p': { width: 1920, height: 1080 },
  '1440p': { width: 2560, height: 1440 },
  '4K': { width: 3840, height: 2160 },
};

function pickMimeType(): string {
  const candidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  for (const type of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type)) {
      return type;
    }
  }
  return '';
}

export interface ScreenCaptureResult {
  blob: Blob;
  mimeType: string;
  durationSec: number;
  sizeBytes: number;
}

export interface ActiveCaptureSession {
  stop: () => void;
  getLiveBytes: () => number;
  mimeType: string;
}

export async function startScreenCapture(options: {
  resolution: ResolutionOption;
  fps: FpsOption;
  onData?: (totalBytes: number) => void;
  onEnded: (result: ScreenCaptureResult) => void;
  onError: (message: string) => void;
}): Promise<ActiveCaptureSession | null> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getDisplayMedia !== 'function'
  ) {
    options.onError(
      'Screen recording is not supported in this browser. Open Leagutility in Chrome or Edge on desktop.'
    );
    return null;
  }

  const dims = RESOLUTION_CONSTRAINTS[options.resolution];
  const frameRate = Number(options.fps) || 60;

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        width: { ideal: dims.width },
        height: { ideal: dims.height },
        frameRate: { ideal: frameRate, max: frameRate },
      },
      audio: true,
    });
  } catch (err) {
    if (err instanceof DOMException && (err.name === 'NotAllowedError' || err.name === 'AbortError')) {
      options.onError('Screen capture permission was canceled.');
    } else {
      options.onError('Could not start screen capture. Make sure a window or display is selected.');
    }
    return null;
  }

  const mimeType = pickMimeType();
  const chunks: BlobPart[] = [];
  let totalBytes = 0;
  const startedAt = Date.now();
  let finalized = false;

  const bitsPerSecond =
    options.resolution === '4K'
      ? 16_000_000
      : options.resolution === '1440p'
        ? 10_000_000
        : options.resolution === '1080p'
          ? 6_000_000
          : 3_000_000;

  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream, {
      ...(mimeType ? { mimeType } : {}),
      videoBitsPerSecond: bitsPerSecond,
    });
  } catch {
    stream.getTracks().forEach((t) => t.stop());
    options.onError('MediaRecorder could not initialize with this browser codec configuration.');
    return null;
  }

  const cleanupTracks = () => {
    stream.getTracks().forEach((t) => {
      t.onended = null;
      t.stop();
    });
  };

  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) {
      chunks.push(ev.data);
      totalBytes += ev.data.size;
      options.onData?.(totalBytes);
    }
  };

  recorder.onerror = () => {
    if (finalized) return;
    finalized = true;
    cleanupTracks();
    options.onError('Recording stopped unexpectedly due to a browser capture error.');
  };

  recorder.onstop = () => {
    if (finalized) return;
    finalized = true;
    cleanupTracks();
    const resolvedMime = recorder.mimeType || mimeType || 'video/webm';
    const blob = new Blob(chunks, { type: resolvedMime });
    const durationSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    options.onEnded({
      blob,
      mimeType: resolvedMime,
      durationSec,
      sizeBytes: blob.size,
    });
  };

  // Stop gracefully if user clicks browser's native "Stop sharing" button
  stream.getVideoTracks().forEach((track) => {
    track.onended = () => {
      if (recorder.state !== 'inactive') {
        recorder.stop();
      }
    };
  });

  recorder.start(1000);

  return {
    stop: () => {
      if (recorder.state !== 'inactive') {
        recorder.stop();
      }
    },
    getLiveBytes: () => totalBytes,
    mimeType: recorder.mimeType || mimeType || 'video/webm',
  };
}
