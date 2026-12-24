import { create } from 'zustand';
import {
  CURRENCY_MAP,
  DEFAULT_PLAN_MATRIX,
  DEFAULT_SUPPORT_WHATSAPP,
  type CurrencyCode,
  type FeatureKey,
  type PlanDefinition,
  type PlanId,
  type VatMode,
} from '../contracts/constants';
import type { AuditEventType, AuditLog, Branch, StaffMember, Tenant } from '../contracts/types';
import { pullPlatformAdminCloudData, pullTenantCloudData } from '../db/cloudSync';
import {
  db,
  DEMO_IDS,
  isDemoTenantId,
  seedInitialDemoDataIfEmpty,
  setOutboxRuntimeContext,
  writeWithOutbox,
} from '../db/dexie';
import { flushSyncOutbox } from '../db/syncOutbox';
import { generateUuidV4, hashPin, verifyPinHash } from '../services/crypto';
import { getRoleLabelAr, isTenantSuspendedOrExpired } from '../services/entitlements';
import { normalizePhoneKey } from '../services/formatters';
import {
  getAlternateLoginPhoneDigits,
  isPhoneLoginIdentifier,
  normalizeAsciiDigits,
  normalizeLoginPhoneDigits,
  phoneDigitsToAuthEmail,
} from '../services/phoneAuth';
import { ensureInvoiceSeries } from '../services/invoiceSeries';
import { getSupabaseClient, isSupabaseConfigured } from '../services/supabaseClient';
import { applyBrandTheme } from '../services/theme';

export interface SuperAdminConfig {
  name: string;
  username: string;
  password_hash: string;
  pin_hash: string;
  support_whatsapp: string;
  show_demo_accounts: boolean;
}

export interface AuthSession {
  type: 'super_admin' | 'tenant_staff';
  username?: string;
  tenant_id: string | null;
  staff_id: string | null;
  branch_id: string | null;
  preview_tenant_id?: string | null;
  demo_mode?: boolean;
  logged_in_at: number;
}

export interface RegisterTenantParams {
  phone: string;
  password: string;
  ownerName: string;
  ownerPin: string;
  nameAr: string;
  nameEn?: string;
  slug: string;
  businessType: string;
  currencyCode: CurrencyCode;
  vatMode?: VatMode;
  vatRate?: number;
  logoEmoji?: string;
  primaryColor?: string;
  accentColor?: string;
  seedStarterMenu?: boolean;
}

export interface RegisterTenantResult {
  ok: boolean;
  needsEmailConfirmation?: boolean;
  slug?: string;
  error?: string;
}

const SESSION_KEY = 'nuzum_unified_session_v2';
const REMEMBER_USER_KEY = 'nuzum_remember_user_v1';
export const POS_LOCK_PREFIX = 'nuzum_pos_locked_';
export const TERMINAL_STAFF_PREFIX = 'nuzum_terminal_staff_';
const DEVICE_BRANCH_PREFIX = 'nuzum_device_branch_';
const LOCKOUT_KEY = 'nuzum_auth_lockout_v1';
const PIN_LOCKOUT_KEY = 'nuzum_pin_lockout_v1';
const PENDING_ONBOARDING_KEY = 'nuzum_pending_onboarding_v1';

function getTerminalStaffId(tenantId: string): string | null {
  try {
    return localStorage.getItem(`${TERMINAL_STAFF_PREFIX}${tenantId}`) || null;
  } catch {
    return null;
  }
}

function saveTerminalStaffId(tenantId: string, staffId: string | null): void {
  try {
    if (staffId) localStorage.setItem(`${TERMINAL_STAFF_PREFIX}${tenantId}`, staffId);
    else localStorage.removeItem(`${TERMINAL_STAFF_PREFIX}${tenantId}`);
  } catch {
    // Ignore storage errors
  }
}

function clearPosLockKey(tenantId: string | null | undefined): void {
  if (!tenantId) return;
  try {
    localStorage.removeItem(`${POS_LOCK_PREFIX}${tenantId}`);
  } catch {
    // Ignore
  }
}

interface LockoutState {
  failedAttempts: number;
  lockoutUntil: number;
}

function readLockoutStorage(key: string): LockoutState {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return { failedAttempts: 0, lockoutUntil: 0 };
    const parsed = JSON.parse(raw) as Partial<LockoutState>;
    return {
      failedAttempts: Number(parsed.failedAttempts) || 0,
      lockoutUntil: Number(parsed.lockoutUntil) || 0,
    };
  } catch {
    return { failedAttempts: 0, lockoutUntil: 0 };
  }
}

function writeLockoutStorage(key: string, state: LockoutState): void {
  try {
    if (state.failedAttempts === 0 && state.lockoutUntil === 0) {
      sessionStorage.removeItem(key);
    } else {
      sessionStorage.setItem(key, JSON.stringify(state));
    }
  } catch {
    // Ignore storage errors
  }
}

function getDeviceBranchPreference(tenantId: string): string | null {
  try {
    return localStorage.getItem(`${DEVICE_BRANCH_PREFIX}${tenantId}`) || null;
  } catch {
    return null;
  }
}

function saveDeviceBranchPreference(tenantId: string, branchId: string): void {
  try {
    localStorage.setItem(`${DEVICE_BRANCH_PREFIX}${tenantId}`, branchId);
  } catch {
    // Ignore
  }
}

async function resetTenantRuntimeStores(): Promise<void> {
  try {
    const [catMod, opsMod, finMod, posMod, syncMod] = await Promise.all([
      import('./catalogStore'),
      import('./opsStore'),
      import('./financeStore'),
      import('./posStore'),
      import('./syncStore'),
    ]);
    catMod.useCatalogStore.getState().clearCatalog();
    opsMod.useOpsStore.getState().clearOps();
    finMod.useFinanceStore.getState().clearFinance();
    syncMod.useSyncStore.getState().resetSyncState();
    const pos = posMod.usePosStore.getState();
    if ('resetSessionState' in pos && typeof (pos as { resetSessionState?: () => void }).resetSessionState === 'function') {
      (pos as { resetSessionState: () => void }).resetSessionState();
    } else {
      pos.clearCart();
      pos.setLastReceiptOrder(null);
    }
  } catch {
    // Non-blocking cleanup
  }
  applyBrandTheme('#1E4D3B', '#D97706');
}

export function isProductionCloudSaasMode(): boolean {
  return import.meta.env.MODE !== 'test' && isSupabaseConfigured();
}

const WEAK_OWNER_PINS = new Set([
  '0000',
  '1111',
  '2222',
  '3333',
  '4444',
  '5555',
  '6666',
  '7777',
  '8888',
  '9999',
  '1234',
  '4321',
  '1122',
  '1212',
  '2580',
  '000000',
  '111111',
  '123456',
  '654321',
  '12345678',
]);

let bootstrapInFlight: Promise<void> | null = null;
let authSessionVersion = 0;

export interface LoginResult {
  ok: boolean;
  redirect?: 'admin-portal' | 'pos';
  error?: string;
  lockedTenant?: Tenant | null;
  lockoutSeconds?: number;
}

interface AuthState {
  initialized: boolean;
  session: AuthSession | null;
  tenants: Tenant[];
  branches: Branch[];
  staffList: StaffMember[];
  activeTenant: Tenant | null;
  activeBranch: Branch | null;
  activeStaff: StaffMember | null;
  planMatrix: Record<PlanId, PlanDefinition>;
  superAdminConfig: SuperAdminConfig | null;
  isSuperAdmin: boolean;
  posLocked: boolean;
  failedAttempts: number;
  lockoutUntil: number;
  lockedModalFeature: FeatureKey | null;
  quotaLockInfo: { entityLabel: string; current: number; max: number } | null;
  myPlanModalOpen: boolean;

  bootstrap: () => Promise<void>;
  refreshTenantContext: (tenantId: string, preferredStaffId?: string | null) => Promise<void>;
  loginWithCredentials: (rawUsername: string, rawPassword: string, remember?: boolean) => Promise<LoginResult>;
  registerCloudTenant: (params: RegisterTenantParams) => Promise<RegisterTenantResult>;
  resetPhoneAccountPassword: (params: {
    phone: string;
    ownerPin: string;
    newPassword: string;
  }) => Promise<{ ok: boolean; phone?: string; error?: string }>;
  requestEmailPasswordReset: (email: string) => Promise<{ ok: boolean; error?: string }>;
  enterInteractiveDemo: () => Promise<{ ok: boolean; error?: string }>;
  enterTenantAsSuperAdmin: (tenantId: string) => Promise<void>;
  returnToSuperAdminPortal: () => void;
  switchActiveBranch: (branchId: string) => Promise<void>;
  switchStaffByPin: (pin: string) => Promise<{ ok: boolean; staff?: StaffMember; error?: string }>;
  verifySupervisorPin: (pin: string) => Promise<{ ok: boolean; staff?: StaffMember; error?: string }>;
  /** Identifies any active staff member without switching the signed-in cashier */
  verifyStaffPin: (
    pin: string,
    requireSupervisor?: boolean
  ) => Promise<{ ok: boolean; staff?: StaffMember; error?: string }>;
  setPosLocked: (locked: boolean) => void;
  logout: () => Promise<void>;
  recordAuditEvent: (eventType: AuditEventType, actorLabel: string, details: string, tenantId?: string | null) => Promise<void>;
  reloadPlanMatrixAndTenants: () => Promise<void>;
  openFeatureLockedModal: (featureKey: FeatureKey) => void;
  openQuotaLockedModal: (entityLabel: string, current: number, max: number) => void;
  closeFeatureLockedModal: () => void;
  setMyPlanModalOpen: (open: boolean) => void;
}

function saveSessionStorage(session: AuthSession | null) {
  try {
    if (!session) {
      sessionStorage.removeItem(SESSION_KEY);
    } else {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    }
  } catch {
    // Ignore restricted sessionStorage
  }
}

