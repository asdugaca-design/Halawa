import { getChoiceGroups, getExtras, getSizes, needsChoice } from '../../services/itemOptions';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { Modal } from '../../components/ui/Modal';
import { ALLERGEN_LABELS, type DisplayLangMode } from '../../contracts/constants';
import {
  getDefaultMenuDesignConfig,
  type Product,
  type ProductModifier,
  type ProductRemoval,
  type PublicMenuBundle,
  type PublicOrderStatusRow,
  type WaiterCallType,
} from '../../contracts/types';
import { smartTranslateFoodPhraseEn, uiLabel } from '../../services/bilingual';
import { generateUuidV4 } from '../../services/crypto';
import {
  computeDeliveryQuote,
  formatDeliveryOrderNote,
  getTenantDeliveryConfig,
} from '../../services/deliveryZones';
import { normalizePhoneForWhatsApp, toLocalDateIso } from '../../services/formatters';
import { normalizeAsciiDigits } from '../../services/phoneAuth';
import {
  calculateTaxBreakdown,
  computeCouponDiscountAmount,
  formatMoney,
  getCurrencyInfo,
  roundMoney,
} from '../../services/mathEngine';
import {
  fetchPublicMenuBundle,
  submitPublicFeedbackRest,
  submitPublicQrOrderRest,
  submitPublicWaiterCallRest,
  subscribePublicPagerRealtime,
} from './publicMenuHelpers';
import { CustomerWalletModal } from './CustomerWalletModal';

interface PublicCartEntry {
  cartKey: string;
  product: Product;
  modifiers: ProductModifier[];
  removals: ProductRemoval[];
  itemNote: string;
  qty: number;
  unitPrice: number;
}

interface TrackedPager {
  qrOrderId: string;
  statusId: string | null;
  pagerNumber: string;
  status: PublicOrderStatusRow['status'];
  tableNumber: string;
}

interface SavedLastOrderItem {
  productId: string;
  qty: number;
  modifierIds?: string[];
  removalIds?: string[];
  itemNote?: string;
}

const MAX_PUBLIC_ITEM_QTY = 50;

function normalizePublicTableParam(raw: string | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '1';
  if (/^(takeaway|pickup|delivery|سفري)$/i.test(trimmed)) return 'سفري';
  const ascii = normalizeAsciiDigits(trimmed);
  return ascii || '1';
}

function formatPublicTableLabel(val: string, lang: DisplayLangMode): string {
  if (val === 'سفري') {
    return uiLabel('طلب سفري', 'Takeaway', lang);
  }
  return uiLabel(`طاولة ${val}`, `Table ${val}`, lang);
}

function safeHexOrFallback(val: string | null | undefined, fallback: string): string {
  const s = String(val || '').trim();
  return /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(s) ? s : fallback;
}

const GOOGLE_FONT_URLS: Record<string, string> = {
  tajawal: 'https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700;800&display=swap',
  almarai: 'https://fonts.googleapis.com/css2?family=Almarai:wght@400;700;800&display=swap',
  amiri: 'https://fonts.googleapis.com/css2?family=Amiri:wght@400;700&display=swap',
};

const GENERIC_REMOVALS: ProductRemoval[] = [
  { id: 'gen_sauce', name_ar: 'بدون صوص', name_en: 'No Sauce' },
  { id: 'gen_salt', name_ar: 'بدون ملح', name_en: 'No Salt' },
  { id: 'gen_sugar', name_ar: 'بدون سكر', name_en: 'No Sugar' },
  { id: 'gen_ice', name_ar: 'بدون ثلج', name_en: 'No Ice' },
];

function safeReadLocalJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function computePublicCartKey(
  productId: string,
  modIds: string[],
  remIds: string[],
  note: string
): string {
  const cleanNote = note.trim();
  if (modIds.length === 0 && remIds.length === 0 && !cleanNote) return productId;
  return `${productId}__m:${[...modIds].sort().join(',')}__r:${[...remIds].sort().join(',')}__n:${encodeURIComponent(cleanNote)}`;
}

const FONT_STYLE_MAP: Record<string, string> = {
  cairo: "'Cairo', system-ui, sans-serif",
  tajawal: "'Tajawal', 'Cairo', system-ui, sans-serif",
  almarai: "'Almarai', 'Cairo', system-ui, sans-serif",
  amiri: "'Amiri', Georgia, serif",
};

