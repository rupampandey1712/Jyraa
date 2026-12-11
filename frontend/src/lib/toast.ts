/**
 * Toast notifications: a short message after an action whose result is not
 * already visible where the user is looking (a save, a delete, a move). Call
 * `toast()` from anywhere; <Toaster /> renders them. Inline edits that update
 * in place do not need one.
 */
export type ToastKind = 'success' | 'info' | 'error';

export interface ToastAction {
  label: string;
  onClick: () => void | Promise<void>;
}

export interface Toast {
  id: number;
  message: string;
  kind: ToastKind;
  action?: ToastAction;
  /** Milliseconds before it dismisses itself. */
  duration: number;
}

type Listener = (toasts: Toast[]) => void;

const MAX_VISIBLE = 3;
let toasts: Toast[] = [];
let nextId = 1;
const listeners = new Set<Listener>();

const emit = () => listeners.forEach((listener) => listener(toasts));

export function toast(
  message: string,
  options: { kind?: ToastKind; action?: ToastAction; duration?: number } = {},
): number {
  const id = nextId++;
  const duration = options.duration ?? (options.action ? 8000 : 4000);
  toasts = [...toasts, { id, message, kind: options.kind ?? 'success', action: options.action, duration }].slice(-MAX_VISIBLE);
  emit();
  return id;
}

export function dismissToast(id: number): void {
  toasts = toasts.filter((item) => item.id !== id);
  emit();
}

export function subscribeToasts(listener: Listener): () => void {
  listeners.add(listener);
  listener(toasts);
  return () => {
    listeners.delete(listener);
  };
}
