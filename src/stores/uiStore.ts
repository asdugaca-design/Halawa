import { create } from 'zustand';
import { applyDarkSlateMode, getSavedDarkSlateMode } from '../services/theme';

export type ToastTone = 'forest' | 'amber' | 'rose' | 'blue';

export interface ToastItem {
  id: string;
  message: string;
  tone: ToastTone;
}

export interface ConfirmState {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: (() => void | Promise<void>) | null;
}

interface UiState {
  darkSlate: boolean;
  toasts: ToastItem[];
  confirm: ConfirmState;
  toggleDarkSlate: () => void;
  showToast: (message: string, tone?: ToastTone, durationMs?: number) => void;
  dismissToast: (id: string) => void;
  openConfirm: (opts: {
    title: string;
    message: string;
    confirmLabel?: string;
    danger?: boolean;
    onConfirm: () => void | Promise<void>;
  }) => void;
  closeConfirm: () => void;
}

export const useUiStore = create<UiState>((set, get) => ({
  darkSlate: getSavedDarkSlateMode(),
  toasts: [],
  confirm: {
    open: false,
    title: '',
    message: '',
    confirmLabel: 'تأكيد',
    danger: false,
    onConfirm: null,
  },

  toggleDarkSlate: () => {
    const next = !get().darkSlate;
    applyDarkSlateMode(next);
    set({ darkSlate: next });
  },

  showToast: (message, tone = 'forest', durationMs = 3400) => {
    const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    set((state) => ({
      toasts: [...state.toasts.slice(-3), { id, message, tone }],
    }));
    if (durationMs > 0 && typeof window !== 'undefined') {
      window.setTimeout(() => {
        get().dismissToast(id);
      }, durationMs);
    }
  },

  dismissToast: (id) => {
    set((state) => ({
      toasts: state.toasts.filter((t) => t.id !== id),
    }));
  },

  openConfirm: ({ title, message, confirmLabel = 'تأكيد', danger = false, onConfirm }) => {
    set({
      confirm: {
        open: true,
        title,
        message,
        confirmLabel,
        danger,
        onConfirm,
      },
    });
  },

  closeConfirm: () => {
    set({
      confirm: {
        open: false,
        title: '',
        message: '',
        confirmLabel: 'تأكيد',
        danger: false,
        onConfirm: null,
      },
    });
  },
}));
