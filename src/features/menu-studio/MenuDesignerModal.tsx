import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Modal } from '../../components/ui';
import {
  getDefaultMenuDesignConfig,
  type DeliveryZone,
  type DeliveryZonesConfig,
  type MenuDesignConfig,
} from '../../contracts/types';
import { db, writeWithOutbox } from '../../db/dexie';
import { generateUuidV4 } from '../../services/crypto';
import { getDefaultDeliveryConfig } from '../../services/deliveryZones';
import { deleteTenantAssetImage, uploadTenantAssetImage } from '../../services/imageCompressor';
import { formatMoney } from '../../services/mathEngine';
import { useAuthStore } from '../../stores/authStore';
import { useCatalogStore } from '../../stores/catalogStore';
import { useSyncStore } from '../../stores/syncStore';
import { useUiStore } from '../../stores/uiStore';

const GOOGLE_FONT_URLS: Record<string, string> = {
  cairo: 'https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&display=swap',
  tajawal: 'https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700;800&display=swap',
  almarai: 'https://fonts.googleapis.com/css2?family=Almarai:wght@400;700;800&display=swap',
  amiri: 'https://fonts.googleapis.com/css2?family=Amiri:wght@400;700&display=swap',
};

const FONT_STYLE_MAP: Record<string, string> = {
  cairo: "'Cairo', 'Segoe UI', Tahoma, sans-serif",
  tajawal: "'Tajawal', 'Cairo', 'Segoe UI', Tahoma, sans-serif",
  almarai: "'Almarai', 'Cairo', 'Segoe UI', Tahoma, sans-serif",
  amiri: "'Amiri', Georgia, serif",
};

function safeCssColor(val: string | undefined, fallback: string): string {
  const s = String(val || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s;
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  }
  return fallback;
}

interface MenuDesignerModalProps {
  open: boolean;
  onClose: () => void;
  inline?: boolean;
}

type StudioTab = 'appearance' | 'layout' | 'content' | 'delivery';

