/**
 * Zero-bloat Tauri v2 Desktop Runtime Bridge.
 * - Uses `window.__TAURI_INTERNALS__.invoke` directly when running inside the Tauri v2 Windows app
 *   so web/Cloudflare Pages builds pay 0 bytes of Tauri SDK overhead.
 * - Provides silent native TCP/9100 raw printing, Windows WinSpool USB raw printing (ESC/POS, TSPL, ZPL),
 *   direct ESC/POS cash-drawer kick, and installed printer discovery.
 */

interface TauriInternalsLike {
  invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: TauriInternalsLike;
  }
}

export interface TauriDesktopInfo {
  platform: string;
  arch: string;
  appVersion: string;
}

export function isTauriDesktop(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.__TAURI_INTERNALS__?.invoke === 'function'
  );
}

async function invokeTauri<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauriDesktop() || !window.__TAURI_INTERNALS__) {
    throw new Error('هذه الميزة تعمل داخل تطبيق سطح المكتب (Halawa POS Desktop — Tauri).');
  }
  return window.__TAURI_INTERNALS__.invoke<T>(cmd, args);
}

export interface TauriBridgeApi {
  listSystemPrinters: () => Promise<string[]>;
  printRawTcp: (ip: string, port: number, bytes: Uint8Array) => Promise<void>;
  openCashDrawerTcp: (ip: string, port: number) => Promise<void>;
  printRawWindowsPrinter: (printerName: string, bytes: Uint8Array) => Promise<void>;
  getDesktopRuntimeInfo: () => Promise<TauriDesktopInfo>;
}

export function getTauriBridge(): TauriBridgeApi {
  return {
    listSystemPrinters: () => invokeTauri<string[]>('list_system_printers'),
    printRawTcp: (ip, port, bytes) =>
      invokeTauri<void>('print_raw_tcp', {
        ip: ip.trim(),
        port: Math.max(1, Math.min(65535, Math.floor(port) || 9100)),
        data: Array.from(bytes),
      }),
    openCashDrawerTcp: (ip, port) =>
      invokeTauri<void>('open_cash_drawer_tcp', {
        ip: ip.trim(),
        port: Math.max(1, Math.min(65535, Math.floor(port) || 9100)),
      }),
    printRawWindowsPrinter: (printerName, bytes) =>
      invokeTauri<void>('print_raw_windows_printer', {
        printerName: printerName.trim(),
        data: Array.from(bytes),
      }),
    getDesktopRuntimeInfo: () => invokeTauri<TauriDesktopInfo>('get_desktop_runtime_info'),
  };
}
