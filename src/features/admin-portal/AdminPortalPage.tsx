import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { PaginationBar } from '../../components/ui';
import {
  DEFAULT_PLAN_MATRIX,
  DEFAULT_SUPPORT_WHATSAPP,
  SAAS_FEATURE_CATALOG,
  TABLE_PAGINATION_SIZE,
  type PlanDefinition,
  type PlanId,
} from '../../contracts/constants';
import type { AuditLog, Tenant } from '../../contracts/types';
import { db, writeWithOutbox } from '../../db/dexie';
import { generateUuidV4, hashPin } from '../../services/crypto';
import {
  countEnabledSubscriptionFeatures,
  getActiveTenantLimits,
  getEffectiveSubscriptionStatus,
  getPlanLabelAr,
  getSubscriptionStatusLabel,
  getTenantDaysUntilExpiry,
} from '../../services/entitlements';
import { toLocalDateIso } from '../../services/formatters';
import { formatMoney, roundMoney } from '../../services/mathEngine';
import { normalizeAsciiDigits } from '../../services/phoneAuth';
import { getSupabaseClient } from '../../services/supabaseClient';
import { isProductionCloudSaasMode, useAuthStore, type SuperAdminConfig } from '../../stores/authStore';
import { useSyncStore } from '../../stores/syncStore';
import { useUiStore } from '../../stores/uiStore';
import {
  BranchesManagerModal,
  CreateTenantModal,
  SubscriptionEditorModal,
  TenantCredentialsModal,
} from './TenantModals';

type PortalTab = 'tenants' | 'plans' | 'audit' | 'security';

