import { useEffect, useState, type FormEvent } from 'react';
import { Modal } from '../../components/ui';
import {
  BUSINESS_TYPES,
  ROLE_DEFAULT_PERMISSIONS,
  SAAS_FEATURE_CATALOG,
  SUPPORTED_CURRENCIES,
  ZATCA_GENESIS_PIH,
  type CurrencyCode,
  type FeatureKey,
  type PlanId,
  type SubscriptionStatus,
} from '../../contracts/constants';
import {
  getDefaultMenuDesignConfig,
  getDefaultQRDesign,
  getDefaultWalletPassConfig,
  type Branch,
  type Category,
  type Product,
  type StaffMember,
  type SyncEntityType,
  type Tenant,
} from '../../contracts/types';
import { db, shouldSkipOutboxForTenant, writeWithOutbox } from '../../db/dexie';
import { generateUuidV4, hashPin } from '../../services/crypto';
import { getActiveTenantLimits, getPlanLabelAr, resolveTenantFeatures } from '../../services/entitlements';
import { normalizePhoneForWhatsApp, openExternalLinkSafely, toLocalDateIso } from '../../services/formatters';
import { getCurrencyInfo, roundMoney } from '../../services/mathEngine';
import { isPhoneLoginIdentifier, normalizeAsciiDigits } from '../../services/phoneAuth';
import { getSupabaseClient } from '../../services/supabaseClient';
import { isProductionCloudSaasMode, useAuthStore } from '../../stores/authStore';
import { useSyncStore } from '../../stores/syncStore';
import { useUiStore } from '../../stores/uiStore';

const RESERVED_SLUGS = new Set([
  'admin',
  'login',
  'signup',
  'reset-password',
  'pos',
  'kds',
  'kds-screen',
  'tv',
  'tv-menu',
  'tv-pager',
  'm',
  'invoices',
  'management',
  'shifts',
  'purchases',
  'expenses',
  'saas-hub',
  'cloud-zatca',
  'qr-studio',
  'admin-portal',
]);

function isValidIsoCalendarDate(iso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

async function isSlugTakenInCloud(slug: string): Promise<boolean> {
  const sb = getSupabaseClient();
  if (!sb || (typeof navigator !== 'undefined' && navigator.onLine === false)) return false;
  try {
    const { data, error } = await sb.rpc('check_slug_available', { p_slug: slug });
    if (error || !data) return false;
    const res = data as { available?: boolean };
    return res.available === false;
  } catch {
    return false;
  }
}

function sanitizeTenantSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
    .replace(/^-+|-+$/g, '');
}

