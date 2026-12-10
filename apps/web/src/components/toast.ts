/** Tiny toast bus: usable outside React (e.g. QueryCache.onError) and rendered by <Toaster />. */
export interface Toast {
  id: number;
  message: string;
}

type Listener = (toasts: Toast[]) => void;
let toasts: Toast[] = [];
let nextId = 1;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l(toasts));

export function showToast(message: string, durationMs = 5000) {
  if (toasts.some((t) => t.message === message)) return; // don't stack the same error (e.g. polling while offline)
  const toast = { id: nextId++, message };
  toasts = [...toasts, toast];
  emit();
  setTimeout(() => dismissToast(toast.id), durationMs);
}

export function dismissToast(id: number) {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

export function subscribeToasts(listener: Listener) {
  listeners.add(listener);
  listener(toasts);
  return () => void listeners.delete(listener);
}
