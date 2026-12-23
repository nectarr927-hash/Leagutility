import { CheckCircle2, X } from 'lucide-react';

interface ToastProps {
  message: string | null;
  onDismiss: () => void;
}

export function Toast({ message, onDismiss }: ToastProps) {
  if (!message) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-5 right-5 z-50 flex items-center gap-3 px-4 py-3 rounded-md bg-surface-container-high text-on-surface border border-outline-variant shadow-lg"
    >
      <CheckCircle2 className="w-5 h-5 text-secondary shrink-0" aria-hidden="true" />
      <span className="text-[13px] font-medium text-on-surface">{message}</span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss notification"
        className="text-on-surface-variant hover:text-on-surface transition-colors ml-1 cursor-pointer"
      >
        <X className="w-4 h-4" aria-hidden="true" />
      </button>
    </div>
  );
}
