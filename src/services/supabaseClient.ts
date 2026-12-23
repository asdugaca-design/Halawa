import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { isOfflineLanMode } from './offlineLanFlag';

export interface RuntimeSupabaseConfig {
  url: string;
  anonKey: string;
  autoSync: boolean;
}

const RUNTIME_CFG_KEY = 'nuzum_runtime_supabase_cfg_v1';

let cachedClient: SupabaseClient | null = null;
let cachedSignature = '';
let passwordRecoveryAuthorized = false;
let recoverySubUnsub: (() => void) | null = null;

export function isPasswordRecoveryAuthorized(): boolean {
  return passwordRecoveryAuthorized;
}

export function clearPasswordRecoveryAuthorized(): void {
  passwordRecoveryAuthorized = false;
}

export function getRuntimeSupabaseConfig(): RuntimeSupabaseConfig {
  const envUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim().replace(/\/+$/, '') || '';
  const envKey = (
    (import.meta.env.VITE_SUPABASE_ANON_KEY ||
      import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY) as string | undefined
  )?.trim() || '';
  const hasEnvCloud = Boolean(envUrl && envKey && /^https?:\/\//i.test(envUrl));

  try {
    const raw = localStorage.getItem(RUNTIME_CFG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<RuntimeSupabaseConfig>;
      const parsedUrl = (parsed.url || '').trim().replace(/\/+$/, '');
      const parsedKey = (parsed.anonKey || '').trim();
      // Never allow localStorage to disable or downgrade build-time Production Cloud SaaS env vars
      if (hasEnvCloud) {
        return {
          url: envUrl,
          anonKey: envKey,
          autoSync: parsed.autoSync ?? true,
        };
      }
      return {
        url: parsedUrl,
        anonKey: parsedKey,
        autoSync: parsed.autoSync ?? true,
      };
    }
  } catch {
    // Ignore storage read errors in restricted modes
  }

  return {
    url: envUrl,
    anonKey: envKey,
    autoSync: true,
  };
}

function disposeCachedClient(): void {
  passwordRecoveryAuthorized = false;
  if (recoverySubUnsub) {
    try {
      recoverySubUnsub();
    } catch {
      // Ignore listener teardown error
    }
    recoverySubUnsub = null;
  }
  if (!cachedClient) return;
  const old = cachedClient;
  cachedClient = null;
  cachedSignature = '';
  try {
    void old.removeAllChannels();
    old.realtime?.disconnect();
  } catch {
    // Ignore teardown errors
  }
}

export function saveRuntimeSupabaseConfig(cfg: RuntimeSupabaseConfig): void {
  const normalized: RuntimeSupabaseConfig = {
    url: cfg.url.trim().replace(/\/+$/, ''),
    anonKey: cfg.anonKey.trim(),
    autoSync: Boolean(cfg.autoSync),
  };
  try {
    localStorage.setItem(RUNTIME_CFG_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore
  }
  disposeCachedClient();
}

export function isSupabaseConfigured(): boolean {
  if (isOfflineLanMode()) return false;
  const cfg = getRuntimeSupabaseConfig();
  return Boolean(cfg.url && cfg.anonKey && /^https?:\/\//i.test(cfg.url));
}

export function getSupabaseClient(): SupabaseClient | null {
  if (isOfflineLanMode()) return null;
  const cfg = getRuntimeSupabaseConfig();
  if (!cfg.url || !cfg.anonKey || !/^https?:\/\//i.test(cfg.url)) {
    return null;
  }
  const sig = `${cfg.url}|${cfg.anonKey}`;
  if (cachedClient && cachedSignature === sig) {
    return cachedClient;
  }
  disposeCachedClient();
  cachedClient = createClient(cfg.url, cfg.anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
    realtime: {
      params: {
        eventsPerSecond: 5,
      },
    },
  });
  const { data: authSub } = cachedClient.auth.onAuthStateChange((event) => {
    if (event === 'PASSWORD_RECOVERY') {
      passwordRecoveryAuthorized = true;
    } else if (event === 'SIGNED_OUT') {
      passwordRecoveryAuthorized = false;
    }
  });
  recoverySubUnsub = () => authSub.subscription.unsubscribe();
  cachedSignature = sig;
  return cachedClient;
}

export async function testSupabaseHealth(): Promise<{ ok: boolean; status?: number; error?: string }> {
  const cfg = getRuntimeSupabaseConfig();
  if (!cfg.url || !cfg.anonKey) {
    return { ok: false, error: 'بيانات المشروع غير مكتملة' };
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { ok: false, error: 'الجهاز غير متصل بالإنترنت' };
  }
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      apikey: cfg.anonKey,
    };
    if (!cfg.anonKey.startsWith('sb_publishable_')) {
      headers.Authorization = `Bearer ${cfg.anonKey}`;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    let res: Response;
    try {
      res = await fetch(`${cfg.url}/rest/v1/rpc/ping_health`, {
        method: 'POST',
        headers,
        body: '{}',
        signal: controller.signal,
      });
      // Backward compatibility for deployments that haven't yet re-run the latest SQL migration
      if (res.status === 404) {
        res = await fetch(`${cfg.url}/rest/v1/public_order_status?select=id&limit=1`, {
          headers: { apikey: cfg.anonKey, ...(headers.Authorization ? { Authorization: headers.Authorization } : {}) },
          signal: controller.signal,
        });
      }
    } finally {
      clearTimeout(timer);
    }
    if (res.ok) return { ok: true, status: res.status };
    const text = await res.text();
    if (res.status === 404 && text.includes('PGRST205')) {
      return {
        ok: false,
        status: res.status,
        error: 'الخادم متصل، لكن يجب تنفيذ supabase/migrations/001_schema_rls_rpc.sql في SQL Editor أولاً.',
      };
    }
    return { ok: false, status: res.status, error: text || `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error' };
  }
}