export function PublicMenuPage({ initialTvMode = false }: { initialTvMode?: boolean }) {
  const { tenantSlug = 'alasalah' } = useParams();
  const [searchParams] = useSearchParams();
  const rawTableParam = searchParams.get('table');
  const initialTable = normalizePublicTableParam(rawTableParam);
  const branchParam = searchParams.get('branch') || '';
  const tvMode = initialTvMode || searchParams.get('tv') === '1';

  const [bundle, setBundle] = useState<PublicMenuBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [toastMsg, setToastMsg] = useState('');

  const [langMode, setLangMode] = useState<DisplayLangMode>('both');
  const [tableNumber, setTableNumber] = useState(initialTable);
  const [selectedBranchId, setSelectedBranchId] = useState('');
  const [selectedCatId, setSelectedCatId] = useState('ALL');
  const [dietFilter, setDietFilter] = useState<'ALL' | 'veg' | 'spicy' | 'isNew' | 'gf'>('ALL');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');

  const [cart, setCart] = useState<PublicCartEntry[]>([]);
  const [appliedCouponCode, setAppliedCouponCode] = useState<string | null>(null);
  const [couponInput, setCouponInput] = useState('');
  const [couponFeedback, setCouponFeedback] = useState('');

  const [detailProduct, setDetailProduct] = useState<Product | null>(null);
  const [detailModIds, setDetailModIds] = useState<string[]>([]);
  const [detailRemIds, setDetailRemIds] = useState<string[]>([]);
  const [detailNote, setDetailNote] = useState('');
  const [detailQty, setDetailQty] = useState(1);

  const [cartModalOpen, setCartModalOpen] = useState(false);
  const [waiterModalOpen, setWaiterModalOpen] = useState(false);
  const [walletModalOpen, setWalletModalOpen] = useState(false);
  const [lastSavedOrder, setLastSavedOrder] = useState<SavedLastOrderItem[]>([]);
  const [custName, setCustName] = useState('');
  const [custPhone, setCustPhone] = useState('');
  const [fulfillmentMode, setFulfillmentMode] = useState<'pickup_or_dine' | 'delivery'>('pickup_or_dine');
  const [selectedDeliveryZoneId, setSelectedDeliveryZoneId] = useState<string>('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [orderNotes, setOrderNotes] = useState('');
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [sendingWaiterCall, setSendingWaiterCall] = useState(false);
  const [submittingRating, setSubmittingRating] = useState(false);

  const [trackedPager, setTrackedPager] = useState<TrackedPager | null>(null);
  const [ratingSubmitted, setRatingSubmitted] = useState<number | null>(null);
  const [ratingNote, setRatingNote] = useState('');

  const sectionRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const toastTimerRef = useRef<number | null>(null);
  const submittingOrderRef = useRef(false);
  const sendingWaiterRef = useRef(false);
  const submittingRatingRef = useRef(false);
  const pendingCheckoutEventIdRef = useRef<string | null>(null);
  const lastPagerUpdatedAtRef = useRef<string | null>(null);
  const initialTableRef = useRef(initialTable);
  initialTableRef.current = initialTable;

  const flashToast = (msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToastMsg('');
    }, 3200);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  // Sync ?table= URL query changes without re-fetching the entire menu bundle
  useEffect(() => {
    if (rawTableParam !== null) {
      setTableNumber(normalizePublicTableParam(rawTableParam));
    }
  }, [rawTableParam]);

  // Reset idempotency event ID only when checkout intent changes (not on network retries)
  useEffect(() => {
    pendingCheckoutEventIdRef.current = null;
  }, [cart, tableNumber, selectedBranchId, appliedCouponCode, orderNotes, custName, custPhone]);

  useEffect(() => {
    let cancelled = false;
    // Clear all tenant-scoped state immediately when switching slugs so localStorage never cross-contaminates
    setBundle(null);
    setCart([]);
    setTrackedPager(null);
    setLastSavedOrder([]);
    setAppliedCouponCode(null);
    setCouponInput('');
    setCouponFeedback('');
    setSelectedCatId('ALL');
    setDietFilter('ALL');
    setSearchInput('');
    setDebouncedQuery('');
    setDetailProduct(null);
    setCartModalOpen(false);
    setWaiterModalOpen(false);
    setWalletModalOpen(false);
    setRatingSubmitted(null);
    setRatingNote('');
    pendingCheckoutEventIdRef.current = null;
    setLoading(true);
    setErrorMsg('');

    fetchPublicMenuBundle(tenantSlug)
      .then((res) => {
        if (cancelled) return;
        if (!res) {
          setErrorMsg('المنشأة المطلوبة غير موجودة أو المنيو غير متاح حالياً.');
          setLoading(false);
          return;
        }
        setBundle(res);
        if (res.tenant.menu_design?.disableTables) {
          setTableNumber('سفري');
        }
        const matchedBranch = branchParam
          ? res.branches.find((b) => b.id === branchParam)
          : null;
        const activeTenantBranch = res.tenant.active_branch_id
          ? res.branches.find((b) => b.id === res.tenant.active_branch_id)
          : null;
        setSelectedBranchId(
          matchedBranch?.id || activeTenantBranch?.id || res.branches[0]?.id || ''
        );

        const p = safeReadLocalJson<TrackedPager & { savedAt?: number }>(
          `nuzum_tracked_pager_${tenantSlug}`
        );
        if (p) {
          const fresh = typeof p.savedAt === 'number' && Date.now() - p.savedAt < 4 * 60 * 60 * 1000;
          if (fresh && p.qrOrderId && p.status !== 'completed' && p.status !== 'rejected') {
            setTrackedPager({
              qrOrderId: p.qrOrderId,
              statusId: p.statusId || null,
              pagerNumber: p.pagerNumber || 'QR',
              status: p.status || 'pending',
              tableNumber: p.tableNumber || initialTableRef.current,
            });
          } else {
            try {
              localStorage.removeItem(`nuzum_tracked_pager_${tenantSlug}`);
            } catch {
              // Ignore storage restrictions
            }
          }
        }
        const g = safeReadLocalJson<{ name?: string; phone?: string }>('nuzum_guest_profile_v1');
        if (g) {
          if (g.name) setCustName(g.name);
          if (g.phone) setCustPhone(g.phone);
        }
        const parsedLast = safeReadLocalJson<SavedLastOrderItem[]>(
          `nuzum_last_qr_order_${tenantSlug}`
        );
        if (Array.isArray(parsedLast)) setLastSavedOrder(parsedLast);

        try {
          const savedIds = safeReadLocalJson<
            Array<{
              productId: string;
              qty: number;
              itemNote?: string;
              modifierIds?: string[];
              removalIds?: string[];
            }>
          >(`nuzum_qr_cart_${tenantSlug}`);
          if (Array.isArray(savedIds) && savedIds.length > 0) {
              const dec = getCurrencyInfo(res.tenant.currency_code || 'SAR').decimals;
              const restoredMap = new Map<string, PublicCartEntry>();
              for (const row of savedIds) {
                const prod = res.products.find((p) => p.id === row.productId && p.available);
                if (prod && row.qty > 0) {
                  const modIds = Array.isArray(row.modifierIds) ? row.modifierIds : [];
                  const remIds = Array.isArray(row.removalIds) ? row.removalIds : [];
                  const selectedMods = (prod.modifiers || []).filter((m) => modIds.includes(m.id));
                  const remPool =
                    prod.removals && prod.removals.length > 0 ? prod.removals : GENERIC_REMOVALS;
                  const selectedRems = remPool.filter((r) => remIds.includes(r.id));
                  const cleanNote = String(row.itemNote || '').trim();
                  const modPrice = selectedMods.reduce((s, m) => s + (Number(m.price) || 0), 0);
                  const cartKey = computePublicCartKey(
                    prod.id,
                    selectedMods.map((m) => m.id),
                    selectedRems.map((r) => r.id),
                    cleanNote
                  );
                  const existing = restoredMap.get(cartKey);
                  const safeQty = Math.min(MAX_PUBLIC_ITEM_QTY, Math.max(1, Math.floor(row.qty)));
                  if (existing) {
                    existing.qty = Math.min(MAX_PUBLIC_ITEM_QTY, existing.qty + safeQty);
                  } else {
                    restoredMap.set(cartKey, {
                      cartKey,
                      product: prod,
                      modifiers: selectedMods,
                      removals: selectedRems,
                      itemNote: cleanNote,
                      qty: safeQty,
                      unitPrice: roundMoney((Number(prod.price) || 0) + modPrice, dec),
                    });
                  }
                }
              }
              const restored = Array.from(restoredMap.values());
              if (restored.length > 0) setCart(restored);
          }
        } catch {
          // Ignore storage read errors
        }

        setLoading(false);
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMsg(
            err instanceof Error && err.message
              ? err.message
              : 'تعذر تحميل المنيو — تحقق من اتصال الإنترنت.'
          );
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [tenantSlug, branchParam]);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(searchInput.trim().toLowerCase()), 150);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    if (!bundle || bundle.tenant.slug.toLowerCase() !== tenantSlug.trim().toLowerCase()) return;
    try {
      if (cart.length === 0) {
        localStorage.removeItem(`nuzum_qr_cart_${tenantSlug}`);
      } else {
        localStorage.setItem(
          `nuzum_qr_cart_${tenantSlug}`,
          JSON.stringify(
            cart.map((c) => ({
              productId: c.product.id,
              qty: c.qty,
              itemNote: c.itemNote,
              modifierIds: c.modifiers.map((m) => m.id),
              removalIds: c.removals.map((r) => r.id),
            }))
          )
        );
      }
    } catch {
      // Ignore storage quota errors
    }
  }, [cart, bundle, tenantSlug]);

  useEffect(() => {
    if (!bundle || bundle.tenant.slug.toLowerCase() !== tenantSlug.trim().toLowerCase()) return;
    try {
      if (!trackedPager) return;
      if (trackedPager.status === 'completed' || trackedPager.status === 'rejected') {
        localStorage.removeItem(`nuzum_tracked_pager_${tenantSlug}`);
      } else {
        localStorage.setItem(
          `nuzum_tracked_pager_${tenantSlug}`,
          JSON.stringify({ ...trackedPager, savedAt: Date.now() })
        );
      }
    } catch {
      // Ignore storage write errors
    }
  }, [trackedPager, bundle, tenantSlug]);

  // Dynamically load optional Google Font (Tajawal/Almarai/Amiri) only when selected in menu design
  const selectedFontFamily = bundle?.tenant.menu_design?.fontFamily || 'cairo';
  useEffect(() => {
    const href = GOOGLE_FONT_URLS[selectedFontFamily];
    if (!href || typeof document === 'undefined') return;
    const linkId = `nuzum-gfont-${selectedFontFamily}`;
    if (document.getElementById(linkId)) return;
    const link = document.createElement('link');
    link.id = linkId;
    link.rel = 'stylesheet';
    link.href = href;
    document.head.appendChild(link);
  }, [selectedFontFamily]);

  // Open live pager status tracking ONLY AFTER an order was submitted and statusId exists
  useEffect(() => {
    if (!trackedPager?.statusId) return;
    let unsub: (() => void) | undefined;
    let cancelled = false;
    lastPagerUpdatedAtRef.current = null;

    void subscribePublicPagerRealtime({
      statusId: trackedPager.statusId,
      onStatusUpdate: (row) => {
        if (cancelled) return;
        const readyReRung =
          row.status === 'ready' &&
          Boolean(row.updated_at) &&
          lastPagerUpdatedAtRef.current !== null &&
          row.updated_at !== lastPagerUpdatedAtRef.current;
        if (row.updated_at) {
          lastPagerUpdatedAtRef.current = row.updated_at;
        }
        setTrackedPager((prev) => {
          if (!prev) return null;
          if ((row.status === 'ready' && prev.status !== 'ready') || readyReRung) {
            try {
              if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
                navigator.vibrate([180, 90, 180]);
              }
            } catch {
              // Ignore unsupported vibration
            }
            flashToast(
              uiLabel(
                `🔔 طلبك #${row.pager_number || prev.pagerNumber} جاهز للاستلام الآن!`,
                `🔔 Order #${row.pager_number || prev.pagerNumber} is ready for pickup!`,
                langMode
              )
            );
          }
          return {
            ...prev,
            status: row.status,
            pagerNumber: row.pager_number || prev.pagerNumber,
          };
        });
      },
    }).then((fn) => {
      if (cancelled) fn();
      else unsub = fn;
    });

    return () => {
      cancelled = true;
      unsub?.();
    };
  }, [trackedPager?.statusId, langMode]);

  const md = useMemo(() => {
    const t = bundle?.tenant;
    const base = getDefaultMenuDesignConfig(t?.primary_color, t?.accent_color);
    return { ...base, ...(t?.menu_design || {}) };
  }, [bundle]);

  const visibleProducts = useMemo(() => {
    if (!bundle) return [];
    return bundle.products.filter((p) => {
      if (!p.available && !md.showSoldOutItems) return false;
      if (selectedCatId !== 'ALL' && p.category_id !== selectedCatId) return false;
      const tags = p.tags || { spicy: false, isNew: false, veg: false };
      const al = Array.isArray(p.allergens) ? p.allergens : [];
      if (dietFilter === 'veg' && !tags.veg) return false;
      if (dietFilter === 'spicy' && !tags.spicy) return false;
      if (dietFilter === 'isNew' && !tags.isNew) return false;
      if (dietFilter === 'gf' && al.includes('gluten')) return false;
      if (!debouncedQuery) return true;
      const hay = `${p.name_ar} ${p.name_en} ${p.description}`.toLowerCase();
      return hay.includes(debouncedQuery);
    });
  }, [bundle, md.showSoldOutItems, selectedCatId, dietFilter, debouncedQuery]);

  // Lightweight Scroll-Spy when browsing "All" categories without filter
  useEffect(() => {
    if (selectedCatId !== 'ALL' || debouncedQuery || !bundle) return;
    if (typeof IntersectionObserver === 'undefined') return;
    const obs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const cid = entry.target.getAttribute('data-catsection');
            if (cid) {
              // Lightweight scroll highlight indicator only via DOM attribute or non-rerender
              entry.target.setAttribute('data-inview', '1');
            }
          }
        }
      },
      { rootMargin: '-120px 0px -65% 0px' }
    );
    Object.values(sectionRefs.current).forEach((el) => {
      if (el) obs.observe(el);
    });
    return () => obs.disconnect();
  }, [bundle, selectedCatId, debouncedQuery]);

  const menuDecimals = getCurrencyInfo(bundle?.tenant.currency_code || 'SAR').decimals;

  const rawSubtotal = useMemo(
    () =>
      roundMoney(
        cart.reduce((s, i) => s + roundMoney(i.unitPrice * i.qty, menuDecimals), 0),
        menuDecimals
      ),
    [cart, menuDecimals]
  );

  const activeCoupon = useMemo(
    () =>
      appliedCouponCode && bundle
        ? bundle.coupons.find((c) => c.code.toUpperCase() === appliedCouponCode.toUpperCase()) || null
        : null,
    [appliedCouponCode, bundle]
  );

  const couponDiscount = useMemo(
    () => computeCouponDiscountAmount(activeCoupon, rawSubtotal, menuDecimals),
    [activeCoupon, rawSubtotal, menuDecimals]
  );

  const vatCalc = useMemo(() => {
    const after = Math.max(0, roundMoney(rawSubtotal - couponDiscount, menuDecimals));
    return calculateTaxBreakdown(
      after,
      bundle?.tenant.vat_mode || 'exclusive',
      bundle?.tenant.vat_rate ?? 15,
      menuDecimals
    );
  }, [rawSubtotal, couponDiscount, bundle?.tenant.vat_mode, bundle?.tenant.vat_rate, menuDecimals]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-stoneBg p-6">
        <div className="bg-white rounded-3xl border border-gray-200 px-6 py-4 text-sm font-extrabold text-forest">
          ⏳ جاري تحميل المنيو...
        </div>
      </div>
    );
  }

  if (errorMsg || !bundle) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-stoneBg p-6">
        <div className="bg-white rounded-3xl border border-gray-200 p-6 max-w-sm text-center space-y-2">
          <p className="text-3xl">🍽️</p>
          <p className="font-extrabold text-gray-900 text-sm">{errorMsg || 'المنيو غير متاح'}</p>
        </div>
      </div>
    );
  }

  const { tenant, categories, coupons } = bundle;
  const isSuspended =
    tenant.subscription_status === 'suspended' || tenant.subscription_status === 'expired';
  const isCatalogOnly = md.menuMode === 'view-only' || tvMode || isSuspended;
  const fmt = (v: number) => formatMoney(v, tenant.currency_code, tenant.currency_symbol);
  const totalCartItems = cart.reduce((s, i) => s + i.qty, 0);

  const primaryCol = safeHexOrFallback(
    md.useCustomColors ? md.customPrimary : tenant.primary_color,
    safeHexOrFallback(tenant.primary_color, '#1E4D3B')
  );
  const accentCol = safeHexOrFallback(
    md.useCustomColors ? md.customAccent : tenant.accent_color,
    safeHexOrFallback(tenant.accent_color, '#D97706')
  );
  const isDarkTheme = md.themePreset === 'luxury-dark';
  const shellBg =
    (md.useCustomColors && safeHexOrFallback(md.customBgColor, '')) ||
    (md.themePreset === 'luxury-dark'
      ? '#0F172A'
      : md.themePreset === 'warm-cafe'
      ? '#FAF4EC'
      : '#F6F7F4');

  const cardSurfaceCls = isDarkTheme
    ? 'bg-slate-800 border-slate-700 text-slate-100'
    : md.cardStyle === 'flat'
    ? 'bg-stoneBg border-gray-200 text-gray-900'
    : md.cardStyle === 'elevated'
    ? 'bg-white border-gray-100 shadow-md text-gray-900'
    : 'bg-white border-gray-200 text-gray-900';

  const bgPatternStyle =
    md.bgPattern === 'dots'
      ? {
          backgroundImage: 'radial-gradient(rgba(15,23,42,0.08) 1px, transparent 1px)',
          backgroundSize: '18px 18px',
        }
      : md.bgPattern === 'grid'
      ? {
          backgroundImage:
            'linear-gradient(to right, rgba(15,23,42,0.04) 1px, transparent 1px), linear-gradient(to bottom, rgba(15,23,42,0.04) 1px, transparent 1px)',
          backgroundSize: '24px 24px',
        }
      : {};

  const showWalletBtn =
    !tvMode &&
    tenant.wallet_feature_enabled !== false &&
    tenant.wallet_pass?.enabled !== false;

  const upsellProducts = bundle.products
    .filter((p) => p.available && !cart.some((c) => c.product.id === p.id))
    .slice(0, 3);

  const cornerCls =
    md.cornerStyle === 'sharp'
      ? 'rounded-xl'
      : md.cornerStyle === 'balanced'
      ? 'rounded-2xl'
      : 'rounded-3xl';

  const priceLabel = (prod: Product) =>
    getSizes(prod).length > 1 ? `${uiLabel('من', 'From', langMode)} ${fmt(prod.price)}` : fmt(prod.price);

  const addProductQuick = (prod: Product) => {
    if (!prod.available || isCatalogOnly) return;
    if (needsChoice(prod)) return openDetailForProduct(prod);
    const entry: PublicCartEntry = {
      cartKey: prod.id,
      product: prod,
      modifiers: [],
      removals: [],
      itemNote: '',
      qty: 1,
      unitPrice: Number(prod.price) || 0,
    };
    setCart((prev) => {
      const idx = prev.findIndex((i) => i.cartKey === prod.id);
      if (idx >= 0) {
        return prev.map((i, k) =>
          k === idx ? { ...i, qty: Math.min(MAX_PUBLIC_ITEM_QTY, i.qty + 1) } : i
        );
      }
      return [...prev, entry];
    });
  };

  const stepProductQty = (prod: Product, delta: number) => {
    setCart((prev) => {
      // Prefer plain uncustomized line first so stepping doesn't delete a customized item unexpectedly
      const plainIdx = prev.findIndex((i) => i.cartKey === prod.id);
      let idx = plainIdx;
      if (idx === -1) {
        for (let i = prev.length - 1; i >= 0; i--) {
          if (prev[i].product.id === prod.id) {
            idx = i;
            break;
          }
        }
      }
      if (idx === -1) return prev;
      const nextQty = Math.min(MAX_PUBLIC_ITEM_QTY, prev[idx].qty + delta);
      if (nextQty <= 0) return prev.filter((_, k) => k !== idx);
      return prev.map((i, k) => (k === idx ? { ...i, qty: nextQty } : i));
    });
  };

  const openDetailForProduct = (prod: Product) => {
    setDetailProduct(prod);
    setDetailModIds(getChoiceGroups(prod).flatMap((g) => g.options[0]?.id ?? []));
    setDetailRemIds([]);
    setDetailNote('');
    setDetailQty(1);
  };

  const detailGroups = detailProduct
    ? [{ name: uiLabel('المقاس', 'Size', langMode), options: getSizes(detailProduct) }, ...getChoiceGroups(detailProduct)].filter((g) => g.options.length > 0)
    : [];
  const detailExtras = getExtras(detailProduct);
  const detailIncomplete = detailGroups.some((g) => !g.options.some((o) => detailModIds.includes(o.id)));

  const confirmAddFromDetail = () => {
    if (!detailProduct || !detailProduct.available || isCatalogOnly || detailIncomplete) return;
    const selectedMods = (detailProduct.modifiers || []).filter((m) =>
      detailModIds.includes(m.id)
    );
    const remsPool =
      detailProduct.removals && detailProduct.removals.length > 0
        ? detailProduct.removals
        : GENERIC_REMOVALS;
    const selectedRems = remsPool.filter((r) => detailRemIds.includes(r.id));
    const cleanNote = detailNote.trim();
    const key = computePublicCartKey(
      detailProduct.id,
      selectedMods.map((m) => m.id),
      selectedRems.map((r) => r.id),
      cleanNote
    );
    const modPrice = selectedMods.reduce((s, m) => s + (Number(m.price) || 0), 0);
    const unitPrice = roundMoney((Number(detailProduct.price) || 0) + modPrice, menuDecimals);
    const safeAddQty = Math.min(MAX_PUBLIC_ITEM_QTY, Math.max(1, Math.floor(detailQty)));

    setCart((prev) => {
      const idx = prev.findIndex((i) => i.cartKey === key);
      if (idx >= 0) {
        return prev.map((i, k) =>
          k === idx ? { ...i, qty: Math.min(MAX_PUBLIC_ITEM_QTY, i.qty + safeAddQty) } : i
        );
      }
      return [
        ...prev,
        {
          cartKey: key,
          product: detailProduct,
          modifiers: selectedMods,
          removals: selectedRems,
          itemNote: cleanNote,
          qty: safeAddQty,
          unitPrice,
        },
      ];
    });
    setDetailProduct(null);
  };

  const handleApplyCouponCode = (codeRaw: string): { ok: boolean; message: string } => {
    const clean = codeRaw.trim().toUpperCase();
    const todayIso = toLocalDateIso();
    const found = coupons.find(
      (c) =>
        c.code.toUpperCase() === clean &&
        c.active &&
        (!c.expires_at || c.expires_at >= todayIso)
    );
    if (!found) {
      const msg = '⚠️ الكود غير صحيح أو منتهي الصلاحية';
      setCouponFeedback(msg);
      return { ok: false, message: msg };
    }
    if (rawSubtotal < (Number(found.min_order) || 0)) {
      const msg = `⚠️ الحد الأدنى لتطبيق الكود (${found.code}) هو ${fmt(found.min_order)}`;
      setCouponFeedback(msg);
      return { ok: false, message: msg };
    }
    const msg = `✅ تم تفعيل الخصم (${found.code})`;
    setAppliedCouponCode(found.code);
    setCouponInput(found.code);
    setCouponFeedback(msg);
    return { ok: true, message: msg };
  };

  const couponBelowMinimum = Boolean(
    activeCoupon && rawSubtotal < (Number(activeCoupon.min_order) || 0)
  );

  const handleSubmitOrder = async () => {
    if (submittingOrderRef.current || cart.length === 0 || isCatalogOnly) return;
    const deliveryCfg = getTenantDeliveryConfig(md);
    const activeZones = deliveryCfg.zones.filter((z) => z.active);
    const isDeliveryOrder =
      fulfillmentMode === 'delivery' && deliveryCfg.enabled && activeZones.length > 0;
    const effectiveZoneId = selectedDeliveryZoneId || activeZones[0]?.id || null;
    const deliveryQuote = isDeliveryOrder
      ? computeDeliveryQuote({
          config: deliveryCfg,
          zoneId: effectiveZoneId,
          orderSubtotal: rawSubtotal,
          decimals: menuDecimals,
        })
      : null;

    if (isDeliveryOrder) {
      if (!deliveryQuote?.zone) {
        flashToast('⚠️ اختر حي / نطاق التوصيل أولاً');
        return;
      }
      if (!deliveryQuote.valid) {
        flashToast(
          `⚠️ الحد الأدنى للتوصيل لـ ${deliveryQuote.zone.name_ar} هو ${fmt(deliveryQuote.zone.min_order)}`
        );
        return;
      }
      if (custPhone.trim().length < 7) {
        flashToast('⚠️ يرجى إدخال رقم الجوال للتواصل مع المندوب');
        return;
      }
      if (deliveryAddress.trim().length < 5) {
        flashToast('⚠️ يرجى كتابة عنوان التوصيل (الحي والشارع ورقم المبنى)');
        return;
      }
    }

    submittingOrderRef.current = true;
    setSubmittingOrder(true);
    try {
      const eventId = pendingCheckoutEventIdRef.current || generateUuidV4();
      pendingCheckoutEventIdRef.current = eventId;

      const finalTableValue = isDeliveryOrder ? 'توصيل' : tableNumber;
      const finalNotes =
        isDeliveryOrder && deliveryQuote?.zone
          ? formatDeliveryOrderNote({
              zoneName: deliveryQuote.zone.name_ar,
              address: deliveryAddress,
              deliveryFee: deliveryQuote.deliveryFee,
              currencySymbol: tenant.currency_symbol,
              etaMinutes: deliveryQuote.etaMinutes,
              extraNotes: orderNotes,
            })
          : orderNotes.trim();
      const finalOrderTotal =
        isDeliveryOrder && deliveryQuote
          ? roundMoney(vatCalc.grandTotal + deliveryQuote.deliveryFee, menuDecimals)
          : vatCalc.grandTotal;

      const res = await submitPublicQrOrderRest({
        clientEventId: eventId,
        tenantId: tenant.id,
        tenantSlug: tenant.slug,
        branchId: selectedBranchId,
        tableNumber: finalTableValue,
        customerName: custName.trim(),
        customerPhone: custPhone.trim(),
        notes: finalNotes,
        couponCode: couponDiscount > 0 ? appliedCouponCode : null,
        subtotal: rawSubtotal,
        discountAmount: couponDiscount,
        vatAmount: vatCalc.vatAmount,
        total: finalOrderTotal,
        items: cart.map((i) => ({
          cart_key: i.cartKey,
          product_id: i.product.id,
          name_ar: i.product.name_ar,
          name_en: i.product.name_en,
          emoji: i.product.emoji,
          qty: Math.min(MAX_PUBLIC_ITEM_QTY, Math.max(1, i.qty)),
          unit_price: i.unitPrice,
          modifiers: i.modifiers,
          removals: i.removals,
          item_note: i.itemNote,
        })),
      });

      pendingCheckoutEventIdRef.current = null;
      try {
        const lastItems: SavedLastOrderItem[] = cart.map((i) => ({
          productId: i.product.id,
          qty: i.qty,
          modifierIds: i.modifiers.map((m) => m.id),
          removalIds: i.removals.map((r) => r.id),
          itemNote: i.itemNote,
        }));
        localStorage.setItem(`nuzum_last_qr_order_${tenantSlug}`, JSON.stringify(lastItems));
        setLastSavedOrder(lastItems);
        if (custName.trim() || custPhone.trim()) {
          localStorage.setItem(
            'nuzum_guest_profile_v1',
            JSON.stringify({ name: custName.trim(), phone: custPhone.trim() })
          );
        }
      } catch {
        // Ignore storage write errors
      }

      setTrackedPager({
        qrOrderId: res.qr_order_id,
        statusId: res.status_id,
        pagerNumber: res.pager_number,
        status: 'pending',
        tableNumber,
      });
      setRatingSubmitted(null);
      setRatingNote('');
      setCart([]);
      setOrderNotes('');
      setAppliedCouponCode(null);
      setCouponInput('');
      setCouponFeedback('');
      setCartModalOpen(false);
      const finalTotalLabel =
        typeof res.total === 'number' && Number.isFinite(res.total)
          ? ` (${fmt(res.total)})`
          : '';
      flashToast(
        uiLabel(
          `🚀 تم إرسال طلبك للمطعم بنجاح!${finalTotalLabel}`,
          `🚀 Order sent to the kitchen!${finalTotalLabel}`,
          langMode
        )
      );
    } catch (err) {
      flashToast(err instanceof Error ? err.message : 'تعذر إرسال الطلب');
    } finally {
      submittingOrderRef.current = false;
      setSubmittingOrder(false);
    }
  };

  const handleWaiterCall = async (callType: WaiterCallType) => {
    if (sendingWaiterRef.current) return;
    sendingWaiterRef.current = true;
    setSendingWaiterCall(true);
    try {
      await submitPublicWaiterCallRest({
        tenantId: tenant.id,
        tenantSlug: tenant.slug,
        branchId: selectedBranchId,
        tableNumber,
        callType,
      });
      setWaiterModalOpen(false);
      flashToast(
        uiLabel('🔔 تم إرسال النداء لفريق الضيافة', '🔔 Request sent to staff', langMode)
      );
    } catch (err) {
      flashToast(err instanceof Error ? err.message : 'تعذر إرسال النداء حالياً');
    } finally {
      sendingWaiterRef.current = false;
      setSendingWaiterCall(false);
    }
  };

  const storyProducts = md.showStoriesBar && !tvMode
    ? bundle.products.filter((p) => p.available).slice(0, 8)
    : [];
  const featuredProducts = md.showPopularSection && !tvMode
    ? (md.featuredProductIds.length > 0
        ? bundle.products.filter((p) => md.featuredProductIds.includes(p.id) && p.available)
        : bundle.products.filter((p) => p.available).slice(0, 5))
    : [];

  const renderProductCard = (p: Product) => {
    const qtyInCart = cart
      .filter((i) => i.product.id === p.id)
      .reduce((s, i) => s + i.qty, 0);
    const soldOut = !p.available;
    const title = uiLabel(p.name_ar, p.name_en, langMode);

    if (md.layout === 'editorial') {
      return (
        <div
          key={p.id}
          className={`${cardSurfaceCls} ${cornerCls} px-4 py-3 border ${soldOut ? 'opacity-60' : ''}`}
        >
          <div className="flex items-start justify-between gap-3">
            <button
              type="button"
              onClick={() => openDetailForProduct(p)}
              className="flex-1 min-w-0 text-right space-y-1"
            >
              <div className="flex items-baseline gap-2">
                <h3 className="font-extrabold text-sm sm:text-base truncate">
                  {md.showImages ? `${p.emoji || '🍽️'} ` : ''}
                  {title}
                </h3>
                <span className="flex-1 border-b border-dotted border-gray-400/50" />
                <span
                  className="font-extrabold text-sm shrink-0"
                  style={{ color: isDarkTheme ? '#FCD34D' : primaryCol }}
                >
                  {priceLabel(p)}
                </span>
              </div>
              {md.showDescriptions && p.description && (
                <p className="text-xs opacity-75 line-clamp-1">{p.description}</p>
              )}
            </button>
            {!isCatalogOnly && !soldOut && (
              <button
                type="button"
                onClick={() => addProductQuick(p)}
                className="h-8 px-3 rounded-xl text-white text-xs font-extrabold shrink-0 whitespace-nowrap"
                style={{ backgroundColor: primaryCol }}
              >
                {qtyInCart > 0 ? `${qtyInCart} ×` : uiLabel('+ أضف', '+ Add', langMode)}
              </button>
            )}
          </div>
        </div>
      );
    }

    if (md.layout === 'hero-photo') {
      return (
        <div
          key={p.id}
          className={`${cardSurfaceCls} ${cornerCls} border overflow-hidden flex flex-col justify-between ${soldOut ? 'opacity-65' : ''}`}
        >
          <button
            type="button"
            onClick={() => openDetailForProduct(p)}
            className="text-right block w-full"
          >
            {md.showImages && (
              <div className="relative aspect-[16/9] bg-stoneBg flex items-center justify-center overflow-hidden">
                {p.image_url ? (
                  <img
                    src={p.image_url}
                    alt={p.name_ar}
                    loading="lazy"
                    decoding="async"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <span className="text-5xl">{p.emoji || '🍽️'}</span>
                )}
                <span className="absolute bottom-2 right-2 px-2.5 py-1 rounded-xl bg-white text-gray-900 text-xs font-extrabold">
                  {priceLabel(p)}
                </span>
              </div>
            )}
            <div className="p-3.5 space-y-1">
              <h3 className="font-extrabold text-sm sm:text-base">{title}</h3>
              {md.showDescriptions && p.description && (
                <p className="text-xs opacity-75 line-clamp-2">{p.description}</p>
              )}
            </div>
          </button>
          {!isCatalogOnly && !soldOut && (
            <div className="px-3.5 pb-3.5 pt-2 border-t border-gray-200/60 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => openDetailForProduct(p)}
                className="h-8 px-3 rounded-xl border border-gray-300 text-xs font-extrabold whitespace-nowrap"
              >
                ⚙️ {uiLabel('تخصيص', 'Customize', langMode)}
              </button>
              {qtyInCart === 0 ? (
                <button
                  type="button"
                  onClick={() => addProductQuick(p)}
                  className="h-8 px-4 rounded-xl text-white text-xs font-extrabold whitespace-nowrap"
                  style={{ backgroundColor: primaryCol }}
                >
                  {uiLabel('+ أضف', '+ Add', langMode)}
                </button>
              ) : (
                <div className="inline-flex items-center gap-1.5 bg-forest-soft px-1.5 h-8 rounded-xl">
                  <button
                    type="button"
                    onClick={() => stepProductQty(p, -1)}
                    className="w-6 h-6 rounded-lg bg-white text-forest font-extrabold"
                  >
                    −
                  </button>
                  <span className="text-xs font-extrabold text-forest min-w-[20px] text-center">
                    {qtyInCart}
                  </span>
                  <button
                    type="button"
                    onClick={() => addProductQuick(p)}
                    className="w-6 h-6 rounded-lg text-white font-extrabold"
                    style={{ backgroundColor: primaryCol }}
                  >
                    +
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      );
    }

    // Default cards / grid / compact layouts
    return (
      <div
        key={p.id}
        className={`${cardSurfaceCls} ${cornerCls} p-3.5 border flex flex-col justify-between gap-2.5 ${soldOut ? 'opacity-60' : ''}`}
      >
        <div className="flex items-start gap-3">
          {md.showImages && (
            <button
              type="button"
              onClick={() => openDetailForProduct(p)}
              className="w-20 h-20 rounded-2xl bg-stoneBg overflow-hidden shrink-0 flex items-center justify-center text-3xl"
            >
              {p.image_url ? (
                <img
                  src={p.image_url}
                  alt={p.name_ar}
                  loading="lazy"
                  decoding="async"
                  className="w-full h-full object-cover"
                />
              ) : (
                p.emoji || '🍽️'
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => openDetailForProduct(p)}
            className="flex-1 min-w-0 text-right space-y-1"
          >
            <h3 className="font-extrabold text-sm leading-snug">{title}</h3>
            {md.showDescriptions && (
              <p className="text-xs opacity-75 line-clamp-2">
                {p.description || uiLabel('محضر طازجاً', 'Freshly prepared', langMode)}
              </p>
            )}
            {md.showCaloriesAndTags && (
              <div className="flex flex-wrap gap-1 pt-0.5 text-[10px] font-bold">
                {(p.calories ?? 0) > 0 && (
                  <span className="px-1.5 py-0.5 rounded bg-stoneBg text-gray-600">
                    🔥 {p.calories} kcal
                  </span>
                )}
                {p.tags?.spicy && (
                  <span className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700">🌶️ حار</span>
                )}
                {p.tags?.veg && (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700">🥗 نباتي</span>
                )}
              </div>
            )}
          </button>
        </div>

        <div className="flex items-center justify-between gap-2 pt-2 border-t border-gray-200/60">
          <span
            className={`font-extrabold text-sm whitespace-nowrap ${
              md.priceStyle === 'pill' ? 'px-2.5 py-0.5 rounded-xl bg-forest-soft' : ''
            }`}
            style={{
              color:
                md.priceStyle === 'accent'
                  ? accentCol
                  : isDarkTheme
                  ? '#FCD34D'
                  : primaryCol,
            }}
          >
            {priceLabel(p)}
          </span>

          {soldOut ? (
            <span className="px-2.5 py-1 rounded-xl bg-rose-50 text-rose-700 text-[11px] font-extrabold">
              🚫 {uiLabel('نفد اليوم', 'Sold Out', langMode)}
            </span>
          ) : isCatalogOnly ? (
            <button
              type="button"
              onClick={() => openDetailForProduct(p)}
              className="h-8 px-3 rounded-xl bg-stoneBg text-gray-700 text-xs font-extrabold whitespace-nowrap"
            >
              {uiLabel('التفاصيل', 'Details', langMode)}
            </button>
          ) : (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => openDetailForProduct(p)}
                className="h-8 px-2.5 rounded-xl border border-gray-300 text-xs font-extrabold whitespace-nowrap"
                title={uiLabel('تخصيص', 'Customize', langMode)}
              >
                ⚙️
              </button>
              {qtyInCart === 0 ? (
                <button
                  type="button"
                  onClick={() => addProductQuick(p)}
                  className="h-8 px-3.5 rounded-xl text-white text-xs font-extrabold whitespace-nowrap"
                  style={{ backgroundColor: primaryCol }}
                >
                  {uiLabel('+ أضف', '+ Add', langMode)}
                </button>
              ) : (
                <div className="inline-flex items-center gap-1.5 bg-forest-soft px-1.5 h-8 rounded-xl">
                  <button
                    type="button"
                    onClick={() => stepProductQty(p, -1)}
                    className="w-6 h-6 rounded-lg bg-white text-forest font-extrabold"
                  >
                    −
                  </button>
                  <span className="text-xs font-extrabold text-forest min-w-[18px] text-center">
                    {qtyInCart}
                  </span>
                  <button
                    type="button"
                    onClick={() => addProductQuick(p)}
                    className="w-6 h-6 rounded-lg text-white font-extrabold"
                    style={{ backgroundColor: primaryCol }}
                  >
                    +
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  };

  const activeCatIdSet = new Set(categories.map((c) => c.id));
  const orphanedProducts = visibleProducts.filter((p) => !activeCatIdSet.has(p.category_id));
  const safeTableOptions = Array.from(
    { length: Math.max(1, Math.min(200, Number(tenant.table_count) || 12)) },
    (_, i) => String(i + 1)
  );
  const hasCustomTableOption =
    Boolean(tableNumber) && tableNumber !== 'سفري' && !safeTableOptions.includes(tableNumber);

  return (
    <div
      className={`public-menu-shell min-h-screen pb-24 ${md.fontScale === 'large' ? 'text-[105%]' : ''}`}
      style={{
        backgroundColor: shellBg,
        fontFamily: FONT_STYLE_MAP[md.fontFamily] || FONT_STYLE_MAP.cairo,
        ...bgPatternStyle,
      }}
    >
      {toastMsg && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 bg-gray-900 text-white px-4 py-2.5 rounded-2xl text-xs font-extrabold shadow-lg">
          {toastMsg}
        </div>
      )}

      <div className={`${tvMode ? 'max-w-[1400px]' : 'max-w-3xl'} mx-auto p-3 sm:p-5 space-y-4`}>
        {/* Hero Header */}
        <div
          className={`${cornerCls} p-5 text-white relative overflow-hidden`}
          style={{
            background:
              md.headerStyle === 'clean'
                ? primaryCol
                : `linear-gradient(135deg, ${primaryCol}, ${accentCol})`,
          }}
        >
          {md.headerStyle === 'cover' && md.coverImage && (
            <img
              src={md.coverImage}
              alt={tenant.name_ar}
              className="absolute inset-0 w-full h-full object-cover opacity-35"
            />
          )}
          <div
            className={`relative z-10 flex flex-wrap items-center gap-4 ${
              md.headerAlign === 'center' ? 'flex-col text-center justify-center' : 'justify-between'
            }`}
          >
            <div
              className={`flex items-center gap-3 ${
                md.headerAlign === 'center' ? 'flex-col' : ''
              }`}
            >
              <div
                className={`w-14 h-14 ${
                  md.logoShape === 'circle'
                    ? 'rounded-full'
                    : md.logoShape === 'square'
                    ? 'rounded-xl'
                    : 'rounded-2xl'
                } bg-white/15 flex items-center justify-center text-3xl overflow-hidden shrink-0`}
              >
                {tenant.logo_url ? (
                  <img src={tenant.logo_url} alt={tenant.name_ar} className="w-full h-full object-cover" />
                ) : (
                  tenant.logo_emoji || '🌿'
                )}
              </div>
              <div>
                <h1 className="text-xl sm:text-2xl font-extrabold">
                  {uiLabel(tenant.name_ar, tenant.name_en, langMode)}
                </h1>
                {md.tagline && <p className="text-xs opacity-90">{md.tagline}</p>}
                {!tvMode && (
                  <p className="text-xs opacity-90 font-bold mt-0.5">
                    {tableNumber === 'سفري'
                      ? uiLabel('🛍️ طلب استلام / سفري', '🛍️ Takeaway Order', langMode)
                      : uiLabel(`🍽️ طاولة رقم ${tableNumber}`, `🍽️ Table #${tableNumber}`, langMode)}
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {showWalletBtn && (
                <button
                  type="button"
                  onClick={() => setWalletModalOpen(true)}
                  className="h-9 px-3 rounded-xl bg-white text-gray-900 hover:bg-amber-50 text-xs font-extrabold whitespace-nowrap shadow-xs"
                >
                  💳 {uiLabel('بطاقة الولاء', 'Loyalty Pass', langMode)}
                </button>
              )}
              {!isCatalogOnly && md.showWaiterButton && !md.disableTables && (
                <button
                  type="button"
                  onClick={() => setWaiterModalOpen(true)}
                  className="h-9 px-3 rounded-xl bg-white/20 hover:bg-white/30 text-white text-xs font-extrabold whitespace-nowrap"
                >
                  🔔 {uiLabel('نداء المضيف', 'Waiter', langMode)}
                </button>
              )}
              {md.showLangSwitcher && (
                <div className="inline-flex items-center gap-1 bg-white/20 p-1 rounded-xl">
                  {(['ar', 'en', 'both'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setLangMode(m)}
                      className={`px-2 py-1 rounded-lg text-[11px] font-extrabold ${
                        langMode === m ? 'bg-white text-gray-900' : 'text-white'
                      }`}
                    >
                      {m === 'ar' ? 'عربي' : m === 'en' ? 'EN' : 'عربي+EN'}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Promo & Coupons Carousel */}
        {(md.promoText || (md.showActiveCouponsInMenu && coupons.length > 0)) && !tvMode && (
          <div className="flex items-stretch gap-2.5 overflow-x-auto no-scrollbar pb-1">
            {md.promoText && (
              <div
                className={`min-w-[260px] flex-1 rounded-2xl px-4 py-2.5 border text-xs font-extrabold flex items-center justify-center gap-2 shrink-0 ${
                  md.promoStyle === 'forest'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                    : md.promoStyle === 'slate'
                    ? 'bg-slate-900 border-slate-800 text-amber-200'
                    : 'bg-amber-50 border-amber-200 text-amber-950'
                }`}
              >
                <span>✨</span>
                <span>{md.promoText}</span>
              </div>
            )}
            {md.showActiveCouponsInMenu &&
              coupons.map((c) => (
                <div
                  key={c.id}
                  className="min-w-[260px] rounded-2xl px-3.5 py-2.5 bg-amber-50 border border-amber-200 text-amber-950 flex items-center justify-between gap-2 shrink-0"
                >
                  <div className="text-xs">
                    <p className="font-extrabold">
                      🎟️ {c.type === 'percent' ? `${c.value}%` : fmt(c.value)} —{' '}
                      <span className="font-mono underline">{c.code}</span>
                    </p>
                  </div>
                  {!isCatalogOnly && (
                    <button
                      type="button"
                      onClick={() => {
                        const res = handleApplyCouponCode(c.code);
                        flashToast(
                          res.ok ? `🎟️ كود الخصم جاهز في السلة (${c.code})` : res.message
                        );
                      }}
                      className="px-2.5 py-1 rounded-xl text-white text-[11px] font-extrabold"
                      style={{ backgroundColor: primaryCol }}
                    >
                      {appliedCouponCode === c.code && !couponBelowMinimum ? '✓ مفعّل' : 'تطبيق'}
                    </button>
                  )}
                </div>
              ))}
          </div>
        )}

        {/* 1-Tap Reorder Last Order Chip */}
        {!isCatalogOnly && cart.length === 0 && lastSavedOrder.length > 0 && (
          <div className="bg-white rounded-2xl px-3.5 py-2.5 border border-gray-200 flex items-center justify-between gap-2 text-xs">
            <span className="font-bold text-gray-700">
              🔁 هل تود إعادة طلبك السابق بضغطة واحدة؟
            </span>
            <button
              type="button"
              onClick={() => {
                const rebuiltMap = new Map<string, PublicCartEntry>();
                for (const saved of lastSavedOrder) {
                  const prod = bundle.products.find((p) => p.id === saved.productId && p.available);
                  if (prod && saved.qty > 0) {
                    const modIds = Array.isArray(saved.modifierIds) ? saved.modifierIds : [];
                    const remIds = Array.isArray(saved.removalIds) ? saved.removalIds : [];
                    const selectedMods = (prod.modifiers || []).filter((m) => modIds.includes(m.id));
                    const remPool =
                      prod.removals && prod.removals.length > 0 ? prod.removals : GENERIC_REMOVALS;
                    const selectedRems = remPool.filter((r) => remIds.includes(r.id));
                    const cleanNote = String(saved.itemNote || '').trim();
                    const modPrice = selectedMods.reduce((s, m) => s + (Number(m.price) || 0), 0);
                    const cartKey = computePublicCartKey(
                      prod.id,
                      selectedMods.map((m) => m.id),
                      selectedRems.map((r) => r.id),
                      cleanNote
                    );
                    const safeQty = Math.min(MAX_PUBLIC_ITEM_QTY, Math.max(1, Math.floor(saved.qty)));
                    const existing = rebuiltMap.get(cartKey);
                    if (existing) {
                      existing.qty = Math.min(MAX_PUBLIC_ITEM_QTY, existing.qty + safeQty);
                    } else {
                      rebuiltMap.set(cartKey, {
                        cartKey,
                        product: prod,
                        modifiers: selectedMods,
                        removals: selectedRems,
                        itemNote: cleanNote,
                        qty: safeQty,
                        unitPrice: roundMoney((Number(prod.price) || 0) + modPrice, menuDecimals),
                      });
                    }
                  }
                }
                const rebuilt = Array.from(rebuiltMap.values());
                if (rebuilt.length === 0) {
                  flashToast('أصناف الطلب السابق غير متوفرة حالياً');
                  return;
                }
                setCart(rebuilt);
                setCartModalOpen(true);
              }}
              className="px-3 py-1.5 rounded-xl text-white font-extrabold shrink-0"
              style={{ backgroundColor: primaryCol }}
            >
              🔁 إعادة طلبي
            </button>
          </div>
        )}

        {/* Stories Strip */}
        {storyProducts.length > 0 && (
          <div className="flex items-start gap-3 overflow-x-auto no-scrollbar py-1">
            {storyProducts.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => openDetailForProduct(p)}
                className="w-[70px] flex flex-col items-center gap-1 shrink-0"
              >
                <span
                  className="w-14 h-14 rounded-full p-0.5 border-2 flex items-center justify-center bg-white overflow-hidden"
                  style={{ borderColor: accentCol }}
                >
                  {p.image_url ? (
                    <img src={p.image_url} alt={p.name_ar} className="w-full h-full object-cover rounded-full" />
                  ) : (
                    <span className="text-2xl">{p.emoji || '🍽️'}</span>
                  )}
                </span>
                <span className="text-[11px] font-bold truncate w-full text-center">
                  {langMode === 'en' ? p.name_en || p.name_ar : p.name_ar}
                </span>
              </button>
            ))}
          </div>
        )}

        {/* Featured Chef's Picks */}
        {featuredProducts.length > 0 && (
          <div className="space-y-2">
            <h2
              className="font-extrabold text-sm sm:text-base"
              style={{ color: isDarkTheme ? '#F8FAFC' : primaryCol }}
            >
              {md.featuredTitle || '🌟 اختيارات الشيف'}
            </h2>
            <div className="flex items-stretch gap-2.5 overflow-x-auto no-scrollbar pb-1">
              {featuredProducts.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => openDetailForProduct(p)}
                  className={`${cardSurfaceCls} min-w-[165px] rounded-2xl p-2.5 border text-right shrink-0 space-y-1`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-2xl">{p.emoji || '🍽️'}</span>
                    <span
                      className="text-xs font-extrabold"
                      style={{ color: isDarkTheme ? '#FCD34D' : primaryCol }}
                    >
                      {priceLabel(p)}
                    </span>
                  </div>
                  <p className="text-xs font-extrabold truncate">
                    {uiLabel(p.name_ar, p.name_en, langMode)}
                  </p>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Live Customer Electronic Pager + CSAT Rating (Shown only after submitting order) */}
        {trackedPager && (
          <div className="rounded-3xl p-4 border-2 border-emerald-300 bg-emerald-50 text-emerald-950 space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-2xl">📟</span>
                <div>
                  <p className="text-xs font-extrabold">
                    {uiLabel('حالة طلبك المباشر:', 'Live Order Status:', langMode)}{' '}
                    <span className="font-mono text-base">#{trackedPager.pagerNumber}</span>
                  </p>
                  <p className="text-xs font-bold">
                    {trackedPager.status === 'ready'
                      ? '🔔 طلبك جاهز للاستلام الآن!'
                      : trackedPager.status === 'preparing'
                      ? '🔥 قيد التحضير في المطبخ...'
                      : trackedPager.status === 'accepted'
                      ? '✅ تم اعتماد طلبك وإرساله للمطبخ...'
                      : trackedPager.status === 'completed'
                      ? '✅ تم التسليم — بالعافية!'
                      : trackedPager.status === 'rejected'
                      ? '❌ تم إلغاء الطلب من الكاشير'
                      : '⏳ بانتظار اعتماد الكاشير...'}
                  </p>
                </div>
              </div>
              <span className="text-xs font-bold">
                {formatPublicTableLabel(trackedPager.tableNumber, langMode)}
              </span>
            </div>

            {ratingSubmitted !== null ? (
              <p className="text-xs font-extrabold text-emerald-800 pt-1 border-t border-emerald-200">
                ✅ شكراً لتقييمك ({'⭐'.repeat(Math.max(0, Math.min(5, Math.round(ratingSubmitted || 0))))})
              </p>
            ) : (
              <div className="pt-2 border-t border-emerald-200 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-extrabold">كيف كانت تجربتك؟</span>
                  <div className="flex items-center gap-1">
                    {[1, 2, 3, 4, 5].map((star) => (
                      <button
                        key={star}
                        type="button"
                        disabled={submittingRating}
                        onClick={async () => {
                          if (submittingRatingRef.current) return;
                          submittingRatingRef.current = true;
                          setSubmittingRating(true);
                          try {
                            await submitPublicFeedbackRest({
                              tenantId: tenant.id,
                              qrOrderId: trackedPager.qrOrderId,
                              pagerNumber: trackedPager.pagerNumber,
                              rating: star,
                              comment: ratingNote.trim(),
                            });
                            setRatingSubmitted(star);
                            flashToast('⭐ شكراً لتقييمك!');
                          } catch (err) {
                            flashToast(err instanceof Error ? err.message : 'تعذر إرسال التقييم حالياً');
                          } finally {
                            submittingRatingRef.current = false;
                            setSubmittingRating(false);
                          }
                        }}
                        className="w-7 h-7 rounded-lg bg-white border border-amber-200 text-sm disabled:opacity-50"
                      >
                        ⭐
                      </button>
                    ))}
                  </div>
                </div>
                <input name="public_menu_page_text_1"
                  type="text"
                  value={ratingNote}
                  onChange={(e) => setRatingNote(e.target.value)}
                  placeholder="ملاحظة اختيارية قبل التقييم..."
                  className="w-full h-8 px-2.5 bg-white border border-emerald-200 rounded-xl text-[11px] font-bold"
                />
              </div>
            )}
          </div>
        )}

        {/* Search & Categories & Dietary Bar */}
        <div className="space-y-2.5">
          {md.showSearchBar && !tvMode && (
            <div className="relative">
              <span className="absolute inset-y-0 right-3.5 flex items-center text-gray-400 pointer-events-none">
                🔍
              </span>
              <input name="public_menu_page_text_2"
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={uiLabel('ابحث عن وجبتك المفضلة...', 'Search dishes & drinks...', langMode)}
                className="w-full h-10 pr-10 pl-3 bg-white border border-gray-200 rounded-2xl text-sm focus:outline-none"
              />
            </div>
          )}

          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
            <button
              type="button"
              onClick={() => setSelectedCatId('ALL')}
              className={`px-3.5 py-2 text-xs font-extrabold shrink-0 ${
                md.categoryStyle === 'underline'
                  ? 'border-b-2 rounded-none bg-transparent'
                  : 'rounded-2xl border'
              } ${
                selectedCatId === 'ALL'
                  ? md.categoryStyle === 'underline'
                    ? 'font-extrabold'
                    : 'text-white border-transparent'
                  : md.categoryStyle === 'underline'
                  ? isDarkTheme
                    ? 'border-transparent text-slate-300'
                    : 'border-transparent text-gray-600'
                  : 'bg-white text-gray-700 border-gray-200'
              }`}
              style={
                selectedCatId === 'ALL'
                  ? md.categoryStyle === 'underline'
                    ? {
                        color: isDarkTheme ? '#FCD34D' : primaryCol,
                        borderBottomColor: isDarkTheme ? '#FCD34D' : primaryCol,
                      }
                    : { backgroundColor: primaryCol }
                  : undefined
              }
            >
              📋 {uiLabel('الكل', 'All', langMode)}
            </button>
            {categories.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setSelectedCatId(cat.id)}
                className={`px-3.5 py-2 text-xs font-extrabold shrink-0 flex items-center gap-1.5 ${
                  md.categoryStyle === 'underline'
                    ? 'border-b-2 rounded-none bg-transparent'
                    : 'rounded-2xl border'
                } ${
                  selectedCatId === cat.id
                    ? md.categoryStyle === 'underline'
                      ? 'font-extrabold'
                      : 'text-white border-transparent'
                    : md.categoryStyle === 'underline'
                    ? isDarkTheme
                      ? 'border-transparent text-slate-300'
                      : 'border-transparent text-gray-600'
                    : 'bg-white text-gray-700 border-gray-200'
                }`}
                style={
                  selectedCatId === cat.id
                    ? md.categoryStyle === 'underline'
                      ? {
                          color: isDarkTheme ? '#FCD34D' : primaryCol,
                          borderBottomColor: isDarkTheme ? '#FCD34D' : primaryCol,
                        }
                      : { backgroundColor: primaryCol }
                    : undefined
                }
              >
                {md.categoryStyle === 'icon-circles' ? (
                  <span className="w-5 h-5 rounded-full bg-white/25 inline-flex items-center justify-center">
                    {cat.emoji}
                  </span>
                ) : (
                  <span>{cat.emoji}</span>
                )}
                <span>{uiLabel(cat.name_ar, cat.name_en, langMode)}</span>
              </button>
            ))}
          </div>

          {!tvMode && (
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar text-[11px] font-extrabold">
              {(
                [
                  ['ALL', 'الكل'],
                  ['veg', '🥗 نباتي'],
                  ['spicy', '🌶️ حار'],
                  ['isNew', '✨ جديد'],
                  ['gf', '🌾 خالي جلوتين'],
                ] as const
              ).map(([dId, lbl]) => (
                <button
                  key={dId}
                  type="button"
                  onClick={() => setDietFilter(dId)}
                  className={`px-2.5 py-1 rounded-xl border shrink-0 ${
                    dietFilter === dId
                      ? 'bg-gray-900 text-white border-gray-900'
                      : 'bg-white text-gray-600 border-gray-200'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Menu Grid (Grouped by Category when browsing ALL without search/diet filter) */}
        {visibleProducts.length === 0 ? (
          <div className="bg-white rounded-3xl p-10 text-center border border-gray-200 text-xs font-bold text-gray-600">
            🍽️ لا توجد أصناف مطابقة حالياً
          </div>
        ) : selectedCatId === 'ALL' && !debouncedQuery && dietFilter === 'ALL' && !tvMode ? (
          <div className="space-y-5">
            {categories.map((cat) => {
              const catItems = visibleProducts.filter((p) => p.category_id === cat.id);
              if (catItems.length === 0) return null;
              return (
                <div
                  key={cat.id}
                  data-catsection={cat.id}
                  ref={(el) => {
                    sectionRefs.current[cat.id] = el;
                  }}
                  className="space-y-2.5"
                >
                  <div className="flex items-center gap-2 px-1">
                    <span className="text-lg">{cat.emoji}</span>
                    <h2
                      className="font-extrabold text-sm sm:text-base"
                      style={{ color: isDarkTheme ? '#F8FAFC' : primaryCol }}
                    >
                      {uiLabel(cat.name_ar, cat.name_en, langMode)}
                    </h2>
                    <span
                      className={`text-[11px] font-bold ${
                        isDarkTheme ? 'text-slate-300' : 'text-gray-600'
                      }`}
                    >
                      ({catItems.length})
                    </span>
                  </div>
                  <div
                    className={
                      md.layout === 'grid'
                        ? 'grid grid-cols-2 sm:grid-cols-3 gap-3'
                        : md.layout === 'editorial' || md.layout === 'compact'
                        ? 'grid grid-cols-1 gap-2.5'
                        : 'grid grid-cols-1 sm:grid-cols-2 gap-3.5'
                    }
                  >
                    {catItems.map((p) => renderProductCard(p))}
                  </div>
                </div>
              );
            })}
            {orphanedProducts.length > 0 && (
              <div className="space-y-2.5">
                <div className="flex items-center gap-2 px-1">
                  <span className="text-lg">🍽️</span>
                  <h2
                    className="font-extrabold text-sm sm:text-base"
                    style={{ color: isDarkTheme ? '#F8FAFC' : primaryCol }}
                  >
                    {uiLabel('أصناف أخرى', 'Other Items', langMode)}
                  </h2>
                  <span
                    className={`text-[11px] font-bold ${
                      isDarkTheme ? 'text-slate-300' : 'text-gray-600'
                    }`}
                  >
                    ({orphanedProducts.length})
                  </span>
                </div>
                <div
                  className={
                    md.layout === 'grid'
                      ? 'grid grid-cols-2 sm:grid-cols-3 gap-3'
                      : md.layout === 'editorial' || md.layout === 'compact'
                      ? 'grid grid-cols-1 gap-2.5'
                      : 'grid grid-cols-1 sm:grid-cols-2 gap-3.5'
                  }
                >
                  {orphanedProducts.map((p) => renderProductCard(p))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div
            className={
              tvMode
                ? 'grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4'
                : md.layout === 'grid'
                ? 'grid grid-cols-2 sm:grid-cols-3 gap-3'
                : md.layout === 'editorial' || md.layout === 'compact'
                ? 'grid grid-cols-1 gap-2.5'
                : 'grid grid-cols-1 sm:grid-cols-2 gap-3.5'
            }
          >
            {visibleProducts.map((p) => renderProductCard(p))}
          </div>
        )}

        {/* Custom Footer Info */}
        {(md.wifiInfo ||
          md.workingHours ||
          md.instagramHandle ||
          md.whatsappNumber ||
          tenant.phone ||
          md.mapsUrl ||
          tenant.footer_note) && (
          <div className={`${cardSurfaceCls} ${cornerCls} p-4 border text-center space-y-2 text-xs`}>
            <div className="flex flex-wrap items-center justify-center gap-2 font-bold">
              {md.wifiInfo && (
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      if (!navigator.clipboard?.writeText) {
                        throw new Error('no-clipboard');
                      }
                      await navigator.clipboard.writeText(md.wifiInfo);
                      flashToast('📶 تم نسخ بيانات شبكة Wi-Fi');
                    } catch {
                      flashToast('⚠️ تعذر النسخ التلقائي — انسخ البيانات يدوياً');
                    }
                  }}
                  className="px-2.5 py-1 rounded-xl bg-stoneBg text-gray-700 hover:bg-gray-200"
                >
                  📶 Wi-Fi: {md.wifiInfo} 📋
                </button>
              )}
              {md.workingHours && (
                <span className="px-2.5 py-1 rounded-xl bg-stoneBg text-gray-700">
                  🕒 {md.workingHours}
                </span>
              )}
              {md.instagramHandle && (() => {
                const igClean = md.instagramHandle
                  .trim()
                  .replace(/^https?:\/\/(?:www\.)?instagram\.com\//i, '')
                  .replace(/^@+/, '')
                  .replace(/\/.*$/, '');
                if (!igClean) return null;
                return (
                  <a
                    href={`https://instagram.com/${encodeURIComponent(igClean)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-2.5 py-1 rounded-xl bg-pink-50 text-pink-700 font-extrabold"
                  >
                    📸 @{igClean}
                  </a>
                );
              })()}
              {(md.whatsappNumber || tenant.phone) && (() => {
                const waNum = normalizePhoneForWhatsApp(
                  md.whatsappNumber || tenant.phone || '',
                  tenant.currency_code
                );
                if (!waNum) return null;
                return (
                  <a
                    href={`https://wa.me/${waNum}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-2.5 py-1 rounded-xl bg-emerald-50 text-emerald-700 font-extrabold"
                  >
                    💬 واتساب
                  </a>
                );
              })()}
              {md.mapsUrl && (() => {
                const rawMap = md.mapsUrl.trim();
                const safeMapUrl = /^https?:\/\//i.test(rawMap)
                  ? rawMap
                  : /^[a-z0-9.-]+\.[a-z]{2,}/i.test(rawMap)
                  ? `https://${rawMap}`
                  : '';
                if (!safeMapUrl) return null;
                return (
                  <a
                    href={safeMapUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-2.5 py-1 rounded-xl bg-forest-soft text-forest font-extrabold"
                  >
                    📍 الموقع
                  </a>
                );
              })()}
            </div>
            <p className="text-[11px] opacity-75">{tenant.footer_note}</p>
          </div>
        )}
      </div>

      {/* Floating Cart Action Bar */}
      {totalCartItems > 0 && !isCatalogOnly && (
        <div className="fixed bottom-4 inset-x-3 sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 sm:w-full sm:max-w-lg z-30">
          <button
            type="button"
            onClick={() => setCartModalOpen(true)}
            className="w-full text-white rounded-2xl p-3.5 shadow-xl flex items-center justify-between"
            style={{ backgroundColor: primaryCol }}
          >
            <div className="flex items-center gap-3">
              <span
                className="w-8 h-8 rounded-xl font-extrabold text-sm flex items-center justify-center"
                style={{ backgroundColor: accentCol }}
              >
                {totalCartItems}
              </span>
              <span className="font-extrabold text-sm">
                {uiLabel('مراجعة وإرسال الطلب للمطبخ', 'Review & Send Order', langMode)}
              </span>
            </div>
            <span className="font-extrabold text-base">{fmt(vatCalc.grandTotal)}</span>
          </button>
        </div>
      )}

      {/* Product Detail & Customization Modal */}
      <Modal
        open={Boolean(detailProduct)}
        onClose={() => setDetailProduct(null)}
        title={detailProduct ? `${detailProduct.emoji} ${uiLabel(detailProduct.name_ar, detailProduct.name_en, langMode)}` : ''}
        maxWidthClass="max-w-md"
      >
        {detailProduct && (
          <div className="space-y-4 text-xs">
            {detailProduct.description && (
              <p className="text-gray-600 font-semibold leading-relaxed">{detailProduct.description}</p>
            )}

            <div className="flex items-center justify-between bg-stoneBg rounded-xl px-3 py-2 border border-gray-200">
              <strong className="text-sm font-extrabold" style={{ color: primaryCol }}>
                {fmt(detailProduct.price)}
              </strong>
              <button
                type="button"
                onClick={() => {
                  const shareUrl = window.location.href;
                  const shareText = `${detailProduct.name_ar} (${fmt(detailProduct.price)}) — ${tenant.name_ar}`;
                  if (navigator.share) {
                    void navigator
                      .share({ title: detailProduct.name_ar, text: shareText, url: shareUrl })
                      .catch(() => undefined);
                  } else if (navigator.clipboard?.writeText) {
                    void navigator.clipboard
                      .writeText(`${shareText}\n${shareUrl}`)
                      .then(() => flashToast('📤 تم نسخ رابط الصنف للمشاركة'))
                      .catch(() => flashToast('⚠️ تعذر نسخ رابط الصنف'));
                  } else {
                    flashToast('⚠️ المتصفح لا يدعم النسخ التلقائي');
                  }
                }}
                className="btn btn-ghost btn-sm"
              >
                📤 مشاركة الصنف
              </button>
            </div>

            {detailProduct.allergens && detailProduct.allergens.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {detailProduct.allergens.map((k) => (
                  <span key={k} className="px-2 py-0.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 font-bold">
                    {ALLERGEN_LABELS[k]?.icon || '⚠️'} {ALLERGEN_LABELS[k]?.ar || k}
                  </span>
                ))}
              </div>
            )}

            {!detailProduct.available && (
              <div className="rounded-xl p-3 bg-rose-50 border border-rose-200 text-rose-700 font-extrabold text-center">
                🚫 {uiLabel('عذراً، هذا الصنف نفد حالياً', 'Sorry, this item is currently sold out', langMode)}
              </div>
            )}

            {!isCatalogOnly && detailProduct.available && (
              <>
                {detailGroups.map((g) => (
                  <div key={g.name} role="group" aria-label={g.name} className="space-y-1.5">
                    <p className="font-extrabold text-forest">{g.name}</p>
                    <div className="flex flex-wrap gap-2">
                      {g.options.map((o) => {
                        const active = detailModIds.includes(o.id);
                        const price = o.kind === 'size' ? (Number(detailProduct.price) || 0) + (Number(o.price) || 0) : Number(o.price) || 0;
                        return (
                          <button
                            key={o.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() =>
                              setDetailModIds((prev) => [...prev.filter((x) => !g.options.some((y) => y.id === x)), o.id])
                            }
                            className={`min-h-[44px] rounded-xl border px-3 font-bold ${active ? 'border-forest bg-forest text-white' : 'border-gray-200 bg-stoneBg text-gray-800'}`}
                          >
                            {uiLabel(o.name_ar, o.name_en || smartTranslateFoodPhraseEn(o.name_ar), langMode)}
                            {price > 0 && <span className="block text-[11px]">{o.kind === 'size' ? fmt(price) : `+ ${fmt(price)}`}</span>}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
                {detailExtras.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="font-extrabold text-forest">➕ الإضافات الاختيارية:</p>
                    {detailExtras.map((m) => {
                      const checked = detailModIds.includes(m.id);
                      return (
                        <label
                          key={m.id}
                          className="flex items-center justify-between p-2.5 rounded-xl bg-stoneBg border border-gray-200 cursor-pointer"
                        >
                          <div className="flex items-center gap-2">
                            <input name="public_menu_page_checkbox_3"
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setDetailModIds((prev) =>
                                  prev.includes(m.id) ? prev.filter((x) => x !== m.id) : [...prev, m.id]
                                )
                              }
                            />
                            <span className="font-bold">
                              {uiLabel(m.name_ar, m.name_en || smartTranslateFoodPhraseEn(m.name_ar), langMode)}
                            </span>
                          </div>
                          <span className="font-extrabold text-forest">+ {fmt(m.price)}</span>
                        </label>
                      );
                    })}
                  </div>
                )}

                <div className="space-y-1.5">
                  <p className="font-extrabold text-rose-700">🚫 بدون مكونات (مجاناً):</p>
                  <div className="flex flex-wrap gap-1.5">
                    {(detailProduct.removals && detailProduct.removals.length > 0
                      ? detailProduct.removals
                      : GENERIC_REMOVALS
                    ).map((r) => {
                      const active = detailRemIds.includes(r.id);
                      return (
                        <button
                          key={r.id}
                          type="button"
                          onClick={() =>
                            setDetailRemIds((prev) =>
                              prev.includes(r.id) ? prev.filter((x) => x !== r.id) : [...prev, r.id]
                            )
                          }
                          className={`btn btn-sm ${active ? 'btn-danger-solid' : 'btn-danger'}`}
                        >
                          {uiLabel(r.name_ar, r.name_en, langMode)}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <input name="public_menu_page_text_4"
                  type="text"
                  value={detailNote}
                  onChange={(e) => setDetailNote(e.target.value)}
                  placeholder="ملاحظة خاصة على الصنف..."
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />

                <div className="flex items-center justify-between gap-2 pt-2">
                  <div className="inline-flex items-center gap-2 bg-stoneBg px-2 py-1 rounded-xl border border-gray-200">
                    <button
                      type="button"
                      onClick={() => setDetailQty((q) => Math.max(1, q - 1))}
                      className="w-7 h-7 rounded-lg bg-white font-extrabold"
                    >
                      −
                    </button>
                    <strong className="min-w-[20px] text-center">{detailQty}</strong>
                    <button
                      type="button"
                      onClick={() => setDetailQty((q) => Math.min(MAX_PUBLIC_ITEM_QTY, q + 1))}
                      className="w-7 h-7 rounded-lg bg-forest text-white font-extrabold"
                    >
                      +
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={confirmAddFromDetail}
                    disabled={detailIncomplete}
                    className="btn btn-primary btn-md flex-1"
                  >
                    + إضافة للسلة
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </Modal>

      {/* Customer Cart Checkout Modal */}
      <Modal
        open={cartModalOpen}
        onClose={() => setCartModalOpen(false)}
        title="🛒 مراجعة وإرسال الطلب"
        maxWidthClass="max-w-md"
      >
        <div className="space-y-3 text-xs">
          <div className="space-y-2 max-h-52 overflow-y-auto">
            {cart.map((item) => (
              <div
                key={item.cartKey}
                className="bg-stoneBg rounded-xl p-2.5 border border-gray-200 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <p className="font-extrabold">
                    {item.product.emoji} {uiLabel(item.product.name_ar, item.product.name_en, langMode)}
                  </p>
                  {item.modifiers.length > 0 && (
                    <p className="text-[10px] font-bold text-emerald-700">
                      + {item.modifiers.map((m) => uiLabel(m.name_ar, m.name_en, langMode)).join('، ')}
                    </p>
                  )}
                  {item.removals.length > 0 && (
                    <p className="text-[10px] font-bold text-rose-700">
                      🚫 {item.removals.map((r) => uiLabel(r.name_ar, r.name_en, langMode)).join('، ')}
                    </p>
                  )}
                  {item.itemNote && (
                    <p className="text-[10px] font-bold text-amber-800">📝 {item.itemNote}</p>
                  )}
                  <p className="text-[11px] text-gray-600">
                    {item.qty} × {fmt(item.unitPrice)}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      setCart((prev) =>
                        prev
                          .map((x) => (x.cartKey === item.cartKey ? { ...x, qty: x.qty - 1 } : x))
                          .filter((x) => x.qty > 0)
                      )
                    }
                    className="btn btn-secondary btn-icon-sm"
                  >
                    −
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setCart((prev) =>
                        prev.map((x) =>
                          x.cartKey === item.cartKey
                            ? { ...x, qty: Math.min(MAX_PUBLIC_ITEM_QTY, x.qty + 1) }
                            : x
                        )
                      )
                    }
                    className="btn btn-secondary btn-icon-sm"
                  >
                    +
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Smart Upsell Suggestions */}
          {upsellProducts.length > 0 && (
            <div className="bg-amber-50/70 rounded-2xl p-2.5 border border-amber-200 space-y-1.5">
              <p className="text-[11px] font-extrabold text-amber-950">✨ مقترحات شهية تكمل طلبك:</p>
              <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
                {upsellProducts.map((up) => (
                  <button
                    key={up.id}
                    type="button"
                    onClick={() => addProductQuick(up)}
                    className="bg-white rounded-xl px-2.5 py-1.5 border border-amber-200 flex items-center gap-1.5 shrink-0 hover:border-forest"
                  >
                    <span>{up.emoji}</span>
                    <span className="font-bold text-gray-800">{up.name_ar}</span>
                    <span className="font-extrabold text-forest">+ {fmt(up.price)}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Self-Delivery Switcher (Commission-Free Delivery Zones) */}
          {(() => {
            const deliveryCfg = getTenantDeliveryConfig(md);
            const activeZones = deliveryCfg.zones.filter((z) => z.active);
            if (!deliveryCfg.enabled || activeZones.length === 0) return null;
            const currentZoneId = selectedDeliveryZoneId || activeZones[0].id;
            const quote = computeDeliveryQuote({
              config: deliveryCfg,
              zoneId: currentZoneId,
              orderSubtotal: rawSubtotal,
              decimals: menuDecimals,
            });
            return (
              <div className="bg-emerald-50/70 border border-emerald-200 rounded-2xl p-3 space-y-2.5">
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setFulfillmentMode('pickup_or_dine')}
                    className={`btn btn-sm ${
                      fulfillmentMode === 'pickup_or_dine' ? 'btn-primary' : 'btn-secondary'
                    }`}
                  >
                    {md.disableTables ? '🛍️ استلام من المحل' : '🍽️ محلي / استلام'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setFulfillmentMode('delivery');
                      if (!selectedDeliveryZoneId) setSelectedDeliveryZoneId(activeZones[0].id);
                    }}
                    className={`btn btn-sm ${
                      fulfillmentMode === 'delivery' ? 'btn-primary' : 'btn-secondary'
                    }`}
                  >
                    🚚 توصيل للبيت
                  </button>
                </div>

                {fulfillmentMode === 'delivery' && (
                  <div className="space-y-2">
                    <div>
                      <label htmlFor="pub-delivery-zone" className="block font-bold text-gray-700 mb-1">
                        اختر الحي / نطاق التوصيل *
                      </label>
                      <select
                        id="pub-delivery-zone"
                        value={currentZoneId}
                        onChange={(e) => setSelectedDeliveryZoneId(e.target.value)}
                        className="w-full h-9 px-2.5 bg-white border border-emerald-300 rounded-xl font-bold"
                      >
                        {activeZones.map((z) => (
                          <option key={z.id} value={z.id}>
                            {z.name_ar} — {z.fee > 0 ? `${fmt(z.fee)}` : 'مجاني'} (~{z.eta_minutes} د)
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="pub-delivery-address" className="block font-bold text-gray-700 mb-1">
                        عنوان التوصيل بالتفصيل *
                      </label>
                      <textarea
                        id="pub-delivery-address"
                        name="street_address"
                        autoComplete="street-address"
                        rows={2}
                        value={deliveryAddress}
                        onChange={(e) => setDeliveryAddress(e.target.value)}
                        placeholder="الحي، الشارع، رقم المبنى / الدور، معلم قريب..."
                        className="w-full p-2.5 bg-white border border-emerald-300 rounded-xl font-bold text-xs"
                      />
                    </div>
                    {!quote.valid && quote.zone && (
                      <p className="text-[11px] font-extrabold text-rose-700">
                        ⚠️ الحد الأدنى للتوصيل لهذا الحي هو {fmt(quote.zone.min_order)} (متبقي {fmt(quote.minOrderShortfall)})
                      </p>
                    )}
                    {quote.isFreeDelivery && (
                      <p className="text-[11px] font-extrabold text-emerald-800">
                        🎉 تهانينا! طلبك مؤهل للتوصيل المجاني
                      </p>
                    )}
                  </div>
                )}
              </div>
            );
          })()}

          <div className="grid grid-cols-2 gap-2">
            {md.disableTables ? (
              <div>
                <span className="font-bold text-gray-700 block mb-1">نوع الاستلام:</span>
                <div className="h-9 px-2.5 bg-forest-soft border border-forest/20 rounded-xl font-extrabold text-forest flex items-center text-xs">
                  🛍️ استلام مباشر من المحل
                </div>
              </div>
            ) : (
              <div>
                <label htmlFor="pub-cart-table-sel" className="font-bold text-gray-700 block mb-1">رقم الطاولة:</label>
                <select
                  id="pub-cart-table-sel"
                  value={tableNumber}
                  onChange={(e) => setTableNumber(e.target.value)}
                  className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                >
                  {hasCustomTableOption && (
                    <option value={tableNumber}>طاولة {tableNumber}</option>
                  )}
                  {safeTableOptions.map((t) => (
                    <option key={t} value={t}>
                      طاولة {t}
                    </option>
                  ))}
                  <option value="سفري">طلب سفري / استلام</option>
                </select>
              </div>
            )}
            <div>
              <label htmlFor="pub-cart-phone-inp" className="font-bold text-gray-700 block mb-1">رقم الجوال (اختياري):</label>
              <input
                id="pub-cart-phone-inp"
                type="tel"
                dir="ltr"
                value={custPhone}
                onChange={(e) => setCustPhone(e.target.value)}
                placeholder="05xxxxxxxx"
                className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-mono font-bold"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <input name="public_menu_page_text_5"
              type="text"
              aria-label="الاسم (اختياري)"
              value={custName}
              onChange={(e) => setCustName(e.target.value)}
              placeholder="الاسم (اختياري)"
              className="h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
            />
            <input name="public_menu_page_text_6"
              type="text"
              aria-label={md.disableTables ? 'ملاحظة للتحضير والتغليف' : 'ملاحظة للمطبخ'}
              value={orderNotes}
              onChange={(e) => setOrderNotes(e.target.value)}
              placeholder={md.disableTables ? 'ملاحظة للتحضير / التغليف...' : 'ملاحظة للمطبخ...'}
              className="h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
            />
          </div>

          {coupons.length > 0 && (
            <div className="flex items-center gap-1.5">
              <input name="public_menu_page_text_7"
                type="text"
                aria-label="كود الخصم"
                dir="ltr"
                value={couponInput}
                onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
                placeholder="كود الخصم..."
                className="flex-1 h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-mono font-bold uppercase"
              />
              <button
                type="button"
                onClick={() => handleApplyCouponCode(couponInput)}
                className="btn btn-soft btn-sm"
              >
                تطبيق
              </button>
              {appliedCouponCode && (
                <button
                  type="button"
                  onClick={() => {
                    setAppliedCouponCode(null);
                    setCouponInput('');
                    setCouponFeedback('');
                  }}
                  className="btn btn-danger btn-sm"
                  title="إلغاء الكوبون"
                >
                  ✕
                </button>
              )}
            </div>
          )}
          {couponBelowMinimum && activeCoupon ? (
            <p className="text-[11px] font-bold text-amber-800">
              ⚠️ الحد الأدنى لتطبيق الكود ({activeCoupon.code}) هو {fmt(activeCoupon.min_order)} — أضف أصنافاً لتفعيله.
            </p>
          ) : (
            couponFeedback && <p className="text-[11px] font-bold">{couponFeedback}</p>
          )}

          <div className="bg-stoneBg rounded-2xl p-3 border border-gray-200 space-y-1">
            <div className="flex justify-between">
              <span>المجموع الفرعي:</span>
              <strong>{fmt(rawSubtotal)}</strong>
            </div>
            {couponDiscount > 0 && (
              <div className="flex justify-between text-rose-600">
                <span>خصم الكوبون:</span>
                <strong>- {fmt(couponDiscount)}</strong>
              </div>
            )}
            {tenant.vat_mode !== 'none' && (tenant.vat_rate || 0) > 0 && (
              <div className="flex justify-between">
                <span>
                  الضريبة ({tenant.vat_rate}%
                  {tenant.vat_mode === 'inclusive' ? ' شاملة' : ''}):
                </span>
                <strong>{fmt(vatCalc.vatAmount)}</strong>
              </div>
            )}
            {(() => {
              const deliveryCfg = getTenantDeliveryConfig(md);
              const activeZones = deliveryCfg.zones.filter((z) => z.active);
              const isDel =
                fulfillmentMode === 'delivery' && deliveryCfg.enabled && activeZones.length > 0;
              const quote = isDel
                ? computeDeliveryQuote({
                    config: deliveryCfg,
                    zoneId: selectedDeliveryZoneId || activeZones[0].id,
                    orderSubtotal: rawSubtotal,
                    decimals: menuDecimals,
                  })
                : null;
              const displayTotal = quote
                ? roundMoney(vatCalc.grandTotal + quote.deliveryFee, menuDecimals)
                : vatCalc.grandTotal;
              return (
                <>
                  {quote && (
                    <div className="flex justify-between text-emerald-800 font-bold">
                      <span>رسوم التوصيل ({quote.zone?.name_ar}):</span>
                      <strong>{quote.deliveryFee > 0 ? fmt(quote.deliveryFee) : 'مجاني 🎉'}</strong>
                    </div>
                  )}
                  <div className="flex justify-between text-sm font-extrabold text-forest pt-1 border-t border-gray-200">
                    <span>الإجمالي:</span>
                    <strong>{fmt(displayTotal)}</strong>
                  </div>
                </>
              );
            })()}
          </div>

          <button
            type="button"
            disabled={submittingOrder || cart.length === 0}
            onClick={() => void handleSubmitOrder()}
            className="btn btn-primary btn-lg w-full"
          >
            {submittingOrder ? '⏳ جاري الإرسال...' : '🚀 إرسال الطلب إلى المطبخ والكاشير'}
          </button>
        </div>
      </Modal>

      {/* Waiter Call Modal */}
      <Modal
        open={waiterModalOpen}
        onClose={() => setWaiterModalOpen(false)}
        title={`🔔 نداء المضيف — ${formatPublicTableLabel(tableNumber, langMode)}`}
        maxWidthClass="max-w-xs"
      >
        <div className="space-y-2.5">
          <button
            type="button"
            disabled={sendingWaiterCall}
            onClick={() => void handleWaiterCall('waiter')}
            className="btn btn-primary btn-md w-full"
          >
            🙋‍♂️ استدعاء المضيف إلى الطاولة
          </button>
          <button
            type="button"
            disabled={sendingWaiterCall}
            onClick={() => void handleWaiterCall('bill')}
            className="btn btn-secondary btn-md w-full"
          >
            🧾 طلب الفاتورة / جهاز مدى
          </button>
          <button
            type="button"
            disabled={sendingWaiterCall}
            onClick={() => void handleWaiterCall('supplies')}
            className="btn btn-secondary btn-md w-full"
          >
            💧 طلب ماء / مناديل إضافية
          </button>
        </div>
      </Modal>

      {/* Customer Loyalty & Digital Wallet Pass Modal */}
      <CustomerWalletModal
        open={walletModalOpen}
        onClose={() => setWalletModalOpen(false)}
        tenant={tenant}
        initialName={custName}
        initialPhone={custPhone}
        onNotify={(msg) => flashToast(msg)}
      />
    </div>
  );
}

export default PublicMenuPage;
