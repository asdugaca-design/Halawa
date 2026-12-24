import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Modal, PaginationBar } from '../../components/ui';
import {
  BUSINESS_TYPES,
  SUPPORTED_CURRENCIES,
  TABLE_PAGINATION_SIZE,
  type CurrencyCode,
  type VatMode,
} from '../../contracts/constants';
import type { Category, Product } from '../../contracts/types';
import { db, writeWithOutbox } from '../../db/dexie';
import { getActiveTenantLimits, hasSubscriptionFeature } from '../../services/entitlements';
import { deleteTenantAssetImage, uploadTenantAssetImage } from '../../services/imageCompressor';
import { calculateTaxBreakdown, formatMoney, generateZatcaTlvBase64 } from '../../services/mathEngine';
import { getTaxQrVatNumber, isValidSaudiVat, normalizeTaxDigits } from '../../services/saudiCompliance';
import { seedSweetsStarterCatalog } from '../../services/sweetsMode';
import { applyBrandTheme } from '../../services/theme';
import { useAuthStore } from '../../stores/authStore';
import { useCatalogStore } from '../../stores/catalogStore';
import { useSyncStore } from '../../stores/syncStore';
import { useUiStore } from '../../stores/uiStore';
import { MenuDesignerModal } from '../menu-studio/MenuDesignerModal';
import { ProductFormModal } from './ProductFormModal';

type HubTab = 'brand' | 'categories' | 'products' | 'menu-designer';

const BRAND_PRESETS = [
  { label: 'الأخضر الملكي', primary: '#1E4D3B', accent: '#D97706' },
  { label: 'الكحلي التنفيذي', primary: '#1E3A5F', accent: '#EA580C' },
  { label: 'القهوة المختصة', primary: '#7C2D12', accent: '#D97706' },
  { label: 'العنابي الفاخر', primary: '#881337', accent: '#E11D48' },
  { label: 'الأسود والذهبي', primary: '#18181B', accent: '#CA8A04' },
];

