import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Modal, PaginationBar } from '../../components/ui';
import { TABLE_PAGINATION_SIZE, ZATCA_GENESIS_PIH } from '../../contracts/constants';
import type {
  CreditNote,
  Order,
  SyncOutboxItem,
  Tenant,
  WhatsAppAutomationConfig,
} from '../../contracts/types';
import { db, shouldSkipOutboxForTenant, writeWithOutbox } from '../../db/dexie';
import {
  buildReceiptLinePreview,
  isIosOrIpadDevice,
  type EscPosArabicMode,
} from '../../services/arabicEscPos';
import { generateUuidV4 } from '../../services/crypto';
import {
  buildEscPosDrawerKickBytes,
  buildEscPosTestSlipBytes,
  buildSmartEscPosReceiptBytes,
  bytesToHexPreview,
  connectEscPosPrinter,
  ESCPOS_NODE_BRIDGE_SCRIPT,
  type EscPosConfig,
  type EscPosDriver,
  getEscPosConfig,
  getEscPosConnectedLabel,
  saveEscPosConfig,
  sendRawEscPosBytes,
} from '../../services/escpos';
import {
  getTenantWhatsAppConfig,
  sendWhatsAppMessage,
} from '../../services/whatsappAutomation';
import { getTauriBridge, isTauriDesktop } from '../../services/tauriBridge';
import { hasSubscriptionFeature } from '../../services/entitlements';
import { advanceDeviceChain, getDeviceChain, getSeriesCode } from '../../services/invoiceSeries';
import { formatDateTime } from '../../services/formatters';
import {
  getZatcaReadiness,
  interpretGatewayResponse,
  normalizeTaxDigits,
} from '../../services/saudiCompliance';
import {
  buildZatcaUbl21Xml,
  computeSha256Base64,
  formatMoney,
  verifyZatcaHashChain,
} from '../../services/mathEngine';
import {
  getRuntimeSupabaseConfig,
  isSupabaseConfigured,
  saveRuntimeSupabaseConfig,
  testSupabaseHealth,
} from '../../services/supabaseClient';
import {
  exportTenantBackupJson,
  parseTenantBackupJson,
  restoreTenantBackupBundle,
} from '../../services/tenantBackup';
import { isProductionCloudSaasMode, useAuthStore } from '../../stores/authStore';
import { useCatalogStore } from '../../stores/catalogStore';
import { useFinanceStore } from '../../stores/financeStore';
import { useOpsStore } from '../../stores/opsStore';
import { useSyncStore } from '../../stores/syncStore';
import { useUiStore } from '../../stores/uiStore';
import { AutoDailyModal } from './AutoDailyModal';

type PageTab = 'sync' | 'zatca' | 'escpos' | 'whatsapp';

interface ZatcaLedgerEntry {
  kind: 'order' | 'credit_note';
  id: string;
  docNumber: string;
  typeCode: '388' | '381';
  typeLabel: string;
  total: number;
  vatAmount: number;
  createdAt: string;
  icv: number | null;
  pih: string | null;
  uuid: string | null;
  hash: string | null;
  xml: string | null;
  status: string;
  orderRef?: Order;
  creditNoteRef?: CreditNote;
}