export function CreateTenantModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const reloadPlanMatrixAndTenants = useAuthStore((s) => s.reloadPlanMatrixAndTenants);
  const recordAuditEvent = useAuthStore((s) => s.recordAuditEvent);
  const showToast = useUiStore((s) => s.showToast);

  const [emoji, setEmoji] = useState('☕');
  const [nameAr, setNameAr] = useState('');
  const [businessType, setBusinessType] = useState<string>(BUSINESS_TYPES[0]);
  const [vatNumber, setVatNumber] = useState('');
  const [currencyCode, setCurrencyCode] = useState<CurrencyCode>('SAR');
  const [applyDefaultVat, setApplyDefaultVat] = useState(true);
  const [slug, setSlug] = useState('');
  const [password, setPassword] = useState('1234');
  const [planId, setPlanId] = useState<PlanId>('pro');
  const [primaryColor, setPrimaryColor] = useState('#1E4D3B');
  const [accentColor, setAccentColor] = useState('#D97706');
  const [seedDemo, setSeedDemo] = useState(true);
  const [saving, setSaving] = useState(false);

  const resetCreateForm = () => {
    setNameAr('');
    setSlug('');
    setEmoji('🏢');
    setBusinessType('مطعم وكافيه');
    setVatNumber('');
    setCurrencyCode('SAR');
    setApplyDefaultVat(true);
    setPassword('1234');
    setPlanId('pro');
    setPrimaryColor('#1E4D3B');
    setAccentColor('#D97706');
    setSeedDemo(true);
  };

  useEffect(() => {
    if (!open) resetCreateForm();
  }, [open]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const cleanName = nameAr.trim();
    const cleanSlug = sanitizeTenantSlug(slug);
    const cleanPin = normalizeAsciiDigits(password);
    if (!cleanName || cleanSlug.length < 3 || !/^\d{4,8}$/.test(cleanPin)) {
      showToast('⚠️ أدخل اسم المنشأة ومعرف دخول (3 أحرف إنجليزية فأكثر) ورمز PIN رقمي من 4 إلى 8 أرقام.', 'amber');
      return;
    }

    setSaving(true);
    try {
      const existing = await db.tenants.where('slug').equals(cleanSlug).first();
      if (existing || RESERVED_SLUGS.has(cleanSlug) || (await isSlugTakenInCloud(cleanSlug))) {
        showToast('⚠️ اسم المستخدم/المعرف محجوز أو مستخدم بالفعل. اختر معرفاً فريداً.', 'amber');
        return;
      }

    const curr = getCurrencyInfo(currencyCode);
    const nowIso = new Date().toISOString();
    const expDate = toLocalDateIso(Date.now() + 86400000 * 30);
    const tenantId = generateUuidV4();
    const mainBranchId = generateUuidV4();

    const tenant: Tenant = {
      id: tenantId,
      slug: cleanSlug,
      name_ar: cleanName,
      name_en: cleanName,
      business_type: businessType,
      logo_url: '',
      logo_emoji: emoji.trim() || '🏢',
      primary_color: primaryColor,
      accent_color: accentColor,
      vat_number: vatNumber.trim(),
      cr_number: '',
      address: '',
      phone: '',
      footer_note: 'شكراً لزيارتكم ونتمنى لكم وجبة شهية!',
      currency_code: curr.code,
      currency_symbol: curr.symbol,
      vat_mode: applyDefaultVat && curr.defaultVat > 0 ? 'exclusive' : 'none',
      vat_rate: applyDefaultVat ? curr.defaultVat : 0,
      table_count: 10,
      plan_id: planId,
      subscription_status: 'active',
      expires_at: expDate,
      feature_overrides: null,
      menu_design: getDefaultMenuDesignConfig(primaryColor, accentColor),
      qr_design: getDefaultQRDesign(),
      wallet_pass: getDefaultWalletPassConfig(cleanName, primaryColor, accentColor),
      zatca_config: {
        env: 'sandbox',
        icv: 0,
        last_pih: ZATCA_GENESIS_PIH,
        street: '',
        building: '',
        district: '',
        city: '',
        postal_code: '',
        proxy_url: '',
      },
      active_branch_id: mainBranchId,
      sound_enabled: true,
      pos_lang_mode: 'both',
      kds_lang_mode: 'both',
      menu_lang_mode: 'both',
      created_at: nowIso,
      updated_at: nowIso,
    };

    const branch: Branch = {
      id: mainBranchId,
      tenant_id: tenantId,
      name: 'الفرع الرئيسي',
      address: '',
      phone: '',
      is_main: true,
      active: true,
      created_at: nowIso,
    };

    const [ownerPinHash, cashierPinHash] = await Promise.all([
      hashPin(cleanPin, tenantId),
      hashPin('1111', tenantId),
    ]);

    const staffRows: StaffMember[] = [
      {
        id: generateUuidV4(),
        tenant_id: tenantId,
        branch_id: mainBranchId,
        auth_user_id: null,
        name: 'مدير المنشأة (المالك)',
        username: `owner@${cleanSlug}`,
        role: 'owner',
        pin_hash: ownerPinHash,
        active: true,
        permissions: ROLE_DEFAULT_PERMISSIONS.owner,
        created_at: nowIso,
        updated_at: nowIso,
      },
      {
        id: generateUuidV4(),
        tenant_id: tenantId,
        branch_id: mainBranchId,
        auth_user_id: null,
        name: 'كاشير الفرع',
        username: `cashier@${cleanSlug}`,
        role: 'cashier',
        pin_hash: cashierPinHash,
        active: true,
        permissions: ROLE_DEFAULT_PERMISSIONS.cashier,
        created_at: nowIso,
        updated_at: nowIso,
      },
    ];

    const nowMs = Date.now();
    const mkOutbox = (entityType: SyncEntityType, rec: unknown) => ({
      client_event_id: generateUuidV4(),
      tenant_id: tenantId,
      entity_type: entityType,
      operation: 'upsert' as const,
      payload: rec as Record<string, unknown>,
      status: 'pending' as const,
      retry_count: 0,
      last_error: null,
      next_retry_at: nowMs,
      created_at: nowIso,
    });

    await db.transaction(
      'rw',
      [db.tenants, db.branches, db.staff_members, db.categories, db.products, db.sync_outbox],
      async () => {
        await db.tenants.put(tenant);
        await db.branches.put(branch);
        await db.staff_members.bulkPut(staffRows);

        const outboxItems = [
          mkOutbox('tenant', tenant),
          mkOutbox('branch', branch),
          ...staffRows.map((s) => mkOutbox('staff_member', s)),
        ];

        if (seedDemo) {
          const cat1Id = generateUuidV4();
          const cat2Id = generateUuidV4();
          const cats: Category[] = [
            { id: cat1Id, tenant_id: tenantId, name_ar: 'الأصناف الرئيسية', name_en: 'Main Items', emoji: '🍽️', sort_order: 1, active: true, updated_at: nowIso },
            { id: cat2Id, tenant_id: tenantId, name_ar: 'مشروبات', name_en: 'Drinks', emoji: '🥤', sort_order: 2, active: true, updated_at: nowIso },
          ];
          const prods: Product[] = [
            {
              id: generateUuidV4(),
              tenant_id: tenantId,
              category_id: cat1Id,
              name_ar: 'صنف تجريبي 1',
              name_en: 'Sample Item 1',
              description: 'وصف الصنف التجريبي',
              barcode: '1001',
              emoji: emoji.trim() || '🍽️',
              image_url: '',
              price: 25,
              cost: 9,
              calories: 420,
              tags: { spicy: false, isNew: true, veg: false },
              allergens: [],
              modifiers: [],
              removals: [],
              available: true,
              updated_at: nowIso,
            },
            {
              id: generateUuidV4(),
              tenant_id: tenantId,
              category_id: cat2Id,
              name_ar: 'مشروب بارد',
              name_en: 'Cold Drink',
              description: 'مشروب منعش',
              barcode: '1002',
              emoji: '🧋',
              image_url: '',
              price: 15,
              cost: 4,
              calories: 150,
              tags: { spicy: false, isNew: false, veg: true },
              allergens: [],
              modifiers: [],
              removals: [],
              available: true,
              updated_at: nowIso,
            },
          ];
          await db.categories.bulkPut(cats);
          await db.products.bulkPut(prods);
          outboxItems.push(...cats.map((c) => mkOutbox('category', c)), ...prods.map((p) => mkOutbox('product', p)));
        }

        await db.sync_outbox.bulkPut(outboxItems);
      }
    );
    void useSyncStore.getState().refreshStats();
    void useSyncStore.getState().syncNow(false);

      await reloadPlanMatrixAndTenants();
      await recordAuditEvent('tenant_ops', cleanName, `إنشاء منشأة جديدة (${cleanSlug}) على باقة ${getPlanLabelAr(planId)}`, tenantId);
      showToast(`✅ تم إنشاء منشأة "${cleanName}" بنجاح (${cleanSlug} / ${password})`, 'forest');
      resetCreateForm();
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر إنشاء المنشأة', 'rose');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="🏢 إنشاء منشأة جديدة (SaaS Tenant)" maxWidthClass="max-w-md">
      <form onSubmit={handleSubmit} className="space-y-3.5">
        <div className="grid grid-cols-4 gap-3">
          <div className="col-span-1">
            <label htmlFor="nt-emoji" className="block text-xs font-bold text-gray-700 mb-1">
              أيقونة
            </label>
            <input
              id="nt-emoji"
              type="text"
              maxLength={4}
              value={emoji}
              onChange={(e) => setEmoji(e.target.value)}
              className="w-full h-10 px-2 bg-stoneBg border border-gray-200 rounded-xl text-center text-xl"
            />
          </div>
          <div className="col-span-3">
            <label htmlFor="nt-name" className="block text-xs font-bold text-gray-700 mb-1">
              اسم المنشأة (عربي) *
            </label>
            <input
              id="nt-name"
              type="text"
              required
              value={nameAr}
              onChange={(e) => setNameAr(e.target.value)}
              placeholder="مثال: مقهى ومحمصة رشفة"
              className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-sm font-bold"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="nt-type" className="block text-xs font-bold text-gray-700 mb-1">
              نوع النشاط
            </label>
            <select
              id="nt-type"
              value={businessType}
              onChange={(e) => setBusinessType(e.target.value)}
              className="w-full h-10 px-2.5 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold"
            >
              {BUSINESS_TYPES.map((bt) => (
                <option key={bt} value={bt}>
                  {bt}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="nt-vat" className="block text-xs font-bold text-gray-700 mb-1">
              الرقم الضريبي (اختياري)
            </label>
            <input
              id="nt-vat"
              type="text"
              maxLength={15}
              dir="ltr"
              value={vatNumber}
              onChange={(e) => setVatNumber(e.target.value)}
              placeholder="310XXXXXXXXXXXX"
              className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-mono font-bold"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="nt-curr" className="block text-xs font-bold text-gray-700 mb-1">
              الدولة والعملة *
            </label>
            <select
              id="nt-curr"
              value={currencyCode}
              onChange={(e) => setCurrencyCode(e.target.value as CurrencyCode)}
              className="w-full h-10 px-2.5 bg-stoneBg border border-gray-200 rounded-xl text-xs font-extrabold text-forest"
            >
              {SUPPORTED_CURRENCIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.flag} {c.countryAr} ({c.symbol})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="nt-plan" className="block text-xs font-bold text-gray-700 mb-1">
              الباقة المبدئية
            </label>
            <select
              id="nt-plan"
              value={planId}
              onChange={(e) => setPlanId(e.target.value as PlanId)}
              className="w-full h-10 px-2.5 bg-stoneBg border border-gray-200 rounded-xl text-xs font-extrabold text-forest"
            >
              {(['free', 'basic', 'pro', 'enterprise'] as PlanId[]).map((pk) => (
                <option key={pk} value={pk}>
                  {getPlanLabelAr(pk)} ({planMatrix[pk].monthly_price})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="bg-stoneBg rounded-2xl p-3 border border-gray-200 space-y-2.5">
          <p className="text-[11px] font-extrabold text-forest">🔑 بيانات الدخول والمعرف العام (Slug):</p>
          {isProductionCloudSaasMode() && (
            <p className="text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-2.5 py-2 leading-relaxed">
              ℹ️ في الوضع السحابي، يُنشئ هذا النموذج المنشأة للمعاينة والإدارة؛ لتسجيل دخول المالك بكلمة مرور سحابية يُفضّل تسجيله عبر صفحة التسجيل <code dir="ltr">/signup</code> برقم الهاتف.
            </p>
          )}
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label htmlFor="nt-slug" className="block text-[11px] font-bold text-gray-700 mb-1">
                معرف الدخول / Slug *
              </label>
              <input
                id="nt-slug"
                type="text"
                required
                dir="ltr"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                placeholder="burgerhouse"
                className="w-full h-9 px-3 bg-white border border-gray-200 rounded-xl text-xs font-mono font-bold"
              />
            </div>
            <div>
              <label htmlFor="nt-pass" className="block text-[11px] font-bold text-gray-700 mb-1">
                رمز PIN المالك (4–8 أرقام) *
              </label>
              <input
                id="nt-pass"
                type="text"
                inputMode="numeric"
                required
                minLength={4}
                maxLength={8}
                dir="ltr"
                value={password}
                onChange={(e) => setPassword(normalizeAsciiDigits(e.target.value).slice(0, 8))}
                placeholder="1234"
                className="w-full h-9 px-3 bg-white border border-gray-200 rounded-xl text-xs font-mono font-bold"
              />
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="nt-primary" className="block text-xs font-bold text-gray-700 mb-1">
              اللون الأساسي
            </label>
            <input
              id="nt-primary"
              type="color"
              value={primaryColor}
              onChange={(e) => setPrimaryColor(e.target.value)}
              className="w-full h-10 p-1 bg-stoneBg border border-gray-200 rounded-xl cursor-pointer"
            />
          </div>
          <div>
            <label htmlFor="nt-accent" className="block text-xs font-bold text-gray-700 mb-1">
              اللون الثانوي
            </label>
            <input
              id="nt-accent"
              type="color"
              value={accentColor}
              onChange={(e) => setAccentColor(e.target.value)}
              className="w-full h-10 p-1 bg-stoneBg border border-gray-200 rounded-xl cursor-pointer"
            />
          </div>
        </div>

        <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-gray-700">
          <input name="tenant_modals_checkbox_1"
            type="checkbox"
            checked={applyDefaultVat}
            onChange={(e) => setApplyDefaultVat(e.target.checked)}
            className="w-4 h-4 accent-forest rounded"
          />
          <span>تطبيق نسبة الضريبة القياسية للدولة تلقائياً</span>
        </label>

        <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-gray-700">
          <input name="tenant_modals_checkbox_2"
            type="checkbox"
            checked={seedDemo}
            onChange={(e) => setSeedDemo(e.target.checked)}
            className="w-4 h-4 accent-forest rounded"
          />
          <span>تعبئة أقسام وأصناف مبدئية جاهزة</span>
        </label>

        <div className="flex items-center gap-2 pt-1">
          <button type="submit" disabled={saving} className="btn btn-primary btn-md flex-1">
            {saving ? '⏳ جاري الإنشاء...' : 'إنشاء المنشأة الآن'}
          </button>
          <button type="button" onClick={onClose} className="btn btn-ghost btn-md">
            إلغاء
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function SubscriptionEditorModal({
  tenant,
  onClose,
}: {
  tenant: Tenant | null;
  onClose: () => void;
}) {
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const reloadPlanMatrixAndTenants = useAuthStore((s) => s.reloadPlanMatrixAndTenants);
  const recordAuditEvent = useAuthStore((s) => s.recordAuditEvent);
  const showToast = useUiStore((s) => s.showToast);

  const [planId, setPlanId] = useState<PlanId>('pro');
  const [price, setPrice] = useState(299);
  const [status, setStatus] = useState<SubscriptionStatus>('active');
  const [expiresAt, setExpiresAt] = useState('');
  const [maxBranches, setMaxBranches] = useState(5);
  const [maxProducts, setMaxProducts] = useState(300);
  const [maxStaff, setMaxStaff] = useState(15);
  const [features, setFeatures] = useState<Record<FeatureKey, boolean>>(planMatrix.pro.features);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!tenant) return;
    const lim = getActiveTenantLimits(tenant, planMatrix);
    setPlanId(tenant.plan_id);
    setPrice(lim.monthly_price);
    setStatus(tenant.subscription_status);
    setExpiresAt(tenant.expires_at);
    setMaxBranches(lim.max_branches);
    setMaxProducts(lim.max_products);
    setMaxStaff(lim.max_staff);
    setFeatures(resolveTenantFeatures(tenant, planMatrix));
  }, [tenant, planMatrix]);

  if (!tenant) return null;

  const handlePlanChange = (nextPlan: PlanId) => {
    setPlanId(nextPlan);
    const def = planMatrix[nextPlan];
    setPrice(def.monthly_price);
    setMaxBranches(def.max_branches);
    setMaxProducts(def.max_products);
    setMaxStaff(def.max_staff);
    setFeatures({ ...def.features });
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (!isValidIsoCalendarDate(expiresAt)) {
      showToast('⚠️ يرجى تحديد تاريخ انتهاء صالح بصيغة YYYY-MM-DD.', 'amber');
      return;
    }
    const cleanPrice = roundMoney(
      Math.max(0, Math.min(999_999_999, Number.isFinite(price) ? price : 0)),
      3
    );
    const cleanBranches = Math.max(1, Math.min(100_000, Math.trunc(Number.isFinite(maxBranches) ? maxBranches : 1)));
    const cleanProducts = Math.max(5, Math.min(100_000, Math.trunc(Number.isFinite(maxProducts) ? maxProducts : 15)));
    const cleanStaff = Math.max(1, Math.min(100_000, Math.trunc(Number.isFinite(maxStaff) ? maxStaff : 2)));

    setSaving(true);
    try {
      const def = planMatrix[planId];
      const hasCustomDiff = SAAS_FEATURE_CATALOG.some((f) => Boolean(features[f.key]) !== Boolean(def.features[f.key]));
      const freshTenant = (await db.tenants.get(tenant.id)) || tenant;
      const nowIso = new Date().toISOString();
      const subPatch = {
        plan_id: planId,
        subscription_status: status,
        expires_at: expiresAt,
        monthly_price_override: cleanPrice !== def.monthly_price ? cleanPrice : null,
        max_branches_override: cleanBranches !== def.max_branches ? cleanBranches : null,
        max_products_override: cleanProducts !== def.max_products ? cleanProducts : null,
        max_staff_override: cleanStaff !== def.max_staff ? cleanStaff : null,
        feature_overrides: hasCustomDiff ? features : null,
        updated_at: nowIso,
      };
      const updated: Tenant = {
        ...freshTenant,
        ...subPatch,
      };

      await writeWithOutbox({
        table: db.tenants,
        record: updated,
        tenantId: tenant.id,
        entityType: 'tenant',
        outboxPayload: { id: tenant.id, ...subPatch },
      });
      void useSyncStore.getState().syncNow(false);
      await reloadPlanMatrixAndTenants();
      await recordAuditEvent(
        'sub_change',
        tenant.name_ar,
        `تحديث الباقة إلى ${getPlanLabelAr(planId)} (${status}) حتى ${expiresAt}`,
        tenant.id
      );
      showToast(`✅ تم تحديث باقة ومميزات "${tenant.name_ar}"`, 'forest');
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ إعدادات الاشتراك', 'rose');
    } finally {
      setSaving(false);
    }
  };

  const enabledCount = SAAS_FEATURE_CATALOG.filter((f) => features[f.key]).length;

  return (
    <Modal
      open={Boolean(tenant)}
      onClose={onClose}
      title="👑 إدارة اشتراك وصلاحيات مميزات المنشأة"
      subtitle={`${tenant.name_ar} • ${enabledCount} / ${SAAS_FEATURE_CATALOG.length} ميزة`}
      maxWidthClass="max-w-2xl"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="sub-plan-sel" className="block text-xs font-bold text-gray-700 mb-1">
              الباقة *
            </label>
            <select
              id="sub-plan-sel"
              value={planId}
              onChange={(e) => handlePlanChange(e.target.value as PlanId)}
              className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-extrabold"
            >
              {(['free', 'basic', 'pro', 'enterprise'] as PlanId[]).map((pk) => (
                <option key={pk} value={pk}>
                  {getPlanLabelAr(pk)} ({planMatrix[pk].monthly_price})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="sub-price-inp" className="block text-xs font-bold text-gray-700 mb-1">
              قيمة الاشتراك الشهري
            </label>
            <input
              id="sub-price-inp"
              type="number"
              min={0}
              max={999999999}
              value={price}
              onChange={(e) => {
                const raw = Number(e.target.value);
                setPrice(Number.isFinite(raw) ? Math.max(0, Math.min(999_999_999, raw)) : 0);
              }}
              className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-extrabold text-forest"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="sub-stat-sel" className="block text-xs font-bold text-gray-700 mb-1">
              حالة الاشتراك *
            </label>
            <select
              id="sub-stat-sel"
              value={status}
              onChange={(e) => setStatus(e.target.value as SubscriptionStatus)}
              className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-extrabold"
            >
              <option value="active">✓ نشط (Active)</option>
              <option value="trial">🧪 فترة تجريبية (Trial)</option>
              <option value="suspended">⛔ موقوف (Suspended)</option>
              <option value="expired">⌛ منتهي (Expired)</option>
            </select>
          </div>
          <div>
            <label htmlFor="sub-exp-inp" className="block text-xs font-bold text-gray-700 mb-1">
              تاريخ الانتهاء *
            </label>
            <input
              id="sub-exp-inp"
              type="date"
              required
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
              className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold"
            />
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2.5 bg-stoneBg rounded-2xl p-3 border border-gray-200">
          <div>
            <label htmlFor="sub-mbr" className="block text-[11px] font-bold text-gray-700 mb-1">
              🏬 أقصى فروع
            </label>
            <input
              id="sub-mbr"
              type="number"
              min={1}
              max={100000}
              step={1}
              value={maxBranches}
              onChange={(e) => {
                const raw = Number(e.target.value);
                setMaxBranches(Number.isFinite(raw) ? Math.max(1, Math.min(100_000, Math.trunc(raw))) : 1);
              }}
              className="w-full h-9 px-2 bg-white border border-gray-200 rounded-xl text-xs font-extrabold text-center"
            />
          </div>
          <div>
            <label htmlFor="sub-mpr" className="block text-[11px] font-bold text-gray-700 mb-1">
              🍔 أقصى أصناف
            </label>
            <input
              id="sub-mpr"
              type="number"
              min={5}
              max={100000}
              step={1}
              value={maxProducts}
              onChange={(e) => {
                const raw = Number(e.target.value);
                setMaxProducts(Number.isFinite(raw) ? Math.max(5, Math.min(100_000, Math.trunc(raw))) : 15);
              }}
              className="w-full h-9 px-2 bg-white border border-gray-200 rounded-xl text-xs font-extrabold text-center"
            />
          </div>
          <div>
            <label htmlFor="sub-mst" className="block text-[11px] font-bold text-gray-700 mb-1">
              👥 أقصى موظفين
            </label>
            <input
              id="sub-mst"
              type="number"
              min={1}
              max={100000}
              step={1}
              value={maxStaff}
              onChange={(e) => {
                const raw = Number(e.target.value);
                setMaxStaff(Number.isFinite(raw) ? Math.max(1, Math.min(100_000, Math.trunc(raw))) : 2);
              }}
              className="w-full h-9 px-2 bg-white border border-gray-200 rounded-xl text-xs font-extrabold text-center"
            />
          </div>
        </div>

        <div className="bg-stoneBg rounded-2xl p-3.5 border border-gray-200 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-extrabold text-gray-900">🧩 المميزات المتاحة:</p>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setFeatures({ ...planMatrix[planId].features })}
                className="btn btn-secondary btn-sm"
              >
                🔄 افتراضي الباقة
              </button>
              <button
                type="button"
                onClick={() => {
                  const allOn = {} as Record<FeatureKey, boolean>;
                  SAAS_FEATURE_CATALOG.forEach((f) => {
                    allOn[f.key] = true;
                  });
                  setFeatures(allOn);
                }}
                className="btn btn-soft btn-sm"
              >
                الكل
              </button>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
            {SAAS_FEATURE_CATALOG.map((f) => (
              <label
                key={f.key}
                className={`flex items-center justify-between gap-2 bg-white px-3 py-2 rounded-xl border cursor-pointer ${
                  features[f.key] ? 'border-forest/40' : 'border-gray-200'
                }`}
              >
                <span className="font-bold text-gray-800 truncate">
                  {f.icon} {f.name}
                </span>
                <input name="tenant_modals_checkbox_3"
                  type="checkbox"
                  checked={Boolean(features[f.key])}
                  onChange={(e) =>
                    setFeatures((prev) => ({ ...prev, [f.key]: e.target.checked }))
                  }
                  className="w-4 h-4 accent-forest rounded shrink-0"
                />
              </label>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2 pt-1">
          <button type="submit" disabled={saving} className="btn btn-primary btn-md flex-1">
            {saving ? '⏳ جاري الحفظ...' : '✅ حفظ الاشتراك والمميزات'}
          </button>
          <button type="button" onClick={onClose} className="btn btn-ghost btn-md">
            إلغاء
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function BranchesManagerModal({
  tenant,
  onClose,
}: {
  tenant: Tenant | null;
  onClose: () => void;
}) {
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const reloadPlanMatrixAndTenants = useAuthStore((s) => s.reloadPlanMatrixAndTenants);
  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);

  const [branches, setBranches] = useState<Branch[]>([]);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [savingAdd, setSavingAdd] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    setBranches([]);
    setName('');
    setAddress('');
    setPhone('');
    if (!tenant) return;
    let cancelled = false;
    void db.branches
      .where('tenant_id')
      .equals(tenant.id)
      .toArray()
      .then((rows) => {
        if (!cancelled) setBranches(rows);
      });
    return () => {
      cancelled = true;
    };
  }, [tenant?.id]);

  if (!tenant) return null;
  const lim = getActiveTenantLimits(tenant, planMatrix);

  const handleAdd = async (e: FormEvent) => {
    e.preventDefault();
    if (savingAdd) return;
    if (!name.trim()) return;
    setSavingAdd(true);
    try {
      const currentCount = await db.branches.where('tenant_id').equals(tenant.id).count();
      if (currentCount >= lim.max_branches) {
        showToast(`⚠️ وصلت المنشأة للحد الأقصى للفروع (${lim.max_branches}).`, 'amber');
        return;
      }
      const br: Branch = {
        id: generateUuidV4(),
        tenant_id: tenant.id,
        name: name.trim(),
        address: address.trim(),
        phone: phone.trim(),
        is_main: false,
        active: true,
        created_at: new Date().toISOString(),
      };
      await writeWithOutbox({
        table: db.branches,
        record: br,
        tenantId: tenant.id,
        entityType: 'branch',
      });
      setBranches((prev) => [...prev, br]);
      setName('');
      setAddress('');
      setPhone('');
      await reloadPlanMatrixAndTenants();
      showToast(`✅ تم إضافة فرع "${br.name}"`, 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر إضافة الفرع', 'rose');
    } finally {
      setSavingAdd(false);
    }
  };

  const handleDelete = (branch: Branch) => {
    if (branches.length <= 1 || deletingId || branch.tenant_id !== tenant.id) return;
    openConfirm({
      title: 'حذف فرع نهائياً',
      message: `هل أنت متأكد من حذف فرع "${branch.name}"؟ سيتم نقل موظفي الفرع تلقائياً إلى الفرع الرئيسي وحذف طلبات ومخزون هذا الفرع نهائياً.`,
      confirmLabel: 'نعم، حذف الفرع',
      danger: true,
      onConfirm: async () => {
        setDeletingId(branch.id);
        try {
          // Block deleting branches that have ZATCA-stamped fiscal documents (preserves hash chain integrity)
          const [stampedOrder, stampedNote] = await Promise.all([
            db.orders
              .where('[tenant_id+branch_id]')
              .equals([tenant.id, branch.id])
              .filter((o) => Boolean(o.zatca_hash))
              .first(),
            db.credit_notes
              .where('[tenant_id+branch_id]')
              .equals([tenant.id, branch.id])
              .filter((cn) => Boolean(cn.zatca_hash))
              .first(),
          ]);
          if (stampedOrder || stampedNote) {
            showToast(
              '⚠️ لا يمكن حذف فرع يحتوي على فواتير/مرتجعات ضريبية موثّقة بسلسلة ZATCA حفاظاً على سلامة السلسلة.',
              'rose'
            );
            return;
          }

          const allBranches = await db.branches.where('tenant_id').equals(tenant.id).toArray();
          const remaining = allBranches.filter((b) => b.id !== branch.id);
          const fallbackMain = remaining.find((b) => b.is_main && b.active) || remaining.find((b) => b.is_main) || remaining[0];
          if (!fallbackMain) {
            showToast('⚠️ لا يمكن حذف الفرع الأخير للمنشأة.', 'amber');
            return;
          }

          const nowIso = new Date().toISOString();
          const skipOutbox = shouldSkipOutboxForTenant(tenant.id);
          await db.transaction(
            'rw',
            [
              db.tenants,
              db.branches,
              db.staff_members,
              db.orders,
              db.credit_notes,
              db.shifts,
              db.raw_materials,
              db.stock_movements,
              db.kds_tickets,
              db.qr_pending_orders,
              db.waiter_calls,
              db.purchases,
              db.expenses,
              db.held_orders,
              db.table_tabs,
              db.sync_outbox,
            ],
            async () => {
              const freshTenant = await db.tenants.get(tenant.id);
              if (freshTenant && freshTenant.active_branch_id === branch.id) {
                await db.tenants.put({
                  ...freshTenant,
                  active_branch_id: fallbackMain.id,
                  updated_at: nowIso,
                });
              }

              const branchStaff = await db.staff_members
                .where('tenant_id')
                .equals(tenant.id)
                .filter((s) => s.branch_id === branch.id)
                .toArray();
              if (branchStaff.length > 0) {
                await db.staff_members.bulkPut(
                  branchStaff.map((s) => ({ ...s, branch_id: fallbackMain.id, updated_at: nowIso }))
                );
              }

              // Clean all local child rows scoped to the deleted branch so no ghost records survive in IndexedDB
              await Promise.all([
                db.orders.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).delete(),
                db.credit_notes.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).delete(),
                db.shifts.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).delete(),
                db.raw_materials.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).delete(),
                db.stock_movements.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).delete(),
                db.kds_tickets.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).delete(),
                db.qr_pending_orders.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).delete(),
                db.waiter_calls.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).delete(),
                db.purchases.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).delete(),
                db.expenses.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).delete(),
                db.held_orders.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).delete(),
                db.table_tabs.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).delete(),
              ]);

              await db.branches.delete(branch.id);
              if (!skipOutbox) {
                await db.sync_outbox.put({
                  client_event_id: generateUuidV4(),
                  tenant_id: tenant.id,
                  entity_type: 'branch',
                  operation: 'delete',
                  payload: { id: branch.id },
                  status: 'pending',
                  retry_count: 0,
                  last_error: null,
                  next_retry_at: Date.now(),
                  created_at: nowIso,
                });
              }
            }
          );

          setBranches(remaining);
          void useSyncStore.getState().syncNow(false);
          await reloadPlanMatrixAndTenants();
          showToast('🗑️ تم حذف الفرع ونقل موظفيه للفرع الرئيسي', 'amber');
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'تعذر حذف الفرع', 'rose');
        } finally {
          setDeletingId(null);
        }
      },
    });
  };

  return (
    <Modal
      open={Boolean(tenant)}
      onClose={onClose}
      title="🏬 إدارة فروع المنشأة"
      subtitle={`${tenant.name_ar} (${branches.length} / ${lim.max_branches} فروع)`}
      maxWidthClass="max-w-lg"
    >
      <div className="space-y-4">
        <form onSubmit={handleAdd} className="bg-stoneBg rounded-2xl p-3.5 border border-gray-200 space-y-2.5">
          <p className="text-xs font-extrabold text-gray-800">+ إضافة فرع جديد:</p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input name="tenant_modals_text_4"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="اسم الفرع"
              className="h-9 px-3 bg-white border border-gray-200 rounded-xl text-xs font-bold"
            />
            <input name="tenant_modals_text_5"
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="المدينة / الحي"
              className="h-9 px-3 bg-white border border-gray-200 rounded-xl text-xs"
            />
            <input name="tenant_modals_tel_6"
              type="tel"
              dir="ltr"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="05XXXXXXXX"
              className="h-9 px-3 bg-white border border-gray-200 rounded-xl text-xs font-mono"
            />
          </div>
          <button type="submit" disabled={savingAdd} className="btn btn-primary btn-sm w-full">
            {savingAdd ? '⏳ جاري الإضافة...' : 'إضافة الفرع'}
          </button>
        </form>

        <div className="space-y-2">
          {branches.map((b) => (
            <div
              key={b.id}
              className="flex items-center justify-between gap-2 bg-white p-3 rounded-2xl border border-gray-200"
            >
              <div>
                <p className="text-xs font-extrabold text-gray-900">
                  🏬 {b.name}{' '}
                  {b.is_main && (
                    <span className="px-1.5 py-0.5 rounded bg-forest-soft text-forest text-[9px]">رئيسي</span>
                  )}
                </p>
                <p className="text-[11px] text-gray-500">
                  {b.address || '-'} {b.phone ? `• ${b.phone}` : ''}
                </p>
              </div>
              {branches.length > 1 && !b.is_main && (
                <button
                  type="button"
                  disabled={deletingId === b.id}
                  onClick={() => handleDelete(b)}
                  className="btn btn-danger btn-sm"
                >
                  {deletingId === b.id ? '...' : 'حذف'}
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </Modal>
  );
}

export function TenantCredentialsModal({
  tenant,
  onClose,
}: {
  tenant: Tenant | null;
  onClose: () => void;
}) {
  const reloadPlanMatrixAndTenants = useAuthStore((s) => s.reloadPlanMatrixAndTenants);
  const recordAuditEvent = useAuthStore((s) => s.recordAuditEvent);
  const showToast = useUiStore((s) => s.showToast);

  const [slug, setSlug] = useState('');
  const [newCloudPassword, setNewCloudPassword] = useState('');
  const [newOwnerPin, setNewOwnerPin] = useState('');
  const [saving, setSaving] = useState(false);
  const [staffPreview, setStaffPreview] = useState<StaffMember[]>([]);
  const [staffLoaded, setStaffLoaded] = useState(false);

  useEffect(() => {
    setStaffPreview([]);
    setStaffLoaded(false);
    if (!tenant) return;
    setSlug(tenant.slug);
    setNewCloudPassword('');
    setNewOwnerPin('');
    let cancelled = false;
    void db.staff_members
      .where('tenant_id')
      .equals(tenant.id)
      .toArray()
      .then((rows) => {
        if (!cancelled) {
          setStaffPreview(rows);
          setStaffLoaded(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [tenant?.id]);

  if (!tenant) return null;

  const ownerRow = staffPreview.find((s) => s.role === 'owner' && s.tenant_id === tenant.id);
  const isCloudPhoneOwner = Boolean(
    ownerRow && (ownerRow.auth_user_id || isPhoneLoginIdentifier(ownerRow.username))
  );

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const cleanSlug = sanitizeTenantSlug(slug);
    const cleanPin = normalizeAsciiDigits(newOwnerPin);
    if (cleanSlug.length < 3 || RESERVED_SLUGS.has(cleanSlug)) {
      showToast('⚠️ أدخل معرف منيو صالح (3 أحرف إنجليزية/أرقام فأكثر، غير محجوز).', 'amber');
      return;
    }
    if (newCloudPassword.trim() && newCloudPassword.trim().length < 6) {
      showToast('⚠️ كلمة المرور السحابية يجب ألا تقل عن 6 أحرف.', 'amber');
      return;
    }
    if (newCloudPassword.trim() && new TextEncoder().encode(newCloudPassword.trim()).length > 72) {
      showToast('⚠️ كلمة المرور السحابية طويلة جداً (الحد الأقصى 72 بايت).', 'amber');
      return;
    }
    if (cleanPin && cleanPin.length < 4) {
      showToast('⚠️ رمز PIN السريع يجب ألا يقل عن 4 أرقام.', 'amber');
      return;
    }

    setSaving(true);
    try {
      const slugChanged = cleanSlug !== tenant.slug;
      if (slugChanged) {
        const other = await db.tenants.where('slug').equals(cleanSlug).first();
        if ((other && other.id !== tenant.id) || (await isSlugTakenInCloud(cleanSlug))) {
          showToast('⚠️ هذا المعرف مستخدم لمطعم آخر.', 'amber');
          return;
        }
      }

      // Run cloud password RPC FIRST before mutating local tenant/staff records so failures stay atomic
      if (newCloudPassword.trim()) {
        const sb = getSupabaseClient();
        if (!sb || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
          showToast('⚠️ تغيير كلمة المرور السحابية يتطلب اتصالاً بالإنترنت مع Supabase.', 'amber');
          return;
        }
        const { data: rpcData, error: rpcErr } = await sb.rpc('admin_reset_tenant_owner_password', {
          p_tenant_id: tenant.id,
          p_new_password: newCloudPassword.trim(),
        });
        const res = rpcData as { ok?: boolean; error?: string } | null;
        if (rpcErr || !res?.ok) {
          showToast(`❌ تعذر تحديث كلمة المرور السحابية: ${rpcErr?.message || res?.error || 'خطأ غير معروف'}`, 'rose');
          return;
        }
      }

      const nowIso = new Date().toISOString();
      if (slugChanged) {
        const freshTenant = (await db.tenants.get(tenant.id)) || tenant;
        const updatedTenant: Tenant = { ...freshTenant, slug: cleanSlug, updated_at: nowIso };
        await writeWithOutbox({
          table: db.tenants,
          record: updatedTenant,
          tenantId: tenant.id,
          entityType: 'tenant',
          outboxPayload: { id: tenant.id, slug: cleanSlug, updated_at: nowIso },
        });
      }

      const pinChanged = cleanPin.length >= 4;
      const freshOwnerRow =
        ownerRow && ownerRow.tenant_id === tenant.id
          ? ownerRow
          : (await db.staff_members.where('tenant_id').equals(tenant.id).toArray()).find(
              (s) => s.role === 'owner'
            );
      // Re-evaluate against freshOwnerRow so an early save never misclassifies a cloud phone owner
      const freshIsCloudPhoneOwner = Boolean(
        freshOwnerRow && (freshOwnerRow.auth_user_id || isPhoneLoginIdentifier(freshOwnerRow.username))
      );
      if (freshOwnerRow && freshOwnerRow.tenant_id === tenant.id && (pinChanged || (slugChanged && !freshIsCloudPhoneOwner))) {
        const pinHash = pinChanged
          ? await hashPin(cleanPin, tenant.id)
          : freshOwnerRow.pin_hash;
        // CRITICAL: Never overwrite a cloud owner's phone username (breaks reset_phone_account_password)
        const preservedUsername = freshIsCloudPhoneOwner ? freshOwnerRow.username : `owner@${cleanSlug}`;
        await writeWithOutbox({
          table: db.staff_members,
          record: {
            ...freshOwnerRow,
            pin_hash: pinHash,
            username: preservedUsername,
            updated_at: nowIso,
          },
          tenantId: tenant.id,
          entityType: 'staff_member',
        });
      }

      void useSyncStore.getState().syncNow(false);
      await reloadPlanMatrixAndTenants();
      await recordAuditEvent('tenant_ops', tenant.name_ar, `تحديث بيانات الدخول (${cleanSlug})`, tenant.id);
      showToast(`✅ تم تحديث بيانات الدخول لـ "${tenant.name_ar}"`, 'forest');
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر تحديث بيانات الدخول', 'rose');
    } finally {
      setSaving(false);
    }
  };

  const buildWelcomeText = () => {
    const appUrl = typeof window !== 'undefined' ? `${window.location.origin}/login` : '';
    const loginId = isCloudPhoneOwner && ownerRow ? ownerRow.username : slug;
    return [
      `🌿 أهلاً بكم في نظام حلويات POS SaaS`,
      `المنشأة: ${tenant.name_ar}`,
      `الباقة: ${getPlanLabelAr(tenant.plan_id)} (صالحة حتى ${tenant.expires_at})`,
      ``,
      `🔑 معرف الدخول (رقم الهاتف / الحساب): ${loginId}`,
      newCloudPassword ? `• كلمة المرور الجديدة: ${newCloudPassword}` : '',
      newOwnerPin ? `• رمز PIN السريع للمالك: ${newOwnerPin}` : '',
      `🔗 رابط الدخول: ${appUrl}`,
    ]
      .filter(Boolean)
      .join('\n');
  };

  return (
    <Modal
      open={Boolean(tenant)}
      onClose={onClose}
      title="🔑 بيانات الدخول والتسليم للمنشأة"
      subtitle={tenant.name_ar}
      maxWidthClass="max-w-md"
    >
      <form onSubmit={handleSave} className="space-y-4">
        <div>
          <label htmlFor="tc-slug" className="block text-xs font-bold text-gray-700 mb-1">
            معرف رابط المنيو (Slug) *
          </label>
          <input
            id="tc-slug"
            type="text"
            required
            dir="ltr"
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
            className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-mono font-bold"
          />
        </div>
        {ownerRow?.auth_user_id && (
          <div>
            <label htmlFor="tc-cloud-pass" className="block text-xs font-bold text-gray-700 mb-1">
              إعادة تعيين كلمة مرور الدخول السحابية (6 أحرف فأكثر — اختياري)
            </label>
            <input
              id="tc-cloud-pass"
              type="text"
              minLength={6}
              dir="ltr"
              value={newCloudPassword}
              onChange={(e) => setNewCloudPassword(e.target.value)}
              placeholder="اتركه فارغاً للإبقاء على كلمة المرور الحالية"
              className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-mono font-bold"
            />
          </div>
        )}
        <div>
          <label htmlFor="tc-pass" className="block text-xs font-bold text-gray-700 mb-1">
            تعيين رمز PIN السريع للمالك (4–8 أرقام — اختياري)
          </label>
          <input
            id="tc-pass"
            type="text"
            minLength={4}
            maxLength={8}
            inputMode="numeric"
            dir="ltr"
            value={newOwnerPin}
            onChange={(e) => setNewOwnerPin(normalizeAsciiDigits(e.target.value).slice(0, 8))}
            placeholder="اتركه فارغاً للإبقاء على الرمز الحالي"
            className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-mono font-bold"
          />
        </div>

        <div className="bg-stoneBg rounded-2xl p-3 border border-gray-200 space-y-1.5">
          <p className="text-[11px] font-extrabold text-gray-800">👥 حسابات موظفي المنشأة:</p>
          {staffPreview.map((s) => (
            <div
              key={s.id}
              className="flex items-center justify-between text-[11px] bg-white px-2.5 py-1.5 rounded-xl border border-gray-200"
            >
              <span className="font-bold text-gray-800">{s.name}</span>
              <span className="font-mono text-forest font-extrabold" dir="ltr">
                {s.username}
              </span>
            </div>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={async () => {
              try {
                if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
                await navigator.clipboard.writeText(buildWelcomeText());
                showToast('📋 تم نسخ رسالة تسليم البيانات', 'forest');
              } catch {
                showToast('⚠️ تعذر النسخ التلقائي في هذا المتصفح', 'amber');
              }
            }}
            className="btn btn-soft btn-sm flex-1"
          >
            📋 نسخ رسالة الترحيب
          </button>
          <button
            type="button"
            onClick={() => {
              const phone = normalizePhoneForWhatsApp(tenant.phone, tenant.currency_code);
              const url = phone
                ? `https://wa.me/${phone}?text=${encodeURIComponent(buildWelcomeText())}`
                : `https://wa.me/?text=${encodeURIComponent(buildWelcomeText())}`;
              openExternalLinkSafely(url);
            }}
            className="btn btn-secondary btn-sm flex-1"
          >
            💬 إرسال واتساب
          </button>
        </div>

        <div className="flex items-center gap-2 pt-1">
          <button type="submit" disabled={saving || !staffLoaded} className="btn btn-primary btn-md flex-1">
            {saving ? '⏳ جاري الحفظ...' : '💾 حفظ بيانات الدخول'}
          </button>
          <button type="button" onClick={onClose} className="btn btn-ghost btn-md">
            إلغاء
          </button>
        </div>
      </form>
    </Modal>
  );
}
