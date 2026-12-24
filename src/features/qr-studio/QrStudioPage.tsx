import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Modal } from '../../components/ui';
import type { DisplayLangMode, VatMode } from '../../contracts/constants';
import { getDefaultQRDesign, type QRDesignConfig } from '../../contracts/types';
import { db, writeWithOutbox } from '../../db/dexie';
import { generateUuidV4 } from '../../services/crypto';
import { hasStaffPermission, hasSubscriptionFeature } from '../../services/entitlements';
import { formatDateTime, triggerElementPrint } from '../../services/formatters';
import { normalizeTaxDigits } from '../../services/saudiCompliance';
import {
  getQrCardPalette,
  printAllTablesQrSheet,
  renderFullQrCardPngDataUrl,
  renderStyledQrCanvas,
} from '../../services/qrCanvas';
import {
  buildShortLocalTableUrl,
  buildWifiQrPayload,
  fetchLocalLanNetworkInfo,
  getOfflineLanBootstrap,
  isOfflineLanMode,
  printTwoStepLocalQrTablesSheet,
  type LocalNetworkInfo,
} from '../../services/localLanBridge';
import {
  clearTenantTransactions,
  exportTenantBackupJson,
  parseTenantBackupJson,
  resetTenantDemoDataset,
  restoreTenantBackupBundle,
} from '../../services/tenantBackup';
import { isTablesDisabledForTenant } from '../../services/sweetsMode';
import { isProductionCloudSaasMode, useAuthStore } from '../../stores/authStore';
import { useCatalogStore } from '../../stores/catalogStore';
import { useFinanceStore } from '../../stores/financeStore';
import { useOpsStore } from '../../stores/opsStore';
import { useSyncStore } from '../../stores/syncStore';
import { useUiStore } from '../../stores/uiStore';
import { MenuDesignerModal } from '../menu-studio/MenuDesignerModal';
import { WalletPassStudioModal } from './WalletPassStudioModal';

