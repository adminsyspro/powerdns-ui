import { create } from 'zustand';

export type ToastVariant = 'default' | 'success' | 'destructive';

/** One line of detail under the title (e.g. one resolver's result). */
export interface ToastLine {
  text: string;
  ok?: boolean;
}

export interface ToastItem {
  id: string;
  title: string;
  description?: string;
  lines?: ToastLine[];
  variant: ToastVariant;
  duration: number;
}

export type ToastInput = Omit<ToastItem, 'id' | 'variant' | 'duration'> & {
  variant?: ToastVariant;
  duration?: number;
};

export const TOAST_DEFAULT_DURATION_MS = 5000;
export const TOAST_LIMIT = 4;

interface ToastState {
  toasts: ToastItem[];
  add: (input: ToastInput) => string;
  dismiss: (id: string) => void;
}

let counter = 0;

/** Transient notifications, rendered by <Toaster /> in the dashboard layout. */
export const useToastStore = create<ToastState>((set) => ({
  toasts: [],
  add: (input) => {
    counter += 1;
    const id = `toast-${Date.now()}-${counter}`;
    const item: ToastItem = {
      ...input,
      id,
      variant: input.variant ?? 'default',
      duration: input.duration ?? TOAST_DEFAULT_DURATION_MS,
    };
    set((s) => ({ toasts: [...s.toasts, item].slice(-TOAST_LIMIT) }));
    return id;
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

/** Shows a toast; returns its id. Usable outside React components. */
export function toast(input: ToastInput): string {
  return useToastStore.getState().add(input);
}
