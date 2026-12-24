import {
  DEFAULT_PLAN_MATRIX,
  SAAS_FEATURE_CATALOG,
  type FeatureKey,
  type PlanDefinition,
  type PlanId,
  type StaffPermissions,
  type StaffRole,
  type SubscriptionStatus,
} from '../contracts/constants';
import type { StaffMember, Tenant } from '../contracts/types';

export function getPlanLabelAr(plan: PlanId): string {
  if (plan === 'enterprise') return 'مؤسسات (Enterprise)';
  if (plan === 'pro') return 'احترافي (Pro)';
  if (plan === 'basic') return 'أساسي (Basic)';
  return 'تجريبي (Free)';
}

export function getRoleLabelAr(role: StaffRole): string {
  if (role === 'owner') return 'مالك / مدير عام';
  if (role === 'manager') return 'مشرف فرع';
  return 'كاشير';
}

export function getSubscriptionStatusLabel(status: SubscriptionStatus): {
  label: string;
  badgeClass: string;
} {
  if (status === 'active') {
    return {
      label: '✓ نشط',
      badgeClass: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
    };
  }
  if (status === 'trial') {
    return {
      label: '🧪 تجريبي',
      badgeClass: 'bg-blue-50 text-blue-700 border border-blue-200',
    };
  }
  if (status === 'suspended') {
    return {
      label: '⛔ موقوف',
      badgeClass: 'bg-rose-100 text-rose-700 border border-rose-200',
    };
  }
  return {
    label: '⌛ منتهي',
    badgeClass: 'bg-amber-100 text-amber-800 border border-amber-200',
  };
}

function parseExpiryEndOfDayMs(expiresAt: string | null | undefined): number {
  if (!expiresAt) return Number.NaN;
  const datePart = String(expiresAt).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) {
    return new Date(expiresAt).getTime();
  }
  return new Date(`${datePart}T23:59:59`).getTime();
}

export function isTenantExpiredByDate(tenant: Pick<Tenant, 'expires_at'> | null | undefined): boolean {
  if (!tenant?.expires_at) return false;
  const ts = parseExpiryEndOfDayMs(tenant.expires_at);
  return !Number.isNaN(ts) && Date.now() > ts;
}

export function getEffectiveSubscriptionStatus(
  tenant: Pick<Tenant, 'subscription_status' | 'expires_at'> | null | undefined
): SubscriptionStatus {
  if (!tenant) return 'expired';
  if (tenant.subscription_status === 'suspended') return 'suspended';
  if (tenant.subscription_status === 'expired' || isTenantExpiredByDate(tenant)) return 'expired';
  return tenant.subscription_status;
}

export function isTenantSuspendedOrExpired(
  tenant: Pick<Tenant, 'subscription_status' | 'expires_at'> | null | undefined
): boolean {
  const eff = getEffectiveSubscriptionStatus(tenant);
  return eff === 'suspended' || eff === 'expired';
}

export function getTenantDaysUntilExpiry(tenant: Pick<Tenant, 'expires_at'> | null | undefined): number {
  if (!tenant?.expires_at) return 999;
  const expTs = parseExpiryEndOfDayMs(tenant.expires_at);
  if (Number.isNaN(expTs)) return 999;
  const diffMs = expTs - Date.now();
  if (diffMs < 0) {
    return Math.min(-1, Math.floor(diffMs / 86400000));
  }
  return Math.ceil(diffMs / 86400000);
}

export function resolveTenantFeatures(
  tenant: Pick<Tenant, 'plan_id' | 'feature_overrides'> | null | undefined,
  planMatrix: Record<PlanId, PlanDefinition> = DEFAULT_PLAN_MATRIX
): Record<FeatureKey, boolean> {
  const planKey: PlanId = tenant?.plan_id || 'free';
  const baseDefault = DEFAULT_PLAN_MATRIX[planKey] || DEFAULT_PLAN_MATRIX.free;
  const def = planMatrix[planKey] || planMatrix.free || baseDefault;
  const resolved: Record<FeatureKey, boolean> = {
    ...baseDefault.features,
    ...def.features,
  };
  if (tenant?.feature_overrides) {
    for (const [k, v] of Object.entries(tenant.feature_overrides)) {
      if (typeof v === 'boolean') {
        resolved[k as FeatureKey] = v;
      }
    }
  }
  return resolved;
}

export function hasSubscriptionFeature(
  tenant: Pick<Tenant, 'plan_id' | 'feature_overrides'> | null | undefined,
  planMatrix: Record<PlanId, PlanDefinition>,
  featureKey: FeatureKey
): boolean {
  const map = resolveTenantFeatures(tenant, planMatrix);
  return Boolean(map[featureKey]);
}

export function countEnabledSubscriptionFeatures(
  tenant: Pick<Tenant, 'plan_id' | 'feature_overrides'>,
  planMatrix: Record<PlanId, PlanDefinition>
): number {
  const map = resolveTenantFeatures(tenant, planMatrix);
  return SAAS_FEATURE_CATALOG.filter((f) => Boolean(map[f.key])).length;
}