export function AdminPortalPage() {
  const navigate = useNavigate();
  const tenants = useAuthStore((s) => s.tenants);
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const superAdminConfig = useAuthStore((s) => s.superAdminConfig);
  const reloadPlanMatrixAndTenants = useAuthStore((s) => s.reloadPlanMatrixAndTenants);
  const enterTenantAsSuperAdmin = useAuthStore((s) => s.enterTenantAsSuperAdmin);
  const recordAuditEvent = useAuthStore((s) => s.recordAuditEvent);
  const logout = useAuthStore((s) => s.logout);

  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);

  const [tab, setTab] = useState<PortalTab>('tenants');
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [planFilter, setPlanFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [tenantsPage, setTenantsPage] = useState(1);

  const [createOpen, setCreateOpen] = useState(false);
  const [subModalTenantId, setSubModalTenantId] = useState<string | null>(null);
  const [branchesTenantId, setBranchesTenantId] = useState<string | null>(null);
  const [credsTenantId, setCredsTenantId] = useState<string | null>(null);

  const subModalTenant = useMemo(
    () => (subModalTenantId ? tenants.find((t) => t.id === subModalTenantId) || null : null),
    [subModalTenantId, tenants]
  );
  const branchesTenant = useMemo(
    () => (branchesTenantId ? tenants.find((t) => t.id === branchesTenantId) || null : null),
    [branchesTenantId, tenants]
  );
  const credsTenant = useMemo(
    () => (credsTenantId ? tenants.find((t) => t.id === credsTenantId) || null : null),
    [credsTenantId, tenants]
  );

  const [branchCounts, setBranchCounts] = useState<Record<string, number>>({});
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [auditFilter, setAuditFilter] = useState('ALL');
  const [auditPage, setAuditPage] = useState(1);

  // Plan Matrix editor draft
  const [draftMatrix, setDraftMatrix] = useState<Record<PlanId, PlanDefinition>>(planMatrix);

  // Super Admin Security form
  const [secName, setSecName] = useState(superAdminConfig?.name || 'مالك النظام (Super Admin)');
  const [secWhatsapp, setSecWhatsapp] = useState(
    superAdminConfig?.support_whatsapp || DEFAULT_SUPPORT_WHATSAPP
  );
  const [secUsername, setSecUsername] = useState(superAdminConfig?.username || 'admin');
  const [secPassword, setSecPassword] = useState('');
  const [secPin, setSecPin] = useState('');
  const [secShowDemo, setSecShowDemo] = useState(superAdminConfig?.show_demo_accounts !== false);
  const [busyAction, setBusyAction] = useState(false);
  const [busyTenantIds, setBusyTenantIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    const t = window.setTimeout(() => {
      setSearchQuery(searchInput.trim().toLowerCase());
      setTenantsPage(1);
    }, 150);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    setDraftMatrix(planMatrix);
  }, [planMatrix]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || navigator.onLine) {
      void useSyncStore.getState().syncNow(false);
    }
  }, []);

  useEffect(() => {
    if (superAdminConfig) {
      setSecName(superAdminConfig.name);
      setSecWhatsapp(superAdminConfig.support_whatsapp);
      setSecUsername(superAdminConfig.username);
      setSecShowDemo(superAdminConfig.show_demo_accounts !== false);
    }
  }, [superAdminConfig]);

  useEffect(() => {
    void db.branches.toArray().then((rows) => {
      const counts: Record<string, number> = {};
      for (const b of rows) {
        counts[b.tenant_id] = (counts[b.tenant_id] || 0) + 1;
      }
      setBranchCounts(counts);
    });
  }, [tenants]);

  useEffect(() => {
    if (tab === 'audit') {
      void db.audit_logs.orderBy('created_at').reverse().limit(300).toArray().then(setAuditLogs);
    }
  }, [tab]);

  const kpis = useMemo(() => {
    let activeCnt = 0;
    let mrr = 0;
    let totalBranches = 0;
    let alertsCnt = 0;

    for (const t of tenants) {
      const eff = getEffectiveSubscriptionStatus(t);
      const dLeft = getTenantDaysUntilExpiry(t);
      const lim = getActiveTenantLimits(t, planMatrix);
      totalBranches += branchCounts[t.id] || 1;
      if (eff === 'active' || eff === 'trial') activeCnt += 1;
      if (eff === 'active') mrr += lim.monthly_price;
      if (eff === 'suspended' || eff === 'expired' || dLeft <= 15) alertsCnt += 1;
    }

    return { total: tenants.length, activeCnt, totalBranches, mrr, alertsCnt };
  }, [tenants, branchCounts, planMatrix]);

  const filteredTenants = useMemo(() => {
    return tenants.filter((t) => {
      const eff = getEffectiveSubscriptionStatus(t);
      const dLeft = getTenantDaysUntilExpiry(t);
      if (
        searchQuery &&
        !t.name_ar.toLowerCase().includes(searchQuery) &&
        !t.slug.toLowerCase().includes(searchQuery) &&
        !t.business_type.toLowerCase().includes(searchQuery)
      ) {
        return false;
      }
      if (planFilter !== 'ALL' && t.plan_id !== planFilter) return false;
      if (statusFilter === 'expiring') return eff !== 'suspended' && eff !== 'expired' && dLeft >= 0 && dLeft <= 15;
      if (statusFilter !== 'ALL' && eff !== statusFilter) return false;
      return true;
    });
  }, [tenants, searchQuery, planFilter, statusFilter]);

  const pagedTenants = useMemo(() => {
    const start = (tenantsPage - 1) * TABLE_PAGINATION_SIZE;
    return filteredTenants.slice(start, start + TABLE_PAGINATION_SIZE);
  }, [filteredTenants, tenantsPage]);

  const filteredAudits = useMemo(() => {
    return auditLogs.filter((l) => auditFilter === 'ALL' || l.event_type === auditFilter);
  }, [auditLogs, auditFilter]);

  const pagedAudits = useMemo(() => {
    const start = (auditPage - 1) * TABLE_PAGINATION_SIZE;
    return filteredAudits.slice(start, start + TABLE_PAGINATION_SIZE);
  }, [filteredAudits, auditPage]);

  const handleQuickRenew = async (tenant: Tenant, days = 30) => {
    if (busyTenantIds.has(tenant.id)) return;
    setBusyTenantIds((prev) => new Set(prev).add(tenant.id));
    try {
      const freshTenant = (await db.tenants.get(tenant.id)) || tenant;
      const curExp = new Date(`${freshTenant.expires_at}T23:59:59`).getTime();
      const baseTs = !Number.isNaN(curExp) && curExp > Date.now() ? curExp : Date.now();
      const newDate = toLocalDateIso(baseTs + 86400000 * days);
      const nowIso = new Date().toISOString();

      const updatedTenant: Tenant = {
        ...freshTenant,
        expires_at: newDate,
        subscription_status: 'active',
        updated_at: nowIso,
      };
      await writeWithOutbox({
        table: db.tenants,
        record: updatedTenant,
        tenantId: tenant.id,
        entityType: 'tenant',
        // Narrow cloud payload so quick renewal never clobbers live ZATCA ICV/PIH or menu/QR designs
        outboxPayload: {
          id: tenant.id,
          expires_at: newDate,
          subscription_status: 'active',
          updated_at: nowIso,
        },
      });
      void useSyncStore.getState().syncNow(false);
      await reloadPlanMatrixAndTenants();
      await recordAuditEvent('sub_change', tenant.name_ar, `تجديد سريع (+${days} يوم) حتى ${newDate}`, tenant.id);
      showToast(`⚡ تم تجديد اشتراك "${tenant.name_ar}" حتى ${newDate}`, 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر تجديد الاشتراك', 'rose');
    } finally {
      setBusyTenantIds((prev) => {
        const next = new Set(prev);
        next.delete(tenant.id);
        return next;
      });
    }
  };

  const handleToggleSuspend = async (tenant: Tenant) => {
    if (busyTenantIds.has(tenant.id)) return;
    setBusyTenantIds((prev) => new Set(prev).add(tenant.id));
    try {
      const freshTenant = (await db.tenants.get(tenant.id)) || tenant;
      const nextStatus: Tenant['subscription_status'] =
        freshTenant.subscription_status === 'suspended' ? 'active' : 'suspended';
      const nowIso = new Date().toISOString();
      const updatedTenant: Tenant = {
        ...freshTenant,
        subscription_status: nextStatus,
        updated_at: nowIso,
      };
      await writeWithOutbox({
        table: db.tenants,
        record: updatedTenant,
        tenantId: tenant.id,
        entityType: 'tenant',
        // Narrow cloud payload so suspend/reactivate never clobbers live ZATCA ICV/PIH or menu/QR designs
        outboxPayload: {
          id: tenant.id,
          subscription_status: nextStatus,
          updated_at: nowIso,
        },
      });
      void useSyncStore.getState().syncNow(false);
      await reloadPlanMatrixAndTenants();
      await recordAuditEvent(
        'sub_change',
        tenant.name_ar,
        nextStatus === 'suspended' ? 'تعليق اشتراك المنشأة' : 'إعادة تفعيل اشتراك المنشأة',
        tenant.id
      );
      showToast(
        nextStatus === 'suspended' ? `⛔ تم تعليق "${tenant.name_ar}"` : `✅ تم تفعيل "${tenant.name_ar}"`,
        nextStatus === 'suspended' ? 'amber' : 'forest'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر تحديث حالة الاشتراك', 'rose');
    } finally {
      setBusyTenantIds((prev) => {
        const next = new Set(prev);
        next.delete(tenant.id);
        return next;
      });
    }
  };

  const handleDeleteTenant = (tenant: Tenant) => {
    if (tenants.length <= 1) return;
    openConfirm({
      title: 'حذف منشأة نهائياً',
      message: `هل تريد حذف منشأة "${tenant.name_ar}" وجميع بياناتها وفواتيرها نهائياً؟`,
      confirmLabel: 'حذف المنشأة',
      danger: true,
      onConfirm: async () => {
        await db.transaction(
          'rw',
          [
            db.tenants,
            db.branches,
            db.staff_members,
            db.categories,
            db.products,
            db.raw_materials,
            db.product_recipes,
            db.stock_movements,
            db.shifts,
            db.orders,
            db.credit_notes,
            db.qr_pending_orders,
            db.kds_tickets,
            db.waiter_calls,
            db.suppliers,
            db.purchases,
            db.expenses,
            db.coupons,
            db.customers,
            db.feedbacks,
            db.held_orders,
            db.sync_outbox,
          ],
          async () => {
            await db.tenants.delete(tenant.id);
            await db.branches.where('tenant_id').equals(tenant.id).delete();
            await db.staff_members.where('tenant_id').equals(tenant.id).delete();
            await db.categories.where('tenant_id').equals(tenant.id).delete();
            await db.products.where('tenant_id').equals(tenant.id).delete();
            await db.raw_materials.where('tenant_id').equals(tenant.id).delete();
            await db.product_recipes.where('tenant_id').equals(tenant.id).delete();
            await db.stock_movements.where('tenant_id').equals(tenant.id).delete();
            await db.shifts.where('tenant_id').equals(tenant.id).delete();
            await db.orders.where('tenant_id').equals(tenant.id).delete();
            await db.credit_notes.where('tenant_id').equals(tenant.id).delete();
            await db.qr_pending_orders.where('tenant_id').equals(tenant.id).delete();
            await db.kds_tickets.where('tenant_id').equals(tenant.id).delete();
            await db.waiter_calls.where('tenant_id').equals(tenant.id).delete();
            await db.suppliers.where('tenant_id').equals(tenant.id).delete();
            await db.purchases.where('tenant_id').equals(tenant.id).delete();
            await db.expenses.where('tenant_id').equals(tenant.id).delete();
            await db.coupons.where('tenant_id').equals(tenant.id).delete();
            await db.customers.where('tenant_id').equals(tenant.id).delete();
            await db.feedbacks.where('tenant_id').equals(tenant.id).delete();
            await db.held_orders.where('tenant_id').equals(tenant.id).delete();
            await db.sync_outbox.where('tenant_id').equals(tenant.id).delete();
            await db.sync_outbox.put({
              client_event_id: generateUuidV4(),
              tenant_id: tenant.id,
              entity_type: 'tenant',
              operation: 'delete',
              payload: { id: tenant.id },
              status: 'pending',
              retry_count: 0,
              last_error: null,
              next_retry_at: Date.now(),
              created_at: new Date().toISOString(),
            });
          }
        );
        void useSyncStore.getState().refreshStats();
        void useSyncStore.getState().syncNow(false);
        await reloadPlanMatrixAndTenants();
        await recordAuditEvent('tenant_ops', tenant.name_ar, 'حذف المنشأة بالكامل');
        showToast(`🗑️ تم حذف منشأة "${tenant.name_ar}"`, 'amber');
      },
    });
  };

  const syncPlanMatrixToCloudBestEffort = async (
    rows: PlanDefinition[]
  ): Promise<{ ok: boolean; syncedCloud: boolean; error?: string }> => {
    const sb = getSupabaseClient();
    if (!sb) return { ok: true, syncedCloud: false };
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { ok: false, syncedCloud: false, error: 'لا يوجد اتصال بالإنترنت لمزامنة الباقات سحابياً' };
    }
    try {
      const { data: sess } = await sb.auth.getSession();
      if (!sess.session) {
        return {
          ok: !isProductionCloudSaasMode(),
          syncedCloud: false,
          error: isProductionCloudSaasMode() ? 'الجلسة السحابية غير نشطة — أعد تسجيل الدخول' : undefined,
        };
      }
      const { error } = await sb.from('plan_matrix').upsert(rows, { onConflict: 'plan_id' });
      if (error) return { ok: false, syncedCloud: false, error: error.message };
      return { ok: true, syncedCloud: true };
    } catch (err) {
      return {
        ok: false,
        syncedCloud: false,
        error: err instanceof Error ? err.message : 'Sync error',
      };
    }
  };

  const handleSavePlanMatrix = async () => {
    if (busyAction) return;
    setBusyAction(true);
    try {
      const rows = Object.values(draftMatrix).map((p) => ({
        ...p,
        monthly_price: roundMoney(
          Math.max(0, Math.min(999_999_999, Number.isFinite(p.monthly_price) ? p.monthly_price : 0)),
          3
        ),
        max_branches: Math.max(1, Math.min(100_000, Math.trunc(Number.isFinite(p.max_branches) ? p.max_branches : 1))),
        max_products: Math.max(5, Math.min(100_000, Math.trunc(Number.isFinite(p.max_products) ? p.max_products : 15))),
        max_staff: Math.max(1, Math.min(100_000, Math.trunc(Number.isFinite(p.max_staff) ? p.max_staff : 2))),
      }));
      await db.plan_matrix.bulkPut(rows);
      const cloudRes = await syncPlanMatrixToCloudBestEffort(rows);
      await reloadPlanMatrixAndTenants();
      await recordAuditEvent('sub_change', 'مالك النظام', 'تحديث مصفوفة صلاحيات وأسعار الباقات العامة');
      if (!cloudRes.ok) {
        showToast(`⚠️ تم الحفظ محلياً لكن تعذرت مزامنة الباقات سحابياً: ${cloudRes.error}`, 'amber');
        return;
      }
      showToast('✅ تم حفظ وتطبيق مصفوفة صلاحيات الباقات بنجاح', 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ مصفوفة الباقات', 'rose');
    } finally {
      setBusyAction(false);
    }
  };

  const handleResetPlanMatrix = async () => {
    if (busyAction) return;
    setBusyAction(true);
    try {
      const rows = Object.values(DEFAULT_PLAN_MATRIX);
      await db.plan_matrix.bulkPut(rows);
      const cloudRes = await syncPlanMatrixToCloudBestEffort(rows);
      await reloadPlanMatrixAndTenants();
      if (!cloudRes.ok) {
        showToast(`⚠️ تمت الاستعادة محلياً لكن تعذرت المزامنة السحابية: ${cloudRes.error}`, 'amber');
        return;
      }
      showToast('🔄 تم استعادة المصفوفة القياسية للباقات', 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر استعادة المصفوفة القياسية', 'rose');
    } finally {
      setBusyAction(false);
    }
  };

  const handleSaveSecurity = async (e: FormEvent) => {
    e.preventDefault();
    if (busyAction) return;
    const cleanUser = secUsername.trim().toLowerCase().replace(/\s+/g, '');
    if (!cleanUser) return;
    const trimmedPass = secPassword.trim();
    const cleanPin = normalizeAsciiDigits(secPin);
    if (secPassword.length > 0 && trimmedPass.length < 4) {
      showToast('⚠️ كلمة المرور يجب ألا تقل عن 4 أحرف بدون مسافات فارغة', 'amber');
      return;
    }
    if (secPin.trim().length > 0 && cleanPin.length < 4) {
      showToast('⚠️ رمز PIN السريع يجب ألا يقل عن 4 أرقام', 'amber');
      return;
    }
    setBusyAction(true);
    try {
      // In Production Cloud SaaS mode, actually update the Supabase Auth password when a new password is entered
      if (isProductionCloudSaasMode() && trimmedPass) {
        if (trimmedPass.length < 6) {
          showToast('⚠️ كلمة مرور Supabase السحابية يجب ألا تقل عن 6 أحرف.', 'amber');
          return;
        }
        if (new TextEncoder().encode(trimmedPass).length > 72) {
          showToast('⚠️ كلمة المرور طويلة جداً (الحد الأقصى 72 بايت).', 'amber');
          return;
        }
        const sb = getSupabaseClient();
        if (!sb || (typeof navigator !== 'undefined' && !navigator.onLine)) {
          showToast('⚠️ تغيير كلمة المرور السحابية يتطلب اتصالاً بالإنترنت مع Supabase.', 'amber');
          return;
        }
        const { error: authPassErr } = await sb.auth.updateUser({ password: trimmedPass });
        if (authPassErr) {
          showToast(`❌ تعذر تحديث كلمة المرور السحابية: ${authPassErr.message}`, 'rose');
          return;
        }
      }

      const nextCfg: SuperAdminConfig = {
        name: secName.trim() || 'مالك النظام',
        support_whatsapp: normalizeAsciiDigits(secWhatsapp),
        username: cleanUser,
        password_hash: trimmedPass
          ? await hashPin(trimmedPass, 'super_admin')
          : superAdminConfig?.password_hash || (await hashPin('admin123', 'super_admin')),
        pin_hash: cleanPin
          ? await hashPin(cleanPin, 'super_admin')
          : superAdminConfig?.pin_hash || (await hashPin('999999', 'super_admin')),
        show_demo_accounts: secShowDemo,
      };
      await db.app_meta.put({ key: 'super_admin_config', value: nextCfg });
      await reloadPlanMatrixAndTenants();
      setSecPassword('');
      setSecPin('');
      await recordAuditEvent('tenant_ops', nextCfg.name, 'تحديث إعدادات أمان مالك النظام');
      showToast(`✅ تم تحديث إعدادات مالك النظام (${cleanUser})`, 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر تحديث إعدادات الأمان', 'rose');
    } finally {
      setBusyAction(false);
    }
  };

  const handleExportFullBackup = async () => {
    if (busyAction) return;
    setBusyAction(true);
    try {
      const bundle = {
        type: 'nuzum_full_saas_platform_backup_v2',
        exportedAt: new Date().toISOString(),
        plan_matrix: await db.plan_matrix.toArray(),
        tenants: await db.tenants.toArray(),
        branches: await db.branches.toArray(),
        staff_members: await db.staff_members.toArray(),
        categories: await db.categories.toArray(),
        products: await db.products.toArray(),
        raw_materials: await db.raw_materials.toArray(),
        product_recipes: await db.product_recipes.toArray(),
        stock_movements: await db.stock_movements.toArray(),
        shifts: await db.shifts.toArray(),
        orders: await db.orders.toArray(),
        credit_notes: await db.credit_notes.toArray(),
        qr_pending_orders: await db.qr_pending_orders.toArray(),
        kds_tickets: await db.kds_tickets.toArray(),
        waiter_calls: await db.waiter_calls.toArray(),
        suppliers: await db.suppliers.toArray(),
        purchases: await db.purchases.toArray(),
        expenses: await db.expenses.toArray(),
        coupons: await db.coupons.toArray(),
        customers: await db.customers.toArray(),
        feedbacks: await db.feedbacks.toArray(),
        held_orders: await db.held_orders.toArray(),
        audit_logs: await db.audit_logs.toArray(),
      };
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `nuzum-saas-full-platform-${toLocalDateIso()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      showToast(`⬇️ تم تصدير النسخة الاحتياطية الشاملة (${bundle.tenants.length} منشأة)`, 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر تصدير النسخة الاحتياطية الشاملة', 'rose');
    } finally {
      setBusyAction(false);
    }
  };

  const handleImportFullBackup = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || busyAction) return;
    if (isProductionCloudSaasMode()) {
      showToast(
        '⚠️ استيراد النسخة الشاملة المحلية متاح في الوضع المحلي فقط — في الإنتاج السحابي تتم الاستعادة عبر Supabase.',
        'amber'
      );
      return;
    }
    try {
      const text = await file.text();
      const data = JSON.parse(text) as Record<string, unknown>;
      const isObjArr = (v: unknown): v is Array<Record<string, unknown>> =>
        Array.isArray(v) && v.every((x) => x !== null && typeof x === 'object' && !Array.isArray(x));

      if (data.type !== 'nuzum_full_saas_platform_backup_v2' || !isObjArr(data.tenants)) {
        showToast('⚠️ الملف ليس نسخة احتياطية صالحة لمنصة حلويات SaaS', 'rose');
        return;
      }

      const tenantCount = data.tenants.length;
      openConfirm({
        title: 'استيراد النسخة الاحتياطية الشاملة للمنصة',
        message: `سيتم استبدال كافة بيانات المنصة المحلية بالنسخة المختارة (${tenantCount} منشأة) وتصفية طابور المزامنة المحلي. هل تريد المتابعة؟`,
        confirmLabel: 'نعم، استيراد شامل',
        danger: true,
        onConfirm: async () => {
          setBusyAction(true);
          try {
            const allTables = [
              db.plan_matrix,
              db.tenants,
              db.branches,
              db.staff_members,
              db.categories,
              db.products,
              db.raw_materials,
              db.product_recipes,
              db.stock_movements,
              db.shifts,
              db.orders,
              db.credit_notes,
              db.qr_pending_orders,
              db.kds_tickets,
              db.waiter_calls,
              db.suppliers,
              db.purchases,
              db.expenses,
              db.coupons,
              db.customers,
              db.feedbacks,
              db.held_orders,
              db.audit_logs,
              db.sync_outbox,
            ] as const;

            await db.transaction('rw', [...allTables], async () => {
              await Promise.all(allTables.map((tbl) => tbl.clear()));
              if (isObjArr(data.plan_matrix)) await db.plan_matrix.bulkPut(data.plan_matrix as unknown as PlanDefinition[]);
              if (isObjArr(data.tenants)) await db.tenants.bulkPut(data.tenants as unknown as Tenant[]);
              if (isObjArr(data.branches)) await db.branches.bulkPut(data.branches as never[]);
              if (isObjArr(data.staff_members)) await db.staff_members.bulkPut(data.staff_members as never[]);
              if (isObjArr(data.categories)) await db.categories.bulkPut(data.categories as never[]);
              if (isObjArr(data.products)) await db.products.bulkPut(data.products as never[]);
              if (isObjArr(data.raw_materials)) await db.raw_materials.bulkPut(data.raw_materials as never[]);
              if (isObjArr(data.product_recipes)) await db.product_recipes.bulkPut(data.product_recipes as never[]);
              if (isObjArr(data.stock_movements)) await db.stock_movements.bulkPut(data.stock_movements as never[]);
              if (isObjArr(data.shifts)) await db.shifts.bulkPut(data.shifts as never[]);
              if (isObjArr(data.orders)) await db.orders.bulkPut(data.orders as never[]);
              if (isObjArr(data.credit_notes)) await db.credit_notes.bulkPut(data.credit_notes as never[]);
              if (isObjArr(data.qr_pending_orders)) await db.qr_pending_orders.bulkPut(data.qr_pending_orders as never[]);
              if (isObjArr(data.kds_tickets)) await db.kds_tickets.bulkPut(data.kds_tickets as never[]);
              if (isObjArr(data.waiter_calls)) await db.waiter_calls.bulkPut(data.waiter_calls as never[]);
              if (isObjArr(data.suppliers)) await db.suppliers.bulkPut(data.suppliers as never[]);
              if (isObjArr(data.purchases)) await db.purchases.bulkPut(data.purchases as never[]);
              if (isObjArr(data.expenses)) await db.expenses.bulkPut(data.expenses as never[]);
              if (isObjArr(data.coupons)) await db.coupons.bulkPut(data.coupons as never[]);
              if (isObjArr(data.customers)) await db.customers.bulkPut(data.customers as never[]);
              if (isObjArr(data.feedbacks)) await db.feedbacks.bulkPut(data.feedbacks as never[]);
              if (isObjArr(data.held_orders)) await db.held_orders.bulkPut(data.held_orders as never[]);
              if (isObjArr(data.audit_logs)) await db.audit_logs.bulkPut(data.audit_logs as never[]);
            });
            await reloadPlanMatrixAndTenants();
            showToast(`✅ تم استيراد المنصة بالكامل (${tenantCount} منشأة)`, 'forest');
          } catch (err) {
            showToast(err instanceof Error ? err.message : '❌ فشل استيراد النسخة الاحتياطية للمنصة', 'rose');
          } finally {
            setBusyAction(false);
          }
        },
      });
    } catch {
      showToast('❌ فشل قراءة ملف النسخة الاحتياطية JSON', 'rose');
    }
  };

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  return (
    <div className="min-h-screen flex flex-col bg-stoneBg">
      {/* Executive Header */}
      <header className="sticky top-0 z-40 bg-slate-900 text-white border-b border-slate-800">
        <div className="max-w-[1400px] mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-amberAccent text-white flex items-center justify-center text-xl shrink-0">
              👑
            </div>
            <div className="min-w-0">
              <h1 className="font-extrabold text-sm sm:text-base truncate">
                {superAdminConfig?.name || 'مالك النظام'} — مركز إدارة الاشتراكات والمطاعم
              </h1>
              <p className="text-[11px] text-slate-300 truncate">
                التحكم المركزي في المطاعم المشتركة وبيانات الدخول وصلاحيات الباقات
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button type="button" onClick={() => setCreateOpen(true)} className="btn btn-primary btn-md">
              <span>➕</span>
              <span className="hidden sm:inline">إضافة مطعم جديد</span>
            </button>
            <button type="button" onClick={() => void handleLogout()} className="btn btn-danger-solid btn-md">
              <span>🚪</span>
              <span>تسجيل خروج</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-[1400px] w-full mx-auto px-4 sm:px-6 py-5 space-y-5 flex-1">
        {/* Sub-Tabs */}
        <div className="flex items-center gap-2 border-b border-gray-200 pb-2.5 overflow-x-auto no-scrollbar text-xs sm:text-sm font-extrabold">
          {(
            [
              ['tenants', '🏢 المطاعم والاشتراكات وبيانات الدخول'],
              ['plans', '📦 مصفوفة صلاحيات الباقات'],
              ['audit', '📜 سجل الدخول والنشاط'],
              ['security', '🛡️ حساب مالك النظام والأمان'],
            ] as Array<[PortalTab, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`px-4 py-2 rounded-xl whitespace-nowrap transition-colors ${
                tab === key
                  ? 'bg-slate-900 text-white'
                  : 'bg-white text-gray-600 border border-gray-200 hover:bg-gray-50'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* TAB 1: TENANTS */}
        {tab === 'tenants' && (
          <div className="space-y-5">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
              <div className="bg-white rounded-2xl p-4 border border-gray-200">
                <span className="text-xs font-bold text-gray-500">إجمالي المطاعم المشتركة</span>
                <p className="text-2xl font-extrabold text-gray-900 mt-1">{kpis.total}</p>
              </div>
              <div className="bg-white rounded-2xl p-4 border border-emerald-200">
                <span className="text-xs font-bold text-emerald-700">النشطة / الفروع</span>
                <p className="text-2xl font-extrabold text-emerald-700 mt-1">
                  {kpis.activeCnt}{' '}
                  <span className="text-xs font-bold text-gray-500">({kpis.totalBranches} فرع)</span>
                </p>
              </div>
              <div className="bg-white rounded-2xl p-4 border border-forest/25">
                <span className="text-xs font-bold text-forest">الإيراد الشهري المتكرر (MRR)</span>
                <p className="text-2xl font-extrabold text-forest mt-1">{formatMoney(kpis.mrr, 'SAR')}</p>
              </div>
              <div className="bg-white rounded-2xl p-4 border border-amber-200">
                <span className="text-xs font-bold text-amber-800">موقوفة أو تنتهي قريباً</span>
                <p className="text-2xl font-extrabold text-amber-700 mt-1">{kpis.alertsCnt}</p>
              </div>
            </div>

            <div className="bg-white rounded-3xl border border-gray-200 overflow-hidden">
              <div className="p-4 sm:p-5 border-b border-gray-100 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-extrabold text-base text-gray-900">🏢 جميع المطاعم والمنشآت المشتركة</h2>
                  <p className="text-xs text-gray-500">
                    إدارة بيانات الدخول، الباقة والمميزات، الفروع، والدخول المباشر لمعاينة أي مطعم
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                  <input name="admin_portal_page_search_1"
                    type="search"
                    aria-label="بحث بالمطعم أو المعرف"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder="🔍 بحث بالمطعم أو المعرف..."
                    className="flex-1 sm:w-56 h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold"
                  />
                  <select name="admin_portal_page_select_2"
                    aria-label="تصفية حسب الباقة"
                    value={planFilter}
                    onChange={(e) => {
                      setPlanFilter(e.target.value);
                      setTenantsPage(1);
                    }}
                    className="h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold"
                  >
                    <option value="ALL">كل الباقات</option>
                    <option value="free">تجريبي Free</option>
                    <option value="basic">أساسي Basic</option>
                    <option value="pro">احترافي Pro</option>
                    <option value="enterprise">مؤسسات Enterprise</option>
                  </select>
                  <select name="admin_portal_page_select_3"
                    aria-label="تصفية حسب الحالة"
                    value={statusFilter}
                    onChange={(e) => {
                      setStatusFilter(e.target.value);
                      setTenantsPage(1);
                    }}
                    className="h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold"
                  >
                    <option value="ALL">كل الحالات</option>
                    <option value="active">✓ نشط</option>
                    <option value="trial">🧪 تجريبي</option>
                    <option value="expiring">⏳ ينتهي خلال 15 يوم</option>
                    <option value="suspended">⛔ موقوف</option>
                    <option value="expired">⌛ منتهي</option>
                  </select>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-right border-collapse text-xs sm:text-sm">
                  <thead>
                    <tr className="bg-stoneBg text-gray-600 text-xs font-extrabold border-b border-gray-200">
                      <th scope="col" className="py-3 px-4">المطعم / المنشأة</th>
                      <th scope="col" className="py-3 px-3">معرف الدخول (Slug)</th>
                      <th scope="col" className="py-3 px-3">الباقة والاشتراك</th>
                      <th scope="col" className="py-3 px-3 text-center">المميزات والحدود</th>
                      <th scope="col" className="py-3 px-3 text-center">الحالة والانتهاء</th>
                      <th scope="col" className="py-3 px-4 text-center">إدارة مالك النظام</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {pagedTenants.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-10 text-center text-gray-600 font-bold">
                          لا توجد مطاعم مطابقة لمعايير البحث
                        </td>
                      </tr>
                    ) : (
                      pagedTenants.map((t) => {
                        const eff = getEffectiveSubscriptionStatus(t);
                        const statusMeta = getSubscriptionStatusLabel(eff);
                        const lim = getActiveTenantLimits(t, planMatrix);
                        const featCnt = countEnabledSubscriptionFeatures(t, planMatrix);
                        const dLeft = getTenantDaysUntilExpiry(t);
                        return (
                          <tr key={t.id} className="hover:bg-stoneBg/60">
                            <td className="py-3.5 px-4 font-extrabold text-gray-900">
                              <div className="flex items-center gap-2.5">
                                <span
                                  className="w-9 h-9 rounded-xl text-white flex items-center justify-center text-lg shrink-0"
                                  style={{ background: t.primary_color || '#1E4D3B' }}
                                >
                                  {t.logo_emoji || '🏢'}
                                </span>
                                <div>
                                  <p className="text-sm">{t.name_ar}</p>
                                  <p className="text-[11px] text-gray-600 font-normal">{t.business_type}</p>
                                </div>
                              </div>
                            </td>
                            <td className="py-3.5 px-3 whitespace-nowrap font-mono text-xs font-extrabold text-gray-700" dir="ltr">
                              {t.slug}
                            </td>
                            <td className="py-3.5 px-3 whitespace-nowrap">
                              <p className="font-extrabold text-gray-800">{getPlanLabelAr(t.plan_id)}</p>
                              <p className="text-xs font-bold text-forest">
                                {formatMoney(lim.monthly_price, 'SAR', 'ر.س')} / شهر
                              </p>
                            </td>
                            <td className="py-3.5 px-3 text-center whitespace-nowrap space-y-1">
                              <span className="inline-block px-2.5 py-0.5 rounded-xl bg-forest-soft text-forest font-extrabold text-[11px]">
                                {featCnt} / {SAAS_FEATURE_CATALOG.length}
                                {t.feature_overrides ? ' مخصّص' : ''}
                              </span>
                              <p className="font-mono text-[10px] text-gray-500">
                                فروع {branchCounts[t.id] || 1}/{lim.max_branches} • أصناف {lim.max_products} • موظفين {lim.max_staff}
                              </p>
                            </td>
                            <td className="py-3.5 px-3 text-center whitespace-nowrap space-y-1">
                              <div>
                                <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-extrabold ${statusMeta.badgeClass}`}>
                                  {statusMeta.label}
                                </span>
                              </div>
                              <p className="font-mono text-[10px] text-gray-500">
                                {dLeft < 0 ? 'منتهي' : dLeft <= 15 ? `باقي ${dLeft} يوم` : t.expires_at}
                              </p>
                            </td>
                            <td className="py-3.5 px-4 text-center whitespace-nowrap">
                              <div className="tbl-actions">
                                <button
                                  type="button"
                                  onClick={() => setSubModalTenantId(t.id)}
                                  className="btn btn-primary btn-sm"
                                >
                                  ⚙️ المميزات
                                </button>
                                <button
                                  type="button"
                                  disabled={busyTenantIds.has(t.id)}
                                  onClick={() => void handleQuickRenew(t, 30)}
                                  className="btn btn-soft btn-sm"
                                >
                                  +30 يوم
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setCredsTenantId(t.id)}
                                  className="btn btn-secondary btn-sm"
                                >
                                  🔑 الدخول
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setBranchesTenantId(t.id)}
                                  className="btn btn-secondary btn-sm"
                                >
                                  🏬 الفروع
                                </button>
                                <button
                                  type="button"
                                  disabled={busyAction || busyTenantIds.has(t.id)}
                                  onClick={() => {
                                    if (busyAction) return;
                                    setBusyAction(true);
                                    void enterTenantAsSuperAdmin(t.id)
                                      .then(() => navigate('/pos'))
                                      .catch(() => showToast('تعذر فتح لوحة المنشأة', 'rose'))
                                      .finally(() => setBusyAction(false));
                                  }}
                                  className="btn btn-secondary btn-sm"
                                >
                                  👁️ فتح
                                </button>
                                <button
                                  type="button"
                                  disabled={busyTenantIds.has(t.id)}
                                  onClick={() => void handleToggleSuspend(t)}
                                  className="btn btn-danger btn-sm"
                                >
                                  {t.subscription_status === 'suspended' ? 'تفعيل' : 'تعليق'}
                                </button>
                                {tenants.length > 1 && (
                                  <button
                                    type="button"
                                    disabled={busyTenantIds.has(t.id)}
                                    aria-label={`حذف ${t.name_ar}`}
                                    onClick={() => handleDeleteTenant(t)}
                                    className="btn btn-danger btn-icon-sm"
                                  >
                                    🗑️
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
              <PaginationBar page={tenantsPage} totalItems={filteredTenants.length} onPageChange={setTenantsPage} />
            </div>
          </div>
        )}

        {/* TAB 2: PLAN MATRIX */}
        {tab === 'plans' && (
          <div className="space-y-4 text-xs">
            <div className="bg-white rounded-2xl p-4 border border-gray-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-extrabold text-base text-gray-900">
                  📦 مصفوفة المميزات والحدود الافتراضية لكل باقة
                </h2>
                <p className="text-xs text-gray-500">
                  تحكّم في المميزات المفتوحة والأسعار والحدود لكل باقة اشتراك على مستوى المنصة بالكامل
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => void handleSavePlanMatrix()}
                  className="btn btn-primary btn-md"
                >
                  {busyAction ? '⏳ جاري الحفظ...' : '💾 حفظ مصفوفة الباقات'}
                </button>
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => void handleResetPlanMatrix()}
                  className="btn btn-secondary btn-md"
                >
                  🔄 استعادة الافتراضي
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
              {(['free', 'basic', 'pro', 'enterprise'] as PlanId[]).map((pk) => {
                const p = draftMatrix[pk];
                return (
                  <div key={pk} className="bg-white rounded-2xl p-4 border border-gray-200 space-y-2.5">
                    <p className="font-extrabold text-sm text-forest">{getPlanLabelAr(pk)}</p>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label htmlFor={`plan-${pk}-price`} className="block text-[10px] font-bold text-gray-600">السعر/شهر</label>
                        <input
                          id={`plan-${pk}-price`}
                          type="number"
                          min={0}
                          max={999999999}
                          value={p.monthly_price}
                          onChange={(e) => {
                            const raw = Number(e.target.value);
                            setDraftMatrix((prev) => ({
                              ...prev,
                              [pk]: {
                                ...prev[pk],
                                monthly_price: Number.isFinite(raw)
                                  ? Math.max(0, Math.min(999_999_999, raw))
                                  : 0,
                              },
                            }));
                          }}
                          className="w-full h-8 px-2 bg-stoneBg border border-gray-200 rounded-xl font-extrabold"
                        />
                      </div>
                      <div>
                        <label htmlFor={`plan-${pk}-branches`} className="block text-[10px] font-bold text-gray-600">أقصى فروع</label>
                        <input
                          id={`plan-${pk}-branches`}
                          type="number"
                          min={1}
                          max={100000}
                          step={1}
                          value={p.max_branches}
                          onChange={(e) => {
                            const raw = Number(e.target.value);
                            setDraftMatrix((prev) => ({
                              ...prev,
                              [pk]: {
                                ...prev[pk],
                                max_branches: Number.isFinite(raw)
                                  ? Math.max(1, Math.min(100_000, Math.trunc(raw)))
                                  : 1,
                              },
                            }));
                          }}
                          className="w-full h-8 px-2 bg-stoneBg border border-gray-200 rounded-xl font-extrabold"
                        />
                      </div>
                      <div>
                        <label htmlFor={`plan-${pk}-products`} className="block text-[10px] font-bold text-gray-600">أقصى أصناف</label>
                        <input
                          id={`plan-${pk}-products`}
                          type="number"
                          min={5}
                          max={100000}
                          step={1}
                          value={p.max_products}
                          onChange={(e) => {
                            const raw = Number(e.target.value);
                            setDraftMatrix((prev) => ({
                              ...prev,
                              [pk]: {
                                ...prev[pk],
                                max_products: Number.isFinite(raw)
                                  ? Math.max(5, Math.min(100_000, Math.trunc(raw)))
                                  : 15,
                              },
                            }));
                          }}
                          className="w-full h-8 px-2 bg-stoneBg border border-gray-200 rounded-xl font-extrabold"
                        />
                      </div>
                      <div>
                        <label htmlFor={`plan-${pk}-staff`} className="block text-[10px] font-bold text-gray-600">أقصى موظفين</label>
                        <input
                          id={`plan-${pk}-staff`}
                          type="number"
                          min={1}
                          max={100000}
                          step={1}
                          value={p.max_staff}
                          onChange={(e) => {
                            const raw = Number(e.target.value);
                            setDraftMatrix((prev) => ({
                              ...prev,
                              [pk]: {
                                ...prev[pk],
                                max_staff: Number.isFinite(raw)
                                  ? Math.max(1, Math.min(100_000, Math.trunc(raw)))
                                  : 2,
                              },
                            }));
                          }}
                          className="w-full h-8 px-2 bg-stoneBg border border-gray-200 rounded-xl font-extrabold"
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="bg-white rounded-2xl border border-gray-200 overflow-x-auto">
              <table className="w-full text-right border-collapse text-xs">
                <thead>
                  <tr className="bg-stoneBg text-gray-700 font-extrabold border-b border-gray-200">
                    <th scope="col" className="py-3 px-4">
                      الميزة / القسم
                    </th>
                    {(['free', 'basic', 'pro', 'enterprise'] as PlanId[]).map((pk) => (
                      <th key={pk} scope="col" className="py-3 px-3 text-center">
                        {getPlanLabelAr(pk)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {SAAS_FEATURE_CATALOG.map((f) => (
                    <tr key={f.key} className="hover:bg-stoneBg/50">
                      <td className="py-3 px-4 font-extrabold text-gray-800">
                        {f.icon} {f.name}
                      </td>
                      {(['free', 'basic', 'pro', 'enterprise'] as PlanId[]).map((pk) => (
                        <td key={pk} className="py-3 px-3 text-center">
                          <input name="admin_portal_page_checkbox_4"
                            type="checkbox"
                            aria-label={`${f.name} - ${pk}`}
                            checked={Boolean(draftMatrix[pk].features[f.key])}
                            onChange={(e) =>
                              setDraftMatrix((prev) => ({
                                ...prev,
                                [pk]: {
                                  ...prev[pk],
                                  features: { ...prev[pk].features, [f.key]: e.target.checked },
                                },
                              }))
                            }
                            className="w-4 h-4 accent-forest rounded cursor-pointer"
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 3: AUDIT LOG */}
        {tab === 'audit' && (
          <div className="bg-white rounded-3xl border border-gray-200 overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-gray-100 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-extrabold text-base text-gray-900">📜 سجل الدخول والنشاط الأمني</h2>
                <p className="text-xs text-gray-500">توثيق عمليات الدخول وتعديل الاشتراكات والصلاحيات</p>
              </div>
              <div className="flex items-center gap-2">
                <select name="admin_portal_page_select_5"
                  aria-label="تصفية سجل الأمان"
                  value={auditFilter}
                  onChange={(e) => {
                    setAuditFilter(e.target.value);
                    setAuditPage(1);
                  }}
                  className="h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold"
                >
                  <option value="ALL">كل الأحداث</option>
                  <option value="login_ok">✅ دخول ناجح</option>
                  <option value="login_fail">❌ محاولات دخول فاشلة</option>
                  <option value="sub_change">⚙️ تعديل اشتراكات</option>
                  <option value="tenant_ops">🏢 إدارة المنشآت</option>
                  <option value="pin_override">🛡️ موافقات PIN</option>
                  <option value="refund">↩️ مرتجعات وإشعارات دائنة</option>
                </select>
                <button
                  type="button"
                  onClick={() =>
                    openConfirm({
                      title: 'مسح السجل المحلي',
                      message: 'هل تريد مسح نسخة سجل النشاط الأمني المخزنة محلياً على هذا الجهاز؟',
                      danger: true,
                      onConfirm: async () => {
                        await db.audit_logs.clear();
                        setAuditLogs([]);
                        showToast('🗑️ تم مسح السجل المحلي', 'amber');
                      },
                    })
                  }
                  className="btn btn-danger btn-sm"
                >
                  🗑️ مسح السجل المحلي
                </button>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse text-xs">
                <thead>
                  <tr className="bg-stoneBg text-gray-600 font-extrabold border-b border-gray-200">
                    <th scope="col" className="py-3 px-4">
                      التاريخ والوقت
                    </th>
                    <th scope="col" className="py-3 px-3">
                      النوع
                    </th>
                    <th scope="col" className="py-3 px-3">
                      الحساب / المطعم
                    </th>
                    <th scope="col" className="py-3 px-4">
                      التفاصيل
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {pagedAudits.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-10 text-center text-gray-600 font-bold">
                        لا توجد أحداث مسجلة حتى الآن
                      </td>
                    </tr>
                  ) : (
                    pagedAudits.map((l) => (
                      <tr key={l.id} className="hover:bg-stoneBg/50">
                        <td className="py-2.5 px-4 font-mono text-[11px] text-gray-500 whitespace-nowrap">
                          {new Date(l.created_at).toLocaleString('ar-SA')}
                        </td>
                        <td className="py-2.5 px-3 font-extrabold whitespace-nowrap">{l.event_type}</td>
                        <td className="py-2.5 px-3 font-extrabold text-gray-900">{l.actor_label}</td>
                        <td className="py-2.5 px-4 text-gray-600 font-semibold">{l.details}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            <PaginationBar page={auditPage} totalItems={filteredAudits.length} onPageChange={setAuditPage} />
          </div>
        )}

        {/* TAB 4: SECURITY & FULL BACKUP */}
        {tab === 'security' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
            <form onSubmit={handleSaveSecurity} className="bg-white rounded-3xl p-5 border border-gray-200 space-y-3.5">
              <h2 className="font-extrabold text-base text-gray-900">🔑 بيانات دخول وإعدادات مالك النظام</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="sec-name" className="block text-[11px] font-bold text-gray-700 mb-1">
                    اسم العرض
                  </label>
                  <input
                    id="sec-name"
                    type="text"
                    required
                    value={secName}
                    onChange={(e) => setSecName(e.target.value)}
                    className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                  />
                </div>
                <div>
                  <label htmlFor="sec-wa" className="block text-[11px] font-bold text-gray-700 mb-1">
                    رقم واتساب الدعم والتجديد
                  </label>
                  <input
                    id="sec-wa"
                    type="tel"
                    dir="ltr"
                    value={secWhatsapp}
                    onChange={(e) => setSecWhatsapp(e.target.value)}
                    className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono font-bold"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label htmlFor="sec-user" className="block text-[11px] font-bold text-gray-700 mb-1">
                    اسم المستخدم *
                  </label>
                  <input
                    id="sec-user"
                    type="text"
                    required
                    dir="ltr"
                    value={secUsername}
                    onChange={(e) => setSecUsername(e.target.value)}
                    className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono font-extrabold"
                  />
                </div>
                <div>
                  <label htmlFor="sec-pass" className="block text-[11px] font-bold text-gray-700 mb-1">
                    كلمة مرور جديدة
                  </label>
                  <input
                    id="sec-pass"
                    type="password"
                    dir="ltr"
                    value={secPassword}
                    onChange={(e) => setSecPassword(e.target.value)}
                    placeholder="••••••"
                    className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono font-extrabold"
                  />
                </div>
                <div>
                  <label htmlFor="sec-pin" className="block text-[11px] font-bold text-gray-700 mb-1">
                    PIN احتياطي جديد
                  </label>
                  <input
                    id="sec-pin"
                    type="password"
                    dir="ltr"
                    value={secPin}
                    onChange={(e) => setSecPin(e.target.value)}
                    placeholder="••••••"
                    className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono font-extrabold"
                  />
                </div>
              </div>
              <label className="flex items-start gap-2.5 bg-stoneBg p-3 rounded-2xl border border-gray-200 cursor-pointer">
                <input name="admin_portal_page_checkbox_6"
                  type="checkbox"
                  checked={secShowDemo}
                  onChange={(e) => setSecShowDemo(e.target.checked)}
                  className="w-4 h-4 accent-forest rounded mt-0.5"
                />
                <div>
                  <span className="block font-extrabold text-gray-900">
                    🧪 إظهار قائمة «حسابات التجربة السريعة» على شاشة الدخول
                  </span>
                  <span className="text-[11px] text-gray-500">
                    عطّل هذا الخيار في بيئة الإنتاج لإخفاء حسابات التجربة عن العملاء.
                  </span>
                </div>
              </label>
              <button type="submit" disabled={busyAction} className="btn btn-primary btn-lg w-full">
                {busyAction ? '⏳ جاري الحفظ...' : '💾 حفظ إعدادات مالك النظام'}
              </button>
            </form>

            <div className="bg-white rounded-3xl p-5 border border-gray-200 space-y-3 h-fit">
              <h3 className="font-extrabold text-sm text-gray-900">
                🗄️ النسخ الاحتياطي الشامل للمنصة بالكامل (JSON)
              </h3>
              <p className="text-[11px] text-gray-500 leading-relaxed">
                يُصدّر جميع المطاعم المشتركة وفواتيرها وبياناتها ومصفوفة الباقات في ملف JSON واحد للاستعادة الفورية.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => void handleExportFullBackup()}
                  className="btn btn-primary btn-md"
                >
                  ⬇️ تصدير المنصة بالكامل
                </button>
                <label className={`btn btn-secondary btn-md ${busyAction ? 'opacity-50 pointer-events-none' : 'cursor-pointer'}`}>
                  <span>⬆️ استيراد نسخة منصة</span>
                  <input name="admin_portal_page_file_7"
                    type="file"
                    disabled={busyAction}
                    accept=".json,application/json"
                    onChange={(e) => void handleImportFullBackup(e)}
                    className="hidden"
                  />
                </label>
              </div>
            </div>
          </div>
        )}
      </main>

      <CreateTenantModal open={createOpen} onClose={() => setCreateOpen(false)} />
      <SubscriptionEditorModal tenant={subModalTenant} onClose={() => setSubModalTenantId(null)} />
      <BranchesManagerModal tenant={branchesTenant} onClose={() => setBranchesTenantId(null)} />
      <TenantCredentialsModal tenant={credsTenant} onClose={() => setCredsTenantId(null)} />
    </div>
  );
}
export default AdminPortalPage;