export function MenuDesignerModal({ open, onClose, inline = false }: MenuDesignerModalProps) {
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const activeBranch = useAuthStore((s) => s.activeBranch);
  const activeStaff = useAuthStore((s) => s.activeStaff);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const reloadPlanMatrixAndTenants = useAuthStore((s) => s.reloadPlanMatrixAndTenants);
  const categories = useCatalogStore((s) => s.categories);
  const products = useCatalogStore((s) => s.products);
  const loadedTenantId = useCatalogStore((s) => s.loadedTenantId);
  const loadCatalog = useCatalogStore((s) => s.loadCatalog);
  const refreshStats = useSyncStore((s) => s.refreshStats);
  const showToast = useUiStore((s) => s.showToast);

  const [tab, setTab] = useState<StudioTab>('appearance');
  const [draft, setDraft] = useState<MenuDesignConfig>(getDefaultMenuDesignConfig());
  const [uploadingCover, setUploadingCover] = useState(false);
  const [saving, setSaving] = useState(false);
  const [featuredSearch, setFeaturedSearch] = useState('');
  const wasOpenRef = useRef(false);
  const sessionRef = useRef<{ open: boolean; tenantId: string | null }>({ open: false, tenantId: null });

  useEffect(() => {
    sessionRef.current = { open, tenantId: activeTenant?.id ?? null };
  }, [open, activeTenant?.id]);

  // Dynamically load selected Google Font in studio preview so non-Cairo choices render accurately
  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const fam = draft.fontFamily || 'cairo';
    if (fam === 'cairo') return;
    const href = GOOGLE_FONT_URLS[fam];
    if (!href) return;
    const linkId = `nuzum-gfont-${fam}`;
    if (document.getElementById(linkId)) return;
    const link = document.createElement('link');
    link.id = linkId;
    link.rel = 'stylesheet';
    link.href = href;
    document.head.appendChild(link);
  }, [open, draft.fontFamily]);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current || !activeTenant) return;
    wasOpenRef.current = true;
    setTab('appearance');
    setFeaturedSearch('');
    setDraft({
      ...getDefaultMenuDesignConfig(activeTenant.primary_color, activeTenant.accent_color),
      ...(activeTenant.menu_design || {}),
    });
    if (loadedTenantId !== activeTenant.id || categories.length === 0) {
      void loadCatalog(activeTenant.id, activeBranch?.id ?? null);
    }
  }, [open, activeTenant, activeBranch?.id, loadedTenantId, categories.length, loadCatalog]);

  if (!activeTenant) return null;

  const updateField = <K extends keyof MenuDesignConfig>(key: K, val: MenuDesignConfig[K]) => {
    setDraft((prev) => ({ ...prev, [key]: val }));
  };

  const applyPresetTemplate = (preset: 'burger' | 'cafe' | 'fine' | 'fast') => {
    const presets: Record<typeof preset, Partial<MenuDesignConfig>> = {
      burger: {
        themePreset: 'luxury-dark',
        layout: 'hero-photo',
        categoryStyle: 'icon-circles',
        showStoriesBar: true,
        headerStyle: draft.coverImage ? 'cover' : 'gradient',
        fontFamily: 'cairo',
        cornerStyle: 'balanced',
        priceStyle: 'pill',
        cardStyle: 'elevated',
        useCustomColors: true,
        customPrimary: '#1E293B',
        customAccent: '#EA580C',
      },
      cafe: {
        themePreset: 'warm-cafe',
        layout: 'cards',
        categoryStyle: 'underline',
        headerStyle: draft.coverImage ? 'cover' : 'gradient',
        fontFamily: 'tajawal',
        cornerStyle: 'rounded',
        priceStyle: 'clean',
        cardStyle: 'bordered',
        useCustomColors: true,
        customPrimary: '#7C2D12',
        customAccent: '#D97706',
      },
      fine: {
        themePreset: 'modern-light',
        layout: 'editorial',
        categoryStyle: 'underline',
        showStoriesBar: false,
        headerStyle: 'clean',
        fontFamily: 'amiri',
        fontScale: 'large',
        cornerStyle: 'sharp',
        priceStyle: 'clean',
        cardStyle: 'flat',
        useCustomColors: true,
        customPrimary: '#1E3A5F',
        customAccent: '#B45309',
      },
      fast: {
        themePreset: 'minimal-editorial',
        layout: 'grid',
        categoryStyle: 'pills',
        headerStyle: 'gradient',
        fontFamily: 'almarai',
        cornerStyle: 'rounded',
        priceStyle: 'pill',
        cardStyle: 'bordered',
        useCustomColors: false,
      },
    };
    setDraft((prev) => ({ ...prev, customBgColor: '', ...presets[preset] }));
    showToast('✨ تم تطبيق القالب على المعاينة — اضغط حفظ لتثبيته للزبائن', 'forest');
  };

  const handleCoverUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || uploadingCover) return;
    if (!isSuperAdmin && activeStaff?.role !== 'owner') {
      showToast('⚠️ رفع صورة غلاف المنيو متاح لمالك المنشأة فقط', 'amber');
      return;
    }
    const targetTenantId = activeTenant.id;
    setUploadingCover(true);
    try {
      const res = await uploadTenantAssetImage(file, targetTenantId, 'cover');
      if (!sessionRef.current.open || sessionRef.current.tenantId !== targetTenantId) return;
      setDraft((prev) => ({ ...prev, coverImage: res.url, headerStyle: 'cover' }));
      showToast(`🖼️ تم ضغط الغلاف (${Math.round(res.byteSize / 1024)} KB WebP)`, 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'فشل رفع الغلاف', 'rose');
    } finally {
      setUploadingCover(false);
    }
  };

  const handleSave = async () => {
    if (saving || uploadingCover) return;
    if (!isSuperAdmin && activeStaff?.role !== 'owner') {
      showToast('⚠️ حفظ تصميم المنيو متاح لمالك المنشأة فقط', 'amber');
      return;
    }
    const rawMaps = (draft.mapsUrl || '').trim();
    let cleanMaps = '';
    if (rawMaps) {
      const candidateMaps =
        !/^https?:\/\//i.test(rawMaps) && /^[a-z0-9.-]+\.[a-z]{2,}/i.test(rawMaps)
          ? `https://${rawMaps}`
          : rawMaps;
      if (!/^https?:\/\//i.test(candidateMaps)) {
        showToast('⚠️ رابط الموقع (Google Maps) يجب أن يبدأ بـ https://', 'amber');
        return;
      }
      cleanMaps = candidateMaps;
    }

    const tid = activeTenant.id;
    setSaving(true);
    try {
      const validProductIds = new Set(products.filter((p) => p.tenant_id === tid).map((p) => p.id));
      const cleanFeatured =
        loadedTenantId === tid && validProductIds.size > 0
          ? (draft.featuredProductIds || []).filter((id) => validProductIds.has(id))
          : draft.featuredProductIds || [];
      const cleanIg = (draft.instagramHandle || '')
        .trim()
        .replace(/^https?:\/\/(?:www\.)?instagram\.com\//i, '')
        .replace(/^@+/, '')
        .replace(/[/?#].*$/, '');
      const cleanDraft: MenuDesignConfig = {
        ...draft,
        customBgColor: draft.useCustomColors ? draft.customBgColor : '',
        featuredProductIds: cleanFeatured,
        instagramHandle: cleanIg ? `@${cleanIg}` : '',
        mapsUrl: cleanMaps,
        whatsappNumber: (draft.whatsappNumber || '').trim(),
      };
      const nowIso = new Date().toISOString();
      // Always merge against fresh Dexie tenant & send narrow outboxPayload to preserve ZATCA ICV/PIH
      const freshTenant = (await db.tenants.get(tid)) || activeTenant;
      const prevCoverImage = freshTenant.menu_design?.coverImage || '';
      const updated = {
        ...freshTenant,
        menu_design: cleanDraft,
        updated_at: nowIso,
      };
      await writeWithOutbox({
        table: db.tenants,
        record: updated,
        tenantId: tid,
        entityType: 'tenant',
        outboxPayload: { id: tid, menu_design: cleanDraft, updated_at: nowIso },
      });
      if (prevCoverImage && prevCoverImage !== cleanDraft.coverImage) {
        void deleteTenantAssetImage(prevCoverImage, tid);
      }
      if (useAuthStore.getState().activeTenant?.id === tid) {
        useAuthStore.setState({ activeTenant: updated });
      }
      await reloadPlanMatrixAndTenants();
      await refreshStats();
      showToast('💾 تم حفظ تصميم المنيو وتفعيله لصفحة الزبون!', 'forest');
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ تصميم المنيو', 'rose');
    } finally {
      setSaving(false);
    }
  };

  const handlePrintPaperMenuA4 = () => {
    const win = window.open('', '_blank', 'width=960,height=800');
    if (!win) {
      showToast('يرجى السماح بالنوافذ المنبثقة لطباعة المنيو الورقي PDF', 'amber');
      return;
    }
    const esc = (s: string) =>
      String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    const primary = safeCssColor(
      draft.useCustomColors ? draft.customPrimary : activeTenant.primary_color,
      '#1E4D3B'
    );
    const accent = safeCssColor(
      draft.useCustomColors ? draft.customAccent : activeTenant.accent_color,
      '#D97706'
    );
    const fmt = (v: number) =>
      formatMoney(v, activeTenant.currency_code, activeTenant.currency_symbol);

    const tenantCategories = categories.filter((c) => c.tenant_id === activeTenant.id && c.active);
    const tenantProducts = products.filter((p) => p.tenant_id === activeTenant.id);
    const sectionsHtml = tenantCategories
      .map((cat) => {
        const items = tenantProducts.filter(
          (p) => p.category_id === cat.id && (p.available || draft.showSoldOutItems)
        );
        if (items.length === 0) return '';
        const rows = items
          .map(
            (p) => `
          <div class="item">
            <div class="item-head">
              <span class="item-title">${esc(p.emoji)} ${esc(p.name_ar)} ${p.name_en ? `<small>/ ${esc(p.name_en)}</small>` : ''}${!p.available ? ' <span class="soldout">نفد</span>' : ''}</span>
              <span class="dots"></span>
              <span class="price">${esc(fmt(p.price))}</span>
            </div>
            ${draft.showDescriptions && p.description ? `<div class="desc">${esc(p.description)}</div>` : ''}
          </div>`
          )
          .join('');
        return `<section class="cat"><h2>${esc(cat.emoji)} ${esc(cat.name_ar)} <small>${esc(cat.name_en)}</small></h2><div class="items">${rows}</div></section>`;
      })
      .filter(Boolean)
      .join('');

    const selectedFont = draft.fontFamily || 'cairo';
    const fontFamilyCss = FONT_STYLE_MAP[selectedFont] || FONT_STYLE_MAP.cairo;
    const fontLinksHtml = [
      `<link rel="stylesheet" href="${GOOGLE_FONT_URLS.cairo}" />`,
      selectedFont !== 'cairo' && GOOGLE_FONT_URLS[selectedFont]
        ? `<link rel="stylesheet" href="${GOOGLE_FONT_URLS[selectedFont]}" />`
        : '',
    ]
      .filter(Boolean)
      .join('\n');

    win.document.open();
    win.document.write(`<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<title>منيو ${esc(activeTenant.name_ar)}</title>
${fontLinksHtml}
<style>
  @page { size: A4 portrait; margin: 12mm; }
  body { font-family: ${fontFamilyCss}; color: #111827; margin: 0; padding: 12px; }
  .hero { text-align: center; border-bottom: 3px solid ${primary}; padding-bottom: 14px; margin-bottom: 18px; }
  .hero h1 { margin: 4px 0; color: ${primary}; font-size: 26px; }
  .hero p { margin: 2px 0; color: #4b5563; font-size: 13px; }
  .cat { margin-bottom: 18px; break-inside: avoid; }
  .cat h2 { font-size: 17px; color: ${primary}; border-right: 4px solid ${accent}; padding-right: 8px; margin: 0 0 10px; }
  .cat h2 small { color: #6b7280; font-weight: 600; font-size: 12px; margin-right: 6px; }
  .items { display: grid; grid-template-columns: 1fr 1fr; gap: 10px 18px; }
  .item-head { display: flex; align-items: baseline; gap: 6px; font-weight: 800; font-size: 13px; }
  .item-title small { color: #6b7280; font-weight: 600; font-size: 11px; }
  .dots { flex: 1; border-bottom: 1px dotted #cbd5e1; }
  .price { color: ${primary}; font-weight: 900; white-space: nowrap; }
  .desc { font-size: 11px; color: #6b7280; margin-top: 2px; }
  .soldout { display: inline-block; font-size: 10px; background: #fee2e2; color: #b91c1c; padding: 1px 6px; border-radius: 999px; margin-right: 4px; }
  .hero-logo { width: 58px; height: 58px; border-radius: 14px; object-fit: cover; margin: 0 auto 6px; display: block; }
  .foot { margin-top: 20px; padding-top: 10px; border-top: 1px solid #e5e7eb; text-align: center; font-size: 11px; color: #6b7280; }
  @media print { .no-print { display: none !important; } }
</style>
</head>
<body>
  <div class="no-print" style="text-align:center;margin-bottom:12px;">
    <button id="nuzum-print-paper-menu-btn" type="button" style="background:${primary};color:#fff;border:0;padding:8px 20px;border-radius:10px;font-weight:800;cursor:pointer;">🖨️ طباعة / حفظ كملف PDF (A4)</button>
  </div>
  <div class="hero">
    ${
      activeTenant.logo_url && /^(https?:|data:image\/)/i.test(activeTenant.logo_url.trim())
        ? `<img src="${esc(activeTenant.logo_url.trim())}" alt="${esc(activeTenant.name_ar)}" class="hero-logo" />`
        : `<div style="font-size:32px">${esc(activeTenant.logo_emoji || '🌿')}</div>`
    }
    <h1>${esc(activeTenant.name_ar)}</h1>
    ${draft.tagline ? `<p>${esc(draft.tagline)}</p>` : ''}
    <p>${[activeTenant.address, activeTenant.phone].filter(Boolean).map(esc).join(' • ')}</p>
  </div>
  ${sectionsHtml || '<p style="text-align:center;color:#9ca3af">لا توجد أصناف مفعّلة للطباعة</p>'}
  <div class="foot">
    ${[draft.workingHours ? `🕒 ${esc(draft.workingHours)}` : '', draft.wifiInfo ? `📶 Wi-Fi: ${esc(draft.wifiInfo)}` : '', activeTenant.footer_note ? esc(activeTenant.footer_note) : ''].filter(Boolean).join(' • ')}
  </div>
</body>
</html>`);
    win.document.close();
    // Bind via addEventListener (never inline onclick) so strict CSP `script-src 'self'` allows printing
    win.document.getElementById('nuzum-print-paper-menu-btn')?.addEventListener('click', () => {
      win.print();
    });
  };

  const innerContent = (
      <div className="space-y-4 text-xs">
        <div className="segmented-group w-full grid grid-cols-2 sm:grid-cols-4">
          <button
            type="button"
            onClick={() => setTab('appearance')}
            className={`segmented-item ${tab === 'appearance' ? 'is-active' : ''}`}
          >
            🎨 المظهر
          </button>
          <button
            type="button"
            onClick={() => setTab('layout')}
            className={`segmented-item ${tab === 'layout' ? 'is-active' : ''}`}
          >
            📐 التخطيط
          </button>
          <button
            type="button"
            onClick={() => setTab('content')}
            className={`segmented-item ${tab === 'content' ? 'is-active' : ''}`}
          >
            ℹ️ المحتوى
          </button>
          <button
            type="button"
            onClick={() => setTab('delivery')}
            className={`segmented-item ${tab === 'delivery' ? 'is-active' : ''}`}
          >
            🚚 التوصيل
          </button>
        </div>

        {tab === 'appearance' && (
          <div className="space-y-4 max-h-[55vh] overflow-y-auto pr-1">
            <div className="bg-forest-soft/60 rounded-2xl p-3 border border-forest/20 space-y-2">
              <p className="font-extrabold text-forest">⚡ قوالب معمل ومتاجر حلويات جاهزة بضغطة واحدة:</p>
              <div className="grid grid-cols-2 gap-1.5">
                <button type="button" onClick={() => applyPresetTemplate('burger')} className="btn btn-secondary btn-sm">
                  🧁 معمل حلويات عصري
                </button>
                <button type="button" onClick={() => applyPresetTemplate('cafe')} className="btn btn-secondary btn-sm">
                  🍮 كنافة ومخبوزات دافئة
                </button>
                <button type="button" onClick={() => applyPresetTemplate('fine')} className="btn btn-secondary btn-sm">
                  🥮 شرقي ملكي فاخر
                </button>
                <button type="button" onClick={() => applyPresetTemplate('fast')} className="btn btn-secondary btn-sm">
                  ⚡ متجر سريع وبسيط
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="font-extrabold text-gray-800 block">طابع الألوان العام:</label>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    ['modern-light', '🌿 عصري فاتح'],
                    ['warm-cafe', '☕ كافيه دافئ'],
                    ['luxury-dark', '🌙 فاخر داكن'],
                    ['minimal-editorial', '⚡ أبيض بسيط'],
                  ] as const
                ).map(([val, lbl]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => updateField('themePreset', val)}
                    className={`btn btn-sm ${draft.themePreset === val ? 'btn-primary' : 'btn-secondary'}`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="bg-stoneBg rounded-2xl p-3 border border-gray-200 space-y-2">
              <label className="flex items-center justify-between cursor-pointer">
                <span className="font-extrabold text-gray-800">🖌️ تفعيل ألوان مخصصة للمنيو</span>
                <input name="menu_designer_modal_checkbox_1"
                  type="checkbox"
                  checked={draft.useCustomColors}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setDraft((prev) => ({
                      ...prev,
                      useCustomColors: checked,
                      customBgColor: checked ? prev.customBgColor : '',
                    }));
                  }}
                />
              </label>
              {draft.useCustomColors && (
                <div className="grid grid-cols-3 gap-2">
                  <label className="bg-white rounded-xl p-2 border border-gray-200 flex items-center justify-between">
                    <span>الرئيسي</span>
                    <input name="menu_designer_modal_color_2"
                      type="color"
                      value={safeCssColor(draft.customPrimary, activeTenant.primary_color || '#1E4D3B')}
                      onChange={(e) => updateField('customPrimary', e.target.value)}
                    />
                  </label>
                  <label className="bg-white rounded-xl p-2 border border-gray-200 flex items-center justify-between">
                    <span>التمييز</span>
                    <input name="menu_designer_modal_color_3"
                      type="color"
                      value={safeCssColor(draft.customAccent, activeTenant.accent_color || '#D97706')}
                      onChange={(e) => updateField('customAccent', e.target.value)}
                    />
                  </label>
                  <label className="bg-white rounded-xl p-2 border border-gray-200 flex items-center justify-between">
                    <span>الخلفية</span>
                    <input name="menu_designer_modal_color_4"
                      type="color"
                      value={safeCssColor(draft.customBgColor, '#F6F7F4')}
                      onChange={(e) => updateField('customBgColor', e.target.value)}
                    />
                  </label>
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <label className="font-extrabold text-gray-800 block">صورة غلاف الهيدر (WebP {'< 60KB'}):</label>
              <div className="flex items-center gap-2">
                <label className={`btn btn-secondary btn-sm ${uploadingCover ? 'opacity-60 pointer-events-none' : 'cursor-pointer'}`}>
                  <span>{uploadingCover ? '⏳ جاري الضغط...' : '🖼️ رفع غلاف'}</span>
                  <input name="menu_designer_modal_file_5"
                    type="file"
                    accept="image/*"
                    disabled={uploadingCover}
                    onChange={handleCoverUpload}
                    className="hidden"
                  />
                </label>
                {draft.coverImage && (
                  <button
                    type="button"
                    onClick={() => setDraft((prev) => ({ ...prev, coverImage: '', headerStyle: 'gradient' }))}
                    className="btn btn-danger btn-sm"
                  >
                    إزالة الغلاف
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="md-header-style" className="font-bold text-gray-700 block mb-1">نمط الهيدر:</label>
                <select
                  id="md-header-style"
                  value={draft.headerStyle}
                  onChange={(e) => updateField('headerStyle', e.target.value as MenuDesignConfig['headerStyle'])}
                  className="w-full h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                >
                  <option value="gradient">تدرج لوني</option>
                  <option value="clean">لون صافي هادئ</option>
                  <option value="cover">صورة غلاف</option>
                </select>
              </div>
              <div>
                <label htmlFor="md-header-align" className="font-bold text-gray-700 block mb-1">محاذاة الهيدر:</label>
                <select
                  id="md-header-align"
                  value={draft.headerAlign}
                  onChange={(e) => updateField('headerAlign', e.target.value as MenuDesignConfig['headerAlign'])}
                  className="w-full h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                >
                  <option value="right">محاذاة لليمين</option>
                  <option value="center">توسيط الشعار والاسم</option>
                </select>
              </div>
              <div>
                <label htmlFor="md-logo-shape" className="font-bold text-gray-700 block mb-1">شكل الشعار:</label>
                <select
                  id="md-logo-shape"
                  value={draft.logoShape}
                  onChange={(e) => updateField('logoShape', e.target.value as MenuDesignConfig['logoShape'])}
                  className="w-full h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                >
                  <option value="rounded">مربع ناعم</option>
                  <option value="circle">دائري</option>
                  <option value="square">مربع كلاسيكي</option>
                </select>
              </div>
              <div>
                <label htmlFor="md-bg-pattern" className="font-bold text-gray-700 block mb-1">نقش الخلفية:</label>
                <select
                  id="md-bg-pattern"
                  value={draft.bgPattern}
                  onChange={(e) => updateField('bgPattern', e.target.value as MenuDesignConfig['bgPattern'])}
                  className="w-full h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                >
                  <option value="none">بدون نقش</option>
                  <option value="dots">نقاط ناعمة</option>
                  <option value="grid">شبكة خفيفة</option>
                </select>
              </div>
            </div>
          </div>
        )}

        {tab === 'layout' && (
          <div className="space-y-4 max-h-[55vh] overflow-y-auto pr-1">
            <div>
              <label className="font-extrabold text-gray-800 block mb-1.5">تخطيط البطاقات:</label>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    ['cards', '🃏 بطاقات متوازنة'],
                    ['hero-photo', '📸 صور واسعة 16:9'],
                    ['grid', '🔲 شبكة مدمجة'],
                    ['editorial', '📜 قائمة مطعم أنيقة'],
                    ['compact', '📋 قائمة سريعة'],
                  ] as const
                ).map(([v, l]) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => updateField('layout', v)}
                    className={`btn btn-sm ${draft.layout === v ? 'btn-primary' : 'btn-secondary'}`}
                  >
                    {l}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="md-menu-mode" className="font-bold text-gray-700 block mb-1">وضع المنيو:</label>
                <select
                  id="md-menu-mode"
                  value={draft.menuMode}
                  onChange={(e) => updateField('menuMode', e.target.value as 'ordering' | 'view-only')}
                  className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                >
                  <option value="ordering">🛒 استلام طلبات الزبائن</option>
                  <option value="view-only">📖 تصفح فقط (بدون سلة)</option>
                </select>
              </div>
              <div>
                <label htmlFor="md-font-family" className="font-bold text-gray-700 block mb-1">خط المنيو:</label>
                <select
                  id="md-font-family"
                  value={draft.fontFamily}
                  onChange={(e) => updateField('fontFamily', e.target.value as MenuDesignConfig['fontFamily'])}
                  className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                >
                  <option value="cairo">Cairo (عصري)</option>
                  <option value="tajawal">Tajawal (ناعم)</option>
                  <option value="almarai">Almarai (واضح)</option>
                  <option value="amiri">Amiri (كلاسيكي)</option>
                </select>
              </div>
              <div>
                <label htmlFor="md-font-scale" className="font-bold text-gray-700 block mb-1">حجم الخط:</label>
                <select
                  id="md-font-scale"
                  value={draft.fontScale}
                  onChange={(e) => updateField('fontScale', e.target.value as MenuDesignConfig['fontScale'])}
                  className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                >
                  <option value="normal">قياسي متوازن</option>
                  <option value="large">كبير ومريح للقراءة</option>
                </select>
              </div>
              <div>
                <label className="font-bold text-gray-700 block mb-1">نمط شريط الأقسام:</label>
                <select name="menu_designer_modal_select_6"
                  value={draft.categoryStyle}
                  onChange={(e) => updateField('categoryStyle', e.target.value as MenuDesignConfig['categoryStyle'])}
                  className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                >
                  <option value="pills">أزرار كبسولية</option>
                  <option value="icon-circles">أيقونات دائرية</option>
                  <option value="underline">تبويبات مسطرة</option>
                </select>
              </div>
              <div>
                <label className="font-bold text-gray-700 block mb-1">شكل بطاقة الصنف:</label>
                <select name="menu_designer_modal_select_7"
                  value={draft.cardStyle}
                  onChange={(e) => updateField('cardStyle', e.target.value as MenuDesignConfig['cardStyle'])}
                  className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                >
                  <option value="bordered">بإطار واضح</option>
                  <option value="elevated">بارز بظل ناعم</option>
                  <option value="flat">مسطح هادئ</option>
                </select>
              </div>
              <div>
                <label className="font-bold text-gray-700 block mb-1">زوايا البطاقات:</label>
                <select name="menu_designer_modal_select_8"
                  value={draft.cornerStyle}
                  onChange={(e) => updateField('cornerStyle', e.target.value as MenuDesignConfig['cornerStyle'])}
                  className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                >
                  <option value="rounded">دائرية ناعمة</option>
                  <option value="balanced">متوازنة</option>
                  <option value="sharp">حادة كلاسيكية</option>
                </select>
              </div>
              <div>
                <label className="font-bold text-gray-700 block mb-1">شارة السعر:</label>
                <select name="menu_designer_modal_select_9"
                  value={draft.priceStyle}
                  onChange={(e) => updateField('priceStyle', e.target.value as MenuDesignConfig['priceStyle'])}
                  className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                >
                  <option value="clean">نص نظيف</option>
                  <option value="pill">شارة ملونة</option>
                  <option value="accent">مميز بلون التمييز</option>
                </select>
              </div>
            </div>

            <div className="space-y-1.5 bg-stoneBg rounded-2xl p-3 border border-gray-200">
              <p className="font-extrabold text-gray-800 mb-1">عناصر الواجهة المعروضة للزبون:</p>
              {(
                [
                  ['showSearchBar', 'شريط البحث السريع'],
                  ['showImages', 'إظهار صور وأيقونات الأصناف'],
                  ['showDescriptions', 'إظهار وصف الأصناف'],
                  ['showCaloriesAndTags', 'السعرات الحرارية والحساسية'],
                  ['showStoriesBar', 'شريط القصص الدائري (Stories)'],
                  ['showPopularSection', 'قسم اختيارات الشيف'],
                  ['showWaiterButton', 'زر نداء المضيف'],
                  ['showLangSwitcher', 'زر تبديل اللغة (عربي / EN)'],
                  ['showActiveCouponsInMenu', 'شريط الكوبونات النشطة'],
                  ['showSoldOutItems', 'إظهار الأصناف غير المتوفرة كـ «نفد»'],
                ] as const
              ).map(([k, lbl]) => (
                <label key={k} className="flex items-center justify-between py-1 cursor-pointer">
                  <span className="font-bold text-gray-700">{lbl}</span>
                  <input name="menu_designer_modal_checkbox_10"
                    type="checkbox"
                    checked={Boolean(draft[k])}
                    onChange={(e) => updateField(k, e.target.checked)}
                  />
                </label>
              ))}
            </div>
          </div>
        )}

        {tab === 'content' && (
          <div className="space-y-3 max-h-[55vh] overflow-y-auto pr-1">
            <div>
              <label className="font-bold text-gray-700 block mb-1">العبارة التعريفية (Tagline):</label>
              <input name="menu_designer_modal_text_11"
                type="text"
                value={draft.tagline}
                onChange={(e) => updateField('tagline', e.target.value)}
                placeholder="مثال: قهوة مختصة محمصة يومياً"
                className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
              />
            </div>
            <div className="grid grid-cols-12 gap-2">
              <div className="col-span-8">
                <label className="font-bold text-gray-700 block mb-1">شريط الإعلان الترويجي:</label>
                <input name="menu_designer_modal_text_12"
                  type="text"
                  value={draft.promoText}
                  onChange={(e) => updateField('promoText', e.target.value)}
                  placeholder="مثال: خصم 15% على طلبات الغداء"
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
              </div>
              <div className="col-span-4">
                <label className="font-bold text-gray-700 block mb-1">لون الشريط:</label>
                <select name="menu_designer_modal_select_13"
                  value={draft.promoStyle}
                  onChange={(e) => updateField('promoStyle', e.target.value as MenuDesignConfig['promoStyle'])}
                  className="w-full h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                >
                  <option value="amber">ذهبي</option>
                  <option value="forest">أخضر</option>
                  <option value="slate">داكن</option>
                </select>
              </div>
            </div>
            <div>
              <label className="font-bold text-gray-700 block mb-1">عنوان قسم الأصناف المميزة:</label>
              <input name="menu_designer_modal_text_14"
                type="text"
                value={draft.featuredTitle}
                onChange={(e) => updateField('featuredTitle', e.target.value)}
                placeholder="🌟 اختيارات الشيف"
                className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="font-bold text-gray-700 block mb-1">شبكة Wi-Fi للزبائن:</label>
                <input name="menu_designer_modal_text_15"
                  type="text"
                  value={draft.wifiInfo}
                  onChange={(e) => updateField('wifiInfo', e.target.value)}
                  placeholder="AlAsalah_Guest / 123456"
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
              </div>
              <div>
                <label className="font-bold text-gray-700 block mb-1">ساعات العمل:</label>
                <input name="menu_designer_modal_text_16"
                  type="text"
                  value={draft.workingHours}
                  onChange={(e) => updateField('workingHours', e.target.value)}
                  placeholder="9 صباحاً — 1 منتصف الليل"
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="font-bold text-gray-700 block mb-1">حساب انستقرام:</label>
                <input name="menu_designer_modal_text_17"
                  type="text"
                  dir="ltr"
                  value={draft.instagramHandle}
                  onChange={(e) => updateField('instagramHandle', e.target.value)}
                  placeholder="@alasalah_cafe"
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono"
                />
              </div>
              <div>
                <label className="font-bold text-gray-700 block mb-1">رقم واتساب الطلبات:</label>
                <input name="menu_designer_modal_tel_18"
                  type="tel"
                  dir="ltr"
                  value={draft.whatsappNumber}
                  onChange={(e) => updateField('whatsappNumber', e.target.value)}
                  placeholder="9665xxxxxxxx"
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono"
                />
              </div>
            </div>
            <div>
              <label className="font-bold text-gray-700 block mb-1">رابط خرائط جوجل (Google Maps):</label>
              <input name="menu_designer_modal_url_19"
                type="url"
                dir="ltr"
                value={draft.mapsUrl}
                onChange={(e) => updateField('mapsUrl', e.target.value)}
                placeholder="https://maps.google.com/..."
                className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono"
              />
            </div>

            {products.length > 0 && (
              <div className="bg-stoneBg rounded-2xl p-3 border border-gray-200 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-extrabold text-gray-800">
                    🌟 اختيارات الشيف ({draft.featuredProductIds.length} محدد):
                  </p>
                  <input name="menu_designer_modal_text_20"
                    type="text"
                    value={featuredSearch}
                    onChange={(e) => setFeaturedSearch(e.target.value)}
                    placeholder="بحث..."
                    className="h-7 w-32 px-2 bg-white border border-gray-200 rounded-lg text-[11px] font-bold"
                  />
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto pr-1">
                  {products
                    .filter((p) => {
                      const q = featuredSearch.trim().toLowerCase();
                      if (!q) return true;
                      return (
                        p.name_ar.toLowerCase().includes(q) || p.name_en.toLowerCase().includes(q)
                      );
                    })
                    .map((p) => {
                      const active = draft.featuredProductIds.includes(p.id);
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            setDraft((prev) => ({
                              ...prev,
                              featuredProductIds: active
                                ? prev.featuredProductIds.filter((x) => x !== p.id)
                                : [...prev.featuredProductIds, p.id],
                            }));
                          }}
                          className={`btn btn-sm ${active ? 'btn-primary' : 'btn-secondary'}`}
                        >
                          {p.emoji} {p.name_ar}
                        </button>
                      );
                    })}
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'delivery' && (() => {
          const dCfg: DeliveryZonesConfig = draft.deliveryConfig ?? getDefaultDeliveryConfig();
          const updateDelivery = (patch: Partial<DeliveryZonesConfig>) => {
            setDraft((prev) => ({
              ...prev,
              deliveryConfig: {
                ...(prev.deliveryConfig ?? getDefaultDeliveryConfig()),
                ...patch,
              },
            }));
          };
          const updateZone = (zoneId: string, patch: Partial<DeliveryZone>) => {
            updateDelivery({
              zones: dCfg.zones.map((z) => (z.id === zoneId ? { ...z, ...patch } : z)),
            });
          };
          const addZone = (seed?: Partial<DeliveryZone>) => {
            updateDelivery({
              zones: [
                ...dCfg.zones,
                {
                  id: generateUuidV4(),
                  name_ar: seed?.name_ar || `حي جديد ${dCfg.zones.length + 1}`,
                  fee: seed?.fee ?? 12,
                  min_order: seed?.min_order ?? 30,
                  eta_minutes: seed?.eta_minutes ?? dCfg.default_eta_minutes,
                  active: true,
                },
              ],
            });
          };
          return (
            <div className="space-y-3.5 max-h-[55vh] overflow-y-auto pr-1">
              <div className="rounded-2xl bg-emerald-50 border border-emerald-200 p-3 space-y-2">
                <label className="flex items-center gap-2 cursor-pointer font-extrabold text-emerald-950">
                  <input name="menu_designer_modal_checkbox_21"
                    type="checkbox"
                    checked={dCfg.enabled}
                    onChange={(e) => updateDelivery({ enabled: e.target.checked })}
                    className="w-4 h-4 accent-forest rounded"
                  />
                  <span>🚚 تفعيل نظام التوصيل الذاتي بدون عمولات في منيو QR</span>
                </label>
                <p className="text-[11px] text-emerald-900">
                  يسمح للعميل باختيار حيه السكني ومعرفة رسوم التوصيل والوقت المتوقع والحد الأدنى للطلب وإدخال عنوانه مباشرة دون تطبيقات توصيل.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="deliv-free-thresh" className="block font-bold text-gray-700 mb-1">
                    حد التوصيل المجاني (0 = بدون)
                  </label>
                  <input
                    id="deliv-free-thresh"
                    type="number"
                    min="0"
                    dir="ltr"
                    value={dCfg.free_delivery_threshold}
                    onChange={(e) =>
                      updateDelivery({
                        free_delivery_threshold: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                    className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono font-bold"
                  />
                </div>
                <div>
                  <label htmlFor="deliv-eta" className="block font-bold text-gray-700 mb-1">
                    الوقت الافتراضي للتوصيل (دقيقة)
                  </label>
                  <input
                    id="deliv-eta"
                    type="number"
                    min="5"
                    dir="ltr"
                    value={dCfg.default_eta_minutes}
                    onChange={(e) =>
                      updateDelivery({
                        default_eta_minutes: Math.max(5, Number(e.target.value) || 35),
                      })
                    }
                    className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono font-bold"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-extrabold text-gray-800">
                  📍 نطاقات وأحياء التوصيل ({dCfg.zones.length}):
                </p>
                <div className="flex items-center gap-1.5">
                  {dCfg.zones.length === 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        updateDelivery({
                          enabled: true,
                          zones: [
                            { id: generateUuidV4(), name_ar: 'الأحياء القريبة (داخل 3 كم)', fee: 10, min_order: 25, eta_minutes: 25, active: true },
                            { id: generateUuidV4(), name_ar: 'الأحياء المتوسطة (3 - 7 كم)', fee: 15, min_order: 40, eta_minutes: 40, active: true },
                            { id: generateUuidV4(), name_ar: 'الأحياء البعيدة (7 - 12 كم)', fee: 22, min_order: 60, eta_minutes: 55, active: true },
                          ],
                        })
                      }
                      className="btn btn-soft btn-sm"
                    >
                      ✨ نطاقات جاهزة
                    </button>
                  )}
                  <button type="button" onClick={() => addZone()} className="btn btn-primary btn-sm">
                    ➕ إضافة حي
                  </button>
                </div>
              </div>

              {dCfg.zones.length === 0 ? (
                <div className="rounded-xl border border-dashed border-gray-300 p-5 text-center text-gray-500 font-bold">
                  أضف نطاقات التوصيل لتفعيل الطلب للتوصيل في منيو QR.
                </div>
              ) : (
                <div className="space-y-2">
                  {dCfg.zones.map((z) => (
                    <div
                      key={z.id}
                      className="bg-stoneBg rounded-xl p-2.5 border border-gray-200 space-y-2"
                    >
                      <div className="flex items-center gap-2">
                        <input name="menu_designer_modal_checkbox_22"
                          type="checkbox"
                          checked={z.active}
                          onChange={(e) => updateZone(z.id, { active: e.target.checked })}
                          className="w-4 h-4 accent-forest rounded"
                          aria-label={`تفعيل ${z.name_ar}`}
                        />
                        <input name="menu_designer_modal_text_23"
                          type="text"
                          value={z.name_ar}
                          onChange={(e) => updateZone(z.id, { name_ar: e.target.value })}
                          placeholder="اسم الحي / النطاق"
                          className="flex-1 h-8 px-2.5 bg-white border border-gray-200 rounded-lg font-bold"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            updateDelivery({ zones: dCfg.zones.filter((item) => item.id !== z.id) })
                          }
                          className="btn btn-danger btn-icon-sm !w-7 !h-7"
                          title="حذف النطاق"
                        >
                          ✕
                        </button>
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        <div>
                          <span className="block text-[10px] font-bold text-gray-500 mb-0.5">رسوم التوصيل</span>
                          <input name="menu_designer_modal_number_24"
                            type="number"
                            min="0"
                            step="any"
                            dir="ltr"
                            value={z.fee}
                            onChange={(e) =>
                              updateZone(z.id, { fee: Math.max(0, Number(e.target.value) || 0) })
                            }
                            className="w-full h-8 px-2 bg-white border border-gray-200 rounded-lg font-mono font-bold text-center"
                          />
                        </div>
                        <div>
                          <span className="block text-[10px] font-bold text-gray-500 mb-0.5">الحد الأدنى</span>
                          <input name="menu_designer_modal_number_25"
                            type="number"
                            min="0"
                            step="any"
                            dir="ltr"
                            value={z.min_order}
                            onChange={(e) =>
                              updateZone(z.id, { min_order: Math.max(0, Number(e.target.value) || 0) })
                            }
                            className="w-full h-8 px-2 bg-white border border-gray-200 rounded-lg font-mono font-bold text-center"
                          />
                        </div>
                        <div>
                          <span className="block text-[10px] font-bold text-gray-500 mb-0.5">الوقت (دقيقة)</span>
                          <input name="menu_designer_modal_number_26"
                            type="number"
                            min="5"
                            dir="ltr"
                            value={z.eta_minutes}
                            onChange={(e) =>
                              updateZone(z.id, {
                                eta_minutes: Math.max(5, Number(e.target.value) || 30),
                              })
                            }
                            className="w-full h-8 px-2 bg-white border border-gray-200 rounded-lg font-mono font-bold text-center"
                          />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })()}

        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-gray-200">
          <button
            type="button"
            disabled={saving || uploadingCover}
            onClick={() => void handleSave()}
            className="btn btn-primary btn-md flex-1"
          >
            {saving ? 'جاري الحفظ...' : uploadingCover ? '⏳ بانتظار رفع الغلاف...' : '💾 حفظ تصميم المنيو وتفعيله'}
          </button>
          <button
            type="button"
            onClick={handlePrintPaperMenuA4}
            className="btn btn-secondary btn-md"
            title="طباعة المنيو الورقي A4 أو تصديره كملف PDF"
          >
            🖨️ منيو A4 / PDF
          </button>
          <button
            type="button"
            onClick={() => setDraft(getDefaultMenuDesignConfig(activeTenant.primary_color, activeTenant.accent_color))}
            className="btn btn-ghost btn-md"
          >
            🔄 افتراضي
          </button>
        </div>
      </div>
  );

  if (inline) {
    return (
      <div className="bg-white rounded-2xl border border-gray-200 p-5 space-y-4">
        <div className="border-b border-gray-100 pb-3">
          <h2 className="text-base font-extrabold text-gray-900">🎨 استوديو تصميم منيو الزبون (QR)</h2>
          <p className="text-xs text-gray-500">
            تحكم كامل في المظهر والتخطيط والخطوط والألوان لكل منشأة
          </p>
        </div>
        {innerContent}
      </div>
    );
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      busy={saving || uploadingCover}
      title="🎨 استوديو تصميم منيو الزبون (QR)"
      subtitle="تحكم كامل في المظهر والتخطيط والخطوط والألوان لكل منشأة"
      maxWidthClass="max-w-lg"
    >
      {innerContent}
    </Modal>
  );
}