export function getActiveTenantLimits(
  tenant:
    | Pick<Tenant, 'plan_id' | 'max_branches_override' | 'max_products_override' | 'max_staff_override' | 'monthly_price_override'>
    | null
    | undefined,
  planMatrix: Record<PlanId, PlanDefinition> = DEFAULT_PLAN_MATRIX
): {
  max_branches: number;
  max_products: number;
  max_staff: number;
  monthly_price: number;
} {
  const planKey: PlanId = tenant?.plan_id || 'free';
  const def = planMatrix[planKey] || planMatrix.free || DEFAULT_PLAN_MATRIX.free;
  return {
    max_branches: tenant?.max_branches_override ?? def.max_branches,
    max_products: tenant?.max_products_override ?? def.max_products,
    max_staff: tenant?.max_staff_override ?? def.max_staff,
    monthly_price: tenant?.monthly_price_override ?? def.monthly_price,
  };
}

export function hasStaffPermission(
  staff: Pick<StaffMember, 'role' | 'permissions'> | null | undefined,
  permKey: keyof StaffPermissions
): boolean {
  if (!staff) return false;
  if (staff.role === 'owner') return true;
  // Backward compatibility: legacy staff rows persisted before `canViewKds` existed keep prior KDS visibility
  if (permKey === 'canViewKds' && typeof staff.permissions?.canViewKds !== 'boolean') {
    return Boolean(
      staff.permissions?.canSell ||
        staff.permissions?.canManageCatalog ||
        staff.permissions?.canManagePurchases
    );
  }
  // Credit sales default to managers when not explicitly configured, and false for cashiers
  if (permKey === 'canSellCredit' && typeof staff.permissions?.canSellCredit !== 'boolean') {
    return staff.role === 'manager';
  }
  return Boolean(staff.permissions?.[permKey]);
}

export function isKdsOnlyStaff(
  staff: Pick<StaffMember, 'role' | 'permissions'> | null | undefined
): boolean {
  if (!staff || staff.role !== 'cashier') return false;
  return (
    hasStaffPermission(staff, 'canViewKds') &&
    !hasStaffPermission(staff, 'canSell') &&
    !hasStaffPermission(staff, 'canManageShift') &&
    !hasStaffPermission(staff, 'canViewReports') &&
    !hasStaffPermission(staff, 'canRefund') &&
    !hasStaffPermission(staff, 'canManageCatalog') &&
    !hasStaffPermission(staff, 'canManagePurchases') &&
    !hasStaffPermission(staff, 'canManageExpenses') &&
    !hasStaffPermission(staff, 'canManageStaff')
  );
}

export function isOwnerOrSuperAdmin(
  isSuperAdmin: boolean,
  staff: Pick<StaffMember, 'role'> | null | undefined
): boolean {
  return Boolean(isSuperAdmin || staff?.role === 'owner');
}

export function canManageStaffAccounts(
  isSuperAdmin: boolean,
  staff: Pick<StaffMember, 'role' | 'permissions'> | null | undefined
): boolean {
  if (isSuperAdmin) return true;
  if (!staff) return false;
  if (staff.role === 'owner') return true;
  // Aligned with Postgres staff_members RLS: only owners and authorized branch managers can manage cashiers
  if (staff.role === 'manager') return staff.permissions?.canManageStaff !== false;
  return false;
}

/**
 * Anti-Privilege Escalation:
 * Branch managers (and delegated cashiers) can manage 'cashier' accounts ONLY.
 */
export function canManageSpecificStaff(
  isSuperAdmin: boolean,
  actorStaff: Pick<StaffMember, 'role' | 'permissions'> | null | undefined,
  targetStaff: Pick<StaffMember, 'role' | 'auth_user_id'> | null | undefined
): boolean {
  if (!canManageStaffAccounts(isSuperAdmin, actorStaff) || !targetStaff) return false;
  if (isOwnerOrSuperAdmin(isSuperAdmin, actorStaff)) return true;
  // Match Postgres RLS: branch managers may manage local PIN cashiers (auth_user_id IS NULL) only
  return targetStaff.role === 'cashier' && !targetStaff.auth_user_id;
}

export type AppSectionKey =
  | 'pos'
  | 'invoices'
  | 'kds'
  | 'management'
  | 'shifts'
  | 'purchases'
  | 'expenses'
  | 'saas-hub'
  | 'cloud-zatca'
  | 'qr-studio'
  | 'settings'
  | 'admin-portal';

