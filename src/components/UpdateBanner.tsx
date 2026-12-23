import { AlertCircle, ArrowUpCircle, Loader2, X } from 'lucide-react';
import type { UpdaterStatus } from '../shared/riotTypes';
import { formatBytes } from '../utils/vodStorage';

interface UpdateBannerProps {
  updater: UpdaterStatus | null;
  dismissedVersion: string | null;
  onInstall: () => void;
  onDismiss: (version: string) => void;
  onRetryCheck: () => void;
}

export function UpdateBanner({
  updater,
  dismissedVersion,
  onInstall,
  onDismiss,
  onRetryCheck,
}: UpdateBannerProps) {
  if (!updater || !updater.configured) return null;

  const showForAvailable =
    updater.status === 'available' &&
    updater.availableVersion !== null &&
    updater.availableVersion !== dismissedVersion;
  const showForProgress = updater.status === 'downloading' || updater.status === 'ready';
  const showForError = updater.status === 'error' && Boolean(updater.error);

  if (!showForAvailable && !showForProgress && !showForError) {
    return null;
  }

  const pct =
    updater.totalBytes && updater.totalBytes > 0
      ? Math.min(100, Math.round((updater.downloadedBytes / updater.totalBytes) * 100))
      : null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="px-4 lg:px-6 py-2.5 bg-surface-container-low border-b border-outline-variant flex flex-wrap items-center justify-between gap-3"
    >
      <div className="flex items-center gap-2.5 min-w-0 flex-1">
        {updater.status === 'error' ? (
          <AlertCircle className="w-4 h-4 text-error shrink-0" aria-hidden="true" />
        ) : updater.status === 'downloading' || updater.status === 'ready' ? (
          <Loader2 className="w-4 h-4 text-primary animate-spin shrink-0" aria-hidden="true" />
        ) : (
          <ArrowUpCircle className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
        )}

        <div className="flex flex-col gap-0.5 min-w-0 flex-1">
          {updater.status === 'available' && (
            <>
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="text-[13px] font-semibold text-on-surface">
                  Update available
                </span>
                <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                  v{updater.currentVersion} → v{updater.availableVersion}
                </span>
              </div>
              {updater.notes && (
                <p className="text-[12px] text-on-surface-variant truncate max-w-2xl">
                  {updater.notes}
                </p>
              )}
            </>
          )}

          {updater.status === 'downloading' && (
            <div className="flex flex-col gap-1 max-w-md w-full">
              <div className="flex items-baseline justify-between gap-2 text-[12px]">
                <span className="font-semibold text-on-surface">
                  Downloading v{updater.availableVersion}…
                </span>
                <span className="font-mono text-[11px] text-on-surface-variant tabular-nums">
                  {pct !== null
                    ? `${pct}%`
                    : formatBytes(updater.downloadedBytes)}
                </span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-surface-container-high overflow-hidden">
                <div
                  className="h-full rounded-full bg-primary transition-[width] duration-150"
                  style={{ width: `${pct ?? 25}%` }}
                />
              </div>
            </div>
          )}

          {updater.status === 'ready' && (
            <span className="text-[13px] font-semibold text-on-surface">
              Installing update and restarting…
            </span>
          )}

          {updater.status === 'error' && (
            <span className="text-[12px] text-error truncate">
              {updater.error}
            </span>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {updater.status === 'available' && (
          <>
            <button
              type="button"
              onClick={() => updater.availableVersion && onDismiss(updater.availableVersion)}
              className="px-2.5 py-1 rounded-md border border-outline-variant text-on-surface-variant hover:text-on-surface text-[12px] font-semibold cursor-pointer transition-colors"
            >
              Later
            </button>
            <button
              type="button"
              onClick={onInstall}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-primary text-on-primary hover:bg-primary-container hover:text-on-primary-container text-[12px] font-semibold cursor-pointer transition-colors"
            >
              <ArrowUpCircle className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Update &amp; Restart</span>
            </button>
          </>
        )}

        {updater.status === 'error' && (
          <>
            <button
              type="button"
              onClick={onRetryCheck}
              className="px-2.5 py-1 rounded-md border border-outline-variant text-on-surface hover:border-primary text-[12px] font-semibold cursor-pointer transition-colors"
            >
              Retry
            </button>
            {updater.availableVersion && (
              <button
                type="button"
                onClick={() => onDismiss(updater.availableVersion!)}
                aria-label="Dismiss update error"
                className="p-1 rounded text-on-surface-variant hover:text-on-surface cursor-pointer"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