function hexLuminance(hex: string): number {
  const clean = String(hex || '#000000').replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, '0').slice(0, 6);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const parsed = parseInt(full.slice(i, i + 2), 16);
    return (Number.isNaN(parsed) ? 0 : parsed) / 255;
  });
  const lin = (v: number) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function getQrContrast(hexA: string, hexB: string): number {
  const l1 = hexLuminance(hexA);
  const l2 = hexLuminance(hexB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const CENTER_ICONS = ['🍽️', '☕', '🍔', '🍕', '🧁', '📱'];

export function QrStudioPage() {
  const session = useAuthStore((s) => s.session);
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const activeBranch = useAuthStore((s) => s.activeBranch);
  const activeStaff = useAuthStore((s) => s.activeStaff);
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const openFeatureLockedModal = useAuthStore((s) => s.openFeatureLockedModal);
  const reloadPlanMatrixAndTenants = useAuthStore((s) => s.reloadPlanMatrixAndTenants);

  const loadCatalog = useCatalogStore((s) => s.loadCatalog);
  const feedbacks = useOpsStore((s) => s.feedbacks);
  const loadOps = useOpsStore((s) => s.loadOps);
  const deleteFeedback = useOpsStore((s) => s.deleteFeedback);
  const loadFinance = useFinanceStore((s) => s.loadFinance);
  const refreshStats = useSyncStore((s) => s.refreshStats);
  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);

  const noTables = isTablesDisabledForTenant(activeTenant);
  const [pickedTable, setSelectedTable] = useState('1');
  const selectedTable = noTables ? 'سفري' : pickedTable;
  const [qrTab, setQrTab] = useState<'card' | 'pattern' | 'text'>('card');
  const [qrConfig, setQrConfig] = useState<QRDesignConfig>(getDefaultQRDesign());
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [menuDesignerOpen, setMenuDesignerOpen] = useState(false);
  const [walletStudioOpen, setWalletStudioOpen] = useState(false);
  const [feedbacksOpen, setFeedbacksOpen] = useState(false);

  // Quick Store & Tax Settings state
  const [storeName, setStoreName] = useState('');
  const [vatNumber, setVatNumber] = useState('');
  const [address, setAddress] = useState('');
  const [vatMode, setVatMode] = useState<VatMode>('inclusive');
  const [vatRate, setVatRate] = useState('15');
  const [tableCount, setTableCount] = useState('12');
  const [footerNote, setFooterNote] = useState('');
  const [posLangMode, setPosLangMode] = useState<DisplayLangMode>('both');
  const [kdsLangMode, setKdsLangMode] = useState<DisplayLangMode>('both');
  const [savingQr, setSavingQr] = useState(false);
  const [savingStore, setSavingStore] = useState(false);
  const [printingAll, setPrintingAll] = useState(false);

  // Offline Local LAN Router + Wi-Fi QR Menu state
  const offlineLanActive = isOfflineLanMode();
  const [lanInfo, setLanInfo] = useState<LocalNetworkInfo | null>(null);
  const [lanBaseUrl, setLanBaseUrl] = useState<string>(
    () => getOfflineLanBootstrap()?.primaryLanUrl || ''
  );
  const [wifiSsid, setWifiSsid] = useState('');
  const [wifiPassword, setWifiPassword] = useState('');
  const [wifiSecurity, setWifiSecurity] = useState<'WPA' | 'nopass'>('WPA');
  const [wifiQrDataUrl, setWifiQrDataUrl] = useState('');
  const [printingTwoStep, setPrintingTwoStep] = useState(false);

  const importInputRef = useRef<HTMLInputElement>(null);

  const toColorInputHex = (val: string | undefined, fallback: string): string => {
    const s = String(val || '').trim();
    if (/^#[0-9a-fA-F]{6}$/.test(s)) return s;
    if (/^#[0-9a-fA-F]{3}$/.test(s)) {
      return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
    }
    return fallback;
  };

  // Hydrate studio forms and close modals ONLY on tenant switch (never wipe unsaved edits on branch/table updates)
  useEffect(() => {
    setMenuDesignerOpen(false);
    setWalletStudioOpen(false);
    setFeedbacksOpen(false);
    if (!activeTenant) return;
    setQrConfig({ ...getDefaultQRDesign(), ...(activeTenant.qr_design || {}) });
    setStoreName(activeTenant.name_ar);
    setVatNumber(activeTenant.vat_number || '');
    setAddress(activeTenant.address || '');
    setVatMode(activeTenant.vat_mode);
    setVatRate(String(activeTenant.vat_rate));
    const maxTables = Math.max(1, activeTenant.table_count || 12);
    setTableCount(String(maxTables));
    setSelectedTable((curr) => (curr !== 'سفري' && Number(curr) > maxTables ? '1' : curr));
    setFooterNote(activeTenant.footer_note || '');
    setPosLangMode(activeTenant.pos_lang_mode || 'both');
    setKdsLangMode(activeTenant.kds_lang_mode || 'both');
    try {
      const savedWifi = localStorage.getItem(`nuzum_lan_wifi_${activeTenant.id}`);
      if (savedWifi) {
        const parsed = JSON.parse(savedWifi) as {
          ssid?: string;
          password?: string;
          security?: 'WPA' | 'nopass';
          lanBaseUrl?: string;
        };
        setWifiSsid(parsed.ssid || '');
        setWifiPassword(parsed.password || '');
        setWifiSecurity(parsed.security === 'nopass' ? 'nopass' : 'WPA');
        if (parsed.lanBaseUrl && /^https?:\/\//i.test(parsed.lanBaseUrl)) {
          setLanBaseUrl(parsed.lanBaseUrl);
        }
      }
    } catch {
      // Ignore storage error
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTenant?.id]);

  // Discover real LAN router IP automatically when running in Offline LAN Mode
  useEffect(() => {
    if (!offlineLanActive) return;
    let cancelled = false;
    void fetchLocalLanNetworkInfo().then((info) => {
      if (cancelled || !info) return;
      setLanInfo(info);
      setLanBaseUrl((curr) => curr || info.primaryLanUrl);
    });
    return () => {
      cancelled = true;
    };
  }, [offlineLanActive]);

  useEffect(() => {
    if (!wifiSsid.trim()) {
      setWifiQrDataUrl('');
      return;
    }
    let cancelled = false;
    const payload = buildWifiQrPayload({
      ssid: wifiSsid,
      password: wifiPassword,
      security: wifiSecurity,
    });
    void import('qrcode')
      .then((QR) =>
        QR.toDataURL(payload, {
          width: 220,
          margin: 1,
          errorCorrectionLevel: 'M',
          color: { dark: '#111827', light: '#FFFFFF' },
        })
      )
      .then((url) => {
        if (!cancelled) setWifiQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setWifiQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [wifiSsid, wifiPassword, wifiSecurity]);

  // Clamp selected table cleanly if table_count changes
  useEffect(() => {
    if (!activeTenant) return;
    const maxTables = Math.max(1, activeTenant.table_count || 12);
    setSelectedTable((curr) => (curr !== 'سفري' && Number(curr) > maxTables ? '1' : curr));
  }, [activeTenant?.table_count]);

  // Reload catalog & ops when tenant or branch changes
  useEffect(() => {
    if (!activeTenant) return;
    void loadCatalog(activeTenant.id, activeBranch?.id ?? null);
    void loadOps(activeTenant.id, activeBranch?.id ?? null);
  }, [activeTenant?.id, activeBranch?.id, loadCatalog, loadOps]);

  const branchQuery = activeBranch?.id ? `&branch=${encodeURIComponent(activeBranch.id)}` : '';
  const effectiveOrigin = (
    offlineLanActive && lanBaseUrl.trim() && /^https?:\/\//i.test(lanBaseUrl.trim())
      ? lanBaseUrl.trim()
      : window.location.origin
  ).replace(/\/+$/, '');
  const menuUrl = activeTenant
    ? offlineLanActive
      ? buildShortLocalTableUrl(effectiveOrigin, selectedTable)
      : `${effectiveOrigin}/m/${encodeURIComponent(activeTenant.slug)}?table=${encodeURIComponent(selectedTable)}${branchQuery}`
    : '';

  const darkHex = toColorInputHex(
    qrConfig.qrDarkColor,
    toColorInputHex(activeTenant?.primary_color, '#1E4D3B')
  );
  const eyeHex = toColorInputHex(qrConfig.qrEyeColor, darkHex);
  const bgHex = toColorInputHex(qrConfig.qrBgColor, '#FFFFFF');
  const lowContrast =
    getQrContrast(darkHex, bgHex) < 3.2 || getQrContrast(eyeHex, bgHex) < 3.2;

  useEffect(() => {
    if (!menuUrl || !activeTenant) return;
    let cancelled = false;
    void renderStyledQrCanvas({
      url: menuUrl,
      cfg: qrConfig,
      tenant: activeTenant,
      size: 280,
    })
      .then((cv) => {
        if (!cancelled) setQrDataUrl(cv.toDataURL('image/png'));
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [menuUrl, activeTenant, qrConfig]);

  if (!activeTenant) return null;

  const updateDesign = <K extends keyof QRDesignConfig>(key: K, val: QRDesignConfig[K]) => {
    setQrConfig((prev) => ({ ...prev, [key]: val }));
  };

  const handleResetQrDesign = () => {
    setQrConfig(getDefaultQRDesign());
    showToast('🔄 تمت استعادة التصميم الافتراضي للباركود', 'amber');
  };

  const canEditTenantSettings = isSuperAdmin || activeStaff?.role === 'owner';
  const canExportBackup = canEditTenantSettings || hasStaffPermission(activeStaff, 'canViewReports');
  const cloudSaasMode = isProductionCloudSaasMode();

  const handleSaveQrDesign = async () => {
    if (savingQr) return;
    if (!canEditTenantSettings) {
      showToast('⚠️ حفظ تصميم باركود QR متاح لمالك المنشأة فقط', 'amber');
      return;
    }
    const tid = activeTenant.id;
    setSavingQr(true);
    try {
      const nowIso = new Date().toISOString();
      const freshTenant = (await db.tenants.get(tid)) || activeTenant;
      const updated = {
        ...freshTenant,
        qr_design: qrConfig,
        updated_at: nowIso,
      };
      await writeWithOutbox({
        table: db.tenants,
        record: updated,
        tenantId: tid,
        entityType: 'tenant',
        outboxPayload: { id: tid, qr_design: qrConfig, updated_at: nowIso },
      });
      if (useAuthStore.getState().activeTenant?.id === tid) {
        useAuthStore.setState({ activeTenant: updated });
      }
      await reloadPlanMatrixAndTenants();
      await refreshStats();
      showToast('💾 تم حفظ تصميم باركود QR بنجاح', 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ تصميم QR', 'rose');
    } finally {
      setSavingQr(false);
    }
  };

  const handleSaveQuickStoreSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (savingStore) return;
    if (!canEditTenantSettings) {
      showToast('⚠️ تعديل إعدادات المتجر متاح لمالك المنشأة فقط', 'amber');
      return;
    }
    if (!storeName.trim()) return;
    const rawTable = Number(tableCount);
    if (!Number.isFinite(rawTable) || rawTable < 1 || rawTable > 200) {
      showToast('⚠️ عدد الطاولات يجب أن يكون بين 1 و 200', 'amber');
      return;
    }
    const rawVat = vatMode === 'none' ? 0 : Number(vatRate);
    if (!Number.isFinite(rawVat) || rawVat < 0 || rawVat > 30) {
      showToast('⚠️ نسبة الضريبة يجب أن تكون بين 0% و 30%', 'amber');
      return;
    }
    const tid = activeTenant.id;
    setSavingStore(true);
    try {
      const nextTableCount = Math.min(200, Math.max(1, Math.floor(rawTable)));
      const nowIso = new Date().toISOString();
      const patch = {
        name_ar: storeName.trim(),
        vat_number: normalizeTaxDigits(vatNumber),
        address: address.trim(),
        vat_mode: vatMode,
        vat_rate: vatMode === 'none' ? 0 : rawVat,
        table_count: nextTableCount,
        footer_note: footerNote.trim(),
        pos_lang_mode: posLangMode,
        kds_lang_mode: kdsLangMode,
        updated_at: nowIso,
      };
      const freshTenant = (await db.tenants.get(tid)) || activeTenant;
      const updated = {
        ...freshTenant,
        ...patch,
      };
      await writeWithOutbox({
        table: db.tenants,
        record: updated,
        tenantId: tid,
        entityType: 'tenant',
        outboxPayload: { id: tid, ...patch },
      });
      if (useAuthStore.getState().activeTenant?.id === tid) {
        useAuthStore.setState({ activeTenant: updated });
      }
      setTableCount(String(nextTableCount));
      setSelectedTable((curr) => (curr !== 'سفري' && Number(curr) > nextTableCount ? '1' : curr));
      await reloadPlanMatrixAndTenants();
      await refreshStats();
      showToast('✅ تم حفظ إعدادات المتجر والضريبة بنجاح', 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ إعدادات المتجر', 'rose');
    } finally {
      setSavingStore(false);
    }
  };

  const handleDownloadFullCardPng = async () => {
    try {
      const label =
        selectedTable === 'سفري' ? 'طلبات خارجية / سفري' : `طاولة رقم ${selectedTable}`;
      const cardCfg = noTables ? { ...qrConfig, showTableBadge: false } : qrConfig;
      const dataUrl = await renderFullQrCardPngDataUrl({
        url: menuUrl,
        tableLabel: label,
        cfg: cardCfg,
        tenant: activeTenant,
      });
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = noTables
        ? `qr-card-${activeTenant.slug}.png`
        : `qr-card-${activeTenant.slug}-table-${selectedTable}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      showToast('⬇️ تم تحميل البطاقة الكاملة بدقة عالية PNG', 'forest');
    } catch {
      showToast('تعذر تصدير البطاقة', 'rose');
    }
  };

  const handleDownloadQrOnlyPng = async () => {
    try {
      const canvas = await renderStyledQrCanvas({
        url: menuUrl,
        cfg: qrConfig,
        tenant: activeTenant,
        size: 800,
      });
      const a = document.createElement('a');
      a.href = canvas.toDataURL('image/png');
      a.download = noTables
        ? `qr-${activeTenant.slug}.png`
        : `qr-${activeTenant.slug}-table-${selectedTable}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      showToast('⬇️ تم تحميل صورة الباركود المخصص بدقة 800×800', 'forest');
    } catch {
      showToast('تعذر تحميل صورة QR', 'rose');
    }
  };

  const handlePrintAllTables = async () => {
    if (printingAll) return;
    setPrintingAll(true);
    try {
      showToast('⏳ جاري تجهيز ورقة A4 لجميع الطاولات...', 'forest');
      const res = await printAllTablesQrSheet({
        tenant: activeTenant,
        cfg: qrConfig,
        branchId: activeBranch?.id ?? null,
        baseOrigin: effectiveOrigin,
        useShortLocalPaths: offlineLanActive,
      });
      if (!res.ok) {
        showToast(res.error || 'تعذر فتح نافذة الطباعة', 'rose');
      }
    } catch {
      showToast('تعذر تجهيز ورقة طباعة الطاولات', 'rose');
    } finally {
      setPrintingAll(false);
    }
  };

  const reloadAllTenantStores = async () => {
    await reloadPlanMatrixAndTenants();
    await Promise.all([
      loadCatalog(activeTenant.id, activeBranch?.id ?? null),
      loadOps(activeTenant.id, activeBranch?.id ?? null),
      loadFinance(activeTenant.id, activeBranch?.id ?? null),
      refreshStats(),
    ]);
  };

  const handleImportBackupFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!canEditTenantSettings) {
      showToast('⚠️ استعادة النسخ الاحتياطية متاحة لمالك المنشأة فقط', 'amber');
      return;
    }
    if (cloudSaasMode) {
      showToast('🛡️ الاستيراد المحلي معطّل في الوضع السحابي لحماية طابور المزامنة والسجلات الضريبية.', 'amber');
      return;
    }
    try {
      const rawText = await file.text();
      const parsed = parseTenantBackupJson(rawText);
      if (!parsed.ok || !parsed.bundle) {
        showToast(parsed.error || 'ملف النسخة الاحتياطية غير صالح', 'rose');
        return;
      }
      const bundleToRestore = parsed.bundle;
      openConfirm({
        title: 'استعادة نسخة احتياطية للمنشأة',
        message: `سيتم استبدال بيانات المنشأة الحالية بالملف المستورد (${bundleToRestore.orders.length} فاتورة، ${bundleToRestore.products.length} صنف). هل تود المتابعة؟`,
        confirmLabel: 'نعم، استعادة الآن',
        danger: true,
        onConfirm: async () => {
          try {
            await restoreTenantBackupBundle(activeTenant, bundleToRestore);
            await reloadAllTenantStores();
            showToast('✅ تمت استعادة بيانات المنشأة من النسخة الاحتياطية بنجاح', 'forest');
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'تعذر استعادة النسخة الاحتياطية', 'rose');
          }
        },
      });
    } catch {
      showToast('تعذر قراءة ملف النسخة الاحتياطية', 'rose');
    }
  };

  const paletteStyle = getQrCardPalette(
    qrConfig,
    activeTenant.primary_color,
    activeTenant.accent_color
  );

  const tableOptions = [
    ...Array.from({ length: Math.max(1, activeTenant.table_count) }, (_, i) => String(i + 1)),
    'سفري',
  ];

  const avgRating =
    feedbacks.length > 0
      ? (feedbacks.reduce((s, f) => s + f.rating, 0) / feedbacks.length).toFixed(1)
      : '0.0';

  const hasQrMenuFeature = isSuperAdmin || hasSubscriptionFeature(activeTenant, planMatrix, 'qrMenu');

  return (
    <div className="space-y-5">
      {!hasQrMenuFeature && (
        <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-950">
          <div className="space-y-0.5">
            <p className="font-extrabold">🔒 منيو QR العام غير مفعّل في باقتك الحالية</p>
            <p className="text-[11px] text-amber-900">
              صفحة المنيو العامة للزبائن مقفلة حالياً حسب صلاحيات الباقة — يمكنك ترقية الباقة لتفعيل منيو QR.
            </p>
          </div>
          <button
            type="button"
            onClick={() => openFeatureLockedModal('qrMenu')}
            className="btn btn-primary btn-sm"
          >
            💎 عرض تفاصيل الترقية
          </button>
        </div>
      )}
      <div className="bg-white rounded-2xl p-4 border border-gray-200 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-extrabold text-gray-900">
            🔳 باركود المنيو والنسخ الاحتياطي وإعدادات المتجر
          </h1>
          <p className="text-xs text-gray-500">
            خصّص بطاقة QR للمنيو وبطاقة المحفظة وإعدادات المتجر والنسخ الاحتياطي للمنشأة
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="segmented-group overflow-x-auto">
            <button
              type="button"
              onClick={() => {
                setMenuDesignerOpen(false);
                setWalletStudioOpen(false);
              }}
              className={`segmented-item ${!menuDesignerOpen && !walletStudioOpen ? 'is-active' : ''}`}
            >
              🔳 باركود QR والإعدادات
            </button>
            <button
              type="button"
              onClick={() => {
                if (!isSuperAdmin && !hasSubscriptionFeature(activeTenant, planMatrix, 'menuDesigner')) {
                  openFeatureLockedModal('menuDesigner');
                  return;
                }
                setWalletStudioOpen(false);
                setMenuDesignerOpen(true);
              }}
              className={`segmented-item ${menuDesignerOpen ? 'is-active' : ''}`}
            >
              🎨 استوديو المنيو
            </button>
            <button
              type="button"
              onClick={() => {
                if (!isSuperAdmin && !hasSubscriptionFeature(activeTenant, planMatrix, 'walletPass')) {
                  openFeatureLockedModal('walletPass');
                  return;
                }
                setMenuDesignerOpen(false);
                setWalletStudioOpen(true);
              }}
              className={`segmented-item ${walletStudioOpen ? 'is-active' : ''}`}
            >
              💳 بطاقة المحفظة
            </button>
          </div>
          <button
            type="button"
            onClick={() => {
              if (!isSuperAdmin && !hasSubscriptionFeature(activeTenant, planMatrix, 'feedbacks')) {
                openFeatureLockedModal('feedbacks');
                return;
              }
              setFeedbacksOpen(true);
            }}
            className="btn btn-secondary btn-md"
          >
            ⭐ تقييمات الزبائن ({feedbacks.length})
          </button>
          {!menuDesignerOpen && !walletStudioOpen && (
            <button
              type="button"
              disabled={savingQr}
              onClick={() => {
                if (!hasQrMenuFeature) {
                  openFeatureLockedModal('qrMenu');
                  return;
                }
                void handleSaveQrDesign();
              }}
              className="btn btn-primary btn-md"
            >
              {savingQr ? 'جاري الحفظ...' : '💾 حفظ تصميم QR'}
            </button>
          )}
        </div>
      </div>

      {menuDesignerOpen ? (
        <MenuDesignerModal open inline onClose={() => setMenuDesignerOpen(false)} />
      ) : walletStudioOpen ? (
        <WalletPassStudioModal open inline onClose={() => setWalletStudioOpen(false)} />
      ) : (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Card Live Preview + Export Actions (7 cols) */}
        <div className="lg:col-span-7 space-y-5">
          <div className="bg-white rounded-2xl p-5 border border-gray-200 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 pb-3">
              <h2 className="font-extrabold text-base text-gray-900">{noTables ? 'معاينة بطاقة المنيو الحية' : 'معاينة بطاقة الطاولة الحية'}</h2>
              {!noTables && (
              <div className="flex items-center gap-2">
                <label htmlFor="qr-table-select" className="text-xs font-bold text-gray-700">
                  الطاولة:
                </label>
                <select
                  id="qr-table-select"
                  value={selectedTable}
                  onChange={(e) => setSelectedTable(e.target.value)}
                  className="h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-extrabold text-forest"
                >
                  {tableOptions.map((t) => (
                    <option key={t} value={t}>
                      {t === 'سفري' ? 'طلبات خارجية / سفري' : `طاولة رقم ${t}`}
                    </option>
                  ))}
                </select>
              </div>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-start">
              {/* Printable Card */}
              <div className="space-y-2">
                <div
                  id="printable-qr-card"
                  className={`p-6 text-center border-4 mx-auto w-full max-w-xs relative overflow-hidden ${
                    qrConfig.cardCorners === 'sharp'
                      ? 'rounded-xl'
                      : qrConfig.cardCorners === 'balanced'
                      ? 'rounded-2xl'
                      : qrConfig.cardCorners === 'pill'
                      ? 'rounded-[32px]'
                      : 'rounded-3xl'
                  }`}
                  style={{
                    background: `linear-gradient(180deg, ${paletteStyle.bgStart}, ${paletteStyle.bgEnd})`,
                    color: paletteStyle.text,
                    borderColor: paletteStyle.border,
                  }}
                >
                  {paletteStyle.topBar && (
                    <div
                      className="absolute inset-x-0 top-0 h-2.5"
                      style={{ backgroundColor: paletteStyle.topBar }}
                    />
                  )}
                  {qrConfig.showHeaderLogo && (
                    <div
                      className="w-12 h-12 rounded-2xl mx-auto flex items-center justify-center text-2xl mb-2 overflow-hidden"
                      style={{ backgroundColor: paletteStyle.logoBg }}
                    >
                      {activeTenant.logo_url ? (
                        <img
                          src={activeTenant.logo_url}
                          alt={activeTenant.name_ar}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        activeTenant.logo_emoji || '🌿'
                      )}
                    </div>
                  )}
                  <h3 className="font-extrabold text-lg">{activeTenant.name_ar}</h3>

                  {qrConfig.showTableBadge && !noTables && (
                    <span
                      className="inline-block text-xs font-extrabold px-3.5 py-1 rounded-full my-2"
                      style={{
                        backgroundColor: paletteStyle.pillBg,
                        color: paletteStyle.pillText,
                      }}
                    >
                      {selectedTable === 'سفري' ? 'طلبات سفري' : `طاولة رقم ${selectedTable}`}
                    </span>
                  )}

                  <div
                    className="p-2.5 rounded-2xl my-3 inline-block relative border border-black/10"
                    style={{ backgroundColor: bgHex }}
                  >
                    {qrDataUrl ? (
                      <img src={qrDataUrl} alt="Menu QR" className="w-40 h-40 block" />
                    ) : (
                      <div className="w-40 h-40 flex items-center justify-center text-xs text-gray-400">
                        QR
                      </div>
                    )}
                  </div>

                  <p className="font-extrabold text-sm">{qrConfig.headlineText}</p>
                  {qrConfig.sublineText && (
                    <p className="text-[11px] opacity-80 mt-0.5">{qrConfig.sublineText}</p>
                  )}
                </div>

                {lowContrast && (
                  <div className="rounded-xl px-3 py-2 bg-amber-50 border border-amber-300 text-amber-950 text-[11px] font-extrabold text-center">
                    ⚠️ التباين بين لون الباركود والخلفية منخفض — اختر لوناً أغمق لمسح أسرع
                  </div>
                )}
              </div>

              {/* Export Actions & Live Links */}
              <div className="space-y-3 text-xs">
                <div className="bg-stoneBg rounded-2xl p-3 border border-gray-200 space-y-1.5">
                  <p className="text-[11px] font-extrabold text-gray-600">
                    {noTables ? 'رابط المنيو المباشر:' : 'رابط المنيو المباشر لهذه الطاولة:'}
                  </p>
                  <div className="flex items-center gap-1.5">
                    <input name="qr_studio_page_text_1"
                      type="text"
                      readOnly
                      aria-label="رابط المنيو المباشر"
                      dir="ltr"
                      value={menuUrl}
                      className="w-full h-9 px-2.5 bg-white border border-gray-200 rounded-xl text-[11px] font-mono text-gray-600"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
                          await navigator.clipboard.writeText(menuUrl);
                          showToast('📋 تم نسخ رابط المنيو', 'forest');
                        } catch {
                          showToast('⚠️ تعذر النسخ التلقائي — انسخ الرابط يدوياً', 'amber');
                        }
                      }}
                      className="btn btn-secondary btn-sm shrink-0"
                    >
                      📋 نسخ
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => triggerElementPrint('printable-qr-card', 'print-a4')}
                    className="btn btn-primary btn-md"
                  >
                    🖨️ طباعة البطاقة
                  </button>
                  {!noTables && (
                    <button
                      type="button"
                      disabled={printingAll}
                      onClick={() => void handlePrintAllTables()}
                      className="btn btn-accent btn-md"
                    >
                      {printingAll ? '⏳ جاري التجهيز...' : '🗂️ كل الطاولات A4'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleDownloadFullCardPng()}
                    className="btn btn-soft btn-md"
                  >
                    ⬇️ البطاقة PNG
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDownloadQrOnlyPng()}
                    className="btn btn-secondary btn-md"
                  >
                    🔳 الباركود PNG
                  </button>
                </div>

                <div className="pt-2 border-t border-gray-100 grid grid-cols-2 gap-2">
                  <Link
                    to={`/m/${encodeURIComponent(activeTenant.slug)}?table=${encodeURIComponent(selectedTable)}${branchQuery}`}
                    className="btn btn-accent btn-sm"
                  >
                    📱 فتح المنيو الحي
                  </Link>
                  <Link
                    to={`/tv-menu/${encodeURIComponent(activeTenant.slug)}${activeBranch?.id ? `?branch=${encodeURIComponent(activeBranch.id)}` : ''}`}
                    className="btn btn-secondary btn-sm"
                  >
                    📺 لوحة TV Menu
                  </Link>
                </div>
              </div>
            </div>
          </div>

          {/* Local Router Wi-Fi + Offline LAN QR Menu Bridge Card */}
          <div className="bg-white rounded-2xl p-5 border-2 border-emerald-200 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 pb-3">
              <div>
                <h2 className="font-extrabold text-sm sm:text-base text-forest">
                  📡 ربط باركود المنيو بشبكة راوتر المطعم (Offline Local Wi-Fi)
                </h2>
                <p className="text-[11px] text-gray-600 mt-0.5">
                  يمسح الزبون باركود الواي فاي ليتصل بالراوتر الداخلي ثم يمسح باركود المنيو ليصل طلبه فوراً إلى شاشة الكاشير بدون إنترنت
                </p>
              </div>
              {offlineLanActive && (
                <span className="px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-extrabold">
                  🟢 خادم LAN نشط (منفذ {lanInfo?.port ?? getOfflineLanBootstrap()?.port ?? 80} • روابط مختصرة /t/1)
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label htmlFor="lan-base-url-inp" className="block font-bold text-gray-700 mb-1">
                  عنوان جهاز الكاشير على راوتر المطعم (LAN IP):
                </label>
                <div className="flex items-center gap-1.5">
                  <input
                    id="lan-base-url-inp"
                    type="text"
                    dir="ltr"
                    value={lanBaseUrl || effectiveOrigin}
                    onChange={(e) => setLanBaseUrl(e.target.value)}
                    placeholder="http://192.168.1.50"
                    className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-mono font-bold text-forest"
                  />
                  {offlineLanActive && (
                    <button
                      type="button"
                      onClick={() =>
                        void fetchLocalLanNetworkInfo().then((info) => {
                          if (info) {
                            setLanInfo(info);
                            setLanBaseUrl(info.primaryLanUrl);
                            showToast(`📡 تم تحديث عنوان الشبكة: ${info.primaryLanUrl}`, 'forest');
                          }
                        })
                      }
                      className="btn btn-secondary btn-sm shrink-0"
                    >
                      🔄
                    </button>
                  )}
                </div>
                {lanInfo && lanInfo.adapters.length > 1 && (
                  <div className="flex flex-wrap gap-1 mt-1.5">
                    {lanInfo.adapters.map((ad) => {
                      const u = lanInfo.port === 80 ? `http://${ad.ip}` : `http://${ad.ip}:${lanInfo.port}`;
                      return (
                        <button
                          key={ad.ip}
                          type="button"
                          onClick={() => setLanBaseUrl(u)}
                          className="px-2 py-0.5 rounded-lg bg-stoneBg border border-gray-200 text-[10px] font-mono font-bold text-gray-700 hover:border-forest"
                        >
                          {ad.ip} ({ad.name})
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div>
                <label htmlFor="lan-wifi-ssid" className="block font-bold text-gray-700 mb-1">
                  اسم شبكة واي فاي المطعم (Wi-Fi SSID):
                </label>
                <input
                  id="lan-wifi-ssid"
                  type="text"
                  value={wifiSsid}
                  onChange={(e) => setWifiSsid(e.target.value)}
                  placeholder="مثال: Cafe_AlAsalah_Guest"
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold text-gray-900"
                />
              </div>

              <div>
                <label htmlFor="lan-wifi-sec" className="block font-bold text-gray-700 mb-1">
                  حماية شبكة الواي فاي:
                </label>
                <select
                  id="lan-wifi-sec"
                  value={wifiSecurity}
                  onChange={(e) => setWifiSecurity(e.target.value === 'nopass' ? 'nopass' : 'WPA')}
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold text-gray-900"
                >
                  <option value="WPA">كلمة مرور (WPA / WPA2 / WPA3)</option>
                  <option value="nopass">شبكة مفتوحة بدون كلمة مرور</option>
                </select>
              </div>

              <div>
                <label htmlFor="lan-wifi-pass" className="block font-bold text-gray-700 mb-1">
                  كلمة مرور الواي فاي:
                </label>
                <input
                  id="lan-wifi-pass"
                  type="text"
                  dir="ltr"
                  disabled={wifiSecurity === 'nopass'}
                  value={wifiPassword}
                  onChange={(e) => setWifiPassword(e.target.value)}
                  placeholder={wifiSecurity === 'nopass' ? 'غير مطلوبة' : '••••••••'}
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono font-bold text-gray-900 disabled:opacity-50"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  try {
                    localStorage.setItem(
                      `nuzum_lan_wifi_${activeTenant.id}`,
                      JSON.stringify({
                        ssid: wifiSsid.trim(),
                        password: wifiPassword,
                        security: wifiSecurity,
                        lanBaseUrl: effectiveOrigin,
                      })
                    );
                    showToast('💾 تم حفظ إعدادات الواي فاي وعنوان الراوتر المحلي', 'forest');
                  } catch {
                    showToast('⚠️ تعذر حفظ إعدادات الواي فاي', 'amber');
                  }
                }}
                className="btn btn-soft btn-sm"
              >
                💾 حفظ إعدادات الراوتر والواي فاي
              </button>
              <button
                type="button"
                disabled={printingTwoStep}
                onClick={async () => {
                  if (!wifiSsid.trim()) {
                    showToast('⚠️ أدخل اسم شبكة واي فاي المطعم أولاً لطباعة بطاقة الخطوتين', 'amber');
                    return;
                  }
                  setPrintingTwoStep(true);
                  try {
                    await printTwoStepLocalQrTablesSheet({
                      tenant: activeTenant,
                      branchId: activeBranch?.id ?? null,
                      lanBaseUrl: effectiveOrigin,
                      wifiSsid: wifiSsid.trim(),
                      wifiPassword,
                      wifiSecurity,
                      tableCount: activeTenant.table_count || 12,
                      noTables,
                    });
                  } finally {
                    setPrintingTwoStep(false);
                  }
                }}
                className="btn btn-primary btn-sm"
              >
                {printingTwoStep
                  ? '⏳ جاري تجهيز البطاقات...'
                  : noTables
                    ? '🖨️ طباعة بطاقة المنيو (1: واي فاي + 2: منيو محلي)'
                    : '🖨️ طباعة بطاقات الطاولات (1: واي فاي + 2: منيو محلي)'}
              </button>
              <button
                type="button"
                onClick={async () => {
                  const shortMenuUrl = `${effectiveOrigin}/menu`;
                  try {
                    await navigator.clipboard.writeText(shortMenuUrl);
                    showToast(`📋 تم نسخ الرابط المختصر للمنيو: ${shortMenuUrl}`, 'forest');
                  } catch {
                    showToast(shortMenuUrl, 'forest');
                  }
                }}
                className="btn btn-secondary btn-sm"
              >
                🔗 نسخ رابط المنيو المختصر (/menu)
              </button>
            </div>

            {wifiQrDataUrl && (
              <div className="flex flex-wrap items-center gap-4 bg-stoneBg rounded-2xl p-3 border border-gray-200">
                <img
                  src={wifiQrDataUrl}
                  alt="باركود الاتصال بواي فاي المطعم"
                  className="w-24 h-24 rounded-xl bg-white p-1.5 border border-gray-200 shrink-0"
                />
                <div className="text-xs space-y-1 min-w-0 flex-1">
                  <p className="font-extrabold text-forest">
                    📶 باركود الاتصال التلقائي بشبكة: {wifiSsid}
                  </p>
                  <p className="text-[11px] text-gray-600">
                    ثبّت IP جهاز الكاشير في الراوتر (DHCP Reservation) على{' '}
                    <code className="font-mono font-bold text-gray-900" dir="ltr">
                      {effectiveOrigin}
                    </code>{' '}
                    لضمان ثبات الباركودات دائماً.
                  </p>
                  <p className="text-[11px] text-gray-600">
                    روابط الأجهزة الداخلية: شاشة المطبخ{' '}
                    <code className="font-mono text-forest" dir="ltr">
                      {`${effectiveOrigin}/kds-screen/${encodeURIComponent(activeTenant.slug)}`}
                    </code>{' '}
                    • شاشة البيجر{' '}
                    <code className="font-mono text-forest" dir="ltr">
                      {`${effectiveOrigin}/tv-pager/${encodeURIComponent(activeTenant.slug)}`}
                    </code>
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Quick Store & Tax Settings Card */}
          <form
            onSubmit={handleSaveQuickStoreSettings}
            className="bg-white rounded-2xl p-5 border border-gray-200 space-y-3.5 text-xs"
          >
            <div className="flex items-center justify-between border-b border-gray-100 pb-2.5">
              <div>
                <h3 className="font-extrabold text-sm text-gray-900">
                  ⚙️ إعدادات المتجر والضريبة السريعة
                </h3>
                <p className="text-[11px] text-gray-500">
                  تنعكس مباشرة على فواتير الكاشير وشاشة التحضير وبطاقات المنيو
                </p>
              </div>
              <button type="submit" disabled={savingStore} className="btn btn-primary btn-sm">
                {savingStore ? 'جاري الحفظ...' : '💾 حفظ الإعدادات'}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div>
                <label htmlFor="qr-store-name" className="block font-bold text-gray-700 mb-1">اسم المنشأة</label>
                <input
                  id="qr-store-name"
                  type="text"
                  required
                  value={storeName}
                  onChange={(e) => setStoreName(e.target.value)}
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
              </div>
              <div>
                <label htmlFor="qr-vat-number" className="block font-bold text-gray-700 mb-1">الرقم الضريبي (15 رقم)</label>
                <input
                  id="qr-vat-number"
                  type="text"
                  dir="ltr"
                  maxLength={15}
                  value={vatNumber}
                  onChange={(e) => setVatNumber(e.target.value)}
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono font-bold"
                />
              </div>
              {!noTables && (
              <div>
                <label htmlFor="qr-table-count" className="block font-bold text-gray-700 mb-1">عدد الطاولات</label>
                <input
                  id="qr-table-count"
                  type="number"
                  min={1}
                  max={200}
                  step={1}
                  dir="ltr"
                  value={tableCount}
                  onChange={(e) => setTableCount(e.target.value)}
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-extrabold text-forest"
                />
              </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
              <div>
                <label htmlFor="qr-vat-mode" className="block font-bold text-gray-700 mb-1">وضع الضريبة (VAT)</label>
                <select
                  id="qr-vat-mode"
                  value={vatMode}
                  onChange={(e) => setVatMode(e.target.value as VatMode)}
                  className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                >
                  <option value="inclusive">شامل الضريبة (Inclusive)</option>
                  <option value="exclusive">مضاف على السعر (Exclusive)</option>
                  <option value="none">معفى / بدون ضريبة (0%)</option>
                </select>
              </div>
              <div>
                <label htmlFor="qr-vat-rate" className="block font-bold text-gray-700 mb-1">نسبة الضريبة %</label>
                <input
                  id="qr-vat-rate"
                  type="number"
                  min={0}
                  max={30}
                  step="any"
                  dir="ltr"
                  disabled={vatMode === 'none'}
                  value={vatMode === 'none' ? '0' : vatRate}
                  onChange={(e) => setVatRate(e.target.value)}
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold disabled:opacity-50"
                />
              </div>
              <div>
                <label htmlFor="qr-pos-lang" className="block font-bold text-gray-700 mb-1">لغة الكاشير POS</label>
                <select
                  id="qr-pos-lang"
                  value={posLangMode}
                  onChange={(e) => setPosLangMode(e.target.value as DisplayLangMode)}
                  className="w-full h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                >
                  <option value="both">عربي + EN</option>
                  <option value="ar">عربي فقط</option>
                  <option value="en">English Only</option>
                </select>
              </div>
              <div>
                <label htmlFor="qr-kds-lang" className="block font-bold text-gray-700 mb-1">لغة المطبخ KDS</label>
                <select
                  id="qr-kds-lang"
                  value={kdsLangMode}
                  onChange={(e) => setKdsLangMode(e.target.value as DisplayLangMode)}
                  className="w-full h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                >
                  <option value="both">عربي + EN</option>
                  <option value="ar">عربي فقط</option>
                  <option value="en">English Only</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label htmlFor="qr-store-address" className="block font-bold text-gray-700 mb-1">العنوان المختصر بالفاتورة</label>
                <input
                  id="qr-store-address"
                  type="text"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="الرياض — حي العليا"
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
              </div>
              <div>
                <label htmlFor="qr-footer-note" className="block font-bold text-gray-700 mb-1">رسالة أسفل الفاتورة</label>
                <input
                  id="qr-footer-note"
                  type="text"
                  value={footerNote}
                  onChange={(e) => setFooterNote(e.target.value)}
                  placeholder="شكراً لزيارتكم!"
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                />
              </div>
            </div>
          </form>
        </div>

        {/* Customizer Controls + Tenant Backup Card (5 cols) */}
        <div className="lg:col-span-5 space-y-5">
          <div className="bg-white rounded-2xl p-5 border border-gray-200 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-extrabold text-sm text-gray-900">تخصيص بطاقة ونمط QR</span>
              <button type="button" onClick={handleResetQrDesign} className="btn btn-ghost btn-sm">
                🔄 افتراضي
              </button>
            </div>

            <div className="segmented-group w-full grid grid-cols-3">
              <button
                type="button"
                onClick={() => setQrTab('card')}
                className={`segmented-item ${qrTab === 'card' ? 'is-active' : ''}`}
              >
                🎨 القالب
              </button>
              <button
                type="button"
                onClick={() => setQrTab('pattern')}
                className={`segmented-item ${qrTab === 'pattern' ? 'is-active' : ''}`}
              >
                🔳 النمط والألوان
              </button>
              <button
                type="button"
                onClick={() => setQrTab('text')}
                className={`segmented-item ${qrTab === 'text' ? 'is-active' : ''}`}
              >
                ✏️ النصوص
              </button>
            </div>

            {qrTab === 'card' && (
              <div className="space-y-3">
                <p className="font-extrabold text-gray-800">قالب البطاقة:</p>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      ['royal_brand', 'هوية المنشأة'],
                      ['minimal_white', 'أبيض موفر حبر'],
                      ['luxury_dark', 'فخامة داكنة'],
                      ['warm_cafe', 'مقهى دافئ'],
                      ['modern_accent', 'إطار علوي مميز'],
                    ] as const
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => updateDesign('cardTheme', val)}
                      className={`btn btn-sm ${qrConfig.cardTheme === val ? 'btn-primary' : 'btn-secondary'}`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>

                <p className="font-extrabold text-gray-800 pt-1">استدارة البطاقة:</p>
                <div className="segmented-group w-full grid grid-cols-3">
                  {(
                    [
                      ['rounded', 'دائري ناعم'],
                      ['balanced', 'متوازن'],
                      ['sharp', 'زوايا حادة'],
                    ] as const
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => updateDesign('cardCorners', val)}
                      className={`segmented-item ${qrConfig.cardCorners === val ? 'is-active' : ''}`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {qrTab === 'pattern' && (
              <div className="space-y-3">
                <div>
                  <p className="font-extrabold text-gray-800 mb-1.5">نمط نقاط الباركود:</p>
                  <div className="grid grid-cols-4 gap-1.5">
                    {(
                      [
                        ['square', 'مربع'],
                        ['rounded', 'ناعم'],
                        ['dots', 'دوائر'],
                        ['diamond', 'معيّن'],
                      ] as const
                    ).map(([val, lbl]) => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => updateDesign('dotStyle', val)}
                        className={`btn btn-sm ${qrConfig.dotStyle === val ? 'btn-primary' : 'btn-secondary'}`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <p className="font-extrabold text-gray-800 mb-1.5">زوايا التحديد (العيون):</p>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        ['square', 'كلاسيكي'],
                        ['rounded', 'مستدير'],
                        ['circle', 'دائري'],
                      ] as const
                    ).map(([val, lbl]) => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => updateDesign('eyeStyle', val)}
                        className={`btn btn-sm ${qrConfig.eyeStyle === val ? 'btn-primary' : 'btn-secondary'}`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <p className="font-extrabold text-gray-800 mb-1.5">الشعار وسط الباركود:</p>
                  <div className="grid grid-cols-3 gap-2">
                    {(
                      [
                        ['none', 'بدون'],
                        ['brand', 'شعار المتجر'],
                        ['scan_icon', 'أيقونة مخصصة'],
                      ] as const
                    ).map(([val, lbl]) => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => updateDesign('centerLogo', val)}
                        className={`btn btn-sm ${
                          qrConfig.centerLogo === val ||
                          (val === 'scan_icon' && qrConfig.centerLogo === 'emoji')
                            ? 'btn-primary'
                            : 'btn-secondary'
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>

                  {(qrConfig.centerLogo === 'scan_icon' || qrConfig.centerLogo === 'emoji') && (
                    <div className="flex items-center justify-center gap-1.5 pt-2">
                      {CENTER_ICONS.map((ic) => (
                        <button
                          key={ic}
                          type="button"
                          onClick={() => updateDesign('centerIcon', ic)}
                          className={`w-9 h-9 rounded-xl border text-base flex items-center justify-center ${
                            qrConfig.centerIcon === ic
                              ? 'bg-forest text-white border-forest'
                              : 'bg-stoneBg border-gray-200'
                          }`}
                        >
                          {ic}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-3 gap-2 pt-1">
                  <label className="bg-stoneBg rounded-xl p-2 border border-gray-200 flex items-center justify-between">
                    <span className="font-bold text-[11px]">النقاط</span>
                    <input name="qr_studio_page_color_2"
                      type="color"
                      value={darkHex}
                      onChange={(e) => updateDesign('qrDarkColor', e.target.value)}
                    />
                  </label>
                  <label className="bg-stoneBg rounded-xl p-2 border border-gray-200 flex items-center justify-between">
                    <span className="font-bold text-[11px]">الزوايا</span>
                    <input name="qr_studio_page_color_3"
                      type="color"
                      value={eyeHex}
                      onChange={(e) => updateDesign('qrEyeColor', e.target.value)}
                    />
                  </label>
                  <label className="bg-stoneBg rounded-xl p-2 border border-gray-200 flex items-center justify-between">
                    <span className="font-bold text-[11px]">الخلفية</span>
                    <input name="qr_studio_page_color_4"
                      type="color"
                      value={bgHex}
                      onChange={(e) => updateDesign('qrBgColor', e.target.value)}
                    />
                  </label>
                </div>
              </div>
            )}

            {qrTab === 'text' && (
              <div className="space-y-3">
                <div>
                  <label className="font-bold text-gray-700 block mb-1">العنوان الرئيسي:</label>
                  <input name="qr_studio_page_text_5"
                    type="text"
                    value={qrConfig.headlineText}
                    onChange={(e) => updateDesign('headlineText', e.target.value)}
                    className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                  />
                </div>
                <div>
                  <label className="font-bold text-gray-700 block mb-1">النص الفرعي:</label>
                  <input name="qr_studio_page_text_6"
                    type="text"
                    value={qrConfig.sublineText}
                    onChange={(e) => updateDesign('sublineText', e.target.value)}
                    className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
                  />
                </div>
                <label className="flex items-center justify-between py-1 cursor-pointer">
                  <span className="font-bold">إظهار شعار المتجر أعلى البطاقة</span>
                  <input name="qr_studio_page_checkbox_7"
                    type="checkbox"
                    checked={qrConfig.showHeaderLogo}
                    onChange={(e) => updateDesign('showHeaderLogo', e.target.checked)}
                  />
                </label>
                {!noTables && (
                <label className="flex items-center justify-between py-1 cursor-pointer">
                  <span className="font-bold">إظهار شارة رقم الطاولة</span>
                  <input name="qr_studio_page_checkbox_8"
                    type="checkbox"
                    checked={qrConfig.showTableBadge}
                    onChange={(e) => updateDesign('showTableBadge', e.target.checked)}
                  />
                </label>
                )}
              </div>
            )}
          </div>

          {/* Single-Tenant Backup, Restore & Data Management Card */}
          <div className="bg-white rounded-2xl p-5 border border-gray-200 space-y-3 text-xs">
            <div>
              <h3 className="font-extrabold text-sm text-gray-900">
                🗄️ النسخ الاحتياطي وإدارة بيانات المنشأة
              </h3>
              <p className="text-[11px] text-gray-500 mt-0.5">
                تصدير واستيراد بيانات المنشأة بصيغة JSON مستقلة دون المساس بالمنشآت الأخرى
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={!canExportBackup}
                title={!canExportBackup ? 'تصدير النسخة الاحتياطية يتطلب صلاحية المالك أو التقارير' : undefined}
                onClick={async () => {
                  if (!canExportBackup) {
                    showToast('⚠️ تصدير النسخة الاحتياطية يتطلب صلاحية المالك أو التقارير', 'amber');
                    return;
                  }
                  try {
                    await exportTenantBackupJson(activeTenant);
                    showToast('✅ تم تحميل ملف النسخة الاحتياطية JSON للمنشأة', 'forest');
                  } catch (err) {
                    showToast(err instanceof Error ? err.message : 'تعذر تصدير النسخة الاحتياطية', 'rose');
                  }
                }}
                className="btn btn-primary btn-md"
              >
                ⬇️ تصدير نسخة JSON
              </button>
              <button
                type="button"
                disabled={!canEditTenantSettings || cloudSaasMode}
                onClick={() => importInputRef.current?.click()}
                title={
                  session?.demo_mode
                    ? '🛡️ الاستيراد المحلي معطّل في وضع المعاينة التجريبية'
                    : cloudSaasMode
                    ? 'الاستيراد المحلي متاح فقط في الوضع غير السحابي لحماية السجلات الضريبية'
                    : !canEditTenantSettings
                    ? 'متاح لمالك المنشأة فقط'
                    : undefined
                }
                className="btn btn-secondary btn-md"
              >
                ⬆️ استيراد ملف JSON
              </button>
              <input name="qr_studio_page_file_9"
                ref={importInputRef}
                type="file"
                accept=".json,application/json"
                onChange={(e) => void handleImportBackupFile(e)}
                className="hidden"
              />
            </div>

            {canEditTenantSettings && !cloudSaasMode ? (
              <div className="grid grid-cols-2 gap-2 pt-2 border-t border-gray-100">
                <button
                  type="button"
                  onClick={() =>
                    openConfirm({
                      title: 'استعادة البيانات التجريبية',
                      message:
                        'سيتم إعادة ضبط أصناف وفواتير المنشأة الحالية على البيانات التجريبية النموذجية. هل تريد المتابعة؟',
                      confirmLabel: 'استعادة التجريبية',
                      danger: true,
                      onConfirm: async () => {
                        try {
                          await resetTenantDemoDataset({
                            tenant: activeTenant,
                            branchId:
                              activeBranch?.id || activeTenant.active_branch_id || generateUuidV4(),
                            staffId: activeStaff?.id || '',
                            staffName: activeStaff?.name || 'مدير المنشأة',
                          });
                          await reloadAllTenantStores();
                          showToast('🔄 تمت استعادة البيانات التجريبية بنجاح', 'forest');
                        } catch (err) {
                          showToast(
                            err instanceof Error ? err.message : 'تعذر استعادة البيانات التجريبية',
                            'rose'
                          );
                        }
                      },
                    })
                  }
                  className="btn btn-soft btn-sm"
                >
                  🔄 بيانات تجريبية
                </button>
                <button
                  type="button"
                  onClick={() =>
                    openConfirm({
                      title: 'تصفير الفواتير والسجلات فقط',
                      message:
                        'سيتم مسح الفواتير والورديات والمصروفات وتذاكر المطبخ مع الاحتفاظ بالأصناف والأقسام والموظفين وإعدادات الهوية. هل أنت متأكد؟',
                      confirmLabel: 'تصفير السجلات',
                      danger: true,
                      onConfirm: async () => {
                        try {
                          await clearTenantTransactions(activeTenant.id);
                          await reloadAllTenantStores();
                          showToast('🧹 تم تصفير الفواتير والسجلات التشغيلية مع حفظ الأصناف', 'amber');
                        } catch (err) {
                          showToast(
                            err instanceof Error ? err.message : 'تعذر تصفير السجلات المحلية',
                            'rose'
                          );
                        }
                      },
                    })
                  }
                  className="btn btn-danger btn-sm"
                >
                  🗑️ تصفير الفواتير فقط
                </button>
              </div>
            ) : (
              <p className="text-[11px] text-gray-500 pt-2 border-t border-gray-100">
                🛡️ للحفاظ على سلامة السجلات الضريبية السحابية، تتوفر أدوات إعادة الضبط والتصفير في الوضع المحلي أو عبر إدارة المنصة.
              </p>
            )}
          </div>
        </div>
      </div>
      )}

      {/* Customer CSAT Feedbacks Modal */}
      <Modal
        open={feedbacksOpen}
        onClose={() => setFeedbacksOpen(false)}
        title="⭐ تقييمات وملاحظات العملاء"
        maxWidthClass="max-w-lg"
      >
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <div className="bg-stoneBg rounded-2xl p-3 border border-gray-200">
              <span className="text-gray-500 font-bold">متوسط التقييم</span>
              <p className="text-xl font-extrabold text-amber-600 mt-0.5">⭐ {avgRating} / 5</p>
            </div>
            <div className="bg-stoneBg rounded-2xl p-3 border border-gray-200">
              <span className="text-gray-500 font-bold">إجمالي التقييمات</span>
              <p className="text-xl font-extrabold text-gray-900 mt-0.5">{feedbacks.length}</p>
            </div>
          </div>

          <div className="space-y-2 max-h-[50vh] overflow-y-auto">
            {feedbacks.length === 0 ? (
              <p className="py-8 text-center text-gray-400 font-bold">
                لا توجد تقييمات بعد — تظهر تلقائياً بعد تقييم الزبائن من منيو QR
              </p>
            ) : (
              feedbacks.map((f) => (
                <div
                  key={f.id}
                  className="bg-stoneBg rounded-2xl p-3 border border-gray-200 flex items-start justify-between gap-2"
                >
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span>{'⭐'.repeat(Math.max(0, Math.min(5, Math.round(Number(f.rating) || 0))))}</span>
                      <span className="font-mono font-bold text-forest">{f.pager_number || 'QR'}</span>
                      <span className="text-[10px] text-gray-400">{formatDateTime(f.created_at)}</span>
                    </div>
                    <p className="font-bold text-gray-800">{f.comment || 'تقييم سريع'}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      openConfirm({
                        title: 'حذف التقييم؟',
                        message: 'هل تريد حذف هذا التقييم نهائياً من السجل؟',
                        confirmLabel: 'حذف',
                        danger: true,
                        onConfirm: async () => {
                          try {
                            await deleteFeedback(f.id, activeTenant.id);
                            showToast('🗑️ تم حذف التقييم', 'amber');
                          } catch (err) {
                            showToast(err instanceof Error ? err.message : 'تعذر حذف التقييم', 'rose');
                          }
                        },
                      })
                    }
                    className="btn btn-danger btn-icon-sm"
                  >
                    ✕
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </Modal>
    </div>
  );
}

export default QrStudioPage;