export function canStaffAccessSection(
  section: AppSectionKey,
  isSuperAdmin: boolean,
  staff: Pick<StaffMember, 'role' | 'permissions'> | null | undefined
): boolean {
  if (section === 'admin-portal') return isSuperAdmin;
  if (isSuperAdmin) return true;
  if (!staff) return false;

  switch (section) {
    case 'pos':
    case 'invoices':
      return (
        hasStaffPermission(staff, 'canSell') ||
        hasStaffPermission(staff, 'canManageShift') ||
        hasStaffPermission(staff, 'canViewReports') ||
        hasStaffPermission(staff, 'canRefund')
      );
    case 'settings':
      return staff.role === 'owner';
    case 'management':
      return hasStaffPermission(staff, 'canViewReports');
    case 'expenses':
      return hasStaffPermission(staff, 'canManageExpenses');
    case 'purchases':
      return hasStaffPermission(staff, 'canManagePurchases');
    case 'saas-hub':
    case 'qr-studio':
      return hasStaffPermission(staff, 'canManageCatalog');
    case 'shifts':
      return (
        hasStaffPermission(staff, 'canManageShift') ||
        hasStaffPermission(staff, 'canRefund') ||
        canManageStaffAccounts(false, staff)
      );
    case 'kds':
      return (
        hasStaffPermission(staff, 'canViewKds') ||
        hasStaffPermission(staff, 'canManageCatalog') ||
        hasStaffPermission(staff, 'canManagePurchases')
      );
    case 'cloud-zatca':
      return hasStaffPermission(staff, 'canManageCatalog') || hasStaffPermission(staff, 'canViewReports');
    default:
      return false;
  }
}

const SECTION_PRIORITY_ROUTES: ReadonlyArray<{ section: AppSectionKey; path: string; label: string }> = [
  { section: 'pos', path: '/pos', label: '🖥️ الانتقال لشاشة الكاشير' },
  { section: 'kds', path: '/kds', label: '👨‍🍳 الانتقال لشاشة المطبخ (KDS)' },
  { section: 'invoices', path: '/invoices', label: '🧾 الانتقال لسجل الفواتير' },
  { section: 'shifts', path: '/shifts', label: '🔐 الانتقال للورديات' },
  { section: 'management', path: '/management', label: '📊 الانتقال للوحة الإدارة' },
  { section: 'purchases', path: '/purchases', label: '🛒 الانتقال للمشتريات' },
  { section: 'expenses', path: '/expenses', label: '💸 الانتقال للمصروفات' },
  { section: 'saas-hub', path: '/saas-hub', label: '🏢 الانتقال لإعدادات المنشأة' },
  { section: 'qr-studio', path: '/qr-studio', label: '🔳 الانتقال لاستوديو QR' },
  { section: 'cloud-zatca', path: '/cloud-zatca', label: '☁️ الانتقال للسحابة و ZATCA' },
];

export function getDefaultStaffRoute(
  isSuperAdmin: boolean,
  staff: Pick<StaffMember, 'role' | 'permissions'> | null | undefined
): { section: AppSectionKey; path: string; label: string } {
  for (const item of SECTION_PRIORITY_ROUTES) {
    if (canStaffAccessSection(item.section, isSuperAdmin, staff)) {
      return item;
    }
  }
  return SECTION_PRIORITY_ROUTES[0]!;
}

export function getSectionKeyFromPathname(pathname: string): AppSectionKey | null {
  const seg = pathname.split('/').filter(Boolean)[0] || '';
  const valid: ReadonlySet<string> = new Set<AppSectionKey>([
    'pos',
    'invoices',
    'kds',
    'management',
    'shifts',
    'purchases',
    'expenses',
    'saas-hub',
    'cloud-zatca',
    'qr-studio',
    'settings',
    'admin-portal',
  ]);
  return valid.has(seg) ? (seg as AppSectionKey) : null;
}

export function checkSectionSubscriptionAccess(
  section: AppSectionKey,
  isSuperAdmin: boolean,
  tenant: Pick<Tenant, 'plan_id' | 'feature_overrides'> | null | undefined,
  planMatrix: Record<PlanId, PlanDefinition>
): { allowed: boolean; lockedFeature?: FeatureKey } {
  if (isSuperAdmin) {
    return { allowed: true };
  }
  if (section === 'admin-portal' || section === 'pos' || section === 'invoices' || section === 'management' || section === 'saas-hub' || section === 'qr-studio') {
    return { allowed: true };
  }
  if (section === 'purchases') {
    return hasSubscriptionFeature(tenant, planMatrix, 'purchases')
      ? { allowed: true }
      : { allowed: false, lockedFeature: 'purchases' };
  }
  if (section === 'expenses') {
    return hasSubscriptionFeature(tenant, planMatrix, 'expenses')
      ? { allowed: true }
      : { allowed: false, lockedFeature: 'expenses' };
  }
  if (section === 'shifts') {
    return hasSubscriptionFeature(tenant, planMatrix, 'shiftsReturns')
      ? { allowed: true }
      : { allowed: false, lockedFeature: 'shiftsReturns' };
  }
  if (section === 'kds') {
    if (
      hasSubscriptionFeature(tenant, planMatrix, 'kdsPager') ||
      hasSubscriptionFeature(tenant, planMatrix, 'inventoryBom')
    ) {
      return { allowed: true };
    }
    return { allowed: false, lockedFeature: 'kdsPager' };
  }
  if (section === 'cloud-zatca') {
    if (
      isSuperAdmin ||
      hasSubscriptionFeature(tenant, planMatrix, 'cloudZatca') ||
      hasSubscriptionFeature(tenant, planMatrix, 'escPos')
    ) {
      return { allowed: true };
    }
    return { allowed: false, lockedFeature: 'cloudZatca' };
  }
  return { allowed: true };
}