export function CloudZatcaPage() {
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const activeBranch = useAuthStore((s) => s.activeBranch);
  const activeStaff = useAuthStore((s) => s.activeStaff);
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const openFeatureLockedModal = useAuthStore((s) => s.openFeatureLockedModal);
  const reloadPlanMatrixAndTenants = useAuthStore((s) => s.reloadPlanMatrixAndTenants);

  const orders = useOpsStore((s) => s.orders);
  const creditNotes = useOpsStore((s) => s.creditNotes);
  const loadOps = useOpsStore((s) => s.loadOps);

  const online = useSyncStore((s) => s.online);
  const isSyncing = useSyncStore((s) => s.isSyncing);
  const lastSyncedAt = useSyncStore((s) => s.lastSyncedAt);
  const lastError = useSyncStore((s) => s.lastError);
  const refreshStats = useSyncStore((s) => s.refreshStats);
  const syncNow = useSyncStore((s) => s.syncNow);

  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);

  const hasCloudZatca =
    isSuperAdmin ||
    (activeTenant ? hasSubscriptionFeature(activeTenant, planMatrix, 'cloudZatca') : false);
  const hasEscPos =
    isSuperAdmin ||
    (activeTenant ? hasSubscriptionFeature(activeTenant, planMatrix, 'escPos') : false);

  const [tab, setTab] = useState<PageTab>(() => (hasCloudZatca ? 'sync' : 'escpos'));
  const [retryingFailed, setRetryingFailed] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const backupFileInputRef = useRef<HTMLInputElement>(null);
  const [autoDailyOpen, setAutoDailyOpen] = useState(false);

  useEffect(() => {
    if ((tab === 'sync' || tab === 'zatca') && !hasCloudZatca && hasEscPos) {
      setTab('escpos');
    } else if (tab === 'escpos' && !hasEscPos && hasCloudZatca) {
      setTab('sync');
    }
  }, [tab, hasCloudZatca, hasEscPos]);

  // ==================== TAB 1: SUPABASE SYNC ====================
  const initialSb = useMemo(() => getRuntimeSupabaseConfig(), []);
  const [sbUrl, setSbUrl] = useState(initialSb.url);
  const [sbAnonKey, setSbAnonKey] = useState(initialSb.anonKey);
  const [sbAutoSync, setSbAutoSync] = useState(initialSb.autoSync);
  const [sbTesting, setSbTesting] = useState(false);
  const [sbHealthMsg, setSbHealthMsg] = useState<string | null>(null);

  const [outboxRows, setOutboxRows] = useState<SyncOutboxItem[]>([]);
  const [outboxSearchInput, setOutboxSearchInput] = useState('');
  const [outboxQuery, setOutboxQuery] = useState('');
  const [outboxPage, setOutboxPage] = useState(1);

  // Full tenant-wide orders & credit notes (unfiltered by branch) so ZATCA ICV/PIH chain spans all branches accurately
  const [allTenantOrders, setAllTenantOrders] = useState<Order[]>([]);
  const [allTenantCreditNotes, setAllTenantCreditNotes] = useState<CreditNote[]>([]);

  // ==================== TAB 2: ZATCA PHASE 2 ====================
  const [zEnv, setZEnv] = useState<'sandbox' | 'simulation' | 'production'>('sandbox');
  const [zStreet, setZStreet] = useState('');
  const [zBuilding, setZBuilding] = useState('');
  const [zDistrict, setZDistrict] = useState('');
  const [zCity, setZCity] = useState('');
  const [zPostalCode, setZPostalCode] = useState('');
  const [zProxyUrl, setZProxyUrl] = useState('');
  const [zBusy, setZBusy] = useState(false);
  const [savingZatca, setSavingZatca] = useState(false);
  const [zatcaSearchInput, setZatcaSearchInput] = useState('');
  const [zatcaQuery, setZatcaQuery] = useState('');
  const [zatcaPage, setZatcaPage] = useState(1);
  const [previewXmlDoc, setPreviewXmlDoc] = useState<ZatcaLedgerEntry | null>(null);

  // ==================== TAB 3: ESC/POS ====================
  const [escCfg, setEscCfg] = useState<EscPosConfig>(() => getEscPosConfig());
  const [escBusy, setEscBusy] = useState(false);
  const [printerLabel, setPrinterLabel] = useState<string>(() => getEscPosConnectedLabel());
  const [tauriPrinters, setTauriPrinters] = useState<string[]>([]);
  const inTauriDesktop = useMemo(() => isTauriDesktop(), []);
  const [hexPreview, setHexPreview] = useState<string>(
    'اضغط "تحديث المعاينة" لعرض أوامر ESC/POS الثنائية الفعلية لآخر فاتورة...'
  );

  // ==================== TAB 4: WHATSAPP AUTOMATION ====================
  const [waCfg, setWaCfg] = useState<WhatsAppAutomationConfig>(() =>
    getTenantWhatsAppConfig(activeTenant)
  );
  const [waSaving, setWaSaving] = useState(false);
  const [waTestPhone, setWaTestPhone] = useState('');
  const [waTesting, setWaTesting] = useState(false);
  const isIpadOrIos = useMemo(() => isIosOrIpadDevice(), []);

  const outboxLoadSeqRef = useRef(0);
  const zatcaLoadSeqRef = useRef(0);

  const loadOutboxRows = async (tenantId: string) => {
    const seq = ++outboxLoadSeqRef.current;
    const rows = await db.sync_outbox.where('tenant_id').equals(tenantId).toArray();
    if (seq !== outboxLoadSeqRef.current) return;
    rows.sort((a, b) => b.created_at.localeCompare(a.created_at));
    setOutboxRows(rows);
  };

  const loadAllTenantZatcaDocs = async (tenantId: string) => {
    const seq = ++zatcaLoadSeqRef.current;
    const [tOrders, tNotes] = await Promise.all([
      db.orders.where('tenant_id').equals(tenantId).toArray(),
      db.credit_notes.where('tenant_id').equals(tenantId).toArray(),
    ]);
    if (seq !== zatcaLoadSeqRef.current) return;
    setAllTenantOrders(tOrders);
    setAllTenantCreditNotes(tNotes);
  };

  useEffect(() => {
    if (!activeTenant) return;
    setOutboxPage(1);
    setZatcaPage(1);
    setOutboxSearchInput('');
    setOutboxQuery('');
    setZatcaSearchInput('');
    setZatcaQuery('');
    setPreviewXmlDoc(null);
    setOutboxRows([]);
    setAllTenantOrders([]);
    setAllTenantCreditNotes([]);
    void loadOps(activeTenant.id, activeBranch?.id ?? null);
    void loadOutboxRows(activeTenant.id);
    void loadAllTenantZatcaDocs(activeTenant.id);
    void refreshStats();
  }, [activeTenant?.id, activeBranch?.id, loadOps, refreshStats]);

  useEffect(() => {
    if (!activeTenant) return;
    const zc = activeTenant.zatca_config;
    setZEnv(zc?.env || 'sandbox');
    setZStreet(zc?.street || '');
    setZBuilding(zc?.building || '');
    setZDistrict(zc?.district || '');
    setZCity(zc?.city || '');
    setZPostalCode(zc?.postal_code || '');
    setZProxyUrl(zc?.proxy_url || '');
    setWaCfg(getTenantWhatsAppConfig(activeTenant));
    setWaTestPhone(activeTenant.phone || '');
    // Only reset unsaved form inputs when switching tenants
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTenant?.id]);

  // Keep tenant-wide ledger synced whenever branch ops mutate
  useEffect(() => {
    if (!activeTenant) return;
    void loadAllTenantZatcaDocs(activeTenant.id);
  }, [activeTenant?.id, orders.length, creditNotes.length]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setOutboxQuery(outboxSearchInput.trim().toLowerCase());
      setOutboxPage(1);
    }, 150);
    return () => window.clearTimeout(t);
  }, [outboxSearchInput]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setZatcaQuery(zatcaSearchInput.trim().toLowerCase());
      setZatcaPage(1);
    }, 150);
    return () => window.clearTimeout(t);
  }, [zatcaSearchInput]);

  const filteredOutbox = useMemo(() => {
    if (!outboxQuery) return outboxRows;
    return outboxRows.filter((r) =>
      `${r.entity_type} ${r.operation} ${r.status} ${r.last_error || ''} ${r.client_event_id}`
        .toLowerCase()
        .includes(outboxQuery)
    );
  }, [outboxRows, outboxQuery]);

  const combinedZatcaDocs = useMemo<ZatcaLedgerEntry[]>(() => {
    const tid = activeTenant?.id;
    const scopedFallbackOrders = tid ? orders.filter((o) => o.tenant_id === tid) : [];
    const scopedFallbackNotes = tid ? creditNotes.filter((cn) => cn.tenant_id === tid) : [];
    const sourceOrders = allTenantOrders.length > 0 ? allTenantOrders : scopedFallbackOrders;
    const sourceNotes = allTenantCreditNotes.length > 0 ? allTenantCreditNotes : scopedFallbackNotes;
    const list: ZatcaLedgerEntry[] = [
      ...sourceOrders.map((o) => ({
        kind: 'order' as const,
        id: o.id,
        docNumber: o.invoice_number,
        typeCode: '388' as const,
        typeLabel: 'فاتورة مبسطة (388)',
        total: o.total,
        vatAmount: o.vat_amount,
        createdAt: o.created_at,
        icv: o.zatca_icv,
        pih: o.zatca_pih,
        uuid: o.zatca_uuid,
        hash: o.zatca_hash,
        xml: o.zatca_xml ?? null,
        status: o.zatca_status || 'pending_report',
        orderRef: o,
      })),
      ...sourceNotes.map((c) => ({
        kind: 'credit_note' as const,
        id: c.id,
        docNumber: c.credit_note_number,
        typeCode: '381' as const,
        typeLabel: 'إشعار دائن (381)',
        total: c.total,
        vatAmount: c.vat_amount,
        createdAt: c.created_at,
        icv: c.zatca_icv,
        pih: c.zatca_pih,
        uuid: c.zatca_uuid,
        hash: c.zatca_hash,
        xml: c.zatca_xml ?? null,
        status: c.zatca_status || 'pending_report',
        creditNoteRef: c,
      })),
    ];

    list.sort(
      (a, b) =>
        (b.icv ?? 0) - (a.icv ?? 0) || b.createdAt.localeCompare(a.createdAt)
    );
    return list;
  }, [activeTenant?.id, allTenantOrders, allTenantCreditNotes, orders, creditNotes]);

  // Tenant-scoped outbox counts (prevents Super Admin global counts mismatching the active tenant table)
  const tenantOutboxTotalCount = outboxRows.length;
  const tenantOutboxFailedCount = useMemo(
    () => outboxRows.filter((r) => r.status === 'failed').length,
    [outboxRows]
  );
  const tenantOutboxWaitingCount = Math.max(0, tenantOutboxTotalCount - tenantOutboxFailedCount);

  const filteredZatcaDocs = useMemo(() => {
    if (!zatcaQuery) return combinedZatcaDocs;
    return combinedZatcaDocs.filter((d) =>
      `${d.docNumber} ${d.uuid || ''} ${d.hash || ''} ${d.status} ${d.icv ?? ''}`
        .toLowerCase()
        .includes(zatcaQuery)
    );
  }, [combinedZatcaDocs, zatcaQuery]);

  if (!activeTenant) return null;

  const zatcaReadiness = getZatcaReadiness(activeTenant);

  const fmt = (v: number) =>
    formatMoney(v, activeTenant.currency_code, activeTenant.currency_symbol);

  const pagedOutbox = filteredOutbox.slice(
    (outboxPage - 1) * TABLE_PAGINATION_SIZE,
    outboxPage * TABLE_PAGINATION_SIZE
  );
  const pagedZatcaDocs = filteredZatcaDocs.slice(
    (zatcaPage - 1) * TABLE_PAGINATION_SIZE,
    zatcaPage * TABLE_PAGINATION_SIZE
  );

  const cloudSaasMode = isProductionCloudSaasMode();
  const canEditTenantZatca = isSuperAdmin || activeStaff?.role === 'owner';

  // ==================== SYNC HANDLERS ====================
  const handleSaveSupabaseConfig = async (e: FormEvent) => {
    e.preventDefault();
    if (!canEditTenantZatca) {
      showToast('⚠️ تعديل إعدادات الاتصال متاح لمالك المنشأة فقط', 'amber');
      return;
    }
    if (sbTesting) return;
    setSbTesting(true);
    try {
      saveRuntimeSupabaseConfig({
        url: cloudSaasMode ? initialSb.url : sbUrl.trim(),
        anonKey: cloudSaasMode ? initialSb.anonKey : sbAnonKey.trim(),
        autoSync: sbAutoSync,
      });
      const res = await testSupabaseHealth();
      setSbHealthMsg(
        res.ok ? '✅ تم الاتصال بنجاح بـ Supabase REST API' : `⚠️ ${res.error || 'تعذر الاتصال'}`
      );
      showToast(
        res.ok ? '✅ تم حفظ واختبار اتصال Supabase' : '⚠️ تم حفظ الإعدادات لكن الاختبار تعذر',
        res.ok ? 'forest' : 'amber'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر اختبار اتصال Supabase', 'rose');
    } finally {
      setSbTesting(false);
    }
  };

  const handleTestHealth = async () => {
    if (sbTesting) return;
    setSbTesting(true);
    try {
      const res = await testSupabaseHealth();
      setSbHealthMsg(
        res.ok ? '✅ الخادم متصل ويستجيب بشكل سليم' : `⚠️ ${res.error || 'تعذر الاتصال'}`
      );
      showToast(res.ok ? '✅ Supabase متصل' : `⚠️ ${res.error || 'تعذر الاتصال'}`, res.ok ? 'forest' : 'rose');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر فحص الاتصال', 'rose');
    } finally {
      setSbTesting(false);
    }
  };

  const handleFlushSyncNow = async () => {
    try {
      await syncNow(true);
      await loadOutboxRows(activeTenant.id);
      const st = useSyncStore.getState();
      if (st.failedCount > 0 || st.lastError) {
        showToast(
          st.lastError
            ? `⚠️ تعذرت مزامنة بعض العمليات: ${st.lastError}`
            : `⚠️ لا تزال هناك ${st.failedCount} عملية متعثرة في الطابور`,
          'amber'
        );
      } else if (st.pendingCount > 0) {
        showToast(`ℹ️ متبقي ${st.pendingCount} عملية بانتظار المزامنة`, 'amber');
      } else {
        showToast('✅ تمت مزامنة الطابور المحلي بنجاح', 'forest');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذرت مزامنة الطابور', 'rose');
    }
  };

  const handleRetryFailedOutbox = async () => {
    if (isSyncing || retryingFailed) return;
    setRetryingFailed(true);
    try {
      const failed = await db.sync_outbox
        .where('tenant_id')
        .equals(activeTenant.id)
        .filter((r) => r.status === 'failed')
        .toArray();

      if (failed.length === 0) {
        showToast('✓ لا توجد عناصر متعثرة لإعادة محاولتها', 'forest');
        return;
      }

      const now = Date.now();
      await db.sync_outbox.bulkPut(
        failed.map((f) => ({
          ...f,
          status: 'pending' as const,
          retry_count: 0,
          last_error: null,
          next_retry_at: now,
        }))
      );
      await refreshStats();
      await syncNow(true);
      await loadOutboxRows(activeTenant.id);
      const st = useSyncStore.getState();
      if (st.failedCount > 0 || st.lastError) {
        showToast(
          `⚠️ أُعيدت جدولة ${failed.length} عملية — لا تزال ${st.failedCount} متعثرة${st.lastError ? `: ${st.lastError}` : ''}`,
          'amber'
        );
      } else {
        showToast(`♻️ تمت مزامنة ${failed.length} عملية متعثرة بنجاح`, 'forest');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر إعادة محاولة العناصر المتعثرة', 'rose');
    } finally {
      setRetryingFailed(false);
    }
  };

  const handleClearOutbox = () => {
    if (isSyncing) return;
    if (!canEditTenantZatca) {
      showToast('⚠️ تفريغ طابور المزامنة متاح لمالك المنشأة فقط', 'amber');
      return;
    }
    openConfirm({
      title: 'تنظيف طابور المزامنة',
      message: 'هل تريد حذف جميع العمليات المعلّقة والمتعثرة من الطابور المحلي لهذا النشاط؟ (تبقى البيانات المحلية محفوظة في IndexedDB)',
      confirmLabel: 'نعم، تنظيف الطابور',
      danger: true,
      onConfirm: async () => {
        try {
          await db.sync_outbox.where('tenant_id').equals(activeTenant.id).delete();
          await refreshStats();
          await loadOutboxRows(activeTenant.id);
          showToast('🧹 تم تنظيف طابور المزامنة', 'amber');
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'تعذر تنظيف الطابور', 'rose');
        }
      },
    });
  };

  // ==================== ZATCA PHASE 2 HANDLERS ====================
  const handleSaveZatcaConfig = async (e: FormEvent) => {
    e.preventDefault();
    if (savingZatca) return;
    if (!canEditTenantZatca) {
      showToast('⚠️ حفظ إعدادات ZATCA Phase 2 متاح لمالك المنشأة فقط', 'amber');
      return;
    }
    const cleanProxy = zProxyUrl.trim();
    if (
      cleanProxy &&
      !/^https:\/\//i.test(cleanProxy) &&
      !(zEnv !== 'production' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(cleanProxy))
    ) {
      showToast('⚠️ رابط بوابة ZATCA Proxy يجب أن يبدأ بـ https://', 'amber');
      return;
    }
    setSavingZatca(true);
    try {
      const tid = activeTenant.id;
      const nowIso = new Date().toISOString();
      const freshTenant = (await db.tenants.get(tid)) || activeTenant;
      const nextZatcaCfg = {
        ...freshTenant.zatca_config,
        env: zEnv,
        street: zStreet.trim(),
        building: zBuilding.trim(),
        district: zDistrict.trim(),
        city: zCity.trim(),
        postal_code: zPostalCode.trim(),
        proxy_url: cleanProxy,
      };
      const updatedTenant: Tenant = {
        ...freshTenant,
        zatca_config: nextZatcaCfg,
        updated_at: nowIso,
      };
      await writeWithOutbox({
        table: db.tenants,
        record: updatedTenant,
        tenantId: tid,
        entityType: 'tenant',
        outboxPayload: { id: tid, zatca_config: nextZatcaCfg, updated_at: nowIso },
      });
      if (useAuthStore.getState().activeTenant?.id === tid) {
        useAuthStore.setState({ activeTenant: updatedTenant });
      }
      await reloadPlanMatrixAndTenants();
      await refreshStats();
      showToast('🏛️ تم حفظ إعدادات ZATCA Phase 2 بنجاح', 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ إعدادات ZATCA', 'rose');
    } finally {
      setSavingZatca(false);
    }
  };

  const handleBackfillMissingZatca = async () => {
    if (zBusy) return;
    if (!canEditTenantZatca) {
      showToast('⚠️ توليد واستكمال سلسلة ZATCA Phase 2 متاح لمالك المنشأة فقط', 'amber');
      return;
    }
    setZBusy(true);
    try {
      const [freshOrders, freshNotes, freshBranches, freshTenantRow] = await Promise.all([
        db.orders.where('tenant_id').equals(activeTenant.id).toArray(),
        db.credit_notes.where('tenant_id').equals(activeTenant.id).toArray(),
        db.branches.where('tenant_id').equals(activeTenant.id).toArray(),
        db.tenants.get(activeTenant.id),
      ]);
      const baseTenant = freshTenantRow || activeTenant;
      const branchById = new Map(freshBranches.map((b) => [b.id, b]));
      const orderById = new Map(freshOrders.map((o) => [o.id, o]));

      const fullLedger: ZatcaLedgerEntry[] = [
        ...freshOrders.map((o) => ({
          kind: 'order' as const,
          id: o.id,
          docNumber: o.invoice_number,
          typeCode: '388' as const,
          typeLabel: 'فاتورة مبسطة (388)',
          total: o.total,
          vatAmount: o.vat_amount,
          createdAt: o.created_at,
          icv: o.zatca_icv,
          pih: o.zatca_pih,
          uuid: o.zatca_uuid,
          hash: o.zatca_hash,
          xml: o.zatca_xml ?? null,
          status: o.zatca_status || 'pending_report',
          orderRef: o,
        })),
        ...freshNotes.map((c) => ({
          kind: 'credit_note' as const,
          id: c.id,
          docNumber: c.credit_note_number,
          typeCode: '381' as const,
          typeLabel: 'إشعار دائن (381)',
          total: c.total,
          vatAmount: c.vat_amount,
          createdAt: c.created_at,
          icv: c.zatca_icv,
          pih: c.zatca_pih,
          uuid: c.zatca_uuid,
          hash: c.zatca_hash,
          xml: c.zatca_xml ?? null,
          status: c.zatca_status || 'pending_report',
          creditNoteRef: c,
        })),
      ];

      const sortedOldest = fullLedger.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const deviceChain = getDeviceChain(baseTenant);
      const isMainDevice = deviceChain.code === '';
      let curIcv = deviceChain.icv;
      let curPih = deviceChain.pih;

      // Align curIcv/curPih ONLY with fully-chained documents matching the skip condition below
      const initialIcvSnapshot = baseTenant.zatca_config?.icv ?? 0;
      const stampedDocs = sortedOldest.filter((d) => (d.icv ?? 0) > 0 && d.hash && d.pih && (getSeriesCode(d.docNumber) ?? '') === deviceChain.code);
      if (stampedDocs.length > 0) {
        const lastStamped = stampedDocs.reduce((max, d) =>
          (d.icv ?? 0) > (max.icv ?? 0) ? d : max
        );
        if ((lastStamped.icv ?? 0) >= curIcv) {
          curIcv = lastStamped.icv ?? curIcv;
          if (lastStamped.hash) curPih = lastStamped.hash;
        }
      }

      const ordersToUpdate: Order[] = [];
      const notesToUpdate: CreditNote[] = [];
      let otherDevices = 0;

      for (const entry of sortedOldest) {
        // Never renumber or re-hash an already-chained document (preserves ICV/PIH integrity)
        if ((entry.icv ?? 0) > 0 && entry.hash && entry.pih) continue;
        // Another device's documents belong to that device's chain
        if ((getSeriesCode(entry.docNumber) ?? '') !== deviceChain.code) {
          otherDevices += 1;
          continue;
        }

        curIcv += 1;
        const nextUuid = entry.uuid || generateUuidV4();
        const items =
          entry.kind === 'order'
            ? (entry.orderRef?.items || []).map((i) => ({
                name_ar: i.name_ar,
                qty: i.qty,
                unit_price: i.unit_price,
              }))
            : (entry.creditNoteRef?.items || []).map((i) => ({
                name_ar: i.name_ar,
                qty: i.qty,
                unit_price: i.unit_price,
              }));

        const docBranchId =
          entry.kind === 'order' ? entry.orderRef?.branch_id : entry.creditNoteRef?.branch_id;
        const docBranch = (docBranchId ? branchById.get(docBranchId) : undefined) || activeBranch || undefined;
        const linkedOrigOrder = entry.creditNoteRef
          ? orderById.get(entry.creditNoteRef.original_order_id)
          : undefined;
        const xml = buildZatcaUbl21Xml({
          docNumber: entry.docNumber,
          originalInvoiceNumber: entry.creditNoteRef?.original_invoice_number,
          createdAt: entry.createdAt,
          total: entry.total,
          vatAmount: entry.vatAmount,
          items,
          typeCode: entry.typeCode,
          uuid: nextUuid,
          icv: curIcv,
          pih: curPih,
          tenant: baseTenant,
          branch: docBranch,
          vatMode:
            entry.orderRef?.vat_mode ?? linkedOrigOrder?.vat_mode ?? baseTenant.vat_mode,
          vatRate: baseTenant.vat_rate,
          discountAmount:
            entry.kind === 'order'
              ? entry.orderRef?.discount_amount
              : entry.creditNoteRef?.discount_share,
          creditNoteReason: entry.creditNoteRef?.reason,
        });
        const hash = await computeSha256Base64(xml);

        if (entry.kind === 'order' && entry.orderRef) {
          ordersToUpdate.push({
            ...entry.orderRef,
            zatca_icv: curIcv,
            zatca_uuid: nextUuid,
            zatca_pih: curPih,
            zatca_hash: hash,
            zatca_xml: xml,
            zatca_status: entry.orderRef.zatca_status || 'pending_report',
          });
        } else if (entry.kind === 'credit_note' && entry.creditNoteRef) {
          notesToUpdate.push({
            ...entry.creditNoteRef,
            zatca_icv: curIcv,
            zatca_uuid: nextUuid,
            zatca_pih: curPih,
            zatca_hash: hash,
            zatca_xml: xml,
            zatca_status: entry.creditNoteRef.zatca_status || 'pending_report',
          });
        }

        curPih = hash;
      }

      const stampedCount = ordersToUpdate.length + notesToUpdate.length;
      if (stampedCount === 0 && otherDevices > 0) {
        showToast(`ℹ️ يوجد ${otherDevices} مستند صدر من جهاز آخر — افتح هذه الشاشة من ذلك الجهاز لتجهيزه.`, 'amber');
        return;
      }
      if (stampedCount === 0) {
        showToast('✓ جميع الفواتير والإشعارات مجهزة بالفعل بسلسلة ZATCA XML', 'forest');
        return;
      }

      const nextTenant: Tenant = {
        ...baseTenant,
        zatca_config: {
          ...baseTenant.zatca_config,
          ...(isMainDevice ? { icv: curIcv, last_pih: curPih } : {}),
        },
        updated_at: new Date().toISOString(),
      };

      const tid = baseTenant.id;
      const nowMs = Date.now();
      const nowIso = new Date().toISOString();
      const canSyncTenant = canEditTenantZatca;
      const skipOutbox = shouldSkipOutboxForTenant(tid);
      let abortedConcurrentSale = false;

      await db.transaction(
        'rw',
        [db.orders, db.credit_notes, db.tenants, db.sync_outbox],
        async () => {
          const latestTenant = await db.tenants.get(tid);
          if (
            (latestTenant?.zatca_config?.icv ?? 0) !== initialIcvSnapshot ||
            getDeviceChain(baseTenant).icv !== deviceChain.icv
          ) {
            abortedConcurrentSale = true;
            return;
          }
          if (ordersToUpdate.length > 0) await db.orders.bulkPut(ordersToUpdate);
          if (notesToUpdate.length > 0) await db.credit_notes.bulkPut(notesToUpdate);
          const mergedTenant: Tenant = {
            ...(latestTenant || nextTenant),
            zatca_config: {
              ...(latestTenant?.zatca_config || nextTenant.zatca_config),
              ...(isMainDevice ? { icv: curIcv, last_pih: curPih } : {}),
            },
            updated_at: nowIso,
          };
          await db.tenants.put(mergedTenant);

          if (!skipOutbox) {
            const outboxBatch: SyncOutboxItem[] = [
              ...ordersToUpdate.map((o) => ({
                client_event_id: generateUuidV4(),
                tenant_id: tid,
                entity_type: 'order' as const,
                operation: 'upsert' as const,
                payload: o as unknown as Record<string, unknown>,
                status: 'pending' as const,
                retry_count: 0,
                last_error: null,
                next_retry_at: nowMs,
                created_at: nowIso,
              })),
              ...notesToUpdate.map((cn) => ({
                client_event_id: generateUuidV4(),
                tenant_id: tid,
                entity_type: 'credit_note' as const,
                operation: 'upsert' as const,
                payload: cn as unknown as Record<string, unknown>,
                status: 'pending' as const,
                retry_count: 0,
                last_error: null,
                next_retry_at: nowMs,
                created_at: nowIso,
              })),
            ];
            if (canSyncTenant) {
              outboxBatch.push({
                client_event_id: generateUuidV4(),
                tenant_id: tid,
                entity_type: 'tenant',
                operation: 'upsert',
                payload: { id: tid, zatca_config: mergedTenant.zatca_config, updated_at: nowIso },
                status: 'pending',
                retry_count: 0,
                last_error: null,
                next_retry_at: nowMs,
                created_at: nowIso,
              });
            }
            if (outboxBatch.length > 0) {
              await db.sync_outbox.bulkPut(outboxBatch);
            }
          }
        }
      );

      if (abortedConcurrentSale) {
        showToast('⚠️ صدرت فاتورة جديدة أثناء التوليد — أعد المحاولة للحفاظ على تسلسل ICV.', 'amber');
        return;
      }

      advanceDeviceChain(baseTenant, curIcv, curPih);
      if (useAuthStore.getState().activeTenant?.id === tid) {
        useAuthStore.setState({ activeTenant: nextTenant });
      }
      await reloadPlanMatrixAndTenants();
      if (useAuthStore.getState().activeTenant?.id === tid) {
        await loadOps(tid, activeBranch?.id ?? null);
        await loadAllTenantZatcaDocs(tid);
        await loadOutboxRows(tid);
      }
      await refreshStats();
      void syncNow(false);
      showToast(`⚡ تم توليد UBL 2.1 XML وهاش PIH لـ ${stampedCount} مستند بنجاح`, 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر توليد ملفات XML', 'rose');
    } finally {
      setZBusy(false);
    }
  };

  const handleVerifyChain = () => {
    const res = verifyZatcaHashChain(
      combinedZatcaDocs.map((d) => ({
        number: d.docNumber,
        zatca_icv: d.icv,
        zatca_pih: d.pih,
        zatca_hash: d.hash,
      })),
      ZATCA_GENESIS_PIH
    );
    if (res.count === 0) {
      showToast('ℹ️ لا توجد فواتير مجهزة بـ Phase 2 XML بعد.', 'amber');
      return;
    }
    if (!res.valid) {
      showToast(
        `⚠️ انقطاع في سلسلة PIH عند ICV #${res.brokenAtIcv} (${res.brokenDocNumber})!`,
        'rose'
      );
      return;
    }
    showToast(`🛡️ السلسلة الضريبية سليمة 100%! تم فحص ${res.count} مستند مترابط.`, 'forest');
  };

  const reportSingleDocument = async (entry: ZatcaLedgerEntry, silent = false): Promise<boolean> => {
    if (!canEditTenantZatca) {
      if (!silent) showToast('⚠️ إبلاغ الفواتير إلى ZATCA متاح لمالك المنشأة فقط', 'amber');
      return false;
    }
    if (!entry.xml || !entry.hash || !entry.uuid) {
      if (!silent) showToast('⚠️ يرجى توليد XML أولاً لهذه الوثيقة.', 'amber');
      return false;
    }

    const savedEnv = activeTenant.zatca_config?.env || 'sandbox';
    const proxy = (activeTenant.zatca_config?.proxy_url || '').trim();
    if (zEnv !== savedEnv || zProxyUrl.trim() !== proxy) {
      if (!silent) {
        showToast('⚠️ لديك تعديلات غير محفوظة في إعدادات ZATCA — احفظ الإعدادات أولاً قبل الإبلاغ.', 'amber');
      }
      return false;
    }

    if (!proxy) {
      if (!silent) {
        showToast(
          '⚠️ لم يُرسل شيء للهيئة: أضف رابط بوابة التوقيع والإرسال أولاً ثم احفظ الإعدادات.',
          'rose'
        );
      }
      return false;
    }

    if (savedEnv === 'production') {
      const missing = getZatcaReadiness(activeTenant).items.filter((i) => !i.ok);
      if (missing.length > 0) {
        if (!silent) {
          showToast(`⚠️ أكمل قبل الإبلاغ: ${missing.map((i) => i.label).join('، ')}`, 'rose');
        }
        return false;
      }
      const vatTag = `<cbc:CompanyID>${normalizeTaxDigits(activeTenant.vat_number)}</cbc:CompanyID>`;
      if (!entry.xml.includes(vatTag)) {
        if (!silent) {
          showToast(
            `⚠️ ${entry.docNumber} صدرت برقم ضريبي مختلف عن رقم المنشأة الحالي — راجعها مع محاسبك قبل الإبلاغ.`,
            'rose'
          );
        }
        return false;
      }
    }

    // Sandbox / simulation runs never change an invoice's official reporting status
    const isLive = savedEnv === 'production';
    const persistZatcaStatus = async (status: 'reported' | 'cleared' | 'failed') => {
      if (!isLive) return;
      if (entry.kind === 'order' && entry.orderRef) {
        const updatedOrder: Order = { ...entry.orderRef, zatca_status: status };
        await writeWithOutbox({
          table: db.orders,
          record: updatedOrder,
          tenantId: activeTenant.id,
          entityType: 'order',
        });
      } else if (entry.kind === 'credit_note' && entry.creditNoteRef) {
        const updatedNote: CreditNote = { ...entry.creditNoteRef, zatca_status: status };
        await writeWithOutbox({
          table: db.credit_notes,
          record: updatedNote,
          tenantId: activeTenant.id,
          entityType: 'credit_note',
        });
      }
      void refreshStats();
    };

    let targetStatus: 'reported' | 'cleared' = 'reported';
    if (proxy) {
      const validProxyProtocol =
        /^https:\/\//i.test(proxy) ||
        (savedEnv !== 'production' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(proxy));
      if (!validProxyProtocol) {
        if (!silent) showToast('⚠️ رابط بوابة ZATCA Proxy غير صالح — يجب أن يبدأ بـ https://', 'rose');
        return false;
      }
      if (!online) {
        if (!silent) {
          showToast('⚠️ لا يوجد اتصال بالإنترنت — لا يمكن الإبلاغ لبوابة ZATCA Proxy حالياً.', 'rose');
        }
        return false;
      }
      const ctrl = new AbortController();
      const timeoutId = window.setTimeout(() => ctrl.abort(), 15_000);
      try {
        const xmlBytes = new TextEncoder().encode(entry.xml);
        let xmlBin = '';
        for (let i = 0; i < xmlBytes.length; i++) xmlBin += String.fromCharCode(xmlBytes[i]);
        const xmlBase64 = btoa(xmlBin);

        const res = await fetch(proxy, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({
            env: savedEnv,
            uuid: entry.uuid,
            invoiceHash: entry.hash,
            invoiceXmlBase64: xmlBase64,
          }),
        });
        const verdict = interpretGatewayResponse(
          res.ok,
          res.status,
          await res.json().catch(() => null)
        );
        if (verdict.status === 'failed') {
          await persistZatcaStatus('failed');
          if (!silent) showToast(`⚠️ لم تُقبل الفاتورة: ${verdict.reason}`, 'rose');
          return false;
        }
        targetStatus = verdict.status;
      } catch {
        await persistZatcaStatus('failed');
        if (!silent) showToast('⚠️ تعذر الوصول لرابط بوابة ZATCA Proxy (أو انتهت المهلة).', 'rose');
        return false;
      } finally {
        window.clearTimeout(timeoutId);
      }
    }

    await persistZatcaStatus(targetStatus);
    return true;
  };

  const handleReportOne = async (entry: ZatcaLedgerEntry) => {
    if (zBusy) return;
    if (!canEditTenantZatca) {
      showToast('⚠️ إبلاغ الفواتير إلى ZATCA متاح لمالك المنشأة فقط', 'amber');
      return;
    }
    setZBusy(true);
    try {
      const ok = await reportSingleDocument(entry, false);
      if (ok) {
        await loadOps(activeTenant.id, activeBranch?.id ?? null);
        await loadAllTenantZatcaDocs(activeTenant.id);
        showToast(
          activeTenant.zatca_config?.env === 'production'
            ? `✅ تم إبلاغ الهيئة بـ ${entry.docNumber}`
            : `🧪 نجح الإرسال التجريبي لـ ${entry.docNumber} — لم تُبلّغ الهيئة رسميًا`,
          'forest'
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر إبلاغ الوثيقة', 'rose');
    } finally {
      setZBusy(false);
    }
  };

  const handleReportAllPending = async () => {
    if (zBusy) return;
    if (!canEditTenantZatca) {
      showToast('⚠️ إبلاغ الفواتير إلى ZATCA متاح لمالك المنشأة فقط', 'amber');
      return;
    }
    if (!(activeTenant.zatca_config?.proxy_url || '').trim()) {
      showToast(
        '⚠️ لم يُرسل شيء للهيئة: أضف رابط بوابة التوقيع والإرسال أولاً ثم احفظ الإعدادات.',
        'rose'
      );
      return;
    }
    setZBusy(true);
    try {
      // Report strictly in ascending ICV order (including previously failed docs) as required by ZATCA PIH chain
      const pendingAscending = combinedZatcaDocs
        .filter((d) => (d.status === 'pending_report' || d.status === 'failed') && d.xml)
        .sort((a, b) => (a.icv ?? 0) - (b.icv ?? 0) || a.createdAt.localeCompare(b.createdAt));

      let reported = 0;
      let stoppedOnError = false;
      for (const entry of pendingAscending) {
        const ok = await reportSingleDocument(entry, false);
        if (!ok) {
          stoppedOnError = true;
          showToast(
            `⚠️ توقف الإبلاغ الجماعي عند ${entry.docNumber} للحفاظ على تسلسل ICV`,
            'amber'
          );
          break;
        } else {
          reported += 1;
        }
      }
      await loadOps(activeTenant.id, activeBranch?.id ?? null);
      await loadAllTenantZatcaDocs(activeTenant.id);
      if (!stoppedOnError) {
        showToast(
          reported > 0
            ? activeTenant.zatca_config?.env === 'production'
              ? `🚀 تم إبلاغ الهيئة بـ ${reported} مستند`
              : `🧪 نجح الإرسال التجريبي لـ ${reported} مستند — لم تُبلّغ الهيئة رسميًا`
            : '✓ لا توجد مستندات XML معلقة للإبلاغ',
          'forest'
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر الإبلاغ الجماعي', 'rose');
    } finally {
      setZBusy(false);
    }
  };

  const downloadXmlFile = (docNumber: string, xml: string) => {
    const blob = new Blob([xml], { type: 'application/xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ZATCA-${docNumber}.xml`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // ==================== ESC/POS HANDLERS ====================
  const updateEscCfg = (patch: Partial<EscPosConfig>) => {
    const next = { ...escCfg, ...patch };
    setEscCfg(next);
    saveEscPosConfig(next);
  };

  const getLatestOrTestEscBytes = (): Uint8Array => {
    const latestOrder = orders.find((o) => o.tenant_id === activeTenant.id);
    if (latestOrder) {
      return buildSmartEscPosReceiptBytes(latestOrder, activeTenant, escCfg);
    }
    return buildEscPosTestSlipBytes(activeTenant, escCfg);
  };

  const receiptTextPreview = useMemo(() => {
    if (!activeTenant) return '';
    const latestOrder = orders.find((o) => o.tenant_id === activeTenant.id);
    const previewOrder: Order = latestOrder || {
      id: 'preview',
      client_event_id: 'preview',
      tenant_id: activeTenant.id,
      branch_id: activeBranch?.id || 'main',
      shift_id: null,
      invoice_number: 'INV-1001',
      pager_number: '#01',
      source: 'POS',
      order_type: 'takeaway',
      table_number: '',
      customer_name: 'عميل تجريبي',
      customer_phone: '',
      notes: '',
      items: [
        {
          cart_key: 'k1',
          product_id: 'p1',
          name_ar: 'كنافة بالقشطة (بالوزن)',
          name_en: 'Kunafa',
          emoji: '🍮',
          qty: 1.25,
          unit_price: 80,
          unit_cost: 35,
          modifiers: [],
          removals: [],
          item_note: '',
        },
      ],
      subtotal: 100,
      discount_amount: 0,
      coupon_code: null,
      vat_amount: 15,
      total: 115,
      total_cost: 43.75,
      payment_method: 'cash',
      cash_paid: 115,
      card_paid: 0,
      cash_received: 120,
      cash_change: 5,
      cashier_staff_id: 'sys',
      cashier_name: 'الكاشير',
      zatca_icv: 1,
      zatca_uuid: null,
      zatca_hash: null,
      zatca_pih: null,
      zatca_status: 'reported',
      created_at: new Date().toISOString(),
    };
    return buildReceiptLinePreview(previewOrder, activeTenant, escCfg.paperWidth);
  }, [activeTenant, activeBranch?.id, orders, escCfg.paperWidth]);

  const handleSaveWhatsAppConfig = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeTenant || !canEditTenantZatca || waSaving) return;
    if (waCfg.provider !== 'wa_me' && waCfg.baseUrl.trim() && !/^https?:\/\//i.test(waCfg.baseUrl.trim())) {
      showToast('⚠️ رابط خادم واتساب يجب أن يبدأ بـ https://', 'amber');
      return;
    }
    setWaSaving(true);
    try {
      const updatedTenant: Tenant = {
        ...activeTenant,
        whatsapp_config: {
          ...waCfg,
          baseUrl: waCfg.baseUrl.trim().replace(/\/+$/, ''),
          instanceName: waCfg.instanceName.trim() || 'default',
          apiKey: waCfg.apiKey.trim(),
        },
        updated_at: new Date().toISOString(),
      };
      await writeWithOutbox({
        table: db.tenants,
        record: updatedTenant,
        tenantId: activeTenant.id,
        entityType: 'tenant',
      });
      useAuthStore.setState((prev) => ({
        activeTenant: prev.activeTenant?.id === updatedTenant.id ? updatedTenant : prev.activeTenant,
      }));
      void refreshStats();
      showToast('✅ تم حفظ إعدادات أتمتة واتساب بنجاح', 'forest');
    } finally {
      setWaSaving(false);
    }
  };

  const handleTestWhatsAppMessage = async () => {
    if (!activeTenant || waTesting) return;
    if (!waTestPhone.trim()) {
      showToast('⚠️ أدخل رقم جوال للاختبار أولاً', 'amber');
      return;
    }
    setWaTesting(true);
    try {
      const res = await sendWhatsAppMessage({
        phone: waTestPhone,
        text: `✅ رسالة اختبار من نظام *${activeTenant.name_ar}* (حلويات POS SaaS)\nتم تفعيل ربط أتمتة واتساب بنجاح!`,
        tenant: activeTenant,
        configOverride: waCfg,
        allowFallbackToWaMe: false,
      });
      if (res.ok) {
        showToast(
          res.via === 'wa_me'
            ? '💬 تم فتح واتساب المباشر (wa.me) برسالة الاختبار'
            : `✅ تم إرسال رسالة الاختبار تلقائياً عبر ${res.via === 'evolution_api' ? 'Evolution API' : 'WAHA'}`,
          'forest'
        );
      } else {
        showToast(`⚠️ ${res.error || 'تعذر إرسال رسالة الاختبار'}`, 'rose');
      }
    } finally {
      setWaTesting(false);
    }
  };

  const handleConnectPrinter = async () => {
    if (escBusy) return;
    if (escCfg.driver === 'proxy') {
      const cleanUrl = escCfg.proxyUrl.trim();
      const allowedProxy =
        /^https:\/\//i.test(cleanUrl) ||
        /^http:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)(:\d+)?(\/|$)/i.test(cleanUrl);
      if (!allowedProxy) {
        showToast(
          '⚠️ رابط وكيل الطابعة يجب أن يكون http://127.0.0.1:... أو IP شبكة محلية (192.168.x.x) أو https://...',
          'amber'
        );
        return;
      }
    }
    setEscBusy(true);
    try {
      const res = await connectEscPosPrinter(escCfg);
      if (!res.ok) {
        showToast(`⚠️ ${res.error}`, 'amber');
        return;
      }
      setPrinterLabel(res.label || 'متصل');
      showToast(`✅ تم ربط الطابعة: ${res.label}`, 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر ربط الطابعة', 'rose');
    } finally {
      setEscBusy(false);
    }
  };

  const handlePrintTestSlip = async () => {
    if (escBusy) return;
    setEscBusy(true);
    try {
      const bytes = buildEscPosTestSlipBytes(activeTenant, escCfg);
      setHexPreview(bytesToHexPreview(bytes));
      const res = await sendRawEscPosBytes(bytes, escCfg);
      if (!res.ok) {
        showToast(`⚠️ ${res.error}`, 'amber');
        return;
      }
      showToast('🧾 تم إرسال صفحة الاختبار الحرارية بنجاح!', 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر طباعة صفحة الاختبار', 'rose');
    } finally {
      setEscBusy(false);
    }
  };

  const handleKickDrawer = async () => {
    if (escBusy) return;
    setEscBusy(true);
    try {
      const bytes = buildEscPosDrawerKickBytes();
      const res = await sendRawEscPosBytes(bytes, escCfg);
      if (!res.ok) {
        showToast(`⚠️ ${res.error}`, 'amber');
        return;
      }
      showToast('💵 تم إرسال نبضة فتح درج الكاشير (ESC p)', 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر فتح درج النقد', 'rose');
    } finally {
      setEscBusy(false);
    }
  };

  const handleRefreshHexPreview = () => {
    const bytes = getLatestOrTestEscBytes();
    setHexPreview(bytesToHexPreview(bytes));
  };

  const handleDownloadBin = () => {
    const bytes = getLatestOrTestEscBytes();
    const copy = new Uint8Array(bytes);
    const blob = new Blob([copy.buffer], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `escpos-${orders[0]?.invoice_number || 'test'}.bin`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleExportOwnerBackup = async () => {
    if (!activeTenant || backupBusy) return;
    if (!canEditTenantZatca) {
      showToast('🔒 تنزيل النسخة الاحتياطية الكاملة متاح للمالك فقط', 'amber');
      return;
    }
    setBackupBusy(true);
    try {
      await exportTenantBackupJson(activeTenant);
      showToast('🛡️ تم تحميل النسخة الاحتياطية الكاملة للمنشأة (JSON) بنجاح', 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر تصدير النسخة الاحتياطية', 'rose');
    } finally {
      setBackupBusy(false);
    }
  };

  const handleImportOwnerBackupFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activeTenant || !canEditTenantZatca) return;
    try {
      const rawText = await file.text();
      const parsed = parseTenantBackupJson(rawText);
      if (!parsed.ok || !parsed.bundle) {
        showToast(parsed.error || 'ملف النسخة الاحتياطية غير صالح', 'rose');
        return;
      }
      const b = parsed.bundle;
      openConfirm({
        title: 'استعادة النسخة الاحتياطية للمنشأة',
        message: `سيتم استعادة بيانات «${b.tenant?.name_ar || activeTenant.name_ar}» بتاريخ ${formatDateTime(
          b.exportedAt
        )}: ${b.products.length} صنف، ${b.raw_materials.length} مادة خام، ${b.orders.length} فاتورة، ${b.customers.length} عميل، ${b.purchases.length} مشتريات. هل تريد المتابعة؟`,
        confirmLabel: '⬆️ تأكيد الاستعادة الآن',
        danger: true,
        onConfirm: async () => {
          setBackupBusy(true);
          try {
            await restoreTenantBackupBundle(activeTenant, b);
            await reloadPlanMatrixAndTenants();
            await useCatalogStore.getState().loadCatalog(activeTenant.id, activeBranch?.id ?? null);
            await loadOps(activeTenant.id, activeBranch?.id ?? null);
            await useFinanceStore.getState().loadFinance(activeTenant.id, activeBranch?.id ?? null);
            await loadOutboxRows(activeTenant.id);
            await loadAllTenantZatcaDocs(activeTenant.id);
            await refreshStats();
            showToast('✅ تم استعادة النسخة الاحتياطية بنجاح بالكامل', 'forest');
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'تعذر استعادة النسخة الاحتياطية', 'rose');
          } finally {
            setBackupBusy(false);
          }
        },
      });
    } catch {
      showToast('❌ تعذر قراءة ملف النسخة الاحتياطية', 'rose');
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="bg-white rounded-2xl p-4 border border-gray-200 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-extrabold text-gray-900">
            ☁️ السحابة والمزامنة • الفوترة الضريبية ZATCA • طباعة ESC/POS
          </h1>
          <p className="text-xs text-gray-500">
            إدارة طابور العمل بدون إنترنت (Outbox)، تدقيق سلسلة هاش ZATCA Phase 2، وربط الطابعات الحرارية
          </p>
        </div>

        <div className="segmented-group overflow-x-auto max-w-full">
          <button
            type="button"
            onClick={() => {
              if (!hasCloudZatca) {
                openFeatureLockedModal('cloudZatca');
                return;
              }
              setTab('sync');
            }}
            className={`segmented-item ${tab === 'sync' ? 'is-active' : ''}`}
          >
            {hasCloudZatca ? `☁️ المزامنة والطابور (${tenantOutboxTotalCount})` : '🔒 المزامنة والطابور'}
          </button>
          <button
            type="button"
            onClick={() => {
              if (!hasCloudZatca) {
                openFeatureLockedModal('cloudZatca');
                return;
              }
              setTab('zatca');
            }}
            className={`segmented-item ${tab === 'zatca' ? 'is-active' : ''}`}
          >
            {hasCloudZatca ? `🏛️ الفوترة الإلكترونية (${combinedZatcaDocs.length})` : '🔒 الفوترة الإلكترونية (الزكاة والضريبة)'}
          </button>
          <button
            type="button"
            onClick={() => {
              if (!hasEscPos) {
                openFeatureLockedModal('escPos');
                return;
              }
              setTab('escpos');
            }}
            className={`segmented-item ${tab === 'escpos' ? 'is-active' : ''}`}
          >
            {hasEscPos ? '🖨️ الطابعات الحرارية والدرج' : '🔒 الطابعات الحرارية والدرج'}
          </button>
          <button
            type="button"
            onClick={() => setTab('whatsapp')}
            className={`segmented-item ${tab === 'whatsapp' ? 'is-active' : ''}`}
          >
            💬 أتمتة واتساب
          </button>
        </div>
      </div>

      {/* Owner Data Protection & Instant Backup Card (Always visible to Owner/Super Admin) */}
      {canEditTenantZatca && (
        <div className="bg-emerald-50/70 border border-emerald-200 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <h2 className="font-extrabold text-sm sm:text-base text-emerald-950 flex items-center gap-2">
              <span>🛡️</span>
              <span>حفظ البيانات والنسخ الاحتياطي الآمن</span>
            </h2>
            <p className="text-xs text-emerald-900 font-semibold leading-relaxed">
              جميع الفواتير والأصناف والوصفات والمخزون والعملاء محفوظة لحظياً على جهازك وفي السحابة (Supabase). يمكنك تنزيل نسخة احتياطية كاملة بضغطة زر والاحتفاظ بها في أي وقت.
            </p>
            <p className="text-[11px] text-emerald-800 font-bold">
              ☁️ آخر مزامنة سحابية: <strong>{lastSyncedAt ? formatDateTime(lastSyncedAt) : 'محلي — اضغط مزامنة الآن'}</strong>
              {' • '}
              🧾 الفواتير المحفوظة: <strong>{allTenantOrders.length}</strong>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <input name="cloud_zatca_page_file_1"
              ref={backupFileInputRef}
              type="file"
              accept="application/json,.json"
              onChange={(e) => void handleImportOwnerBackupFile(e)}
              className="hidden"
            />
            <button type="button" onClick={() => setAutoDailyOpen(true)} className="btn btn-secondary btn-sm">
              ⏰ تشغيل تلقائي
            </button>
            <AutoDailyModal open={autoDailyOpen} onClose={() => setAutoDailyOpen(false)} tenant={activeTenant} />
            <button
              type="button"
              disabled={backupBusy}
              onClick={() => void handleExportOwnerBackup()}
              className="btn btn-primary btn-sm"
            >
              {backupBusy ? '⏳ جاري...' : '⬇️ تحميل نسخة احتياطية كاملة (JSON)'}
            </button>
            <button
              type="button"
              disabled={backupBusy}
              onClick={() => backupFileInputRef.current?.click()}
              className="btn btn-secondary btn-sm"
            >
              ⬆️ استعادة نسخة
            </button>
          </div>
        </div>
      )}

      {/* ==================== TAB 1: SUPABASE SYNC ==================== */}
      {tab === 'sync' && hasCloudZatca && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left: Connection Config */}
          <form
            onSubmit={handleSaveSupabaseConfig}
            className="lg:col-span-5 bg-white rounded-2xl p-5 border border-gray-200 space-y-3.5"
          >
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <div>
                <h2 className="font-extrabold text-base text-gray-900">🔌 إعدادات اتصال Supabase</h2>
                <p className="text-xs text-gray-500">
                  الحالة:{' '}
                  <strong className={isSupabaseConfigured() ? 'text-forest' : 'text-amber-700'}>
                    {isSupabaseConfigured() ? 'مُهيأ' : 'وضع محلي Offline-Only'}
                  </strong>
                  {' • '}
                  <span className={online ? 'text-emerald-700 font-bold' : 'text-rose-700 font-bold'}>
                    {online ? 'شبكة متصلة' : 'بدون إنترنت'}
                  </span>
                </p>
              </div>
              <button
                type="button"
                onClick={handleTestHealth}
                disabled={sbTesting}
                className="btn btn-secondary btn-sm"
              >
                {sbTesting ? 'جاري الفحص...' : '🩺 فحص الاتصال'}
              </button>
            </div>

            {sbHealthMsg && (
              <div className="rounded-xl bg-stoneBg border border-gray-200 px-3 py-2 text-xs font-bold text-gray-800">
                {sbHealthMsg}
              </div>
            )}

            {cloudSaasMode ? (
              <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3 text-xs text-emerald-950 space-y-1">
                <p className="font-extrabold">🛡️ اتصال سحابي مُدار تلقائياً (Managed Cloud SaaS)</p>
                <p className="text-[11px] text-emerald-800 leading-relaxed">
                  بيانات الاتصال السحابي مقفلة ومؤمّنة عبر بيئة التشغيل لضمان عزل المنشآت ومنع تعديل الخادم.
                </p>
              </div>
            ) : (
              <>
                <div>
                  <label className="block text-xs font-bold text-gray-700 mb-1">
                    Project URL (VITE_SUPABASE_URL)
                  </label>
                  <input name="cloud_zatca_page_url_2"
                    type="url"
                    dir="ltr"
                    disabled={!canEditTenantZatca}
                    value={sbUrl}
                    onChange={(e) => setSbUrl(e.target.value)}
                    placeholder="https://xyzcompany.supabase.co"
                    className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-mono disabled:opacity-60"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-gray-700 mb-1">
                    Publishable / Anon Key (VITE_SUPABASE_PUBLISHABLE_KEY)
                  </label>
                  <textarea name="cloud_zatca_page_textarea_3"
                    dir="ltr"
                    rows={3}
                    disabled={!canEditTenantZatca}
                    value={sbAnonKey}
                    onChange={(e) => setSbAnonKey(e.target.value)}
                    placeholder="sb_publishable_... أو eyJhbGciOiJIUzI1NiIs..."
                    className="w-full p-2.5 bg-stoneBg border border-gray-200 rounded-xl text-[11px] font-mono disabled:opacity-60"
                  />
                </div>
              </>
            )}

            <label className="flex items-center gap-2 text-xs font-bold text-gray-700 cursor-pointer">
              <input name="cloud_zatca_page_checkbox_4"
                type="checkbox"
                disabled={!canEditTenantZatca}
                checked={sbAutoSync}
                onChange={(e) => setSbAutoSync(e.target.checked)}
                className="w-4 h-4 accent-forest rounded disabled:opacity-60"
              />
              <span>مزامنة تلقائية بالخلفية عند توفر الإنترنت</span>
            </label>

            <button
              type="submit"
              disabled={sbTesting || !canEditTenantZatca}
              className="btn btn-primary btn-md w-full"
            >
              {cloudSaasMode ? '💾 حفظ تفضيل المزامنة واختبار الاتصال' : '💾 حفظ واختبار إعدادات Supabase'}
            </button>

            <div className="bg-stoneBg rounded-xl p-3 border border-gray-200 text-[11px] text-gray-600 space-y-1">
              <p>
                <strong>آخر مزامنة ناجحة:</strong>{' '}
                {lastSyncedAt ? formatDateTime(lastSyncedAt) : 'لم تتم بعد'}
              </p>
              {lastError && (
                <p className="text-rose-700 font-bold">آخر ملاحظة/خطأ: {lastError}</p>
              )}
              <p className="text-gray-700">
                ملف قاعدة البيانات المرجعي: <code dir="ltr">supabase/migrations/001_schema_rls_rpc.sql</code>
              </p>
            </div>
          </form>

          {/* Right: Sync Outbox Queue */}
          <div className="lg:col-span-7 bg-white rounded-2xl border border-gray-200 overflow-hidden">
            <div className="p-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-extrabold text-base text-gray-900">
                  📦 طابور المزامنة المحلي (Sync Outbox)
                </h2>
                <p className="text-xs text-gray-500">
                  قيد الانتظار: <strong>{tenantOutboxWaitingCount}</strong> • متعثر: <strong className="text-rose-700">{tenantOutboxFailedCount}</strong>
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleFlushSyncNow}
                  disabled={isSyncing}
                  className="btn btn-primary btn-sm"
                >
                  {isSyncing ? '⏳ جاري...' : '🔄 مزامنة الآن'}
                </button>
                <button
                  type="button"
                  disabled={isSyncing || retryingFailed}
                  onClick={handleRetryFailedOutbox}
                  className="btn btn-accent btn-sm"
                >
                  {retryingFailed ? '⏳ جاري...' : '♻️ إعادة المتعثر'}
                </button>
                {canEditTenantZatca && (
                  <button
                    type="button"
                    disabled={isSyncing}
                    onClick={handleClearOutbox}
                    className="btn btn-danger btn-sm"
                  >
                    🧹 تفريغ
                  </button>
                )}
              </div>
            </div>

            <div className="p-3 border-b border-gray-100">
              <input name="cloud_zatca_page_search_5"
                type="search"
                value={outboxSearchInput}
                onChange={(e) => setOutboxSearchInput(e.target.value)}
                placeholder="🔍 بحث في الطابور حسب الكيان أو المعرف أو الخطأ..."
                className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs"
              />
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs border-collapse">
                <thead>
                  <tr className="bg-stoneBg text-gray-600 font-extrabold border-b border-gray-200">
                    <th className="py-2.5 px-3">الكيان / العملية</th>
                    <th className="py-2.5 px-3">المعرف (UUID)</th>
                    <th className="py-2.5 px-3">الحالة</th>
                    <th className="py-2.5 px-3">المحاولات / التوقيت</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {pagedOutbox.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-10 text-center text-gray-600 font-bold">
                        ✓ الطابور فارغ — جميع البيانات المحلية متطابقة.
                      </td>
                    </tr>
                  ) : (
                    pagedOutbox.map((row) => (
                      <tr key={row.client_event_id} className="hover:bg-stoneBg/60">
                        <td className="py-2.5 px-3">
                          <span className="font-extrabold text-gray-900">{row.entity_type}</span>
                          <span className="block text-[10px] text-gray-500">
                            {row.operation}
                            {row.rpc_name ? ` (${row.rpc_name})` : ''}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[10px] text-gray-500" dir="ltr">
                          {row.client_event_id.slice(0, 12)}...
                        </td>
                        <td className="py-2.5 px-3">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                              row.status === 'failed'
                                ? 'bg-rose-100 text-rose-700'
                                : row.status === 'syncing'
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-emerald-100 text-emerald-700'
                            }`}
                          >
                            {row.status}
                          </span>
                          {row.last_error && (
                            <p className="text-[10px] text-rose-700 mt-0.5 max-w-[200px] truncate">
                              {row.last_error}
                            </p>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-[11px] text-gray-500">
                          <div>محاولة: {row.retry_count}</div>
                          <div>{formatDateTime(row.created_at)}</div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <PaginationBar
              page={outboxPage}
              totalItems={filteredOutbox.length}
              pageSize={TABLE_PAGINATION_SIZE}
              onPageChange={setOutboxPage}
            />
          </div>
        </div>
      )}

      {/* ==================== TAB 2: ZATCA PHASE 2 ==================== */}
      {tab === 'zatca' && hasCloudZatca && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left: Settings & Chain Tools */}
          <form
            onSubmit={handleSaveZatcaConfig}
            className="lg:col-span-5 bg-white rounded-2xl p-5 border border-gray-200 space-y-3.5"
          >
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <div>
                <h2 className="font-extrabold text-base text-gray-900">
                  🏛️ إعدادات الفوترة الإلكترونية ZATCA Phase 2
                </h2>
                <p className="text-xs text-gray-500">
                  توليد UBL 2.1 XML + عداد ICV + سلسلة هاش PIH SHA-256
                </p>
              </div>
              <span className="px-2.5 py-1 rounded-lg bg-amber-100 text-amber-800 text-[10px] font-extrabold uppercase">
                {zEnv}
              </span>
            </div>

            <section
              aria-label="جاهزية الربط مع الهيئة"
              className={`rounded-xl border p-3 space-y-2 text-xs ${
                zatcaReadiness.connected
                  ? 'bg-emerald-50 border-emerald-200'
                  : 'bg-amber-50 border-amber-300'
              }`}
            >
              <p
                className={`font-extrabold ${
                  zatcaReadiness.connected ? 'text-emerald-900' : 'text-amber-950'
                }`}
              >
                {zatcaReadiness.connected
                  ? 'الإعدادات مكتملة للإبلاغ الفعلي'
                  : `غير مربوط بالهيئة بعد — مكتمل ${
                      zatcaReadiness.items.filter((i) => i.ok).length
                    } من ${zatcaReadiness.items.length}`}
              </p>
              <ul className="space-y-1.5">
                {zatcaReadiness.items.map((item) => (
                  <li key={item.key} className="flex items-start gap-2">
                    <span
                      aria-hidden="true"
                      className={`mt-0.5 font-black ${item.ok ? 'text-emerald-700' : 'text-rose-700'}`}
                    >
                      {item.ok ? '✓' : '✕'}
                    </span>
                    <span className="text-gray-800">
                      <strong>{item.label}</strong>
                      {!item.ok && <span className="block text-[11px] text-gray-600">{item.hint}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </section>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="zatca-env-sel" className="block text-xs font-bold text-gray-700 mb-1">بيئة الربط</label>
                <select
                  id="zatca-env-sel"
                  disabled={!canEditTenantZatca}
                  value={zEnv}
                  onChange={(e) =>
                    setZEnv(e.target.value as 'sandbox' | 'simulation' | 'production')
                  }
                  className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-extrabold disabled:opacity-60"
                >
                  <option value="sandbox">بيئة تجريبية (Sandbox)</option>
                  <option value="simulation">بيئة المحاكاة (Simulation)</option>
                  <option value="production">الإنتاج الفعلي (Production)</option>
                </select>
              </div>
              <div>
                <label htmlFor="zatca-icv-inp" className="block text-xs font-bold text-gray-700 mb-1">
                  الرقم التسلسلي الحالي (ICV)
                </label>
                <input
                  id="zatca-icv-inp"
                  type="number"
                  readOnly
                  value={getDeviceChain(activeTenant).icv}
                  className="w-full h-10 px-3 bg-gray-100 border border-gray-200 rounded-xl text-xs font-mono font-extrabold text-forest"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="zatca-street-inp" className="block text-xs font-bold text-gray-700 mb-1">
                  الشارع (StreetName)
                </label>
                <input
                  id="zatca-street-inp"
                  type="text"
                  disabled={!canEditTenantZatca}
                  value={zStreet}
                  onChange={(e) => setZStreet(e.target.value)}
                  placeholder="طريق الملك عبدالعزيز"
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs disabled:opacity-60"
                />
              </div>
              <div>
                <label htmlFor="zatca-building-inp" className="block text-xs font-bold text-gray-700 mb-1">
                  رقم المبنى (4 أرقام)
                </label>
                <input
                  id="zatca-building-inp"
                  type="text"
                  dir="ltr"
                  maxLength={4}
                  disabled={!canEditTenantZatca}
                  value={zBuilding}
                  onChange={(e) => setZBuilding(e.target.value)}
                  placeholder="1234"
                  className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-mono disabled:opacity-60"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label htmlFor="zatca-district-inp" className="block text-xs font-bold text-gray-700 mb-1">الحي</label>
                <input
                  id="zatca-district-inp"
                  type="text"
                  disabled={!canEditTenantZatca}
                  value={zDistrict}
                  onChange={(e) => setZDistrict(e.target.value)}
                  placeholder="الريان"
                  className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl text-xs disabled:opacity-60"
                />
              </div>
              <div>
                <label htmlFor="zatca-city-inp" className="block text-xs font-bold text-gray-700 mb-1">المدينة</label>
                <input
                  id="zatca-city-inp"
                  type="text"
                  disabled={!canEditTenantZatca}
                  value={zCity}
                  onChange={(e) => setZCity(e.target.value)}
                  placeholder="الرياض"
                  className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl text-xs disabled:opacity-60"
                />
              </div>
              <div>
                <label htmlFor="zatca-postal-inp" className="block text-xs font-bold text-gray-700 mb-1">الرمز البريدي</label>
                <input
                  id="zatca-postal-inp"
                  type="text"
                  dir="ltr"
                  maxLength={5}
                  disabled={!canEditTenantZatca}
                  value={zPostalCode}
                  onChange={(e) => setZPostalCode(e.target.value)}
                  placeholder="12345"
                  className="w-full h-9 px-2.5 bg-stoneBg border border-gray-200 rounded-xl text-xs font-mono disabled:opacity-60"
                />
              </div>
            </div>

            <div>
              <label htmlFor="zatca-proxy-inp" className="block text-xs font-bold text-gray-700 mb-1">
                رابط بوابة التوقيع والإرسال (مطلوب للربط مع الهيئة)
              </label>
              <input
                id="zatca-proxy-inp"
                type="url"
                dir="ltr"
                disabled={!canEditTenantZatca}
                value={zProxyUrl}
                onChange={(e) => setZProxyUrl(e.target.value)}
                placeholder="https://your-worker.workers.dev/zatca/report"
                className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-mono disabled:opacity-60"
              />
            </div>

            <div>
              <label htmlFor="zatca-pih-inp" className="block text-xs font-bold text-gray-700 mb-1">
                آخر هاش في السلسلة (Current PIH - SHA256 Base64)
              </label>
              <input
                id="zatca-pih-inp"
                type="text"
                readOnly
                dir="ltr"
                value={getDeviceChain(activeTenant).pih}
                className="w-full h-9 px-3 bg-gray-100 border border-gray-200 rounded-xl text-[10px] font-mono text-gray-600"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="submit"
                disabled={savingZatca || !canEditTenantZatca}
                className="btn btn-primary btn-md"
              >
                {savingZatca ? 'جاري الحفظ...' : '💾 حفظ إعدادات ZATCA'}
              </button>
              <button
                type="button"
                disabled={zBusy || !canEditTenantZatca}
                onClick={handleBackfillMissingZatca}
                className="btn btn-accent btn-md"
              >
                ⚡ توليد XML للفواتير الحالية
              </button>
              <button type="button" onClick={handleVerifyChain} className="btn btn-secondary btn-md">
                🛡️ فحص سلامة السلسلة
              </button>
            </div>
          </form>

          {/* Right: Paginated XML Ledger */}
          <div className="lg:col-span-7 bg-white rounded-2xl border border-gray-200 overflow-hidden">
            <div className="p-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-extrabold text-base text-gray-900">
                  📄 سجل الفواتير الضريبية UBL 2.1 XML
                </h2>
                <p className="text-xs text-gray-500">
                  كل فاتورة (388) وإشعار دائن (381) يحمل UUID فريد وICV متسلسل وهاش SHA-256
                </p>
              </div>
              <button
                type="button"
                disabled={zBusy || !canEditTenantZatca}
                onClick={handleReportAllPending}
                className="btn btn-primary btn-sm"
              >
                🚀 إبلاغ جميع الفواتير المعلقة
              </button>
            </div>

            <div className="p-3 border-b border-gray-100">
              <input name="cloud_zatca_page_search_6"
                type="search"
                value={zatcaSearchInput}
                onChange={(e) => setZatcaSearchInput(e.target.value)}
                placeholder="🔍 بحث برقم الفاتورة، UUID، ICV أو الهاش..."
                className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs"
              />
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse text-xs">
                <thead>
                  <tr className="bg-stoneBg text-gray-600 font-extrabold border-b border-gray-200">
                    <th className="py-2.5 px-3 text-center">ICV</th>
                    <th className="py-2.5 px-3">الفاتورة / النوع</th>
                    <th className="py-2.5 px-3">UUID / Hash</th>
                    <th className="py-2.5 px-3">الإجمالي</th>
                    <th className="py-2.5 px-3 text-center">حالة الإبلاغ</th>
                    <th className="py-2.5 px-3 text-center">إجراءات XML</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {pagedZatcaDocs.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-gray-600 font-bold">
                        لا توجد مستندات مطابقة.
                      </td>
                    </tr>
                  ) : (
                    pagedZatcaDocs.map((entry) => (
                      <tr key={`${entry.kind}_${entry.id}`} className="hover:bg-stoneBg/60">
                        <td className="py-2.5 px-3 text-center font-mono font-extrabold text-forest">
                          {entry.icv ?? '—'}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-extrabold text-gray-900">#{entry.docNumber}</div>
                          <div className="text-[10px] text-gray-500">{entry.typeLabel}</div>
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[10px] text-gray-600" dir="ltr">
                          <div>{entry.uuid ? `${entry.uuid.slice(0, 10)}...` : '—'}</div>
                          <div className="text-gray-600">
                            {entry.hash ? `${entry.hash.slice(0, 12)}...` : 'بدون XML'}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-extrabold text-gray-900">
                          {fmt(entry.total)}
                        </td>
                        <td className="py-2.5 px-3 text-center">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                              entry.status === 'reported' || entry.status === 'cleared'
                                ? 'bg-emerald-100 text-emerald-700'
                                : entry.status === 'failed'
                                  ? 'bg-rose-100 text-rose-700'
                                  : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {entry.status === 'cleared'
                              ? 'مُعتمد (Cleared)'
                              : entry.status === 'reported'
                                ? 'مُبلّغ (ZATCA)'
                                : entry.status === 'failed'
                                  ? 'تعذر الإبلاغ'
                                  : 'بانتظار الإبلاغ'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="tbl-actions">
                            <button
                              type="button"
                              disabled={!entry.xml}
                              onClick={() => setPreviewXmlDoc(entry)}
                              className="btn btn-secondary btn-sm"
                              title="معاينة UBL 2.1 XML"
                            >
                              👁️
                            </button>
                            <button
                              type="button"
                              disabled={!entry.xml}
                              onClick={() => entry.xml && downloadXmlFile(entry.docNumber, entry.xml)}
                              className="btn btn-secondary btn-sm"
                              title="تحميل ملف XML"
                            >
                              ⬇️
                            </button>
                            <button
                              type="button"
                              disabled={
                                zBusy ||
                                !canEditTenantZatca ||
                                !entry.xml ||
                                entry.status === 'reported' ||
                                entry.status === 'cleared'
                              }
                              onClick={() => handleReportOne(entry)}
                              className="btn btn-primary btn-sm"
                              title="إبلاغ إلى ZATCA / Sandbox"
                            >
                              🚀
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <PaginationBar
              page={zatcaPage}
              totalItems={filteredZatcaDocs.length}
              pageSize={TABLE_PAGINATION_SIZE}
              onPageChange={setZatcaPage}
            />
          </div>
        </div>
      )}

      {/* ==================== TAB 3: DIRECT ESC/POS PRINTING ==================== */}
      {tab === 'escpos' && hasEscPos && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-6 bg-white rounded-2xl p-5 border border-gray-200 space-y-4">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <div>
                <h2 className="font-extrabold text-base text-gray-900">
                  🖨️ إعدادات الطباعة الحرارية المباشرة (ESC/POS)
                </h2>
                <p className="text-xs text-gray-500">
                  طباعة فورية بدون نافذة المتصفح عبر WebUSB أو WebSerial أو وكيل TCP 9100
                </p>
              </div>
              <span
                className={`px-2.5 py-1 rounded-full text-[11px] font-extrabold ${
                  printerLabel ? 'bg-emerald-100 text-emerald-700' : 'bg-stoneBg text-gray-600'
                }`}
              >
                {printerLabel || 'غير متصل'}
              </span>
            </div>

            <div className="rounded-xl bg-blue-50 border border-blue-200 p-3 text-xs text-blue-950 space-y-1">
              <p className="font-extrabold">
                📱 تشغيل الطابعة على الآيباد (iPad) والبلوتوث {isIpadOrIos ? '— تم اكتشاف جهاز iPad/iOS' : ''}:
              </p>
              <p className="text-[11px] text-blue-900 leading-relaxed">
                متصفح Safari على iPad لا يدعم WebUSB أو WebBluetooth مباشرة. للآيباد اختر <strong>«وضع iPad AirPrint»</strong> (للطابعات الشبكية Wi-Fi/AirPrint) أو <strong>«وكيل الشبكة LAN»</strong> بعد تشغيل سكربت الجسر على كمبيوتر المحل بمتغير <code dir="ltr">BRIDGE_HOST=0.0.0.0</code>. وعلى أجهزة Android/Desktop يمكنك استخدام <strong>WebUSB / WebBluetooth / RawBT</strong> مباشرة!
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="escpos-driver" className="block text-xs font-bold text-gray-700 mb-1">قناة الطباعة المباشرة</label>
                <select
                  id="escpos-driver"
                  value={escCfg.driver}
                  onChange={(e) => updateEscCfg({ driver: e.target.value as EscPosDriver })}
                  className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-extrabold"
                >
                  <option value="tauri_windows">⚡ سطح المكتب Tauri — طباعة USB Windows صامتة</option>
                  <option value="tauri_tcp">⚡ سطح المكتب Tauri — شبكة TCP 9100 مباشر</option>
                  <option value="webusb">🔌 WebUSB مباشر (طابعات USB)</option>
                  <option value="webbluetooth">📶 WebBluetooth (بلوتوث لاسلكي BLE)</option>
                  <option value="webserial">📡 WebSerial مباشر (COM / RS-232)</option>
                  <option value="proxy">🌐 وكيل شبكة محلي LAN (كمبيوتر + iPad)</option>
                  <option value="ipad_airprint">📱 وضع iPad / AirPrint (Wi-Fi / Safari)</option>
                  <option value="rawbt_url">📲 تطبيق RawBT (لأجهزة Android)</option>
                </select>
              </div>
              <div>
                <label htmlFor="escpos-paper-width" className="block text-xs font-bold text-gray-700 mb-1">عرض ورق الطابعة</label>
                <select
                  id="escpos-paper-width"
                  value={String(escCfg.paperWidth)}
                  onChange={(e) =>
                    updateEscCfg({ paperWidth: Number(e.target.value) === 58 ? 58 : 80 })
                  }
                  className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-extrabold"
                >
                  <option value="80">80 ملم (48 حرفاً - قياسي)</option>
                  <option value="58">58 ملم (32 حرفاً - مدمج)</option>
                </select>
              </div>
            </div>

            {(escCfg.driver === 'tauri_windows' || escCfg.driver === 'tauri_tcp') && (
              <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong className="text-emerald-900">
                    ⚡ وضع تطبيق سطح المكتب الأصلي (Tauri v2 Windows) — {inTauriDesktop ? 'مفعّل ويعمل الآن' : 'جاهز عند التشغيل من ملف .exe'}
                  </strong>
                  {inTauriDesktop && escCfg.driver === 'tauri_windows' && (
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const list = await getTauriBridge().listSystemPrinters();
                          setTauriPrinters(list);
                          showToast(`✅ تم اكتشاف ${list.length} طابعة مثبتة في Windows`, 'forest');
                        } catch (err) {
                          showToast(err instanceof Error ? err.message : 'تعذر قراءة الطابعات', 'rose');
                        }
                      }}
                      className="btn btn-soft btn-xs"
                    >
                      🔄 اكتشاف طابعات Windows
                    </button>
                  )}
                </div>
                {escCfg.driver === 'tauri_windows' ? (
                  <div>
                    <label htmlFor="escpos-tauri-win" className="block text-[11px] font-bold text-emerald-900 mb-1">
                      اسم الطابعة في Windows (اتركه فارغاً للافتراضية)
                    </label>
                    {tauriPrinters.length > 0 ? (
                      <select
                        id="escpos-tauri-win"
                        value={escCfg.tauriPrinterName || ''}
                        onChange={(e) => updateEscCfg({ tauriPrinterName: e.target.value })}
                        className="w-full h-9 px-2.5 bg-white border border-emerald-300 rounded-lg text-xs font-bold"
                      >
                        <option value="">الطابعة الافتراضية</option>
                        {tauriPrinters.map((p) => (
                          <option key={p} value={p}>{p}</option>
                        ))}
                      </select>
                    ) : (
                      <input
                        id="escpos-tauri-win"
                        type="text"
                        value={escCfg.tauriPrinterName || ''}
                        onChange={(e) => updateEscCfg({ tauriPrinterName: e.target.value })}
                        placeholder="مثال: XP-80C أو Epson TM-T20III"
                        className="w-full h-9 px-2.5 bg-white border border-emerald-300 rounded-lg text-xs font-bold"
                      />
                    )}
                  </div>
                ) : (
                  <div className="grid grid-cols-3 gap-2">
                    <div className="col-span-2">
                      <label htmlFor="escpos-tauri-ip" className="block text-[11px] font-bold text-emerald-900 mb-1">
                        عنوان IP الطابعة الشبكية
                      </label>
                      <input
                        id="escpos-tauri-ip"
                        type="text"
                        dir="ltr"
                        value={escCfg.tauriPrinterIp || '192.168.1.100'}
                        onChange={(e) => updateEscCfg({ tauriPrinterIp: e.target.value })}
                        className="w-full h-9 px-2.5 bg-white border border-emerald-300 rounded-lg font-mono text-xs font-bold"
                      />
                    </div>
                    <div>
                      <label htmlFor="escpos-tauri-port" className="block text-[11px] font-bold text-emerald-900 mb-1">
                        المنفذ
                      </label>
                      <input
                        id="escpos-tauri-port"
                        type="number"
                        dir="ltr"
                        value={String(escCfg.tauriPrinterPort || 9100)}
                        onChange={(e) => updateEscCfg({ tauriPrinterPort: Number(e.target.value) || 9100 })}
                        className="w-full h-9 px-2.5 bg-white border border-emerald-300 rounded-lg font-mono text-xs font-bold"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="escpos-arabic-mode" className="block text-xs font-bold text-gray-700 mb-1">
                  محرك الطباعة العربية (ESC/POS)
                </label>
                <select
                  id="escpos-arabic-mode"
                  value={escCfg.arabicMode || 'raster'}
                  onChange={(e) => updateEscCfg({ arabicMode: e.target.value as EscPosArabicMode })}
                  className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-extrabold"
                >
                  <option value="raster">🖼️ رسم حراري عربي (كل الطابعات)</option>
                  <option value="cp864">🔤 نص عربي CP864 (أسرع لـ BLE)</option>
                  <option value="win1256">🔤 نص عربي Windows-1256</option>
                  <option value="ascii">🌐 نص إنجليزي قياسي (ASCII)</option>
                </select>
              </div>
              {(escCfg.arabicMode === 'cp864' || escCfg.arabicMode === 'win1256') && (
                <div>
                  <label htmlFor="escpos-codepage-byte" className="block text-xs font-bold text-gray-700 mb-1">
                    رقم صفحة الكود العربي (ESC t)
                  </label>
                  <select
                    id="escpos-codepage-byte"
                    value={String(escCfg.codepageByte ?? 22)}
                    onChange={(e) => updateEscCfg({ codepageByte: Number(e.target.value) || 22 })}
                    className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-mono font-bold"
                  >
                    <option value="22">22 (قياسي Epson / Xprinter)</option>
                    <option value="37">37 (Rongta / Sunmi CP864)</option>
                    <option value="63">63 (CP864 بديل)</option>
                    <option value="45">45 (Windows-1256 بديل)</option>
                  </select>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="escpos-baud-rate" className="block text-xs font-bold text-gray-700 mb-1">
                  سرعة المنفذ (WebSerial BaudRate)
                </label>
                <select
                  id="escpos-baud-rate"
                  value={String(escCfg.baudRate)}
                  onChange={(e) => updateEscCfg({ baudRate: Number(e.target.value) || 9600 })}
                  className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-mono font-bold"
                >
                  <option value="9600">9600</option>
                  <option value="19200">19200</option>
                  <option value="38400">38400</option>
                  <option value="115200">115200</option>
                </select>
              </div>
              <div>
                <label htmlFor="escpos-proxy-url" className="block text-xs font-bold text-gray-700 mb-1">
                  رابط وكيل الشبكة المحلي (Proxy URL)
                </label>
                <input
                  id="escpos-proxy-url"
                  type="url"
                  dir="ltr"
                  value={escCfg.proxyUrl}
                  onChange={(e) => updateEscCfg({ proxyUrl: e.target.value })}
                  placeholder="http://127.0.0.1:9100/print"
                  className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-mono"
                />
                <p className="text-[10px] text-gray-600 mt-1">
                  للطابعات الشبكية (LAN): اترك هذا الرابط محلياً (<code dir="ltr">http://127.0.0.1:9100/print</code>) واضبط عنوان الطابعة في متغير <code dir="ltr">PRINTER_IP=192.168.x.x</code> داخل سكربت الجسر أدناه لضمان التوافق مع سياسة أمان المتصفح (CSP).
                </p>
              </div>
              {escCfg.driver === 'proxy' && (
                <div>
                  <label htmlFor="escpos-bridge-token" className="block text-xs font-bold text-gray-700 mb-1">
                    رمز أمان الجسر المحلي (BRIDGE_TOKEN — اختياري)
                  </label>
                  <input
                    id="escpos-bridge-token"
                    type="password"
                    dir="ltr"
                    value={escCfg.bridgeToken || ''}
                    onChange={(e) => updateEscCfg({ bridgeToken: e.target.value })}
                    placeholder="اتركه فارغاً أو طابقه مع متغير BRIDGE_TOKEN"
                    className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-mono"
                  />
                </div>
              )}
            </div>

            <div className="bg-stoneBg rounded-2xl p-3.5 border border-gray-200 space-y-2 text-xs">
              <label className="flex items-center gap-2 cursor-pointer">
                <input name="cloud_zatca_page_checkbox_7"
                  type="checkbox"
                  checked={escCfg.autoCut}
                  onChange={(e) => updateEscCfg({ autoCut: e.target.checked })}
                  className="w-4 h-4 accent-forest rounded"
                />
                <span className="font-bold text-gray-700">قص الورق تلقائياً بعد كل فاتورة (GS V 66 0)</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input name="cloud_zatca_page_checkbox_8"
                  type="checkbox"
                  checked={escCfg.drawerKick}
                  onChange={(e) => updateEscCfg({ drawerKick: e.target.checked })}
                  className="w-4 h-4 accent-forest rounded"
                />
                <span className="font-bold text-gray-700">فتح درج الكاشير تلقائياً عند الدفع النقدي (ESC p)</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input name="cloud_zatca_page_checkbox_9"
                  type="checkbox"
                  checked={escCfg.autoPrint}
                  onChange={(e) => updateEscCfg({ autoPrint: e.target.checked })}
                  className="w-4 h-4 accent-forest rounded"
                />
                <span className="font-bold text-gray-700">إرسال أمر الطباعة ESC/POS تلقائياً عند الطلب من الإيصال</span>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <button type="button" disabled={escBusy} onClick={handleConnectPrinter} className="btn btn-primary btn-md">
                🔌 ربط الطابعة
              </button>
              <button type="button" disabled={escBusy} onClick={handlePrintTestSlip} className="btn btn-accent btn-md">
                🧾 صفحة اختبار
              </button>
              <button type="button" disabled={escBusy} onClick={handleKickDrawer} className="btn btn-secondary btn-md">
                💵 فتح الدرج
              </button>
            </div>
          </div>

          <div className="lg:col-span-6 space-y-4">
            <div className="bg-white rounded-2xl p-5 border border-gray-200 space-y-2.5">
              <h3 className="font-extrabold text-sm text-gray-900">
                🧾 معاينة فورية لنص الفاتورة الحرارية ({escCfg.paperWidth}mm)
              </h3>
              <pre
                dir="rtl"
                tabIndex={0}
                aria-label="معاينة نص الفاتورة الحرارية"
                className="bg-stoneBg text-gray-900 border border-dashed border-gray-300 p-3.5 rounded-xl text-xs font-mono leading-relaxed whitespace-pre-wrap max-h-52 overflow-auto"
              >
                {receiptTextPreview}
              </pre>
            </div>

            <div className="bg-white rounded-2xl p-5 border border-gray-200 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-extrabold text-sm text-gray-900">
                  🔬 معاينة بايتات أوامر ESC/POS الخام (Hex Inspector)
                </h3>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleRefreshHexPreview}
                    className="btn btn-secondary btn-sm"
                  >
                    تحديث المعاينة
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadBin}
                    className="btn btn-primary btn-sm"
                  >
                    ⬇️ تحميل .BIN
                  </button>
                </div>
              </div>
              <pre
                dir={/^[0-9A-Fa-f\s]+$/.test(hexPreview.trim()) ? 'ltr' : 'rtl'}
                tabIndex={0}
                aria-label="معاينة بايتات أوامر ESC/POS الخام"
                className="bg-gray-900 text-amber-300 p-3 rounded-xl text-[10px] font-mono max-h-40 overflow-auto whitespace-pre-wrap break-words leading-relaxed focus:outline-none focus:ring-2 focus:ring-amber-400"
              >
                {hexPreview}
              </pre>
            </div>

            <div className="bg-white rounded-2xl p-5 border border-gray-200 space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="font-extrabold text-sm text-gray-900">
                  💻 سكربت جسر الطباعة المحلي TCP 9100 (Node.js)
                </h3>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(ESCPOS_NODE_BRIDGE_SCRIPT);
                      showToast('✅ تم نسخ سكربت TCP 9100 إلى الحافظة', 'forest');
                    } catch {
                      showToast('⚠️ تعذر النسخ التلقائي؛ حدد الكود وانسخه يدوياً.', 'amber');
                    }
                  }}
                  className="btn btn-secondary btn-sm"
                >
                  📋 نسخ السكربت
                </button>
              </div>
              <p className="text-[11px] text-gray-500">
                للطابعات الشبكية (LAN/Wi-Fi)، شغّل هذا السكربت الخفيف على جهاز الكاشير للطباعة المباشرة على المنفذ 9100:
              </p>
              <pre
                dir="ltr"
                tabIndex={0}
                aria-label="سكربت جسر الطباعة المحلي TCP 9100"
                className="bg-gray-900 text-sky-300 p-3 rounded-xl text-[10px] font-mono overflow-x-auto leading-relaxed select-all focus:outline-none focus:ring-2 focus:ring-sky-400"
              >
                {ESCPOS_NODE_BRIDGE_SCRIPT}
              </pre>
            </div>
          </div>
        </div>
      )}

      {/* ==================== TAB 4: WHATSAPP AUTOMATION ==================== */}
      {tab === 'whatsapp' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <form
            onSubmit={handleSaveWhatsAppConfig}
            className="lg:col-span-7 bg-white rounded-2xl p-5 border border-gray-200 space-y-4"
          >
            <div className="border-b border-gray-100 pb-3">
              <h2 className="font-extrabold text-base text-gray-900">
                💬 أتمتة واتساب (فواتير + تذكير عملاء الآجل + تنبيه جاهزية الطلب)
              </h2>
              <p className="text-xs text-gray-500 mt-0.5">
                يدعم التشغيل الفوري عبر <code dir="ltr">wa.me</code> بدون خادم، أو الإرسال الآلي في الخلفية عبر <strong>Evolution API</strong> أو <strong>WAHA</strong> (Self-hosted).
              </p>
            </div>

            <fieldset className="space-y-2">
              <legend className="text-xs font-extrabold text-gray-700 mb-1">بوابة إرسال واتساب</legend>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {(
                  [
                    ['wa_me', '💬 واتساب مباشر (wa.me)', 'فوري بدون خادم'],
                    ['evolution_api', '⚡ Evolution API', 'إرسال آلي ذاتي الاستضافة'],
                    ['waha', '🐳 WAHA HTTP API', 'إرسال آلي عبر Docker'],
                  ] as const
                ).map(([val, title, sub]) => (
                  <label
                    key={val}
                    className={`flex items-start gap-2 rounded-xl border p-3 cursor-pointer transition-colors ${
                      waCfg.provider === val
                        ? 'border-forest bg-forest-soft/50'
                        : 'border-gray-200 bg-stoneBg/50 hover:bg-stoneBg'
                    }`}
                  >
                    <input
                      type="radio"
                      name="wa-provider"
                      disabled={!canEditTenantZatca}
                      checked={waCfg.provider === val}
                      onChange={() => setWaCfg((prev) => ({ ...prev, provider: val }))}
                      className="mt-0.5 accent-forest"
                    />
                    <span className="text-xs">
                      <strong className="block text-gray-900">{title}</strong>
                      <span className="text-[10px] text-gray-500">{sub}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            {waCfg.provider !== 'wa_me' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-stoneBg/70 p-3.5 rounded-2xl border border-gray-200">
                <div className="sm:col-span-2">
                  <label htmlFor="wa-base-url" className="block text-xs font-bold text-gray-700 mb-1">
                    رابط خادم {waCfg.provider === 'evolution_api' ? 'Evolution API' : 'WAHA'} (HTTPS)
                  </label>
                  <input
                    id="wa-base-url"
                    type="url"
                    dir="ltr"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    disabled={!canEditTenantZatca}
                    value={waCfg.baseUrl}
                    onChange={(e) => setWaCfg((prev) => ({ ...prev, baseUrl: e.target.value }))}
                    placeholder={
                      waCfg.provider === 'evolution_api'
                        ? 'https://evo.yourdomain.com'
                        : 'https://waha.yourdomain.com'
                    }
                    className="w-full h-10 px-3 bg-white border border-gray-200 rounded-xl text-xs font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="wa-instance" className="block text-xs font-bold text-gray-700 mb-1">
                    {waCfg.provider === 'evolution_api' ? 'اسم الجلسة (Instance Name)' : 'اسم الجلسة (Session)'}
                  </label>
                  <input
                    id="wa-instance"
                    type="text"
                    dir="ltr"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    disabled={!canEditTenantZatca}
                    value={waCfg.instanceName}
                    onChange={(e) => setWaCfg((prev) => ({ ...prev, instanceName: e.target.value }))}
                    placeholder="default"
                    className="w-full h-10 px-3 bg-white border border-gray-200 rounded-xl text-xs font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="wa-apikey" className="block text-xs font-bold text-gray-700 mb-1">
                    مفتاح API (اختياري حسب إعداد الخادم)
                  </label>
                  <input
                    id="wa-apikey"
                    type="password"
                    dir="ltr"
                    disabled={!canEditTenantZatca}
                    value={waCfg.apiKey}
                    onChange={(e) => setWaCfg((prev) => ({ ...prev, apiKey: e.target.value }))}
                    placeholder="••••••••••••"
                    className="w-full h-10 px-3 bg-white border border-gray-200 rounded-xl text-xs font-mono"
                  />
                </div>
              </div>
            )}

            <div className="bg-stoneBg rounded-2xl p-3.5 border border-gray-200 space-y-2 text-xs">
              <label className="flex items-center gap-2 cursor-pointer">
                <input name="cloud_zatca_page_checkbox_10"
                  type="checkbox"
                  disabled={!canEditTenantZatca || waCfg.provider === 'wa_me'}
                  checked={waCfg.autoSendInvoice}
                  onChange={(e) => setWaCfg((prev) => ({ ...prev, autoSendInvoice: e.target.checked }))}
                  className="w-4 h-4 accent-forest rounded disabled:opacity-50"
                />
                <span className="font-bold text-gray-700">
                  إرسال الفاتورة تلقائياً عبر واتساب بعد كل بيع (عند توفر رقم جوال العميل)
                </span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input name="cloud_zatca_page_checkbox_11"
                  type="checkbox"
                  disabled={!canEditTenantZatca || waCfg.provider === 'wa_me'}
                  checked={waCfg.autoSendReadyAlert}
                  onChange={(e) =>
                    setWaCfg((prev) => ({ ...prev, autoSendReadyAlert: e.target.checked }))
                  }
                  className="w-4 h-4 accent-forest rounded disabled:opacity-50"
                />
                <span className="font-bold text-gray-700">
                  إرسال تنبيه «طلبك جاهز للاستلام» تلقائياً من شاشة التحضير KDS
                </span>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="wa-inv-header" className="block text-xs font-bold text-gray-700 mb-1">
                  مقدمة رسالة الفاتورة
                </label>
                <input
                  id="wa-inv-header"
                  type="text"
                  disabled={!canEditTenantZatca}
                  value={waCfg.invoiceHeader || ''}
                  onChange={(e) => setWaCfg((prev) => ({ ...prev, invoiceHeader: e.target.value }))}
                  className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs"
                />
              </div>
              <div>
                <label htmlFor="wa-credit-footer" className="block text-xs font-bold text-gray-700 mb-1">
                  خاتمة تذكير عملاء الآجل والجملة
                </label>
                <input
                  id="wa-credit-footer"
                  type="text"
                  disabled={!canEditTenantZatca}
                  value={waCfg.creditReminderFooter || ''}
                  onChange={(e) =>
                    setWaCfg((prev) => ({ ...prev, creditReminderFooter: e.target.value }))
                  }
                  className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={!canEditTenantZatca || waSaving}
              className="btn btn-primary btn-md w-full"
            >
              {waSaving ? '⏳ جاري الحفظ...' : '💾 حفظ إعدادات أتمتة واتساب'}
            </button>
          </form>

          <div className="lg:col-span-5 space-y-4">
            <div className="bg-white rounded-2xl p-5 border border-gray-200 space-y-3">
              <h3 className="font-extrabold text-sm text-gray-900">🧪 إرسال رسالة اختبار فورية</h3>
              <p className="text-xs text-gray-500">
                تأكد من عمل الربط قبل تفعيل الإرسال الآلي للفواتير وتذكيرات الآجل.
              </p>
              <div>
                <label htmlFor="wa-test-phone" className="block text-xs font-bold text-gray-700 mb-1">
                  رقم الجوال للتجربة
                </label>
                <input
                  id="wa-test-phone"
                  type="tel"
                  dir="ltr"
                  inputMode="tel"
                  autoComplete="tel"
                  value={waTestPhone}
                  onChange={(e) => setWaTestPhone(e.target.value)}
                  placeholder="05XXXXXXXX"
                  className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-mono font-bold"
                />
              </div>
              <button
                type="button"
                disabled={waTesting}
                onClick={() => void handleTestWhatsAppMessage()}
                className="btn btn-accent btn-md w-full"
              >
                {waTesting ? '⏳ جاري الإرسال...' : '💬 إرسال رسالة تجريبية الآن'}
              </button>
            </div>

            <div className="bg-emerald-50/70 border border-emerald-200 rounded-2xl p-4 text-xs text-emerald-950 space-y-2 leading-relaxed">
              <p className="font-extrabold">📌 أين تعمل أتمتة واتساب في النظام؟</p>
              <ul className="list-disc pr-4 space-y-1 text-[11px] font-semibold">
                <li><strong>إيصال الفاتورة:</strong> زر واتساب في الإيصال + إرسال تلقائي بعد إتمام البيع.</li>
                <li><strong>عملاء الآجل والجملة:</strong> تذكير فردي أو جماعي للمتأخرين من دليل العملاء وكشف الحساب مع الفواتير المفتوحة وتواريخ الاستحقاق.</li>
                <li><strong>شاشة التحضير (KDS):</strong> إشعار فوري للعميل فور تحويل الطلب إلى «جاهز».</li>
              </ul>
            </div>
          </div>
        </div>
      )}

      {/* XML Preview Modal */}
      <Modal
        open={Boolean(previewXmlDoc)}
        onClose={() => setPreviewXmlDoc(null)}
        title={`📄 UBL 2.1 XML — ${previewXmlDoc?.docNumber || ''}`}
        maxWidthClass="max-w-3xl"
      >
        {previewXmlDoc && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs bg-stoneBg p-3 rounded-xl border border-gray-200">
              <span>
                <strong>ICV:</strong> {previewXmlDoc.icv ?? '—'}
              </span>
              <span className="font-mono text-[10px]" dir="ltr">
                <strong>Hash:</strong> {previewXmlDoc.hash || '—'}
              </span>
            </div>
            <pre
              dir="ltr"
              tabIndex={0}
              aria-label="معاينة فاتورة UBL 2.1 XML"
              className="bg-gray-900 text-emerald-300 p-3 rounded-xl text-[10px] font-mono max-h-[55vh] overflow-auto leading-relaxed focus:outline-none focus:ring-2 focus:ring-emerald-400"
            >
              {previewXmlDoc.xml}
            </pre>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={async () => {
                  if (!previewXmlDoc.xml) return;
                  try {
                    await navigator.clipboard.writeText(previewXmlDoc.xml);
                    showToast('✅ تم نسخ كود XML', 'forest');
                  } catch {
                    showToast('⚠️ تعذر النسخ التلقائي — حدد النص وانسخه يدوياً', 'amber');
                  }
                }}
                className="btn btn-secondary btn-md"
              >
                📋 نسخ XML
              </button>
              <button
                type="button"
                onClick={() =>
                  previewXmlDoc.xml && downloadXmlFile(previewXmlDoc.docNumber, previewXmlDoc.xml)
                }
                className="btn btn-primary btn-md"
              >
                ⬇️ تحميل ملف .XML
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

export default CloudZatcaPage;