export function getRememberedUsername(): string {
  try {
    return localStorage.getItem(REMEMBER_USER_KEY) || '';
  } catch {
    return '';
  }
}

export function saveRememberedUsername(username: string, remember: boolean): void {
  try {
    if (remember && username) {
      localStorage.setItem(REMEMBER_USER_KEY, username);
    } else {
      localStorage.removeItem(REMEMBER_USER_KEY);
    }
  } catch {
    // Ignore
  }
}

export const useAuthStore = create<AuthState>((set, get) => ({
  initialized: false,
  session: null,
  tenants: [],
  branches: [],
  staffList: [],
  activeTenant: null,
  activeBranch: null,
  activeStaff: null,
  planMatrix: DEFAULT_PLAN_MATRIX,
  superAdminConfig: null,
  isSuperAdmin: false,
  posLocked: false,
  failedAttempts: 0,
  lockoutUntil: 0,
  lockedModalFeature: null,
  quotaLockInfo: null,
  myPlanModalOpen: false,

  bootstrap: async () => {
    if (get().initialized) return;
    if (bootstrapInFlight) {
      await bootstrapInFlight;
      return;
    }
    const startVersion = authSessionVersion;
    const run = (async () => {
      await db.open();
      if (!isProductionCloudSaasMode()) {
        await seedInitialDemoDataIfEmpty();
      }

      await get().reloadPlanMatrixAndTenants();

      const persistedLock = readLockoutStorage(LOCKOUT_KEY);
      if (persistedLock.failedAttempts > 0 || persistedLock.lockoutUntil > Date.now()) {
        set({
          failedAttempts: persistedLock.failedAttempts,
          lockoutUntil: persistedLock.lockoutUntil > Date.now() ? persistedLock.lockoutUntil : 0,
        });
      }

      let saved: AuthSession | null = null;
      try {
        const raw = sessionStorage.getItem(SESSION_KEY);
        if (raw) saved = JSON.parse(raw) as AuthSession;
      } catch {
        saved = null;
      }

      const prodCloud = isProductionCloudSaasMode();
      const sbClient = getSupabaseClient();
      const isOnline = typeof navigator === 'undefined' || navigator.onLine;

      // In Production Cloud SaaS mode, validate non-demo sessions against Supabase Auth JWT
      // (blocks sessionStorage spoofing & hydrates new browser tabs automatically)
      if (prodCloud && sbClient && !saved?.demo_mode) {
        try {
          const { data: sessData } = await sbClient.auth.getSession();
          // Abort stale bootstrap writes if a login/signup/demo completed while getSession() was in flight
          if (authSessionVersion !== startVersion) {
            set({ initialized: true });
            return;
          }
          const sbUser = sessData.session?.user ?? null;

          if (!sbUser) {
            // If online with no valid Supabase Auth session, do not trust unverified super_admin/cloud sessionStorage
            if (saved && (saved.type === 'super_admin' || isOnline)) {
              saveSessionStorage(null);
              saved = null;
            }
          } else {
            const isRealSuperAdmin = sbUser.app_metadata?.role === 'super_admin';
            if (isRealSuperAdmin) {
              if (isOnline) {
                try {
                  await pullPlatformAdminCloudData(sbClient);
                  await get().reloadPlanMatrixAndTenants();
                } catch {
                  // Non-blocking fallback
                }
              }
              if (authSessionVersion !== startVersion) {
                set({ initialized: true });
                return;
              }
              const nextSa: AuthSession = {
                type: 'super_admin',
                username: saved?.username || sbUser.email || 'admin',
                tenant_id: saved?.preview_tenant_id ?? null,
                staff_id: null,
                branch_id: saved?.branch_id ?? null,
                preview_tenant_id: saved?.preview_tenant_id ?? null,
                logged_in_at: saved?.logged_in_at || Date.now(),
              };
              saveSessionStorage(nextSa);
              setOutboxRuntimeContext({ tenantId: nextSa.preview_tenant_id ?? null, demoMode: false, isSuperAdmin: true });
              set({ session: nextSa, isSuperAdmin: true });
              if (nextSa.preview_tenant_id) {
                if (isOnline) {
                  try {
                    await pullTenantCloudData(sbClient, nextSa.preview_tenant_id);
                    await get().reloadPlanMatrixAndTenants();
                  } catch {
                    // Ignore
                  }
                }
                await get().refreshTenantContext(nextSa.preview_tenant_id, nextSa.staff_id);
              }
              set({ initialized: true });
              return;
            }

            // Non-super-admin cloud user: reject any spoofed super_admin sessionStorage entry
            if (saved?.type === 'super_admin') {
              saveSessionStorage(null);
              saved = null;
            }

            // Hydrate or verify tenant staff session (including brand-new tabs)
            let staffId = saved?.staff_id ?? null;
            let tenantId = saved?.tenant_id ?? null;
            let branchId = saved?.branch_id ?? null;

            if (isOnline) {
              try {
                const { data: staffRows, error: staffErr } = await sbClient
                  .from('staff_members_safe')
                  .select('*')
                  .eq('auth_user_id', sbUser.id)
                  .eq('active', true)
                  .limit(1);
                if (authSessionVersion !== startVersion) {
                  set({ initialized: true });
                  return;
                }
                if (staffErr) {
                  // Transient network/5xx error: keep cached local session instead of wiping auth
                } else if (staffRows && staffRows.length > 0) {
                  const row = staffRows[0] as StaffMember;
                  tenantId = row.tenant_id;
                  const terminalStaff = getTerminalStaffId(row.tenant_id);
                  staffId =
                    saved?.tenant_id === row.tenant_id && saved?.staff_id
                      ? saved.staff_id
                      : terminalStaff || row.id;
                  branchId = saved?.tenant_id === row.tenant_id && saved?.branch_id ? saved.branch_id : row.branch_id;
                  try {
                    await flushSyncOutbox(false, tenantId);
                  } catch {
                    // Best effort flush before pull
                  }
                  await pullTenantCloudData(sbClient, tenantId);
                  void ensureInvoiceSeries(tenantId);
                  await get().reloadPlanMatrixAndTenants();
                } else {
                  // Authoritative empty result with no error: staff account was revoked/deactivated in cloud
                  await sbClient.auth.signOut();
                  saveSessionStorage(null);
                  setOutboxRuntimeContext({ tenantId: null, demoMode: false, isSuperAdmin: false });
                  set({ initialized: true });
                  return;
                }
              } catch {
                // Offline or transient failure — continue with cached local session if present
              }
            }

            if (authSessionVersion !== startVersion) {
              set({ initialized: true });
              return;
            }

            if (tenantId) {
              const exists = get().tenants.some((t) => t.id === tenantId);
              if (exists) {
                let isLocked = false;
                try {
                  isLocked = localStorage.getItem(`${POS_LOCK_PREFIX}${tenantId}`) === '1';
                } catch {
                  isLocked = false;
                }
                // Guard shared POS terminals: if a brand-new tab opens with no tab session and
                // no recorded terminal staff (or multi-staff exists with cleared terminal state),
                // lock the terminal so opening a new tab can never escalate a cashier to owner.
                if (!saved) {
                  const terminalStaff = getTerminalStaffId(tenantId);
                  const tenantStaffCount = await db.staff_members
                    .where('tenant_id')
                    .equals(tenantId)
                    .filter((s) => s.active)
                    .count();
                  if (!terminalStaff && tenantStaffCount > 1) {
                    isLocked = true;
                  }
                }
                const hydrated: AuthSession = {
                  type: 'tenant_staff',
                  tenant_id: tenantId,
                  staff_id: staffId,
                  branch_id: branchId,
                  demo_mode: false,
                  logged_in_at: saved?.logged_in_at || Date.now(),
                };
                saveSessionStorage(hydrated);
                setOutboxRuntimeContext({ tenantId, demoMode: false, isSuperAdmin: false });
                set({ session: hydrated, isSuperAdmin: false, posLocked: isLocked });
                await get().refreshTenantContext(tenantId, staffId);
                set({ initialized: true });
                return;
              }
            }
          }
        } catch {
          // Fallback to local session handling below
        }
      }

      if (authSessionVersion !== startVersion) {
        set({ initialized: true });
        return;
      }

      if (saved) {
        if (saved.type === 'super_admin' && !prodCloud) {
          setOutboxRuntimeContext({ tenantId: saved.preview_tenant_id ?? null, demoMode: false, isSuperAdmin: true });
          set({ session: saved, isSuperAdmin: true });
          if (saved.preview_tenant_id) {
            await get().refreshTenantContext(saved.preview_tenant_id, saved.staff_id);
          }
        } else if (saved.type === 'tenant_staff' && saved.tenant_id) {
          if (saved.demo_mode) {
            await seedInitialDemoDataIfEmpty();
            await get().reloadPlanMatrixAndTenants();
          }
          const exists = get().tenants.some((t) => t.id === saved!.tenant_id);
          if (exists) {
            let isLocked = false;
            try {
              isLocked = localStorage.getItem(`${POS_LOCK_PREFIX}${saved.tenant_id}`) === '1';
            } catch {
              isLocked = false;
            }
            setOutboxRuntimeContext({
              tenantId: saved.tenant_id,
              demoMode: Boolean(saved.demo_mode),
              isSuperAdmin: false,
            });
            set({ session: saved, isSuperAdmin: false, posLocked: isLocked });
            await get().refreshTenantContext(saved.tenant_id, saved.staff_id);
          } else {
            saveSessionStorage(null);
          }
        }
      }

      set({ initialized: true });
    })();
    bootstrapInFlight = run;
    try {
      await run;
    } finally {
      if (bootstrapInFlight === run) {
        bootstrapInFlight = null;
      }
    }
  },

  reloadPlanMatrixAndTenants: async () => {
    const [tenants, plansRows, saMeta] = await Promise.all([
      db.tenants.toArray(),
      db.plan_matrix.toArray(),
      db.app_meta.get('super_admin_config'),
    ]);

    const matrix: Record<PlanId, PlanDefinition> = { ...DEFAULT_PLAN_MATRIX };
    for (const p of plansRows) {
      matrix[p.plan_id] = p;
    }

    const activeId = get().activeTenant?.id;
    const updatedActive = activeId ? tenants.find((t) => t.id === activeId) ?? null : null;
    if (updatedActive) {
      applyBrandTheme(updatedActive.primary_color, updatedActive.accent_color);
    }

    const rawSaCfg = (saMeta?.value as SuperAdminConfig) || null;
    const normalizedSaCfg =
      rawSaCfg && (!rawSaCfg.support_whatsapp || rawSaCfg.support_whatsapp === '966500000000')
        ? { ...rawSaCfg, support_whatsapp: DEFAULT_SUPPORT_WHATSAPP }
        : rawSaCfg;

    set({
      tenants,
      planMatrix: matrix,
      superAdminConfig: normalizedSaCfg,
      activeTenant: updatedActive,
    });
  },

  refreshTenantContext: async (tenantId, preferredStaffId = null) => {
    const tenant = await db.tenants.get(tenantId);
    if (!tenant) return;

    const [branches, staffList] = await Promise.all([
      db.branches.where('tenant_id').equals(tenantId).toArray(),
      db.staff_members.where('tenant_id').equals(tenantId).toArray(),
    ]);

    const isSa = get().isSuperAdmin;
    let activeStaff: StaffMember | null = null;
    let shouldForceLock = false;

    if (preferredStaffId && !isSa) {
      const matchedPreferred = staffList.find((s) => s.id === preferredStaffId && s.active) || null;
      if (matchedPreferred) {
        activeStaff = matchedPreferred;
      } else {
        // Security: NEVER escalate a deactivated/deleted cashier to an owner account on context refresh
        activeStaff = null;
        shouldForceLock = true;
        try {
          localStorage.setItem(`${POS_LOCK_PREFIX}${tenantId}`, '1');
        } catch {
          // Ignore
        }
      }
    } else {
      activeStaff =
        (preferredStaffId && staffList.find((s) => s.id === preferredStaffId && s.active)) ||
        staffList.find((s) => s.role === 'owner' && s.active) ||
        staffList.find((s) => s.active) ||
        staffList[0] ||
        null;
    }

    const curSessionBranchId = get().session?.branch_id || null;
    const deviceBranchId = getDeviceBranchPreference(tenantId);

    const activeBranch =
      (curSessionBranchId && branches.find((b) => b.id === curSessionBranchId && b.active)) ||
      (deviceBranchId && branches.find((b) => b.id === deviceBranchId && b.active)) ||
      (activeStaff?.branch_id && branches.find((b) => b.id === activeStaff.branch_id && b.active)) ||
      branches.find((b) => b.id === tenant.active_branch_id && b.active) ||
      branches.find((b) => b.is_main && b.active) ||
      branches.find((b) => b.active) ||
      branches[0] ||
      null;

    applyBrandTheme(tenant.primary_color, tenant.accent_color);

    set((prev) => ({
      activeTenant: tenant,
      branches,
      staffList,
      activeBranch,
      activeStaff,
      posLocked: shouldForceLock ? true : prev.posLocked,
    }));
  },

  loginWithCredentials: async (rawUsername, rawPassword, remember = true) => {
    const now = Date.now();
    const { lockoutUntil, failedAttempts } = get();
    if (lockoutUntil > now) {
      return {
        ok: false,
        lockoutSeconds: Math.ceil((lockoutUntil - now) / 1000),
        error: `🛡️ تم إيقاف المحاولات مؤقتاً لمدة ${Math.ceil((lockoutUntil - now) / 1000)} ثانية بسبب تكرار إدخال بيانات خاطئة.`,
      };
    }

    const user = rawUsername.trim().toLowerCase();
    const pass = rawPassword.trim();
    if (!user || !pass) {
      return { ok: false, error: 'يرجى إدخال اسم المستخدم وكلمة المرور' };
    }

    await get().reloadPlanMatrixAndTenants();

    // 1. Check Supabase Auth if phone number OR email format and online client configured
    const sbClient = getSupabaseClient();
    const isPhoneLogin = isPhoneLoginIdentifier(user);
    const normalizedPhone = isPhoneLogin ? normalizeLoginPhoneDigits(user) : '';
    const cloudAuthEmail = isPhoneLogin
      ? phoneDigitsToAuthEmail(normalizedPhone)
      : user.includes('@')
      ? user
      : '';
    const displayLoginId = isPhoneLogin ? normalizedPhone : user;
    let supabaseAuthErrorMsg = '';

    if (sbClient && cloudAuthEmail && typeof navigator !== 'undefined' && navigator.onLine) {
      try {
        let { data, error } = await sbClient.auth.signInWithPassword({
          email: cloudAuthEmail,
          password: pass,
        });
        // Backward-compatible phone format fallback (e.g. +96655... <-> 055...)
        if (error && isPhoneLogin && !error.message.toLowerCase().includes('email not confirmed')) {
          for (const altDigits of getAlternateLoginPhoneDigits(user)) {
            const altRes = await sbClient.auth.signInWithPassword({
              email: phoneDigitsToAuthEmail(altDigits),
              password: pass,
            });
            if (!altRes.error && altRes.data.user) {
              data = altRes.data;
              error = null;
              break;
            }
          }
        }
        if (error) {
          const lowErr = error.message.toLowerCase();
          if (lowErr.includes('email not confirmed')) {
            supabaseAuthErrorMsg = isPhoneLogin
              ? '⚠️ يجب إيقاف خيار (Confirm email) من لوحة Supabase Auth للسماح بالدخول المباشر برقم الهاتف.'
              : '📧 يرجى تأكيد بريدك الإلكتروني أولاً عبر الرابط المرسل إلى بريدك ثم أعد تسجيل الدخول.';
          }
        }
        if (!error && data.user) {
          await resetTenantRuntimeStores();
          const isSuper = data.user.app_metadata?.role === 'super_admin';
          if (isSuper) {
            try {
              await pullPlatformAdminCloudData(sbClient);
              await get().reloadPlanMatrixAndTenants();
            } catch {
              // Non-blocking fallback to local IndexedDB
            }
            const session: AuthSession = {
              type: 'super_admin',
              username: displayLoginId,
              tenant_id: null,
              staff_id: null,
              branch_id: null,
              preview_tenant_id: null,
              logged_in_at: Date.now(),
            };
            authSessionVersion += 1;
            saveSessionStorage(session);
            saveRememberedUsername(displayLoginId, remember);
            writeLockoutStorage(LOCKOUT_KEY, { failedAttempts: 0, lockoutUntil: 0 });
            setOutboxRuntimeContext({ tenantId: null, demoMode: false, isSuperAdmin: true });
            set({ initialized: true, session, isSuperAdmin: true, failedAttempts: 0, lockoutUntil: 0, activeTenant: null, activeBranch: null, activeStaff: null, branches: [], staffList: [], posLocked: false });
            await get().recordAuditEvent('login_ok', displayLoginId, 'دخول سحابي إلى لوحة مالك النظام (Supabase Auth)');
            return { ok: true, redirect: 'admin-portal' };
          }

          // Fetch linked staff_members record
          let { data: staffRows } = await sbClient
            .from('staff_members_safe')
            .select('*')
            .eq('auth_user_id', data.user.id)
            .eq('active', true)
            .limit(1);

          // Auto-provision tenant if account signed up before provisioning finished
          if (!staffRows || staffRows.length === 0) {
            let pending: Record<string, unknown> | null = null;
            try {
              const raw = localStorage.getItem(PENDING_ONBOARDING_KEY);
              if (raw) pending = JSON.parse(raw) as Record<string, unknown>;
            } catch {
              pending = null;
            }
            const meta = (data.user.user_metadata || {}) as Record<string, unknown>;
            const src =
              pending &&
              (String(pending.phone || '') === normalizedPhone ||
                String(pending.auth_email || '').toLowerCase() === cloudAuthEmail)
                ? pending
                : meta;
            if (src && src.name_ar && src.slug && src.owner_pin_hash) {
              const { error: provErr } = await sbClient.rpc('provision_new_tenant_account', {
                p_tenant_id: String(src.tenant_id || generateUuidV4()),
                p_name_ar: String(src.name_ar),
                p_name_en: String(src.name_en || src.name_ar),
                p_slug: String(src.slug),
                p_business_type: String(src.business_type || 'مقهى ومختص قهوة'),
                p_currency_code: String(src.currency_code || 'SAR'),
                p_currency_symbol: String(src.currency_symbol || 'ر.س'),
                p_vat_mode: String(src.vat_mode || 'exclusive'),
                p_vat_rate: Number(src.vat_rate ?? 15),
                p_phone: String(src.phone || normalizedPhone || ''),
                p_logo_emoji: String(src.logo_emoji || '☕'),
                p_primary_color: String(src.primary_color || '#1E4D3B'),
                p_accent_color: String(src.accent_color || '#D97706'),
                p_owner_name: String(src.owner_name || ''),
                p_owner_pin_hash: String(src.owner_pin_hash),
                p_seed_starter_menu: src.seed_starter_menu !== false,
              });
              if (provErr) {
                supabaseAuthErrorMsg = `تعذر استكمال تهيئة المنشأة السحابية: ${provErr.message}`;
              } else {
                try {
                  localStorage.removeItem(PENDING_ONBOARDING_KEY);
                } catch {
                  // Ignore
                }
                const retryStaff = await sbClient
                  .from('staff_members_safe')
                  .select('*')
                  .eq('auth_user_id', data.user.id)
                  .eq('active', true)
                  .limit(1);
                staffRows = retryStaff.data;
              }
            }
          }

          if (staffRows && staffRows.length > 0) {
            const row = staffRows[0] as StaffMember;
            const { data: tRow } = await sbClient
              .from('tenants')
              .select('*')
              .eq('id', row.tenant_id)
              .single();
            if (tRow) {
              const tenant = tRow as Tenant;
              if (isTenantSuspendedOrExpired(tenant)) {
                try {
                  await sbClient.auth.signOut();
                } catch {
                  // Ignore signout error
                }
                return {
                  ok: false,
                  lockedTenant: tenant,
                  error:
                    tenant.subscription_status === 'suspended'
                      ? `⛔ حساب "${tenant.name_ar}" موقوف حالياً من قبل إدارة النظام.`
                      : `⌛ انتهت فترة التجربة/الاشتراك لمنشأة "${tenant.name_ar}" بتاريخ (${tenant.expires_at}). يرجى الترقية للمتابعة.`,
                };
              }
              try {
                // Flush any offline pending writes for this tenant before pulling fresh cloud state
                await flushSyncOutbox(false, tenant.id);
              } catch {
                // Best effort flush
              }
              try {
                await pullTenantCloudData(sbClient, tenant.id);
                void ensureInvoiceSeries(tenant.id);
                await get().reloadPlanMatrixAndTenants();
              } catch {
                const existingSlug = await db.tenants.where('slug').equals(tenant.slug).first();
                if (existingSlug && existingSlug.id !== tenant.id) {
                  await db.tenants.delete(existingSlug.id);
                }
                await db.tenants.put(tenant);
                await db.staff_members.put({ ...row, pin_hash: row.pin_hash || '' });
              }
              const session: AuthSession = {
                type: 'tenant_staff',
                tenant_id: tenant.id,
                staff_id: row.id,
                branch_id: getDeviceBranchPreference(tenant.id) || row.branch_id,
                demo_mode: false,
                logged_in_at: Date.now(),
              };
              authSessionVersion += 1;
              clearPosLockKey(tenant.id);
              saveTerminalStaffId(tenant.id, row.id);
              saveSessionStorage(session);
              saveRememberedUsername(displayLoginId, remember);
              writeLockoutStorage(LOCKOUT_KEY, { failedAttempts: 0, lockoutUntil: 0 });
              setOutboxRuntimeContext({ tenantId: tenant.id, demoMode: false, isSuperAdmin: false });
              set({ initialized: true, session, isSuperAdmin: false, failedAttempts: 0, lockoutUntil: 0, posLocked: false });
              await get().refreshTenantContext(tenant.id, row.id);
              await get().recordAuditEvent('login_ok', `${row.name} (${tenant.name_ar})`, 'دخول سحابي (Supabase Auth)', tenant.id);
              return { ok: true, redirect: 'pos' };
            }
          }

          // Authenticated user has no active staff/tenant link -> sign out cleanly so no dangling JWT remains
          try {
            await sbClient.auth.signOut();
          } catch {
            // Ignore
          }
          if (!supabaseAuthErrorMsg) {
            supabaseAuthErrorMsg = '⛔ لا يوجد حساب منشأة نشط مرتبط ببيانات الدخول هذه.';
          }
        }
      } catch {
        // Fall through only when offline or non-production
      }
    }

    if (supabaseAuthErrorMsg) {
      return { ok: false, error: supabaseAuthErrorMsg };
    }

    // In Production Cloud SaaS mode while ONLINE, NEVER fall through to local Dexie 4-digit PIN login
    if (isProductionCloudSaasMode() && (typeof navigator === 'undefined' || navigator.onLine)) {
      const nextFails = failedAttempts + 1;
      await get().recordAuditEvent('login_fail', displayLoginId, 'فشل تسجيل الدخول السحابي');
      if (nextFails >= 5) {
        const until = Date.now() + 30_000;
        writeLockoutStorage(LOCKOUT_KEY, { failedAttempts: 0, lockoutUntil: until });
        set({ failedAttempts: 0, lockoutUntil: until });
        return {
          ok: false,
          lockoutSeconds: 30,
          error: '🛡️ تم إيقاف المحاولات مؤقتاً لمدة 30 ثانية بسبب تكرار إدخال بيانات خاطئة.',
        };
      }
      writeLockoutStorage(LOCKOUT_KEY, { failedAttempts: nextFails, lockoutUntil: 0 });
      set({ failedAttempts: nextFails });
      return { ok: false, error: '❌ رقم الهاتف/البريد أو كلمة المرور غير صحيحة.' };
    }

    // 2. Super Admin local verification (ONLY enabled in local/offline or test mode — disabled on live Cloud SaaS!)
    const saCfg = get().superAdminConfig;
    const saUsername = (saCfg?.username || 'admin').trim().toLowerCase();
    if (!isProductionCloudSaasMode() && user === saUsername && saCfg) {
      const [passMatch, pinMatch] = await Promise.all([
        verifyPinHash(pass, saCfg.password_hash, 'super_admin'),
        verifyPinHash(pass, saCfg.pin_hash, 'super_admin'),
      ]);
      if (passMatch || pinMatch) {
        await resetTenantRuntimeStores();
        const session: AuthSession = {
          type: 'super_admin',
          username: saUsername,
          tenant_id: null,
          staff_id: null,
          branch_id: null,
          preview_tenant_id: null,
          logged_in_at: Date.now(),
        };
        authSessionVersion += 1;
        saveSessionStorage(session);
        saveRememberedUsername(saUsername, remember);
        writeLockoutStorage(LOCKOUT_KEY, { failedAttempts: 0, lockoutUntil: 0 });
        setOutboxRuntimeContext({ tenantId: null, demoMode: false, isSuperAdmin: true });
        set({ initialized: true, session, isSuperAdmin: true, failedAttempts: 0, lockoutUntil: 0, activeTenant: null });
        await get().recordAuditEvent('login_ok', saCfg.name, 'دخول إلى لوحة مالك النظام العليا (Super Admin)');
        return { ok: true, redirect: 'admin-portal' };
      }
    }

    // 3. Restaurant Slug / Phone + Owner PIN or Staff PIN
    const tenants = get().tenants;
    const normPhone = normalizePhoneKey(user);

    for (const t of tenants) {
      if (isProductionCloudSaasMode() && isDemoTenantId(t.id)) continue;
      const matchesSlugOrPhone =
        t.slug.toLowerCase() === user ||
        (normPhone.length >= 7 && normalizePhoneKey(t.phone) === normPhone);

      if (!matchesSlugOrPhone) continue;

      const staffList = await db.staff_members.where('tenant_id').equals(t.id).toArray();
      const inputHash = await hashPin(pass, t.id);
      const matchedStaff = staffList.find((s) => s.pin_hash === inputHash);

      if (!matchedStaff) {
        const nextFails = failedAttempts + 1;
        await get().recordAuditEvent('login_fail', user, `كلمة مرور خاطئة لمنشأة ${t.name_ar}`, t.id);
        if (nextFails >= 5) {
          const until = Date.now() + 30_000;
          writeLockoutStorage(LOCKOUT_KEY, { failedAttempts: 0, lockoutUntil: until });
          set({ failedAttempts: 0, lockoutUntil: until });
          return {
            ok: false,
            lockoutSeconds: 30,
            error: '🛡️ تم إيقاف المحاولات مؤقتاً لمدة 30 ثانية بسبب تكرار إدخال بيانات خاطئة.',
          };
        }
        writeLockoutStorage(LOCKOUT_KEY, { failedAttempts: nextFails, lockoutUntil: 0 });
        set({ failedAttempts: nextFails });
        return { ok: false, error: '❌ كلمة المرور غير صحيحة لهذا المطعم.' };
      }

      if (!matchedStaff.active) {
        return { ok: false, error: '⛔ هذا الحساب الوظيفي موقوف — راجع مدير المطعم.' };
      }

      if (isTenantSuspendedOrExpired(t)) {
        await get().recordAuditEvent('login_fail', `${matchedStaff.name} (${t.name_ar})`, 'دخول مرفوض بسبب انتهاء/تعليق الاشتراك', t.id);
        return {
          ok: false,
          lockedTenant: t,
          error:
            t.subscription_status === 'suspended'
              ? `⛔ حساب "${t.name_ar}" موقوف حالياً من قبل إدارة النظام.`
              : `⌛ انتهت صلاحية اشتراك "${t.name_ar}" بتاريخ (${t.expires_at}). يرجى التجديد للمتابعة.`,
        };
      }

      await resetTenantRuntimeStores();
      const session: AuthSession = {
        type: 'tenant_staff',
        tenant_id: t.id,
        staff_id: matchedStaff.id,
        branch_id: getDeviceBranchPreference(t.id) || matchedStaff.branch_id || t.active_branch_id || null,
        logged_in_at: Date.now(),
      };
      authSessionVersion += 1;
      clearPosLockKey(t.id);
      saveTerminalStaffId(t.id, matchedStaff.id);
      saveSessionStorage(session);
      saveRememberedUsername(t.slug, remember);
      writeLockoutStorage(LOCKOUT_KEY, { failedAttempts: 0, lockoutUntil: 0 });
      setOutboxRuntimeContext({ tenantId: t.id, demoMode: false, isSuperAdmin: false });
      set({ initialized: true, session, isSuperAdmin: false, failedAttempts: 0, lockoutUntil: 0, posLocked: false });
      await get().refreshTenantContext(t.id, matchedStaff.id);
      await get().recordAuditEvent(
        'login_ok',
        `${matchedStaff.name} (${t.name_ar})`,
        `دخول ناجح بصلاحية: ${getRoleLabelAr(matchedStaff.role)}`,
        t.id
      );
      return { ok: true, redirect: 'pos' };
    }

    // 4. Individual Staff Username (e.g., cashier@alasalah, or phone number username 0501234567)
    const allStaff = await db.staff_members.toArray();
    const matchedByUsername = allStaff.find(
      (s) =>
        s.username.toLowerCase() === user ||
        (normalizedPhone.length >= 6 && normalizeLoginPhoneDigits(s.username) === normalizedPhone)
    );
    if (matchedByUsername) {
      const tenant = tenants.find((t) => t.id === matchedByUsername.tenant_id);
      if (!tenant || (isProductionCloudSaasMode() && isDemoTenantId(tenant.id))) {
        return { ok: false, error: '❌ المنشأة المرتبطة بهذا الموظف غير موجودة.' };
      }
      const pinMatches = await verifyPinHash(pass, matchedByUsername.pin_hash, tenant.id);
      if (!pinMatches) {
        const nextFails = failedAttempts + 1;
        await get().recordAuditEvent('login_fail', user, `كلمة مرور خاطئة للموظف ${matchedByUsername.name}`, tenant.id);
        if (nextFails >= 5) {
          const until = Date.now() + 30_000;
          writeLockoutStorage(LOCKOUT_KEY, { failedAttempts: 0, lockoutUntil: until });
          set({ failedAttempts: 0, lockoutUntil: until });
          return {
            ok: false,
            lockoutSeconds: 30,
            error: '🛡️ تم إيقاف المحاولات مؤقتاً لمدة 30 ثانية بسبب تكرار إدخال بيانات خاطئة.',
          };
        }
        writeLockoutStorage(LOCKOUT_KEY, { failedAttempts: nextFails, lockoutUntil: 0 });
        set({ failedAttempts: nextFails });
        return { ok: false, error: '❌ كلمة المرور أو رمز PIN غير صحيح لهذا الموظف.' };
      }

      if (!matchedByUsername.active) {
        return { ok: false, error: '⛔ حساب هذا الموظف موقوف حالياً.' };
      }

      if (isTenantSuspendedOrExpired(tenant)) {
        await get().recordAuditEvent('login_fail', `${matchedByUsername.name} (${tenant.name_ar})`, 'دخول مرفوض بسبب انتهاء/إيقاف الاشتراك', tenant.id);
        return {
          ok: false,
          lockedTenant: tenant,
          error: `⛔ اشتراك مطعم "${tenant.name_ar}" موقوف أو منتهي الصلاحية.`,
        };
      }

      await resetTenantRuntimeStores();
      const session: AuthSession = {
        type: 'tenant_staff',
        tenant_id: tenant.id,
        staff_id: matchedByUsername.id,
        branch_id: getDeviceBranchPreference(tenant.id) || matchedByUsername.branch_id || tenant.active_branch_id || null,
        logged_in_at: Date.now(),
      };
      authSessionVersion += 1;
      clearPosLockKey(tenant.id);
      saveTerminalStaffId(tenant.id, matchedByUsername.id);
      saveSessionStorage(session);
      saveRememberedUsername(user, remember);
      writeLockoutStorage(LOCKOUT_KEY, { failedAttempts: 0, lockoutUntil: 0 });
      setOutboxRuntimeContext({ tenantId: tenant.id, demoMode: false, isSuperAdmin: false });
      set({ initialized: true, session, isSuperAdmin: false, failedAttempts: 0, lockoutUntil: 0, posLocked: false });
      await get().refreshTenantContext(tenant.id, matchedByUsername.id);
      await get().recordAuditEvent(
        'login_ok',
        `${matchedByUsername.name} (${tenant.name_ar})`,
        `دخول ناجح بصلاحية: ${getRoleLabelAr(matchedByUsername.role)}`,
        tenant.id
      );
      return { ok: true, redirect: 'pos' };
    }

    // Not found -> increment brute force guard
    const nextFails = failedAttempts + 1;
    await get().recordAuditEvent('login_fail', user, 'اسم مستخدم غير موجود');
    if (nextFails >= 5) {
      const until = Date.now() + 30_000;
      writeLockoutStorage(LOCKOUT_KEY, { failedAttempts: 0, lockoutUntil: until });
      set({ failedAttempts: 0, lockoutUntil: until });
      return {
        ok: false,
        lockoutSeconds: 30,
        error: '🛡️ تم إيقاف المحاولات مؤقتاً لمدة 30 ثانية بسبب تكرار إدخال بيانات خاطئة.',
      };
    }
    writeLockoutStorage(LOCKOUT_KEY, { failedAttempts: nextFails, lockoutUntil: 0 });
    set({ failedAttempts: nextFails });
    return { ok: false, error: '❌ بيانات الدخول غير صحيحة. تأكد من اسم المستخدم وكلمة المرور.' };
  },

  registerCloudTenant: async (params) => {
    const cleanPhone = normalizeLoginPhoneDigits(params.phone);
    const password = params.password.trim();
    const nameAr = params.nameAr.trim();
    const ownerName = params.ownerName.trim() || `مدير ${nameAr}`;
    const ownerPin = normalizeAsciiDigits(params.ownerPin);
    const cleanSlug = params.slug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '')
      .replace(/-{2,}/g, '-')
      .replace(/^-+|-+$/g, '');

    if (cleanPhone.length < 6 || cleanPhone.length > 15) {
      return { ok: false, error: 'أدخل رقم هاتف صحيح (من 6 إلى 15 رقماً).' };
    }
    if (password.length < 6) {
      return { ok: false, error: 'كلمة المرور يجب أن لا تقل عن 6 أحرف.' };
    }
    if (new TextEncoder().encode(password).length > 72) {
      return { ok: false, error: 'كلمة المرور طويلة جداً (الحد الأقصى 72 بايت).' };
    }
    if (nameAr.length < 2) {
      return { ok: false, error: 'أدخل اسم المطعم أو المقهى (حرفان على الأقل).' };
    }
    if (cleanSlug.length < 3 || cleanSlug.length > 40) {
      return { ok: false, error: 'معرّف الرابط (Slug) يجب أن يكون 3 إلى 40 حرفاً إنجليزياً أو رقماً.' };
    }
    if (!/^\d{4,8}$/.test(ownerPin)) {
      return { ok: false, error: 'رمز PIN السريع للكاشير يجب أن يكون من 4 إلى 8 أرقام.' };
    }
    if (WEAK_OWNER_PINS.has(ownerPin) || /^(\d)\1+$/.test(ownerPin)) {
      return {
        ok: false,
        error: '⚠️ اختر رمز PIN غير سهل التخمين (تجنب 1234 أو الأرقام المتكررة لحماية حسابك).',
      };
    }

    const sbClient = getSupabaseClient();
    if (!sbClient) {
      return { ok: false, error: 'خدمة التسجيل السحابي غير مفعّلة حالياً (Supabase غير مهيأ).' };
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return { ok: false, error: 'يجب توفر اتصال بالإنترنت لإنشاء حساب سحابي جديد.' };
    }

    // 1. Check phone number uniqueness BEFORE creating Auth user
    const { data: phoneCheck, error: phoneErr } = await sbClient.rpc('check_phone_available', {
      p_phone: cleanPhone,
    });
    if (phoneErr) {
      if (phoneErr.message.includes('PGRST202') || phoneErr.message.includes('Could not find the function')) {
        return {
          ok: false,
          error:
            'يرجى تشغيل أحدث نسخة من ملف supabase/migrations/001_schema_rls_rpc.sql في Supabase SQL Editor لتفعيل التسجيل برقم الهاتف.',
        };
      }
      return { ok: false, error: `تعذر التحقق من رقم الهاتف: ${phoneErr.message}` };
    }
    const phoneStatus = phoneCheck as { available?: boolean; normalized?: string; reason?: string } | null;
    if (!phoneStatus?.available) {
      return { ok: false, error: phoneStatus?.reason || 'رقم الهاتف هذا مستخدم بالفعل لحساب آخر.' };
    }
    const finalPhone = phoneStatus.normalized || cleanPhone;

    // 2. Check slug availability before creating Auth user
    const { data: slugCheck, error: slugErr } = await sbClient.rpc('check_slug_available', {
      p_slug: cleanSlug,
    });
    if (slugErr) {
      return { ok: false, error: `تعذر التحقق من رابط المنشأة: ${slugErr.message}` };
    }
    const slugStatus = slugCheck as { available?: boolean; normalized?: string; reason?: string } | null;
    if (!slugStatus?.available) {
      return { ok: false, error: slugStatus?.reason || 'هذا الرابط مستخدم بالفعل، اختر اسماً آخر.' };
    }
    const finalSlug = slugStatus.normalized || cleanSlug;

    const curr = CURRENCY_MAP[params.currencyCode] || CURRENCY_MAP.SAR;
    const tenantId = generateUuidV4();
    const ownerPinHash = await hashPin(ownerPin, tenantId);
    const vatMode: VatMode = params.vatMode ?? (curr.defaultVat > 0 ? 'exclusive' : 'none');
    const vatRate = params.vatRate ?? curr.defaultVat;
    const authEmail = phoneDigitsToAuthEmail(finalPhone);

    const onboardingPayload = {
      phone: finalPhone,
      auth_email: authEmail,
      tenant_id: tenantId,
      name_ar: nameAr,
      name_en: (params.nameEn || '').trim() || nameAr,
      slug: finalSlug,
      business_type: params.businessType || 'مقهى ومختص قهوة',
      currency_code: curr.code,
      currency_symbol: curr.symbol,
      vat_mode: vatMode,
      vat_rate: vatRate,
      logo_emoji: (params.logoEmoji || '☕').trim(),
      primary_color: params.primaryColor || '#1E4D3B',
      accent_color: params.accentColor || '#D97706',
      owner_name: ownerName,
      owner_pin_hash: ownerPinHash,
      seed_starter_menu: params.seedStarterMenu !== false,
    };

    // 3. Create Supabase Auth account keyed cleanly by normalized phone number.
    // Security: NEVER embed owner_pin_hash or tenant_id inside auth user_metadata (which lives inside JWTs).
    const safeAuthMetadata = {
      phone: finalPhone,
      slug: finalSlug,
      name_ar: nameAr,
      owner_name: ownerName,
    };
    const { data: signUpData, error: signUpErr } = await sbClient.auth.signUp({
      email: authEmail,
      password,
      options: {
        data: safeAuthMetadata,
      },
    });

    if (signUpErr) {
      const low = signUpErr.message.toLowerCase();
      if (low.includes('already registered') || low.includes('already exists')) {
        return { ok: false, error: 'رقم الهاتف هذا مستخدم بالفعل — يرجى تسجيل الدخول به أو استخدام رقم آخر.' };
      }
      return { ok: false, error: `تعذر إنشاء الحساب: ${signUpErr.message}` };
    }

    // Supabase returns empty identities if user already exists when email confirmation is enabled
    if (signUpData.user && Array.isArray(signUpData.user.identities) && signUpData.user.identities.length === 0) {
      return { ok: false, error: 'رقم الهاتف هذا مستخدم بالفعل — يرجى تسجيل الدخول به أو استخدام رقم آخر.' };
    }

    // Save pending onboarding BEFORE provisioning so transient provisioning failures can recover cleanly on next login
    try {
      localStorage.setItem(PENDING_ONBOARDING_KEY, JSON.stringify(onboardingPayload));
    } catch {
      // Ignore storage errors
    }

    if (!signUpData.session) {
      return {
        ok: false,
        error:
          '⚠️ يرجى إيقاف خيار (Confirm email) من لوحة Supabase → Authentication → Providers → Email ليتم تفعيل الحسابات برقم الهاتف فوراً.',
      };
    }

    // 4. Provision tenant atomically in Postgres (7-day Enterprise trial)
    const { data: provData, error: provErr } = await sbClient.rpc('provision_new_tenant_account', {
      p_tenant_id: onboardingPayload.tenant_id,
      p_name_ar: onboardingPayload.name_ar,
      p_name_en: onboardingPayload.name_en,
      p_slug: onboardingPayload.slug,
      p_business_type: onboardingPayload.business_type,
      p_currency_code: onboardingPayload.currency_code,
      p_currency_symbol: onboardingPayload.currency_symbol,
      p_vat_mode: onboardingPayload.vat_mode,
      p_vat_rate: onboardingPayload.vat_rate,
      p_phone: onboardingPayload.phone,
      p_logo_emoji: onboardingPayload.logo_emoji,
      p_primary_color: onboardingPayload.primary_color,
      p_accent_color: onboardingPayload.accent_color,
      p_owner_name: onboardingPayload.owner_name,
      p_owner_pin_hash: onboardingPayload.owner_pin_hash,
      p_seed_starter_menu: onboardingPayload.seed_starter_menu,
    });

    if (provErr) {
      if (provErr.message.includes('PHONE_ALREADY_USED')) {
        try {
          localStorage.removeItem(PENDING_ONBOARDING_KEY);
        } catch {
          // Ignore
        }
      }
      try {
        await sbClient.auth.signOut();
      } catch {
        // Ignore
      }
      if (provErr.message.includes('PHONE_ALREADY_USED')) {
        return { ok: false, error: 'رقم الهاتف هذا مستخدم بالفعل لحساب آخر.' };
      }
      return {
        ok: false,
        error: `تم إنشاء الحساب لكن تعذر تجهيز المنشأة (${provErr.message}) — يمكنك تسجيل الدخول برقم هاتفك لاستكمال التجهيز تلقائياً.`,
      };
    }

    try {
      localStorage.removeItem(PENDING_ONBOARDING_KEY);
    } catch {
      // Ignore
    }

    await resetTenantRuntimeStores();
    const resObj = provData as { tenant_id: string; branch_id: string; staff_id: string; slug: string };
    await db.open();
    try {
      await pullTenantCloudData(sbClient, resObj.tenant_id);
      await ensureInvoiceSeries(resObj.tenant_id);
      const localOwner = await db.staff_members.get(resObj.staff_id);
      if (localOwner && !localOwner.pin_hash) {
        await db.staff_members.put({ ...localOwner, pin_hash: ownerPinHash });
      }
      await get().reloadPlanMatrixAndTenants();
    } catch {
      return {
        ok: false,
        error: 'تم إنشاء الحساب سحابياً لكن تعذر تحميل بيانات المنشأة — يرجى تسجيل الدخول برقم هاتفك وكلمة المرور.',
      };
    }

    const hydratedTenant = await db.tenants.get(resObj.tenant_id);
    if (!hydratedTenant) {
      return {
        ok: false,
        error: 'تم إنشاء الحساب سحابياً — يرجى تسجيل الدخول برقم هاتفك وكلمة المرور لتحميل بياناتك.',
      };
    }

    const session: AuthSession = {
      type: 'tenant_staff',
      tenant_id: resObj.tenant_id,
      staff_id: resObj.staff_id,
      branch_id: resObj.branch_id,
      demo_mode: false,
      logged_in_at: Date.now(),
    };
    authSessionVersion += 1;
    clearPosLockKey(resObj.tenant_id);
    saveTerminalStaffId(resObj.tenant_id, resObj.staff_id);
    saveSessionStorage(session);
    saveRememberedUsername(finalPhone, true);
    writeLockoutStorage(LOCKOUT_KEY, { failedAttempts: 0, lockoutUntil: 0 });
    setOutboxRuntimeContext({ tenantId: resObj.tenant_id, demoMode: false, isSuperAdmin: false });
    set({ initialized: true, session, isSuperAdmin: false, failedAttempts: 0, lockoutUntil: 0, posLocked: false });
    await get().refreshTenantContext(resObj.tenant_id, resObj.staff_id);
    return {
      ok: true,
      needsEmailConfirmation: false,
      slug: resObj.slug || finalSlug,
    };
  },

  resetPhoneAccountPassword: async ({ phone, ownerPin, newPassword }) => {
    const cleanPhone = normalizeLoginPhoneDigits(phone);
    const cleanPin = normalizeAsciiDigits(ownerPin);
    const cleanPass = newPassword.trim();

    if (cleanPhone.length < 6 || cleanPhone.length > 15) {
      return { ok: false, error: 'أدخل رقم هاتف صحيح (من 6 إلى 15 رقماً).' };
    }
    if (cleanPin.length < 4) {
      return { ok: false, error: 'أدخل رمز PIN السريع للمالك (4 أرقام فأكثر).' };
    }
    if (cleanPass.length < 6) {
      return { ok: false, error: 'كلمة المرور الجديدة يجب أن لا تقل عن 6 أحرف.' };
    }
    if (new TextEncoder().encode(cleanPass).length > 72) {
      return { ok: false, error: 'كلمة المرور الجديدة طويلة جداً (الحد الأقصى 72 بايت).' };
    }

    const sbClient = getSupabaseClient();
    if (!sbClient) {
      return { ok: false, error: 'استعادة كلمة المرور السحابية تتطلب تهيئة Supabase أولاً.' };
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return { ok: false, error: 'يجب توفر اتصال بالإنترنت لإعادة تعيين كلمة المرور.' };
    }

    const { data, error } = await sbClient.rpc('reset_phone_account_password', {
      p_phone: cleanPhone,
      p_owner_pin: cleanPin,
      p_new_password: cleanPass,
    });

    if (error) {
      if (error.message.includes('PGRST202') || error.message.includes('Could not find the function')) {
        return {
          ok: false,
          error:
            'يرجى تشغيل أحدث نسخة من ملف supabase/migrations/001_schema_rls_rpc.sql في Supabase SQL Editor لتفعيل استعادة كلمة المرور.',
        };
      }
      return { ok: false, error: `تعذر استعادة كلمة المرور: ${error.message}` };
    }

    const res = data as { ok?: boolean; phone?: string; error?: string } | null;
    if (!res?.ok) {
      return {
        ok: false,
        error: res?.error || '❌ رقم الهاتف أو رمز PIN الخاص بالمالك غير صحيح.',
      };
    }

    return { ok: true, phone: res.phone || cleanPhone };
  },

  requestEmailPasswordReset: async (rawEmail) => {
    const email = rawEmail.trim().toLowerCase();
    if (!email || !email.includes('@')) {
      return { ok: false, error: 'أدخل بريداً إلكترونياً صحيحاً.' };
    }
    const sbClient = getSupabaseClient();
    if (!sbClient) {
      return { ok: false, error: 'خدمة استعادة البريد غير مهيأة (Supabase غير متصل).' };
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return { ok: false, error: 'يجب توفر اتصال بالإنترنت لإرسال رابط الاستعادة.' };
    }

    const redirectTo =
      typeof window !== 'undefined' ? `${window.location.origin}/reset-password` : undefined;
    const { error } = await sbClient.auth.resetPasswordForEmail(email, { redirectTo });
    if (error) {
      return { ok: false, error: `تعذر إرسال رابط الاستعادة: ${error.message}` };
    }
    return { ok: true };
  },

  enterInteractiveDemo: async () => {
    await resetTenantRuntimeStores();
    await db.open();
    await seedInitialDemoDataIfEmpty();
    await get().reloadPlanMatrixAndTenants();

    // Ensure no cloud session is active so local interactive demo never syncs demo writes to Supabase
    const sbClient = getSupabaseClient();
    if (sbClient) {
      try {
        await sbClient.auth.signOut();
      } catch {
        // Ignore
      }
    }

    const demoTenant = await db.tenants.get(DEMO_IDS.TENANT_ALASALAH);
    if (!demoTenant) {
      return { ok: false, error: 'تعذر تهيئة بيانات العرض التجريبي.' };
    }

    const staffList = await db.staff_members.where('tenant_id').equals(demoTenant.id).toArray();
    const ownerStaff = staffList.find((s) => s.role === 'owner' && s.active) || staffList[0];
    if (!ownerStaff) {
      return { ok: false, error: 'تعذر العثور على حساب العرض التجريبي.' };
    }

    const session: AuthSession = {
      type: 'tenant_staff',
      tenant_id: demoTenant.id,
      staff_id: ownerStaff.id,
      branch_id: ownerStaff.branch_id || demoTenant.active_branch_id || null,
      demo_mode: true,
      logged_in_at: Date.now(),
    };
    authSessionVersion += 1;
    clearPosLockKey(demoTenant.id);
    saveTerminalStaffId(demoTenant.id, ownerStaff.id);
    saveSessionStorage(session);
    setOutboxRuntimeContext({ tenantId: demoTenant.id, demoMode: true, isSuperAdmin: false });
    set({ initialized: true, session, isSuperAdmin: false, failedAttempts: 0, lockoutUntil: 0, posLocked: false });
    await get().refreshTenantContext(demoTenant.id, ownerStaff.id);
    return { ok: true };
  },

  enterTenantAsSuperAdmin: async (tenantId) => {
    const reqVersion = ++authSessionVersion;
    await resetTenantRuntimeStores();
    if (authSessionVersion !== reqVersion) return;
    const sbClient = getSupabaseClient();
    if (sbClient && typeof navigator !== 'undefined' && navigator.onLine) {
      try {
        const { data: sess } = await sbClient.auth.getSession();
        if (authSessionVersion !== reqVersion) return;
        if (sess.session) {
          await pullTenantCloudData(sbClient, tenantId);
          if (authSessionVersion !== reqVersion) return;
          await get().reloadPlanMatrixAndTenants();
        }
      } catch {
        // Non-blocking fallback
      }
    }
    if (authSessionVersion !== reqVersion || !get().isSuperAdmin) return;
    clearPosLockKey(tenantId);
    const prev = get().session;
    const saSession: AuthSession = {
      type: 'super_admin',
      username: prev?.username || 'admin',
      tenant_id: tenantId,
      staff_id: null,
      branch_id: getDeviceBranchPreference(tenantId),
      preview_tenant_id: tenantId,
      logged_in_at: prev?.logged_in_at || Date.now(),
    };
    saveSessionStorage(saSession);
    setOutboxRuntimeContext({ tenantId, demoMode: false, isSuperAdmin: true });
    set({ session: saSession, isSuperAdmin: true, posLocked: false, lockedModalFeature: null, quotaLockInfo: null, myPlanModalOpen: false });
    await get().refreshTenantContext(tenantId, null);
    if (authSessionVersion !== reqVersion) return;
    const tenant = get().activeTenant;
    if (tenant) {
      await get().recordAuditEvent('tenant_ops', 'مالك النظام', `فتح ومعاينة مطعم "${tenant.name_ar}"`, tenantId);
    }
  },

  returnToSuperAdminPortal: () => {
    const prev = get().session;
    if (!get().isSuperAdmin) return;
    const prevTenantId = get().activeTenant?.id || prev?.preview_tenant_id;
    authSessionVersion += 1;
    clearPosLockKey(prevTenantId);
    void resetTenantRuntimeStores();
    const saSession: AuthSession = {
      type: 'super_admin',
      username: prev?.username || 'admin',
      tenant_id: null,
      staff_id: null,
      branch_id: null,
      preview_tenant_id: null,
      logged_in_at: prev?.logged_in_at || Date.now(),
    };
    saveSessionStorage(saSession);
    setOutboxRuntimeContext({ tenantId: null, demoMode: false, isSuperAdmin: true });
    set({
      session: saSession,
      activeTenant: null,
      activeBranch: null,
      activeStaff: null,
      branches: [],
      staffList: [],
      posLocked: false,
      lockedModalFeature: null,
      quotaLockInfo: null,
      myPlanModalOpen: false,
    });
  },

  switchActiveBranch: async (branchId) => {
    const tenant = get().activeTenant;
    const branch = get().branches.find((b) => b.id === branchId && b.active);
    if (!tenant || !branch) return;

    // Store per-device/per-session branch selection locally so switching branches on Terminal 2
    // never hijacks Terminal 1 or reroutes public QR table orders globally in Supabase
    saveDeviceBranchPreference(tenant.id, branch.id);

    const curSession = get().session;
    if (curSession) {
      const nextSession = { ...curSession, branch_id: branch.id };
      saveSessionStorage(nextSession);
      set({ session: nextSession });
    }
    set({ activeBranch: branch });
  },

  switchStaffByPin: async (rawPin) => {
    const tenant = get().activeTenant;
    if (!tenant) return { ok: false, error: 'لا توجد منشأة نشطة' };

    const pinLock = readLockoutStorage(PIN_LOCKOUT_KEY);
    if (pinLock.lockoutUntil > Date.now()) {
      const secs = Math.ceil((pinLock.lockoutUntil - Date.now()) / 1000);
      return { ok: false, error: `🛡️ تم إيقاف محاولات PIN مؤقتاً لمدة ${secs} ثانية.` };
    }

    const pin = normalizeAsciiDigits(rawPin) || rawPin.trim();
    if (!pin) return { ok: false, error: 'أدخل رمز PIN' };

    const pinHash = await hashPin(pin, tenant.id);
    let matched: StaffMember | undefined;
    let cloudAuthoritativeChecked = false;
    let cloudLockError: string | null = null;

    // Security: When online with an active cloud session (non-demo), verify against Supabase FIRST
    // so revoked/changed PINs can never keep working via stale local cache.
    const isDemo = Boolean(get().session?.demo_mode || isDemoTenantId(tenant.id));
    if (!isDemo && typeof navigator !== 'undefined' && navigator.onLine) {
      const sbClient = getSupabaseClient();
      if (sbClient) {
        try {
          const { data: sess } = await sbClient.auth.getSession();
          if (sess.session) {
            const { data: rpcRes, error: rpcErr } = await sbClient.rpc('verify_staff_pin', {
              p_tenant_id: tenant.id,
              p_pin_hash: pinHash,
              p_require_supervisor: false,
            });
            if (!rpcErr && rpcRes && typeof rpcRes === 'object') {
              cloudAuthoritativeChecked = true;
              const verified = rpcRes as {
                verified?: boolean;
                staff_id?: string;
                locked?: boolean;
                retry_after_sec?: number;
              };
              if (verified.locked) {
                const secs = Math.max(1, Number(verified.retry_after_sec) || 60);
                cloudLockError = `🛡️ تم إيقاف محاولات PIN مؤقتاً من الخادم لمدة ${secs} ثانية.`;
              } else if (verified.verified && verified.staff_id) {
                matched = get().staffList.find((s) => s.id === verified.staff_id && s.active);
                if (!matched) {
                  const { data: freshRows } = await sbClient
                    .from('staff_members_safe')
                    .select('*')
                    .eq('tenant_id', tenant.id);
                  if (freshRows?.length) {
                    const localMap = new Map(get().staffList.map((s) => [s.id, s.pin_hash]));
                    const merged = (freshRows as StaffMember[]).map((s) => ({
                      ...s,
                      pin_hash: s.id === verified.staff_id ? pinHash : (s.pin_hash || localMap.get(s.id) || ''),
                    }));
                    await db.staff_members.bulkPut(merged);
                    set({ staffList: merged });
                    matched = merged.find((s) => s.id === verified.staff_id && s.active);
                  }
                } else if (matched.pin_hash !== pinHash) {
                  const cachedStaff: StaffMember = { ...matched, pin_hash: pinHash };
                  await db.staff_members.put(cachedStaff);
                  set((st) => ({
                    staffList: st.staffList.map((s) => (s.id === cachedStaff.id ? cachedStaff : s)),
                  }));
                  matched = cachedStaff;
                }
              } else {
                // Authoritative cloud rejection: purge any stale local staff row still caching this old hash
                const staleRows = get().staffList.filter((s) => s.pin_hash === pinHash);
                if (staleRows.length > 0) {
                  const cleared = staleRows.map((s) => ({ ...s, pin_hash: '' }));
                  await db.staff_members.bulkPut(cleared);
                  const clearedIds = new Set(cleared.map((s) => s.id));
                  set((st) => ({
                    staffList: st.staffList.map((s) => (clearedIds.has(s.id) ? { ...s, pin_hash: '' } : s)),
                  }));
                }
              }
            }
          }
        } catch {
          // Offline / transient network error — allow local fallback below
        }
      }
    }

    if (cloudLockError) {
      return { ok: false, error: cloudLockError };
    }

    if (!matched && !cloudAuthoritativeChecked) {
      matched = get().staffList.find((s) => s.active && s.pin_hash === pinHash);
    }

    if (!matched) {
      const nextFails = pinLock.failedAttempts + 1;
      if (nextFails >= 5) {
        writeLockoutStorage(PIN_LOCKOUT_KEY, { failedAttempts: 0, lockoutUntil: Date.now() + 30_000 });
      } else {
        writeLockoutStorage(PIN_LOCKOUT_KEY, { failedAttempts: nextFails, lockoutUntil: 0 });
      }
      await get().recordAuditEvent('login_fail', tenant.name_ar, 'محاولة تبديل موظف برمز PIN خاطئ', tenant.id);
      return { ok: false, error: '❌ رمز الدخول (PIN) غير صحيح أو الحساب موقوف.' };
    }

    writeLockoutStorage(PIN_LOCKOUT_KEY, { failedAttempts: 0, lockoutUntil: 0 });
    const cur = get().session;
    if (cur && cur.type === 'tenant_staff') {
      const nextSession = { ...cur, staff_id: matched.id };
      saveSessionStorage(nextSession);
      set({ session: nextSession });
    }
    // Persist new terminal staff BEFORE clearing lock flag so peer tabs synchronize to the new staff role
    saveTerminalStaffId(tenant.id, matched.id);
    set({ activeStaff: matched, posLocked: false });
    clearPosLockKey(tenant.id);
    await get().recordAuditEvent(
      'login_ok',
      `${matched.name} (${tenant.name_ar})`,
      `تبديل سريع عبر PIN (${getRoleLabelAr(matched.role)})`,
      tenant.id
    );
    return { ok: true, staff: matched };
  },

  verifySupervisorPin: (rawPin) => get().verifyStaffPin(rawPin, true),

  verifyStaffPin: async (rawPin, requireSupervisor = false) => {
    const roleAllowed = (s: StaffMember) => !requireSupervisor || s.role === 'owner' || s.role === 'manager';
    const tenant = get().activeTenant;
    if (!tenant) return { ok: false, error: 'لا توجد منشأة نشطة' };

    const pinLock = readLockoutStorage(PIN_LOCKOUT_KEY);
    if (pinLock.lockoutUntil > Date.now()) {
      const remSec = Math.max(1, Math.ceil((pinLock.lockoutUntil - Date.now()) / 1000));
      return {
        ok: false,
        error: `🛡️ تم إيقاف محاولات PIN مؤقتاً — حاول مجدداً بعد ${remSec} ثانية`,
      };
    }

    const cleanPin = normalizeAsciiDigits(rawPin) || rawPin.trim();
    const pinHash = await hashPin(cleanPin, tenant.id);
    let matched: StaffMember | undefined;
    let cloudAuthoritativeChecked = false;
    let cloudLockError: string | null = null;

    const isDemo = Boolean(get().session?.demo_mode || isDemoTenantId(tenant.id));
    if (!isDemo && typeof navigator !== 'undefined' && navigator.onLine) {
      const sbClient = getSupabaseClient();
      if (sbClient) {
        try {
          const { data: sess } = await sbClient.auth.getSession();
          if (sess.session) {
            const { data: rpcRes, error: rpcErr } = await sbClient.rpc('verify_staff_pin', {
              p_tenant_id: tenant.id,
              p_pin_hash: pinHash,
              p_require_supervisor: requireSupervisor,
            });
            if (!rpcErr && rpcRes && typeof rpcRes === 'object') {
              cloudAuthoritativeChecked = true;
              const verified = rpcRes as {
                verified?: boolean;
                staff_id?: string;
                locked?: boolean;
                retry_after_sec?: number;
              };
              if (verified.locked) {
                const secs = Math.max(1, Number(verified.retry_after_sec) || 60);
                cloudLockError = `🛡️ تم إيقاف محاولات PIN مؤقتاً من الخادم لمدة ${secs} ثانية.`;
              } else if (verified.verified && verified.staff_id) {
                matched = get().staffList.find(
                  (s) => s.id === verified.staff_id && s.active && roleAllowed(s)
                );
                if (!matched) {
                  const { data: freshRows } = await sbClient
                    .from('staff_members_safe')
                    .select('*')
                    .eq('tenant_id', tenant.id);
                  if (freshRows?.length) {
                    const localMap = new Map(get().staffList.map((s) => [s.id, s.pin_hash]));
                    const merged = (freshRows as StaffMember[]).map((s) => ({
                      ...s,
                      pin_hash: s.id === verified.staff_id ? pinHash : (s.pin_hash || localMap.get(s.id) || ''),
                    }));
                    await db.staff_members.bulkPut(merged);
                    set({ staffList: merged });
                    matched = merged.find(
                      (s) => s.id === verified.staff_id && s.active && roleAllowed(s)
                    );
                  }
                } else if (matched.pin_hash !== pinHash) {
                  const cachedStaff: StaffMember = { ...matched, pin_hash: pinHash };
                  await db.staff_members.put(cachedStaff);
                  set((st) => ({
                    staffList: st.staffList.map((s) => (s.id === cachedStaff.id ? cachedStaff : s)),
                  }));
                  matched = cachedStaff;
                }
              } else {
                const staleRows = get().staffList.filter(
                  (s) => roleAllowed(s) && s.pin_hash === pinHash
                );
                if (staleRows.length > 0) {
                  const cleared = staleRows.map((s) => ({ ...s, pin_hash: '' }));
                  await db.staff_members.bulkPut(cleared);
                  const clearedIds = new Set(cleared.map((s) => s.id));
                  set((st) => ({
                    staffList: st.staffList.map((s) => (clearedIds.has(s.id) ? { ...s, pin_hash: '' } : s)),
                  }));
                }
              }
            }
          }
        } catch {
          // Ignore network fallback failure
        }
      }
    }

    if (cloudLockError) {
      return { ok: false, error: cloudLockError };
    }

    if (!matched && !cloudAuthoritativeChecked) {
      matched = get().staffList.find(
        (s) => s.active && roleAllowed(s) && s.pin_hash === pinHash
      );
    }

    if (!matched) {
      const nextFails = pinLock.failedAttempts + 1;
      if (nextFails >= 5) {
        writeLockoutStorage(PIN_LOCKOUT_KEY, { failedAttempts: 0, lockoutUntil: Date.now() + 30_000 });
        await get().recordAuditEvent('pin_override', tenant.name_ar, 'إيقاف مؤقت بعد 5 محاولات PIN فاشلة', tenant.id);
        return {
          ok: false,
          error: '🛡️ تم إيقاف محاولات رمز PIN مؤقتاً لمدة 30 ثانية بسبب تكرار الإدخال الخاطئ',
        };
      }
      writeLockoutStorage(PIN_LOCKOUT_KEY, { failedAttempts: nextFails, lockoutUntil: 0 });
      await get().recordAuditEvent('pin_override', tenant.name_ar, requireSupervisor ? 'محاولة تأكيد PIN مشرف فاشلة' : 'محاولة PIN فاشلة عند تسجيل الحضور', tenant.id);
      return { ok: false, error: requireSupervisor ? '❌ رمز PIN المشرف غير صحيح أو غير مخوّل' : '❌ رمز PIN غير صحيح' };
    }
    writeLockoutStorage(PIN_LOCKOUT_KEY, { failedAttempts: 0, lockoutUntil: 0 });
    if (requireSupervisor) {
      await get().recordAuditEvent('pin_override', `${matched.name} (${tenant.name_ar})`, 'تأكيد عملية حساسة برمز PIN المشرف', tenant.id);
    }
    return { ok: true, staff: matched };
  },

  setPosLocked: (locked) => {
    const tid = get().activeTenant?.id;
    set({ posLocked: locked });
    if (tid) {
      try {
        if (locked) localStorage.setItem(`${POS_LOCK_PREFIX}${tid}`, '1');
        else localStorage.removeItem(`${POS_LOCK_PREFIX}${tid}`);
      } catch {
        // Ignore
      }
    }
  },

  logout: async () => {
    authSessionVersion += 1;
    const tid = get().activeTenant?.id;
    if (tid) {
      saveTerminalStaffId(tid, null);
      clearPosLockKey(tid);
    }
    saveSessionStorage(null);
    setOutboxRuntimeContext({ tenantId: null, demoMode: false, isSuperAdmin: false });
    set({
      session: null,
      isSuperAdmin: false,
      activeTenant: null,
      activeBranch: null,
      activeStaff: null,
      branches: [],
      staffList: [],
      posLocked: false,
      lockedModalFeature: null,
      quotaLockInfo: null,
      myPlanModalOpen: false,
    });
    await resetTenantRuntimeStores();
    const sb = getSupabaseClient();
    if (sb) {
      try {
        await sb.auth.signOut();
      } catch {
        // Ignore offline signout error
      }
    }
  },

  recordAuditEvent: async (eventType, actorLabel, details, tenantId = null) => {
    const entry: AuditLog = {
      id: generateUuidV4(),
      tenant_id: tenantId ?? null,
      event_type: eventType,
      actor_label: actorLabel,
      details,
      created_at: new Date().toISOString(),
    };
    try {
      const sess = get().session;
      const shouldSyncCloud =
        Boolean(sess && !sess.demo_mode && entry.tenant_id && !isDemoTenantId(entry.tenant_id)) &&
        isSupabaseConfigured();
      if (shouldSyncCloud && entry.tenant_id) {
        await writeWithOutbox({
          table: db.audit_logs,
          record: entry,
          tenantId: entry.tenant_id,
          entityType: 'audit_log',
        });
      } else {
        await db.audit_logs.put(entry);
        // Platform-level Super Admin audit logs (tenant_id === null): best-effort direct cloud insert
        if (
          sess?.type === 'super_admin' &&
          !sess.demo_mode &&
          entry.tenant_id === null &&
          isSupabaseConfigured() &&
          (typeof navigator === 'undefined' || navigator.onLine)
        ) {
          const sb = getSupabaseClient();
          if (sb) {
            void sb
              .from('audit_logs')
              .upsert(entry, { onConflict: 'id', ignoreDuplicates: true })
              .then(() => undefined, () => undefined);
          }
        }
      }
    } catch {
      // Non-blocking audit logging
    }
  },

  openFeatureLockedModal: (featureKey) => set({ lockedModalFeature: featureKey, quotaLockInfo: null }),
  openQuotaLockedModal: (entityLabel, current, max) =>
    set({ quotaLockInfo: { entityLabel, current, max }, lockedModalFeature: null }),
  closeFeatureLockedModal: () => set({ lockedModalFeature: null, quotaLockInfo: null }),
  setMyPlanModalOpen: (open) => set({ myPlanModalOpen: open }),
}));
