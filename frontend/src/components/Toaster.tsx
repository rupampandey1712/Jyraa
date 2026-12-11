'use client';

import { useEffect, useRef, useState } from 'react';
import { CheckCircleIcon, ExclamationCircleIcon, InformationCircleIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { Toast, dismissToast, subscribeToasts } from '@/lib/toast';

const ICONS = {
  success: CheckCircleIcon,
  info: InformationCircleIcon,
  error: ExclamationCircleIcon,
} as const;

/** One toast. The timer pauses while the pointer or keyboard focus is on it. */
function ToastItem({ item }: { item: Toast }) {
  const [leaving, setLeaving] = useState(false);
  const [paused, setPaused] = useState(false);
  const remaining = useRef(item.duration);
  const startedAt = useRef(0);

  const close = () => {
    setLeaving(true);
    window.setTimeout(() => dismissToast(item.id), 150);
  };

  useEffect(() => {
    if (paused || leaving) return;
    startedAt.current = Date.now();
    const timer = window.setTimeout(close, remaining.current);
    return () => {
      window.clearTimeout(timer);
      remaining.current -= Date.now() - startedAt.current;
    };
    // close is stable for the life of this toast
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused, leaving]);

  const Icon = ICONS[item.kind];
  return (
    <div
      className="toast"
      data-kind={item.kind}
      data-leaving={leaving}
      role={item.kind === 'error' ? 'alert' : 'status'}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <Icon className="toast-icon h-4 w-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">{item.message}</span>
      {item.action ? (
        <button
          type="button"
          className="toast-action"
          onClick={() => {
            close();
            void item.action!.onClick();
          }}
        >
          {item.action.label}
        </button>
      ) : null}
      <button type="button" className="toast-close" onClick={close} aria-label="Dismiss notification">
        <XMarkIcon className="h-4 w-4" />
      </button>
    </div>
  );
}

export function Toaster() {
  const [items, setItems] = useState<Toast[]>([]);
  useEffect(() => subscribeToasts(setItems), []);
  return (
    <div className="toast-region" aria-live="polite">
      {items.map((item) => (
        <ToastItem key={item.id} item={item} />
      ))}
    </div>
  );
}
