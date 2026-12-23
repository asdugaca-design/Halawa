export interface OfflineLanLicenseMeta {
  ok: boolean;
  reason?: string;
  plan?: string;
  org?: string;
  daysRemaining?: number;
  expiresAtIso?: string;
  jti?: string;
  uid?: string;
}

export interface OfflineLanBootstrap {
  enabled: boolean;
  port: number;
  lanIps: string[];
  primaryIp: string;
  primaryLanUrl: string;
  license?: OfflineLanLicenseMeta;
}

export interface DesktopBridgeApi {
  isDesktopApp?: boolean;
  platform?: string;
  retryConnection?: () => Promise<unknown>;
  getLauncherState?: () => Promise<unknown>;
  activateOffline?: (key: string) => Promise<unknown>;
  launchOffline?: () => Promise<unknown>;
  launchOnline?: () => Promise<unknown>;
  openLauncher?: () => Promise<unknown>;
  getHostToken?: () => Promise<string | null>;
  getOfflineRuntimeInfo?: () => Promise<unknown>;
}

declare global {
  interface Window {
    __NUZUM_OFFLINE_LAN__?: OfflineLanBootstrap;
    nuzumDesktop?: DesktopBridgeApi;
  }
}

export function getOfflineLanBootstrap(): OfflineLanBootstrap | null {
  if (typeof window === 'undefined') return null;
  const info = window.__NUZUM_OFFLINE_LAN__;
  return info && info.enabled === true ? info : null;
}

export function isOfflineLanMode(): boolean {
  return Boolean(getOfflineLanBootstrap());
}

export function isDesktopAppHost(): boolean {
  return Boolean(typeof window !== 'undefined' && window.nuzumDesktop?.isDesktopApp);
}