export function SaasHubPage() {
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const activeBranch = useAuthStore((s) => s.activeBranch);
  const activeStaff = useAuthStore((s) => s.activeStaff);
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const openFeatureLockedModal = useAuthStore((s) => s.openFeatureLockedModal);
  const openQuotaLockedModal = useAuthStore((s) => s.openQuotaLockedModal);
  const reloadPlanMatrixAndTenants = useAuthStore((s) => s.reloadPlanMatrixAndTenants);

  const categories = useCatalogStore((s) => s.categories);
  const products = useCatalogStore((s) => s.products);
  const loadCatalog = useCatalogStore((s) => s.loadCatalog);
  const saveCategory = useCatalogStore((s) => s.saveCategory);
  const deleteCategory = useCatalogStore((s) => s.deleteCategory);
  const moveCategoryOrder = useCatalogStore((s) => s.moveCategoryOrder);
  const deleteProduct = useCatalogStore((s) => s.deleteProduct);
  const toggleProductAvailability = useCatalogStore((s) => s.toggleProductAvailability);
  const duplicateProduct = useCatalogStore((s) => s.duplicateProduct);

  const refreshStats = useSyncStore((s) => s.refreshStats);
  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);

  const [tab, setTab] = useState<HubTab>('brand');
  const [menuDesignerOpen, setMenuDesignerOpen] = useState(false);

  // Brand form state
  const [nameAr, setNameAr] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [primaryCol, setPrimaryCol] = useState('#1E4D3B');
  const [accentCol, setAccentCol] = useState('#D97706');
  const [logoEmoji, setLogoEmoji] = useState('🧁');
  const [logoUrl, setLogoUrl] = useState('');
  const [businessType, setBusinessType] = useState('مخبز وحلويات');
  const [vatNumber, setVatNumber] = useState('');
  const [crNumber, setCrNumber] = useState('');
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [currencyCode, setCurrencyCode] = useState<CurrencyCode>('SAR');
  const [vatMode, setVatMode] = useState<VatMode>('exclusive');
  const [vatRate, setVatRate] = useState('15');
  const [tableCount, setTableCount] = useState('12');
  const [disableTables, setDisableTables] = useState(false);
  const [autoPrintPrepTicket, setAutoPrintPrepTicket] = useState(false);
  const [seedingSweets, setSeedingSweets] = useState(false);
  const [footerNote, setFooterNote] = useState('');
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [savingBrand, setSavingBrand] = useState(false);

  // Category Modal
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [editingCat, setEditingCat] = useState<Category | null>(null);
  const [catNameAr, setCatNameAr] = useState('');
  const [catNameEn, setCatNameEn] = useState('');
  const [catEmoji, setCatEmoji] = useState('🥮');
  const [catSort, setCatSort] = useState('1');
  const [catActive, setCatActive] = useState(true);
  const [savingCat, setSavingCat] = useState(false);

  // Product Modal, Filter & Pagination
  const [prodModalOpen, setProdModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [prodPage, setProdPage] = useState(1);
  const [prodSearch, setProdSearch] = useState('');
  const [prodCatFilter, setProdCatFilter] = useState('ALL');
  const [zatcaQrUrl, setZatcaQrUrl] = useState('');
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setProdModalOpen(false);
    setEditingProduct(null);
    setCatModalOpen(false);
    setEditingCat(null);
    setMenuDesignerOpen(false);
    setProdSearch('');
    setProdCatFilter('ALL');
    setProdPage(1);
    if (!activeTenant) return;
    setNameAr(activeTenant.name_ar);
    setNameEn(activeTenant.name_en || '');
    setPrimaryCol(activeTenant.primary_color || '#1E4D3B');
    setAccentCol(activeTenant.accent_color || '#D97706');
    setLogoEmoji(activeTenant.logo_emoji || '🌿');
    setLogoUrl(activeTenant.logo_url || '');
    setBusinessType(activeTenant.business_type || 'مخبز وحلويات');
    setVatNumber(activeTenant.vat_number || '');
    setCrNumber(activeTenant.cr_number || '');
    setAddress(activeTenant.address || '');
    setPhone(activeTenant.phone || '');
    setCurrencyCode(activeTenant.currency_code || 'SAR');
    setVatMode(activeTenant.vat_mode || 'exclusive');
    setVatRate(String(activeTenant.vat_rate ?? 15));
    setTableCount(String(activeTenant.table_count ?? 12));
    setDisableTables(Boolean(activeTenant.menu_design?.disableTables));
    setAutoPrintPrepTicket(Boolean(activeTenant.menu_design?.autoPrintPrepTicket));
    setFooterNote(activeTenant.footer_note || '');
    void loadCatalog(activeTenant.id, activeBranch?.id ?? null);
    // Reset form only when switching tenant/branch — never wipe unsaved edits on background updated_at changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTenant?.id, activeBranch?.id, loadCatalog]);

  // Restore saved tenant brand colors if user previews presets and navigates away without saving
  useEffect(() => {
    return () => {
      const saved = useAuthStore.getState().activeTenant;
      if (saved) {
        applyBrandTheme(saved.primary_color, saved.accent_color);
      }
    };
  }, []);

  const draftCurrObj =
    SUPPORTED_CURRENCIES.find((c) => c.code === currencyCode) || SUPPORTED_CURRENCIES[0];
  const draftDec = draftCurrObj.decimals;
  const safePreviewVatRate =
    vatMode === 'none'
      ? 0
      : Math.max(0, Math.min(30, Number.isFinite(Number(vatRate)) ? Number(vatRate) : 0));
  const sampleTax = calculateTaxBreakdown(35, vatMode, safePreviewVatRate, draftDec);
  const sampleVatAmt = sampleTax.vatAmount;
  const sampleTotal = sampleTax.grandTotal;

  const sampleTlvBase64 = useMemo(
    () =>
      generateZatcaTlvBase64(
        nameAr || activeTenant?.name_ar || 'حلويات POS',
        normalizeTaxDigits(vatNumber),
        new Date().toISOString(),
        sampleTotal,
        sampleVatAmt,
        Math.max(2, draftDec)
      ),
    [nameAr, activeTenant?.name_ar, vatNumber, sampleTotal, sampleVatAmt, draftDec]
  );

  useEffect(() => {
    let cancelled = false;
    import('qrcode')
      .then((QR) => QR.toDataURL(sampleTlvBase64, { width: 120, margin: 1 }))
      .then((url) => {
        if (!cancelled) setZatcaQrUrl(url);
      })
      .catch(() => {
        if (!cancelled) setZatcaQrUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [sampleTlvBase64]);

  const filteredProducts = useMemo(() => {
    const q = prodSearch.trim().toLowerCase();
    return products.filter((p) => {
      if (prodCatFilter !== 'ALL' && p.category_id !== prodCatFilter) return false;
      if (!q) return true;
      return `${p.name_ar} ${p.name_en} ${p.barcode}`.toLowerCase().includes(q);
    });
  }, [products, prodCatFilter, prodSearch]);

  if (!activeTenant) return null;

  const hasDesignerFeature =
    isSuperAdmin || hasSubscriptionFeature(activeTenant, planMatrix, 'menuDesigner');
  const canEditBrand = isSuperAdmin || activeStaff?.role === 'owner';
  const fmtDraft = (v: number) =>
    formatMoney(v, draftCurrObj.code, draftCurrObj.symbol);
  const fmtSaved = (v: number) =>
    formatMoney(v, activeTenant.currency_code, activeTenant.currency_symbol);

  const runBusy = async (key: string, fn: () => Promise<void>, fallbackErr: string) => {
    if (busyIds.has(key)) return;
    setBusyIds((prev) => new Set(prev).add(key));
    try {
      await fn();
    } catch (err) {
      showToast(err instanceof Error ? err.message : fallbackErr, 'rose');
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  const handleLogoUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    if (!canEditBrand) {
      showToast('🔒 رفع أو تغيير شعار المنشأة متاح للمالك فقط', 'amber');
      e.target.value = '';
      return;
    }
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingLogo(true);
    try {
      const res = await uploadTenantAssetImage(file, activeTenant.id, 'logo');
      setLogoUrl(res.url);
      showToast(`🖼️ تم ضغط الشعار (${Math.round(res.byteSize / 1024)} KB WebP)`, 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر ضغط الشعار', 'rose');
    } finally {
      setUploadingLogo(false);
      e.target.value = '';
    }
  };

  const handleSaveBrand = async (e: FormEvent) => {
    e.preventDefault();
    if (savingBrand || uploadingLogo) return;
    if (!canEditBrand) {
      showToast('🔒 تعديل هوية المنشأة والضريبة متاح للمالك فقط', 'amber');
      return;
    }
    const currObj =
      SUPPORTED_CURRENCIES.find((c) => c.code === currencyCode) || SUPPORTED_CURRENCIES[0];

    setSavingBrand(true);
    try {
      const freshTenant = (await db.tenants.get(activeTenant.id)) || activeTenant;
      const nowIso = new Date().toISOString();
      const safeVat =
        vatMode === 'none'
          ? 0
          : Math.max(0, Math.min(30, Number.isFinite(Number(vatRate)) ? Number(vatRate) : 0));
      const safeTables = Math.max(
        1,
        Math.min(200, Math.floor(Number.isFinite(Number(tableCount)) ? Number(tableCount) : 12))
      );
      const nextMenuDesign = {
        ...freshTenant.menu_design,
        disableTables,
        autoPrintPrepTicket,
        showWaiterButton: disableTables ? false : freshTenant.menu_design.showWaiterButton,
      };
      const brandPatch = {
        name_ar: nameAr.trim() || freshTenant.name_ar,
        name_en: nameEn.trim() || freshTenant.name_en,
        primary_color: primaryCol,
        accent_color: accentCol,
        logo_emoji: logoEmoji.trim() || '🌿',
        logo_url: logoUrl,
        business_type: businessType,
        vat_number: normalizeTaxDigits(vatNumber),
        cr_number: normalizeTaxDigits(crNumber),
        address: address.trim(),
        phone: phone.trim(),
        currency_code: currObj.code,
        currency_symbol: currObj.symbol,
        vat_mode: vatMode,
        vat_rate: safeVat,
        table_count: safeTables,
        menu_design: nextMenuDesign,
        footer_note: footerNote.trim(),
        updated_at: nowIso,
      };
      const updated = {
        ...freshTenant,
        ...brandPatch,
      };

      const prevLogoUrl = freshTenant.logo_url;
      // Send ONLY brand/tax columns to Supabase so concurrent ZATCA ICV/PIH & studios are never clobbered
      await writeWithOutbox({
        table: db.tenants,
        record: updated,
        tenantId: activeTenant.id,
        entityType: 'tenant',
        outboxPayload: {
          id: activeTenant.id,
          ...brandPatch,
        },
      });
      if (prevLogoUrl && prevLogoUrl !== updated.logo_url) {
        void deleteTenantAssetImage(prevLogoUrl, activeTenant.id);
      }
      applyBrandTheme(updated.primary_color, updated.accent_color);
      await reloadPlanMatrixAndTenants();
      await refreshStats();
      showToast('💾 تم حفظ بيانات المنشأة والهوية والضريبة بنجاح', 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ بيانات المنشأة', 'rose');
    } finally {
      setSavingBrand(false);
    }
  };

  const openCatModal = (cat: Category | null = null) => {
    setEditingCat(cat);
    if (cat) {
      setCatNameAr(cat.name_ar);
      setCatNameEn(cat.name_en);
      setCatEmoji(cat.emoji);
      setCatSort(String(Math.max(1, cat.sort_order || 1)));
      setCatActive(cat.active);
    } else {
      setCatNameAr('');
      setCatNameEn('');
      setCatEmoji('🥮');
      setCatSort(String(categories.length + 1));
      setCatActive(true);
    }
    setCatModalOpen(true);
  };

  const handleSaveCat = async (e: FormEvent) => {
    e.preventDefault();
    if (savingCat || !catNameAr.trim()) return;
    setSavingCat(true);
    try {
      const parsedSort = Number(catSort);
      const safeSort = Number.isFinite(parsedSort)
        ? Math.max(1, Math.min(9999, Math.floor(parsedSort)))
        : 1;
      await saveCategory({
        id: editingCat?.id,
        tenantId: activeTenant.id,
        name_ar: catNameAr,
        name_en: catNameEn,
        emoji: catEmoji,
        sort_order: safeSort,
        active: catActive,
      });
      setCatModalOpen(false);
      showToast('✅ تم حفظ القسم بنجاح', 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ القسم', 'rose');
    } finally {
      setSavingCat(false);
    }
  };

  const maxProductsLimit = getActiveTenantLimits(activeTenant, planMatrix).max_products;
  const pagedProducts = filteredProducts.slice(
    (prodPage - 1) * TABLE_PAGINATION_SIZE,
    prodPage * TABLE_PAGINATION_SIZE
  );

  return (
    <div className="space-y-5">
      {/* Banner */}
      <div
        className="text-white rounded-3xl p-5 sm:p-6 flex flex-wrap items-center justify-between gap-4"
        style={{ background: `linear-gradient(135deg, ${primaryCol}, ${accentCol})` }}
      >
        <div className="space-y-1">
          <div className="inline-flex items-center gap-2 bg-white/15 px-3 py-1 rounded-full text-[11px] font-extrabold">
            <span>🏢</span>
            <span>مركز المنشأة والهوية والمنيو الذكي</span>
          </div>
          <h1 className="text-xl sm:text-2xl font-extrabold">{nameAr || activeTenant.name_ar}</h1>
          <p className="text-xs sm:text-sm text-white/90">
            تخصيص بيانات المنشأة، الشعار، ضريبة القيمة المضافة، الأقسام، والأصناف ومقاديرها
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (!hasDesignerFeature) {
                openFeatureLockedModal('menuDesigner');
                return;
              }
              setTab('menu-designer');
            }}
            className="btn btn-secondary btn-md"
          >
            🎨 تصميم منيو QR
          </button>
          <Link
            to={`/m/${encodeURIComponent(activeTenant.slug)}${
              activeBranch?.id ? `?branch=${encodeURIComponent(activeBranch.id)}` : ''
            }`}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-secondary btn-md"
          >
            📱 معاينة المنيو
          </Link>
        </div>
      </div>

      {/* Sub-Tabs */}
      <div className="segmented-group overflow-x-auto max-w-full">
        <button
          type="button"
          onClick={() => setTab('brand')}
          className={`segmented-item ${tab === 'brand' ? 'is-active' : ''}`}
        >
          🎨 بيانات المنشأة والضريبة والفاتورة
        </button>
        <button
          type="button"
          onClick={() => setTab('categories')}
          className={`segmented-item ${tab === 'categories' ? 'is-active' : ''}`}
        >
          📂 إدارة الأقسام ({categories.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('products')}
          className={`segmented-item ${tab === 'products' ? 'is-active' : ''}`}
        >
          🧁 الأصناف والأسعار ({products.length})
        </button>
        <button
          type="button"
          onClick={() => {
            if (!hasDesignerFeature) {
              openFeatureLockedModal('menuDesigner');
              return;
            }
            setTab('menu-designer');
          }}
          className={`segmented-item ${tab === 'menu-designer' ? 'is-active' : ''}`}
        >
          🎨 تصميم منيو QR
        </button>
      </div>

      {tab === 'menu-designer' && (
        <MenuDesignerModal open inline onClose={() => setTab('brand')} />
      )}

      {/* TAB 1: Brand, Tax & Live Receipt Preview */}
      {tab === 'brand' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <form
            onSubmit={handleSaveBrand}
            className="lg:col-span-7 bg-white rounded-2xl p-5 border border-gray-200 space-y-4 text-xs"
          >
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <div>
                <h2 className="font-extrabold text-base text-gray-900">بيانات المنشأة والهوية والضريبة</h2>
                <p className="text-gray-500">تحديث لحظي لشعار الفاتورة وإعدادات الضريبة</p>
              </div>
              <button
                type="submit"
                disabled={savingBrand || uploadingLogo || !canEditBrand}
                className="btn btn-primary btn-md"
              >
                {savingBrand ? '⏳ جاري الحفظ...' : '💾 حفظ التغييرات'}
              </button>
            </div>

            {!canEditBrand && (
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-2.5 text-[11px] font-bold text-amber-900">
                🔒 تعديل هوية المنشأة والضريبة والشعار متاح لمالك المنشأة فقط (وضع العرض).
              </div>
            )}

            <fieldset disabled={!canEditBrand} className="space-y-4 disabled:opacity-75">

            <div className="flex flex-wrap gap-2">
              {BRAND_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => {
                    setPrimaryCol(p.primary);
                    setAccentCol(p.accent);
                    applyBrandTheme(p.primary, p.accent);
                  }}
                  className="btn btn-secondary btn-sm"
                >
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: p.primary }} />
                  <span>{p.label}</span>
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 bg-stoneBg p-3 rounded-2xl border border-gray-200">
              <label className="bg-white rounded-xl p-2 border border-gray-200 flex items-center justify-between">
                <span>الرئيسي</span>
                <input name="saas_hub_page_color_1"
                  type="color"
                  value={primaryCol}
                  onChange={(e) => {
                    setPrimaryCol(e.target.value);
                    applyBrandTheme(e.target.value, accentCol);
                  }}
                />
              </label>
              <label className="bg-white rounded-xl p-2 border border-gray-200 flex items-center justify-between">
                <span>الثانوي</span>
                <input name="saas_hub_page_color_2"
                  type="color"
                  value={accentCol}
                  onChange={(e) => {
                    setAccentCol(e.target.value);
                    applyBrandTheme(primaryCol, e.target.value);
                  }}
                />
              </label>
              <input name="saas_hub_page_text_3"
                type="text"
                aria-label="إيموجي الشعار"
                maxLength={4}
                value={logoEmoji}
                onChange={(e) => setLogoEmoji(e.target.value)}
                className="h-10 px-2 bg-white border border-gray-200 rounded-xl text-center text-lg"
                title="إيموجي الشعار"
              />
              <div className="flex items-center gap-1">
                <label className="btn btn-secondary btn-sm flex-1 cursor-pointer">
                  {uploadingLogo ? '...' : '🖼️ الشعار'}
                  <input name="saas_hub_page_file_4" type="file" accept="image/*" onChange={handleLogoUpload} className="hidden" />
                </label>
                {logoUrl && (
                  <button
                    type="button"
                    onClick={() => setLogoUrl('')}
                    className="btn btn-danger btn-icon-sm"
                  >
                    ✕
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="hub-name-ar" className="font-bold text-gray-700 block mb-1">اسم المنشأة (عربي) *</label>
                <input
                  id="hub-name-ar"
                  type="text"
                  required
                  value={nameAr}
                  onChange={(e) => setNameAr(e.target.value)}
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
              </div>
              <div>
                <label htmlFor="hub-name-en" className="font-bold text-gray-700 block mb-1">اسم المنشأة (English)</label>
                <input
                  id="hub-name-en"
                  type="text"
                  dir="ltr"
                  value={nameEn}
                  onChange={(e) => setNameEn(e.target.value)}
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-semibold"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="hub-biz-type" className="font-bold text-gray-700 block mb-1">نوع النشاط</label>
                <select
                  id="hub-biz-type"
                  value={businessType}
                  onChange={(e) => {
                    const nextType = e.target.value;
                    setBusinessType(nextType);
                    if (/حلوي|مخبز|تجزئة|بقالة/.test(nextType)) {
                      setDisableTables(true);
                    }
                  }}
                  className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                >
                  {BUSINESS_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="hub-vat-num" className="font-bold text-gray-700 block mb-1">الرقم الضريبي ZATCA</label>
                <input
                  id="hub-vat-num"
                  type="text"
                  inputMode="numeric"
                  placeholder="3XXXXXXXXXXXXX3"
                  dir="ltr"
                  value={vatNumber}
                  onChange={(e) => setVatNumber(e.target.value)}
                  aria-describedby="hub-vat-help"
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono font-bold"
                />
                {currencyCode === 'SAR' && (
                  <p
                    id="hub-vat-help"
                    className={`mt-1 text-[11px] font-bold ${
                      isValidSaudiVat(vatNumber) ? 'text-emerald-700' : 'text-amber-800'
                    }`}
                  >
                    {isValidSaudiVat(vatNumber)
                      ? '✓ رقم ضريبي بصيغة صحيحة'
                      : `15 رقمًا تبدأ وتنتهي بـ 3 (المدخل ${normalizeTaxDigits(vatNumber).length}). بدونه يُطبع «إيصال بيع» بلا رمز ضريبي.`}
                  </p>
                )}
              </div>
              <div>
                <label htmlFor="hub-cr-num" className="font-bold text-gray-700 block mb-1">السجل التجاري CR</label>
                <input
                  id="hub-cr-num"
                  type="text"
                  maxLength={15}
                  dir="ltr"
                  value={crNumber}
                  onChange={(e) => setCrNumber(e.target.value)}
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono font-bold"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label htmlFor="hub-currency" className="font-bold text-gray-700 block mb-1">العملة</label>
                <select
                  id="hub-currency"
                  value={currencyCode}
                  onChange={(e) => {
                    const next = e.target.value as CurrencyCode;
                    setCurrencyCode(next);
                    const defVat = SUPPORTED_CURRENCIES.find((c) => c.code === next)?.defaultVat ?? 0;
                    setVatRate(String(defVat));
                    setVatMode((prev) => (defVat === 0 ? 'none' : prev === 'none' ? 'exclusive' : prev));
                  }}
                  className="w-full h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                >
                  {SUPPORTED_CURRENCIES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.flag} {c.nameAr}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="hub-vat-mode" className="font-bold text-gray-700 block mb-1">نظام الضريبة</label>
                <select
                  id="hub-vat-mode"
                  value={vatMode}
                  onChange={(e) => setVatMode(e.target.value as VatMode)}
                  className="w-full h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                >
                  <option value="exclusive">تُضاف فوق السعر</option>
                  <option value="inclusive">مشمولة في السعر</option>
                  <option value="none">بدون ضريبة (0%)</option>
                </select>
              </div>
              <div>
                <label htmlFor="hub-vat-rate" className="font-bold text-gray-700 block mb-1">نسبة الضريبة %</label>
                <input
                  id="hub-vat-rate"
                  type="number"
                  min="0"
                  max="30"
                  step="any"
                  dir="ltr"
                  value={vatRate}
                  onChange={(e) => setVatRate(e.target.value)}
                  className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-extrabold"
                />
              </div>
            {!disableTables && (
              <div>
                <label htmlFor="hub-tables" className="font-bold text-gray-700 block mb-1">
                  عدد الطاولات
                </label>
                <input
                  id="hub-tables"
                  type="number"
                  min="1"
                  max="200"
                  dir="ltr"
                  value={tableCount}
                  onChange={(e) => setTableCount(e.target.value)}
                  className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-extrabold"
                />
              </div>
            )}
            </div>

            {/* Sweets Shop / Direct Counter Operation Mode Toggles */}
            <div className="rounded-2xl bg-forest-soft/50 border border-forest/20 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-extrabold text-forest text-xs">
                    🧁 وضع التشغيل (محل حلويات / بيع مباشر)
                  </p>
                  <p className="text-[11px] text-gray-600">
                    خصّص شاشة الكاشير ومنيو الزبون لطبيعة نشاطك بضغطة زر
                  </p>
                </div>
                {canEditBrand && activeBranch && (
                  <button
                    type="button"
                    disabled={seedingSweets}
                    onClick={() => {
                      openConfirm({
                        title: 'تحميل نموذج أصناف ومواد خام محل حلويات؟',
                        message:
                          'سيتم إضافة أصناف حلويات (كنافة، بسبوسة، بقلاوة، بوكس كرواسون، تشيز كيك) ومواد خام ووصفات بالجرام دون حذف أي بيانات موجودة حالياً.',
                        confirmLabel: '🍰 تحميل النموذج الآن',
                        onConfirm: async () => {
                          setSeedingSweets(true);
                          try {
                            const res = await seedSweetsStarterCatalog({
                              tenantId: activeTenant.id,
                              branchId: activeBranch.id,
                            });
                            await loadCatalog(activeTenant.id, activeBranch.id);
                            await refreshStats();
                            showToast(
                              `🍰 تمت إضافة ${res.productsAdded} صنف و${res.materialsAdded} مادة خام و${res.recipesAdded} وصفة حلويات بنجاح`,
                              'forest'
                            );
                          } catch (err) {
                            showToast(
                              err instanceof Error ? err.message : 'تعذر تحميل نموذج الحلويات',
                              'rose'
                            );
                          } finally {
                            setSeedingSweets(false);
                          }
                        },
                      });
                    }}
                    className="btn btn-secondary btn-sm !h-8"
                  >
                    {seedingSweets ? '⏳ جاري التحميل...' : '🍰 تحميل نموذج أصناف حلويات'}
                  </button>
                )}
              </div>

              <label className="flex items-start gap-2.5 cursor-pointer bg-white rounded-xl p-2.5 border border-gray-200">
                <input name="saas_hub_page_checkbox_5"
                  type="checkbox"
                  checked={disableTables}
                  onChange={(e) => setDisableTables(e.target.checked)}
                  className="w-4 h-4 mt-0.5 accent-forest rounded shrink-0"
                />
                <div className="text-xs leading-snug">
                  <span className="font-extrabold text-gray-900 block">
                    إخفاء الطاولات وقسم «المحلي» (وضع محل حلويات / استلام مباشر)
                  </span>
                  <span className="text-[11px] text-gray-500">
                    يُزيل خيارات الطاولات ونداء النادل من الكاشير ومنيو الزبون ليكون البيع أسرع وأبسط على الآيباد.
                  </span>
                </div>
              </label>

              <label className="flex items-start gap-2.5 cursor-pointer bg-white rounded-xl p-2.5 border border-gray-200">
                <input name="saas_hub_page_checkbox_6"
                  type="checkbox"
                  checked={autoPrintPrepTicket}
                  onChange={(e) => setAutoPrintPrepTicket(e.target.checked)}
                  className="w-4 h-4 mt-0.5 accent-forest rounded shrink-0"
                />
                <div className="text-xs leading-snug">
                  <span className="font-extrabold text-gray-900 block">
                    تفعيل طباعة «تذكرة التحضير» بجانب فاتورة العميل
                  </span>
                  <span className="text-[11px] text-gray-500">
                    يبرز طباعة فاتورة التحضير مباشرة بعد كل عملية بيع (مثالي للمحلات بدون شاشة منفصلة لفريق التحضير).
                  </span>
                </div>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input name="saas_hub_page_text_7"
                type="text"
                aria-label="العنوان أو الفرع"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="العنوان / الفرع"
                className="h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-semibold"
              />
              <input name="saas_hub_page_text_8"
                type="text"
                aria-label="رقم التواصل"
                dir="ltr"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="رقم التواصل 05..."
                className="h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono font-semibold"
              />
            </div>

            <input name="saas_hub_page_text_9"
              type="text"
              aria-label="رسالة تذييل الفاتورة الحرارية"
              value={footerNote}
              onChange={(e) => setFooterNote(e.target.value)}
              placeholder="رسالة تذييل الفاتورة الحرارية..."
              className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-semibold"
            />

            {/* Instant POS Mini-Preview */}
            <div className="bg-stoneBg rounded-2xl p-3.5 border border-gray-200 space-y-2">
              <span className="text-[11px] font-extrabold text-gray-600 block">
                🖥️ معاينة حية لألوان شاشة الكاشير والأزرار:
              </span>
              <div className="flex flex-wrap items-center justify-between gap-2 bg-white rounded-xl p-2.5 border border-gray-200">
                <div className="flex items-center gap-2">
                  <span
                    className="w-8 h-8 rounded-xl text-white flex items-center justify-center text-sm font-extrabold"
                    style={{ backgroundColor: primaryCol }}
                  >
                    {logoEmoji || '🌿'}
                  </span>
                  <div>
                    <p className="font-extrabold text-gray-900">{nameAr || activeTenant.name_ar}</p>
                    <p className="text-[10px] text-gray-500">{businessType}</p>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <span
                    className="px-3 py-1.5 rounded-xl text-white font-extrabold text-[11px]"
                    style={{ backgroundColor: primaryCol }}
                  >
                    ✅ إتمام البيع
                  </span>
                </div>
              </div>
            </div>
            </fieldset>
          </form>

          {/* Live Thermal ZATCA Preview (5 cols) */}
          <div className="lg:col-span-5 bg-white rounded-2xl p-5 border border-gray-200 space-y-3 text-center text-xs">
            <p className="font-extrabold text-gray-700">معاينة الفاتورة ورمزها الضريبي</p>
            <div className="max-w-xs mx-auto bg-white border border-dashed border-gray-300 rounded-2xl p-4 space-y-2.5">
              <div
                className="w-12 h-12 rounded-xl text-white mx-auto flex items-center justify-center text-2xl overflow-hidden"
                style={{ backgroundColor: primaryCol }}
              >
                {logoUrl ? <img src={logoUrl} alt="logo" className="w-full h-full object-cover" /> : logoEmoji}
              </div>
              <h3 className="font-extrabold text-base text-gray-900">{nameAr || 'اسم المنشأة'}</h3>
              <p className="text-[11px] text-gray-500">
                {[address, vatNumber ? `الضريبي: ${vatNumber}` : ''].filter(Boolean).join(' • ')}
              </p>
              <div className="border-y border-dashed border-gray-300 py-2 text-[11px] space-y-1">
                <div className="flex justify-between">
                  <span>بقلاوة فستق ملكي × 1</span>
                  <strong>{fmtDraft(35)}</strong>
                </div>
                <div className="flex justify-between text-gray-500">
                  <span>الضريبة ({vatMode === 'none' ? '0%' : `${safePreviewVatRate}%`})</span>
                  <span>{fmtDraft(sampleVatAmt)}</span>
                </div>
                <div className="flex justify-between font-extrabold text-gray-900 pt-1 border-t border-gray-100">
                  <span>الإجمالي المستحق</span>
                  <span>{fmtDraft(sampleTotal)}</span>
                </div>
              </div>
              {zatcaQrUrl && getTaxQrVatNumber({ vat_number: vatNumber, currency_code: currencyCode }) && (
                <img
                  src={zatcaQrUrl}
                  alt="ZATCA TLV QR"
                  className="w-24 h-24 mx-auto rounded-lg border border-gray-100"
                />
              )}
              <p className="text-[11px] font-bold text-gray-700">{footerNote || 'شكراً لزيارتكم!'}</p>
            </div>
            <button
              type="button"
              onClick={() => {
                if (!navigator.clipboard?.writeText) {
                  showToast('⚠️ المتصفح لا يدعم النسخ التلقائي هنا', 'amber');
                  return;
                }
                void navigator.clipboard
                  .writeText(sampleTlvBase64)
                  .then(() => showToast('📋 تم نسخ كود ZATCA TLV Base64', 'forest'))
                  .catch(() => showToast('⚠️ تعذر نسخ كود ZATCA', 'amber'));
              }}
              className="btn btn-soft btn-sm mx-auto"
            >
              📋 نسخ كود ZATCA TLV Base64
            </button>
          </div>
        </div>
      )}

      {/* TAB 2: Categories Manager */}
      {tab === 'categories' && (
        <div className="bg-white rounded-2xl border border-gray-200 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-extrabold text-base text-gray-900">أقسام المنيو ({categories.length})</h2>
            <button type="button" onClick={() => openCatModal(null)} className="btn btn-primary btn-sm">
              + إضافة قسم
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {categories.map((cat, idx) => (
              <div
                key={cat.id}
                className={`bg-stoneBg rounded-2xl p-3.5 border border-gray-200 flex items-center justify-between gap-2 text-xs ${
                  !cat.active ? 'opacity-60' : ''
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="text-2xl shrink-0">{cat.emoji}</span>
                  <div className="min-w-0">
                    <p className="font-extrabold text-gray-900 truncate">{cat.name_ar}</p>
                    <p className="text-[11px] text-gray-500 truncate">
                      {cat.name_en} • {cat.active ? '✓ نشط' : 'مخفي'}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={idx === 0 || busyIds.has(`cat-${cat.id}`)}
                    onClick={() =>
                      void runBusy(
                        `cat-${cat.id}`,
                        () => moveCategoryOrder(cat.id, 'up'),
                        'تعذر تعديل ترتيب القسم'
                      )
                    }
                    className="btn btn-ghost btn-icon-sm disabled:opacity-30"
                    title="تحريك لأعلى"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    disabled={idx === categories.length - 1 || busyIds.has(`cat-${cat.id}`)}
                    onClick={() =>
                      void runBusy(
                        `cat-${cat.id}`,
                        () => moveCategoryOrder(cat.id, 'down'),
                        'تعذر تعديل ترتيب القسم'
                      )
                    }
                    className="btn btn-ghost btn-icon-sm disabled:opacity-30"
                    title="تحريك لأسفل"
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    disabled={busyIds.has(`cat-${cat.id}`)}
                    onClick={() =>
                      void runBusy(
                        `cat-${cat.id}`,
                        async () => {
                          await saveCategory({
                            id: cat.id,
                            tenantId: cat.tenant_id,
                            name_ar: cat.name_ar,
                            name_en: cat.name_en,
                            emoji: cat.emoji,
                            sort_order: cat.sort_order,
                            active: !cat.active,
                          });
                        },
                        'تعذر تحديث حالة القسم'
                      )
                    }
                    className="btn btn-soft btn-icon-sm"
                    title={cat.active ? 'إخفاء القسم مؤقتاً' : 'تفعيل القسم'}
                  >
                    {cat.active ? '👁️' : '🚫'}
                  </button>
                  <button type="button" onClick={() => openCatModal(cat)} className="btn btn-secondary btn-sm">
                    تعديل
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const prodCount = products.filter((p) => p.category_id === cat.id).length;
                      openConfirm({
                        title: 'حذف قسم',
                        message:
                          prodCount > 0
                            ? `تنبيه: يحتوي قسم «${cat.name_ar}» على ${prodCount} صنف سيتم حذفها أيضاً. هل تريد المتابعة؟`
                            : `هل تريد حذف قسم «${cat.name_ar}»؟`,
                        danger: true,
                        onConfirm: async () => {
                          await deleteCategory(cat.id, activeTenant.id);
                          showToast('🗑️ تم حذف القسم', 'amber');
                        },
                      });
                    }}
                    className="btn btn-danger btn-icon-sm"
                  >
                    🗑️
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 3: Products Catalog */}
      {tab === 'products' && prodModalOpen && (
        <ProductFormModal
          open
          inline
          onClose={() => {
            setProdModalOpen(false);
            setEditingProduct(null);
          }}
          product={editingProduct}
        />
      )}
      {tab === 'products' && !prodModalOpen && (
        <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
          <div className="p-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 flex-1">
              <h2 className="font-extrabold text-base text-gray-900 ml-2">
                قائمة الأصناف ({filteredProducts.length}/{products.length})
              </h2>
              <input name="saas_hub_page_text_10"
                type="text"
                value={prodSearch}
                onChange={(e) => {
                  setProdSearch(e.target.value);
                  setProdPage(1);
                }}
                placeholder="بحث بالاسم أو الباركود..."
                className="w-48 h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold"
              />
              <select name="saas_hub_page_select_11"
                value={prodCatFilter}
                onChange={(e) => {
                  setProdCatFilter(e.target.value);
                  setProdPage(1);
                }}
                className="h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold"
              >
                <option value="ALL">كل الأقسام</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.emoji} {c.name_ar}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={() => {
                setEditingProduct(null);
                setProdModalOpen(true);
              }}
              className="btn btn-primary btn-sm"
            >
              + إضافة صنف جديد
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="bg-stoneBg text-gray-600 text-xs font-extrabold border-b border-gray-200">
                  <th className="py-3 px-4">الصنف</th>
                  <th className="py-3 px-3">القسم</th>
                  <th className="py-3 px-3">السعر</th>
                  <th className="py-3 px-3">التكلفة</th>
                  <th className="py-3 px-3 text-center">الحالة</th>
                  <th className="py-3 px-4 text-center">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 text-xs sm:text-sm">
                {pagedProducts.map((p) => {
                  const cat = categories.find((c) => c.id === p.category_id);
                  return (
                    <tr key={p.id} className="hover:bg-stoneBg/60">
                      <td className="py-3 px-4 font-extrabold text-gray-900 whitespace-nowrap">
                        {p.emoji} {p.name_ar}
                      </td>
                      <td className="py-3 px-3 text-xs text-gray-500 whitespace-nowrap">
                        {cat?.name_ar || '-'}
                      </td>
                      <td className="py-3 px-3 font-extrabold text-forest whitespace-nowrap">
                        {fmtSaved(p.price)}
                      </td>
                      <td className="py-3 px-3 font-bold text-amber-700 whitespace-nowrap">
                        {fmtSaved(p.cost)}
                      </td>
                      <td className="py-3 px-3 text-center whitespace-nowrap">
                        <button
                          type="button"
                          disabled={busyIds.has(`prod-${p.id}`)}
                          onClick={() =>
                            void runBusy(
                              `prod-${p.id}`,
                              async () => {
                                await toggleProductAvailability(p.id);
                              },
                              'تعذر تحديث توفر الصنف'
                            )
                          }
                          className={`px-2.5 py-1 rounded-full text-[10px] font-extrabold border ${
                            p.available
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : 'bg-rose-50 text-rose-700 border-rose-200'
                          }`}
                          title="اضغط لتبديل التوفر فوراً"
                        >
                          {p.available ? '✓ متوفر' : '🚫 متوقف'}
                        </button>
                      </td>
                      <td className="py-3 px-4 text-center whitespace-nowrap">
                        <div className="tbl-actions">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingProduct(p);
                              setProdModalOpen(true);
                            }}
                            className="btn btn-secondary btn-sm"
                          >
                            تعديل
                          </button>
                          <button
                            type="button"
                            disabled={busyIds.has(`prod-${p.id}`)}
                            onClick={() =>
                              void runBusy(
                                `prod-${p.id}`,
                                async () => {
                                  const res = await duplicateProduct(
                                    p.id,
                                    isSuperAdmin ? undefined : maxProductsLimit
                                  );
                                  if (res.ok) {
                                    showToast(`📋 تم نسخ الصنف: ${res.product?.name_ar}`, 'forest');
                                  } else if (
                                    !isSuperAdmin &&
                                    res.error?.includes('الحد الأقصى')
                                  ) {
                                    openQuotaLockedModal('الأصناف', products.length, maxProductsLimit);
                                  } else {
                                    showToast(res.error || 'تعذر نسخ الصنف', 'rose');
                                  }
                                },
                                'تعذر نسخ الصنف'
                              )
                            }
                            className="btn btn-soft btn-sm"
                            title="نسخ الصنف مع الوصفة والإضافات"
                          >
                            📋 نسخ
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              openConfirm({
                                title: 'حذف الصنف',
                                message: `هل تريد حذف «${p.name_ar}»؟`,
                                danger: true,
                                onConfirm: async () => {
                                  await deleteProduct(p.id, activeTenant.id);
                                  showToast('🗑️ تم حذف الصنف', 'amber');
                                },
                              })
                            }
                            className="btn btn-danger btn-sm"
                          >
                            حذف
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <PaginationBar page={prodPage} totalItems={filteredProducts.length} onPageChange={setProdPage} />
        </div>
      )}

      {/* Category Modal */}
      <Modal
        open={catModalOpen}
        onClose={() => setCatModalOpen(false)}
        title={editingCat ? 'تعديل القسم' : 'إضافة قسم جديد'}
        maxWidthClass="max-w-sm"
      >
        <form onSubmit={handleSaveCat} className="space-y-3 text-xs">
          <div>
            <label className="font-bold text-gray-700 block mb-1">اسم القسم (عربي) *</label>
            <input name="saas_hub_page_text_12"
              type="text"
              required
              value={catNameAr}
              onChange={(e) => setCatNameAr(e.target.value)}
              className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
            />
          </div>
          <div>
            <label className="font-bold text-gray-700 block mb-1">الاسم (English)</label>
            <input name="saas_hub_page_text_13"
              type="text"
              dir="ltr"
              value={catNameEn}
              onChange={(e) => setCatNameEn(e.target.value)}
              className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="font-bold text-gray-700 block mb-1">الإيموجي</label>
              <input name="saas_hub_page_text_14"
                type="text"
                maxLength={4}
                value={catEmoji}
                onChange={(e) => setCatEmoji(e.target.value)}
                className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl text-center"
              />
            </div>
            <div>
              <label className="font-bold text-gray-700 block mb-1">الترتيب</label>
              <input name="saas_hub_page_number_15"
                type="number"
                min="1"
                dir="ltr"
                value={catSort}
                onChange={(e) => setCatSort(e.target.value)}
                className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
              />
            </div>
          </div>
          <label className="flex items-center gap-2 cursor-pointer">
            <input name="saas_hub_page_checkbox_16" type="checkbox" checked={catActive} onChange={(e) => setCatActive(e.target.checked)} />
            <span className="font-bold">قسم نشط ويظهر للزبائن</span>
          </label>
          <div className="flex items-center gap-2 pt-2">
            <button type="submit" disabled={savingCat} className="btn btn-primary btn-md flex-1">
              {savingCat ? '⏳ جاري الحفظ...' : '💾 حفظ'}
            </button>
            <button type="button" onClick={() => setCatModalOpen(false)} className="btn btn-ghost btn-md">
              إلغاء
            </button>
          </div>
        </form>
      </Modal>

      <MenuDesignerModal open={menuDesignerOpen} onClose={() => setMenuDesignerOpen(false)} />
    </div>
  );
}

export default SaasHubPage;
