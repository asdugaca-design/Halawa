import 'fake-indexeddb/auto';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_PLAN_MATRIX,
  KDS_ONLY_PERMISSIONS,
  ROLE_DEFAULT_PERMISSIONS,
} from '../../contracts/constants';
import type { StaffMember, Tenant } from '../../contracts/types';
import { db, DEMO_IDS, seedInitialDemoDataIfEmpty } from '../../db/dexie';
import {
  canManageSpecificStaff,
  canManageStaffAccounts,
  canStaffAccessSection,
  checkSectionSubscriptionAccess,
  getDefaultStaffRoute,
  getSectionKeyFromPathname,
  hasStaffPermission,
  isKdsOnlyStaff,
  isTenantSuspendedOrExpired,
} from '../../services/entitlements';
import { useAuthStore } from '../../stores/authStore';

const makeStaff = (role: 'owner' | 'manager' | 'cashier'): StaffMember => ({
  id: `stf-${role}`,
  tenant_id: DEMO_IDS.TENANT_ALASALAH,
  branch_id: DEMO_IDS.BRANCH_MAIN_1,
  auth_user_id: null,
  name: role,
  username: `${role}@alasalah`,
  role,
  pin_hash: 'hash',
  active: true,
  permissions: { ...ROLE_DEFAULT_PERMISSIONS[role] },
  created_at: '',
  updated_at: '',
});

describe('Phase 2 Verification Gate — RBAC, Anti-Privilege Escalation & Auth Isolation', () => {
  beforeAll(async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
    await useAuthStore.getState().bootstrap();
  });

  it('restricts cashier strictly to operational screens and blocks management/admin/staff', () => {
    const cashier = makeStaff('cashier');
    expect(canStaffAccessSection('pos', false, cashier)).toBe(true);
    expect(canStaffAccessSection('invoices', false, cashier)).toBe(true);
    expect(canStaffAccessSection('shifts', false, cashier)).toBe(true);
    expect(canStaffAccessSection('management', false, cashier)).toBe(false);
    expect(canStaffAccessSection('saas-hub', false, cashier)).toBe(false);
    expect(canStaffAccessSection('expenses', false, cashier)).toBe(false);
    expect(canStaffAccessSection('purchases', false, cashier)).toBe(false);
    expect(canStaffAccessSection('admin-portal', false, cashier)).toBe(false);
    expect(canManageStaffAccounts(false, cashier)).toBe(false);
  });

  it('enforces Anti-Privilege Escalation: branch manager manages cashiers ONLY', () => {
    const owner = makeStaff('owner');
    const manager = makeStaff('manager');
    const cashier = makeStaff('cashier');

    expect(canManageStaffAccounts(false, manager)).toBe(true);
    expect(canManageSpecificStaff(false, manager, cashier)).toBe(true);
    expect(canManageSpecificStaff(false, manager, manager)).toBe(false);
    expect(canManageSpecificStaff(false, manager, owner)).toBe(false);

    // Owner manages all staff within tenant, never admin-portal
    expect(canManageSpecificStaff(false, owner, manager)).toBe(true);
    expect(canManageSpecificStaff(false, owner, cashier)).toBe(true);
    expect(canStaffAccessSection('admin-portal', false, owner)).toBe(false);
    expect(canStaffAccessSection('admin-portal', true, owner)).toBe(true);
  });

  it('enforces subscription plan feature gating and expiry suspension', async () => {
    const freeTenant: Pick<Tenant, 'plan_id' | 'feature_overrides' | 'subscription_status' | 'expires_at'> = {
      plan_id: 'free',
      feature_overrides: null,
      subscription_status: 'active',
      expires_at: '2099-01-01',
    };
    expect(checkSectionSubscriptionAccess('kds', false, freeTenant, DEFAULT_PLAN_MATRIX).allowed).toBe(false);
    expect(checkSectionSubscriptionAccess('purchases', false, freeTenant, DEFAULT_PLAN_MATRIX).allowed).toBe(false);
    expect(checkSectionSubscriptionAccess('cloud-zatca', false, freeTenant, DEFAULT_PLAN_MATRIX).allowed).toBe(false);
    expect(checkSectionSubscriptionAccess('expenses', false, freeTenant, DEFAULT_PLAN_MATRIX).allowed).toBe(true);

    const expiredTenant: Pick<Tenant, 'subscription_status' | 'expires_at'> = {
      subscription_status: 'active',
      expires_at: '2020-01-01',
    };
    expect(isTenantSuspendedOrExpired(expiredTenant)).toBe(true);
  });

  it('authenticates super admin, owner, and cashier cleanly and enforces 5-attempt lockout', async () => {
    const store = useAuthStore.getState();

    // Super admin login
    const saRes = await store.loginWithCredentials('admin', 'admin123');
    expect(saRes.ok).toBe(true);
    expect(saRes.redirect).toBe('admin-portal');
    await store.logout();

    // Cashier login
    const cashRes = await store.loginWithCredentials('cashier@alasalah', '1111');
    expect(cashRes.ok).toBe(true);
    expect(cashRes.redirect).toBe('pos');
    expect(useAuthStore.getState().activeStaff?.role).toBe('cashier');
    expect(useAuthStore.getState().isSuperAdmin).toBe(false);
    await store.logout();

    // 5 failed attempts trigger 30s lockout
    for (let i = 0; i < 4; i++) {
      const fail = await useAuthStore.getState().loginWithCredentials('cashier@alasalah', '0000');
      expect(fail.ok).toBe(false);
      expect(fail.lockoutSeconds).toBeUndefined();
    }
    const fifth = await useAuthStore.getState().loginWithCredentials('cashier@alasalah', '0000');
    expect(fifth.ok).toBe(false);
    expect(fifth.lockoutSeconds).toBe(30);
  });

  it('isolates KDS-only kitchen staff strictly to /kds and preserves legacy canViewKds fallback', () => {
    const kitchenStaff: StaffMember = {
      ...makeStaff('cashier'),
      id: 'stf-kitchen-only',
      name: 'شيف المطبخ',
      username: 'kitchen@alasalah',
      permissions: { ...KDS_ONLY_PERMISSIONS },
    };

    expect(isKdsOnlyStaff(kitchenStaff)).toBe(true);
    expect(hasStaffPermission(kitchenStaff, 'canViewKds')).toBe(true);
    expect(hasStaffPermission(kitchenStaff, 'canSell')).toBe(false);
    expect(hasStaffPermission(kitchenStaff, 'canManageCatalog')).toBe(false);
    expect(hasStaffPermission(kitchenStaff, 'canManagePurchases')).toBe(false);

    // Strictly /kds allowed; every other section blocked
    expect(canStaffAccessSection('kds', false, kitchenStaff)).toBe(true);
    for (const sec of [
      'pos',
      'invoices',
      'shifts',
      'management',
      'purchases',
      'expenses',
      'saas-hub',
      'qr-studio',
      'cloud-zatca',
      'admin-portal',
    ] as const) {
      expect(canStaffAccessSection(sec, false, kitchenStaff)).toBe(false);
    }

    // Smart landing route sends kitchen-only staff straight to /kds
    expect(getDefaultStaffRoute(false, kitchenStaff)).toEqual({
      section: 'kds',
      path: '/kds',
      label: '👨‍🍳 الانتقال لشاشة المطبخ (KDS)',
    });
    expect(getSectionKeyFromPathname('/pos')).toBe('pos');
    expect(getSectionKeyFromPathname('/kds')).toBe('kds');
    expect(getSectionKeyFromPathname('/shifts')).toBe('shifts');

    // Legacy cashier row without persisted canViewKds field keeps backward-compatible KDS access
    const legacyPerms = { ...ROLE_DEFAULT_PERMISSIONS.cashier } as Partial<
      typeof ROLE_DEFAULT_PERMISSIONS.cashier
    >;
    delete legacyPerms.canViewKds;
    const legacyCashier = {
      ...makeStaff('cashier'),
      permissions: legacyPerms as typeof ROLE_DEFAULT_PERMISSIONS.cashier,
    };
    expect(hasStaffPermission(legacyCashier, 'canViewKds')).toBe(true);
    expect(canStaffAccessSection('kds', false, legacyCashier)).toBe(true);
    expect(isKdsOnlyStaff(legacyCashier)).toBe(false);

    // Cashier with canViewKds explicitly turned OFF loses /kds while keeping /pos
    const posOnlyCashier: StaffMember = {
      ...makeStaff('cashier'),
      permissions: { ...ROLE_DEFAULT_PERMISSIONS.cashier, canViewKds: false },
    };
    expect(hasStaffPermission(posOnlyCashier, 'canViewKds')).toBe(false);
    expect(canStaffAccessSection('kds', false, posOnlyCashier)).toBe(false);
    expect(canStaffAccessSection('pos', false, posOnlyCashier)).toBe(true);
    expect(getDefaultStaffRoute(false, posOnlyCashier).path).toBe('/pos');
  });
});
