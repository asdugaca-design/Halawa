import { channelLabel } from '../../services/channels';
import { visibleModifiers } from '../../services/itemOptions';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Modal, PaginationBar } from '../../components/ui';
import { TABLE_PAGINATION_SIZE, type DisplayLangMode } from '../../contracts/constants';
import type { KdsTicket, Product, RawMaterial } from '../../contracts/types';
import { db, writeWithOutbox } from '../../db/dexie';
import { smartTranslateFoodPhraseEn, uiLabel } from '../../services/bilingual';
import { getEscPosConfig } from '../../services/escpos';
import { hasStaffPermission, hasSubscriptionFeature } from '../../services/entitlements';
import {
  exportCsvFile,
  formatDateTime,
  normalizePhoneForWhatsApp,
  toLocalDateIso,
  triggerElementPrint,
} from '../../services/formatters';
import {
  generateBatchCode,
  summarizeBatchExpiryAlerts,
} from '../../services/inventoryBatches';
import { UNIT_CONVERSION_PRESETS } from '../../services/scaleBarcode';
import {
  buildOrderReadyWhatsAppMessage,
  getTenantWhatsAppConfig,
  sendWhatsAppMessage,
} from '../../services/whatsappAutomation';
import { PrintableKitchenTicket } from '../pos/ReceiptModal';
import {
  calculateMaxProduciblePortions,
  calculateRecipeBomCost,
  formatAmountNumber,
  formatMoney,
  getCurrencyInfo,
  roundMoney,
} from '../../services/mathEngine';
import { subscribeTenantOpsRealtime } from '../../services/realtime';
import { playPagerChime } from '../../services/sound';
import {
  isSweetsOrBakeryBusiness,
  SWEETS_RAW_MATERIAL_CATEGORIES,
} from '../../services/sweetsMode';
import { parseTableTabRoundFromInvoice } from '../../services/tableTabHelpers';
import { isFeatureOn, type FeatureSwitchKey } from '../../services/appPrefs';
import { useAuthStore } from '../../stores/authStore';
import { useCatalogStore } from '../../stores/catalogStore';
import { useFinanceStore } from '../../stores/financeStore';
import { useOpsStore } from '../../stores/opsStore';
import { useUiStore } from '../../stores/uiStore';
import { ProductFormModal } from '../saas-hub/ProductFormModal';
import { BranchTransferPanel } from './BranchTransferPanel';
import { DailyProductionTab } from './DailyProductionTab';
import { LabelStudioModal } from './LabelStudioModal';
import { PrepModal } from './PrepModal';
import { SmartBakeryErpPanel } from './SmartBakeryErpPanel';
import { StocktakePanel } from './StocktakePanel';

type KdsSubTab = 'kds' | 'pager' | 'production' | 'forecast' | 'inventory' | 'batches' | 'recipes' | 'stocktake' | 'transfers';

const TAB_SWITCH: Record<KdsSubTab, FeatureSwitchKey> = {
  kds: 'prepScreen',
  pager: 'prepScreen',
  production: 'production',
  forecast: 'production',
  inventory: 'inventory',
  recipes: 'inventory',
  batches: 'expiry',
  stocktake: 'stocktake',
  transfers: 'transfers',
};

export function KdsInventoryPage() {
  const navigate = useNavigate();
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const activeBranch = useAuthStore((s) => s.activeBranch);
  const branches = useAuthStore((s) => s.branches);
  const activeStaff = useAuthStore((s) => s.activeStaff);
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const openFeatureLockedModal = useAuthStore((s) => s.openFeatureLockedModal);

  const products = useCatalogStore((s) => s.products);
  const rawMaterials = useCatalogStore((s) => s.rawMaterials);
  const inventoryBatches = useCatalogStore((s) => s.inventoryBatches);
  const productRecipes = useCatalogStore((s) => s.productRecipes);
  const stockMovements = useCatalogStore((s) => s.stockMovements);
  const loadCatalog = useCatalogStore((s) => s.loadCatalog);
  const saveRawMaterial = useCatalogStore((s) => s.saveRawMaterial);
  const adjustRawMaterialStock = useCatalogStore((s) => s.adjustRawMaterialStock);
  const deleteRawMaterial = useCatalogStore((s) => s.deleteRawMaterial);
  const saveInventoryBatch = useCatalogStore((s) => s.saveInventoryBatch);
  const disposeInventoryBatch = useCatalogStore((s) => s.disposeInventoryBatch);
  const deleteInventoryBatch = useCatalogStore((s) => s.deleteInventoryBatch);

  const kdsTickets = useOpsStore((s) => s.kdsTickets);
  const orders = useOpsStore((s) => s.orders);
  const creditNotes = useOpsStore((s) => s.creditNotes);
  const opsLoadedKey = useOpsStore((s) => s.loadedKey);
  const loadOps = useOpsStore((s) => s.loadOps);
  const advanceKdsTicketStatus = useOpsStore((s) => s.advanceKdsTicketStatus);
  const ringKdsTicketPager = useOpsStore((s) => s.ringKdsTicketPager);
  const triggerManualPagerRing = useOpsStore((s) => s.triggerManualPagerRing);

  const wasteLogs = useFinanceStore((s) => s.wasteLogs);
  const productionBatches = useFinanceStore((s) => s.productionBatches);
  const preOrders = useFinanceStore((s) => s.preOrders);
  const suppliers = useFinanceStore((s) => s.suppliers);
  const stocktakes = useFinanceStore((s) => s.stocktakes);
  const stockTransfers = useFinanceStore((s) => s.stockTransfers);
  const loadFinance = useFinanceStore((s) => s.loadFinance);

  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);

  const hasKdsFeature =
    isSuperAdmin || hasSubscriptionFeature(activeTenant, planMatrix, 'kdsPager');
  const hasBomFeature =
    isSuperAdmin || hasSubscriptionFeature(activeTenant, planMatrix, 'inventoryBom');
  const canViewKdsBoard = isSuperAdmin || hasStaffPermission(activeStaff, 'canViewKds');
  const canManageCatalog = isSuperAdmin || hasStaffPermission(activeStaff, 'canManageCatalog');
  const canManageInventory =
    canManageCatalog || hasStaffPermission(activeStaff, 'canManagePurchases');
  const canShowKdsTabs = hasKdsFeature && canViewKdsBoard;
  const canShowInventoryTabs = hasBomFeature && canManageInventory;
  const canOpenPurchases =
    (isSuperAdmin || hasSubscriptionFeature(activeTenant, planMatrix, 'purchases')) &&
    (isSuperAdmin || hasStaffPermission(activeStaff, 'canManagePurchases'));

  const [selectedTab, setTab] = useState<KdsSubTab>(canShowKdsTabs ? 'kds' : 'inventory');
  const tabOn = (t: KdsSubTab) => isFeatureOn(activeTenant, TAB_SWITCH[t]);
  const reachableTabs: KdsSubTab[] = [
    ...(canShowKdsTabs ? (['kds'] as const) : []),
    ...(canManageInventory || canViewKdsBoard ? (['production'] as const) : []),
    ...(canShowInventoryTabs ? (['inventory', 'batches', 'stocktake', 'transfers'] as const) : []),
  ];
  // Null when everything this person may open is switched off
  const tab: KdsSubTab | null = tabOn(selectedTab) ? selectedTab : reachableTabs.find(tabOn) ?? null;
  const [langMode, setLangMode] = useState<DisplayLangMode>('both');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [stockLogModalOpen, setStockLogModalOpen] = useState(false);
  const [manualPagerInput, setManualPagerInput] = useState('');
  const [ringingManual, setRingingManual] = useState(false);
  const [savingMat, setSavingMat] = useState(false);
  const [savingAdjust, setSavingAdjust] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());

  // Inventory Batch (FEFO) Modal state
  const [batchModalOpen, setBatchModalOpen] = useState(false);
  const [batchMaterialId, setBatchMaterialId] = useState('');
  const [batchCode, setBatchCode] = useState('');
  const [batchPackQty, setBatchPackQty] = useState('1');
  const [batchUnitPresetId, setBatchUnitPresetId] = useState('none');
  const [batchUnitCost, setBatchUnitCost] = useState('0');
  const [batchMfgDate, setBatchMfgDate] = useState(() => toLocalDateIso());
  const [batchExpiryDate, setBatchExpiryDate] = useState('');
  const [batchNotes, setBatchNotes] = useState('');
  const [batchAlsoIncreaseStock, setBatchAlsoIncreaseStock] = useState(true);
  const [savingBatch, setSavingBatch] = useState(false);

  const batchSummary = useMemo(
    () => summarizeBatchExpiryAlerts(inventoryBatches, toLocalDateIso()),
    [inventoryBatches]
  );

  const openNewBatchModal = (preselectedMaterialId?: string) => {
    const firstMat =
      rawMaterials.find((m) => m.id === preselectedMaterialId) || rawMaterials[0] || null;
    setBatchMaterialId(firstMat?.id || '');
    setBatchCode(generateBatchCode('LOT'));
    setBatchPackQty('1');
    setBatchUnitPresetId('none');
    setBatchUnitCost(firstMat ? String(firstMat.unit_cost) : '0');
    setBatchMfgDate(toLocalDateIso());
    setBatchExpiryDate('');
    setBatchNotes('');
    setBatchAlsoIncreaseStock(true);
    setBatchModalOpen(true);
  };

  const computedBatchQty = useMemo(() => {
    const base = Math.max(0, Number(batchPackQty) || 0);
    const preset = UNIT_CONVERSION_PRESETS.find((p) => p.id === batchUnitPresetId);
    return preset ? Number((base * preset.factor).toFixed(3)) : Number(base.toFixed(3));
  }, [batchPackQty, batchUnitPresetId]);

  const handleSaveBatch = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeTenant || !activeBranch || !batchMaterialId || savingBatch) return;
    if (computedBatchQty <= 0) {
      showToast('⚠️ أدخل كمية صالحة أكبر من صفر', 'amber');
      return;
    }
    setSavingBatch(true);
    try {
      const saved = await saveInventoryBatch({
        tenantId: activeTenant.id,
        branchId: activeBranch.id,
        materialId: batchMaterialId,
        batchCode,
        qtyInitial: computedBatchQty,
        unitCost: Number(batchUnitCost) || 0,
        manufacturedDate: batchMfgDate || null,
        expiryDate: batchExpiryDate || null,
        notes: batchNotes,
        alsoIncreaseStock: batchAlsoIncreaseStock,
        actorName: activeStaff?.name || 'مدير المخزون',
      });
      if (saved) {
        setBatchModalOpen(false);
        showToast(`✅ تم تسجيل الدفعة #${saved.batch_code} (${saved.qty_initial} ${saved.unit})`, 'forest');
      }
    } finally {
      setSavingBatch(false);
    }
  };

  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  const [printingTicket, setPrintingTicket] = useState<KdsTicket | null>(null);

  // Inventory search/filter/pagination
  const [invSearch, setInvSearch] = useState('');
  const [debouncedInvQuery, setDebouncedInvQuery] = useState('');
  const [lowOnly, setLowOnly] = useState(false);
  const [invPage, setInvPage] = useState(1);
  const [recipesPage, setRecipesPage] = useState(1);

  // Material modal
  const [matModalOpen, setMatModalOpen] = useState(false);
  const [editingMat, setEditingMat] = useState<RawMaterial | null>(null);
  const [matName, setMatName] = useState('');
  const [matCategory, setMatCategory] = useState('مواد خام');
  const [matUnit, setMatUnit] = useState('كجم');
  const [matStock, setMatStock] = useState('0');
  const [matMin, setMatMin] = useState('5');
  const [matCost, setMatCost] = useState('0');

  // Stock Adjust modal
  const [prepOpen, setPrepOpen] = useState(false);
  const [adjustMat, setAdjustMat] = useState<RawMaterial | null>(null);
  const [adjustVal, setAdjustVal] = useState('0');
  const [adjustNote, setAdjustNote] = useState('');

  // BOM product editor modal
  const [editingProductId, setEditingProductId] = useState<string | null>(null);
  const [labelStudioProduct, setLabelStudioProduct] = useState<Product | null>(null);
  const [busyTicketIds, setBusyTicketIds] = useState<Set<string>>(() => new Set());
  const seenPendingIdsRef = useRef<Set<string>>(new Set());
  const initializedPendingRef = useRef<boolean>(false);
  const printTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (printTimerRef.current !== null) {
        window.clearTimeout(printTimerRef.current);
      }
    };
  }, []);

  const branchMatIds = useMemo(() => new Set(rawMaterials.map((m) => m.id)), [rawMaterials]);

  useEffect(() => {
    if (!activeTenant) return;
    setLangMode(activeTenant.kds_lang_mode || 'both');
    setInvPage(1);
    setRecipesPage(1);
    setHistoryOpen(false);
    setStockLogModalOpen(false);
    setPrintingTicket(null);
    setEditingMat(null);
    setMatModalOpen(false);
    setAdjustMat(null);
    setEditingProductId(null);
    seenPendingIdsRef.current = new Set();
    initializedPendingRef.current = false;
    void loadCatalog(activeTenant.id, activeBranch?.id ?? null);
    void loadOps(activeTenant.id, activeBranch?.id ?? null);
    void loadFinance(activeTenant.id, activeBranch?.id ?? null);
  }, [activeTenant?.id, activeBranch?.id, activeStaff?.id, loadCatalog, loadOps, loadFinance]);

  useEffect(() => {
    if ((tab === 'kds' || tab === 'pager') && !canShowKdsTabs && canShowInventoryTabs) {
      setTab('inventory');
    } else if ((tab === 'inventory' || tab === 'recipes') && !canShowInventoryTabs && canShowKdsTabs) {
      setTab('kds');
    }
  }, [tab, canShowKdsTabs, canShowInventoryTabs]);

  useEffect(() => {
    if (!activeTenant || !canShowKdsTabs) return;
    return subscribeTenantOpsRealtime({
      tenantId: activeTenant.id,
      onSyncEvent: (tbl) => {
        if (tbl === 'kds_tickets' || tbl === 'orders') {
          void loadOps(activeTenant.id, activeBranch?.id ?? null);
        }
      },
    });
  }, [activeTenant?.id, activeBranch?.id, canShowKdsTabs, loadOps]);

  // Chime ONLY after initial ops load settles and a genuinely new pending ticket arrives
  useEffect(() => {
    if (!activeTenant || !canShowKdsTabs) return;
    const expectedKey = `${activeTenant.id}:${activeBranch?.id ?? 'all'}`;
    if (opsLoadedKey !== expectedKey) return;
    const pendingIds = new Set(kdsTickets.filter((k) => k.status === 'pending').map((k) => k.id));
    if (initializedPendingRef.current) {
      let hasNew = false;
      for (const id of pendingIds) {
        if (!seenPendingIdsRef.current.has(id)) {
          hasNew = true;
          break;
        }
      }
      if (hasNew) {
        playPagerChime(activeTenant.sound_enabled ?? true);
      }
    }
    seenPendingIdsRef.current = pendingIds;
    initializedPendingRef.current = true;
  }, [kdsTickets, activeTenant, activeBranch?.id, canShowKdsTabs, opsLoadedKey]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedInvQuery(invSearch.trim().toLowerCase());
      setInvPage(1);
    }, 150);
    return () => window.clearTimeout(t);
  }, [invSearch]);

  const lowMaterials = useMemo(
    () =>
      rawMaterials.filter((m) => Number(m.current_stock) <= Number(m.min_threshold)),
    [rawMaterials]
  );

  const filteredMaterials = useMemo(() => {
    return rawMaterials.filter((m) => {
      if (lowOnly && Number(m.current_stock) > Number(m.min_threshold)) return false;
      if (!debouncedInvQuery) return true;
      return `${m.name} ${m.category} ${m.unit}`.toLowerCase().includes(debouncedInvQuery);
    });
  }, [rawMaterials, lowOnly, debouncedInvQuery]);

  if (!activeTenant || !activeBranch || !activeStaff) return null;

  const dec = getCurrencyInfo(activeTenant.currency_code).decimals;
  const fmt = (v: number) =>
    formatMoney(v, activeTenant.currency_code, activeTenant.currency_symbol);

  const pending = kdsTickets.filter((k) => k.status === 'pending');
  const preparing = kdsTickets.filter((k) => k.status === 'preparing');
  const ready = kdsTickets.filter((k) => k.status === 'ready');
  const completed = kdsTickets.filter((k) => k.status === 'completed');

  const totalInvValue = roundMoney(
    rawMaterials.reduce(
      (s, m) => s + (Number(m.current_stock) || 0) * (Number(m.unit_cost) || 0),
      0
    ),
    dec
  );

  const pagedMats = filteredMaterials.slice(
    (invPage - 1) * TABLE_PAGINATION_SIZE,
    invPage * TABLE_PAGINATION_SIZE
  );
  const pagedProds = products.slice(
    (recipesPage - 1) * TABLE_PAGINATION_SIZE,
    recipesPage * TABLE_PAGINATION_SIZE
  );

  const todayBatchesCount = useMemo(() => {
    const today = toLocalDateIso();
    return productionBatches.filter((b) => b.production_date === today).length;
  }, [productionBatches]);

  const switchTab = (next: KdsSubTab) => {
    if (next === 'kds' || next === 'pager') {
      if (!canViewKdsBoard) {
        showToast('🔒 ليست لديك صلاحية الوصول إلى شاشة المطبخ والبيجر.', 'amber');
        return;
      }
      if (!hasKdsFeature) {
        openFeatureLockedModal('kdsPager');
        return;
      }
    }
    if (next === 'production' || next === 'forecast') {
      if (!canManageInventory && !canViewKdsBoard) {
        showToast('🔒 ليست لديك صلاحية الوصول إلى إنتاج المعمل والتنبؤ الذكي.', 'amber');
        return;
      }
    }
    if (
      next === 'inventory' ||
      next === 'batches' ||
      next === 'recipes' ||
      next === 'stocktake' ||
      next === 'transfers'
    ) {
      if (!canManageInventory) {
        showToast('🔒 المخزون والوصفات (BOM) مخصصة لصلاحية إدارة المنيو أو المشتريات.', 'amber');
        return;
      }
      if (!hasBomFeature) {
        openFeatureLockedModal('inventoryBom');
        return;
      }
    }
    setTab(next);
  };

  const handleLangChange = async (m: DisplayLangMode) => {
    const prevLang = langMode;
    setLangMode(m);
    try {
      const nowIso = new Date().toISOString();
      const freshTenant = (await db.tenants.get(activeTenant.id)) || activeTenant;
      const updated = { ...freshTenant, kds_lang_mode: m, updated_at: nowIso };
      if (isSuperAdmin || activeStaff.role === 'owner') {
        await writeWithOutbox({
          table: db.tenants,
          record: updated,
          tenantId: activeTenant.id,
          entityType: 'tenant',
          outboxPayload: { id: activeTenant.id, kds_lang_mode: m, updated_at: nowIso },
        });
      } else {
        await db.tenants.put(updated);
      }
      if (useAuthStore.getState().activeTenant?.id === activeTenant.id) {
        useAuthStore.setState({ activeTenant: updated });
      }
    } catch {
      setLangMode(prevLang);
      showToast('تعذر حفظ لغة عرض شاشة المطبخ', 'rose');
    }
  };

  const openMaterialForm = (mat: RawMaterial | null = null) => {
    if (!canManageInventory) {
      showToast('🔒 إضافة وتعديل المواد الخام متاح للمشرفين أو المخوّلين بإدارة المخزون والمشتريات فقط.', 'amber');
      return;
    }
    setEditingMat(mat);
    if (mat) {
      setMatName(mat.name);
      setMatCategory(mat.category);
      setMatUnit(mat.unit);
      setMatStock(String(mat.current_stock));
      setMatMin(String(mat.min_threshold));
      setMatCost(String(mat.unit_cost));
    } else {
      setMatName('');
      setMatCategory(
        isSweetsOrBakeryBusiness(activeTenant) ? 'دقيق ومخبوزات' : 'مواد خام'
      );
      setMatUnit('كجم');
      setMatStock('0');
      setMatMin('5');
      setMatCost('0');
    }
    setMatModalOpen(true);
  };

  const handleSaveMaterial = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManageInventory) {
      showToast('🔒 لا تملك صلاحية تعديل المواد الخام.', 'rose');
      return;
    }
    if (savingMat || !matName.trim()) return;
    if (!matUnit.trim()) {
      showToast('⚠️ أدخل وحدة قياس المادة الخام (مثال: كجم / لتر / حبة)', 'amber');
      return;
    }
    const parsedStock = Number(matStock);
    const parsedMin = Number(matMin);
    const parsedCost = Number(matCost);
    if (!Number.isFinite(parsedStock) || parsedStock < 0 || parsedStock > 99_999_999) {
      showToast('⚠️ أدخل رصيداً حالياً صحيحاً (0 إلى 99,999,999)', 'amber');
      return;
    }
    if (!Number.isFinite(parsedMin) || parsedMin < 0 || parsedMin > 99_999_999) {
      showToast('⚠️ أدخل حداً أدنى صحيحاً (0 إلى 99,999,999)', 'amber');
      return;
    }
    if (!Number.isFinite(parsedCost) || parsedCost < 0 || parsedCost > 999_999_999) {
      showToast('⚠️ أدخل تكلفة وحدة صحيحة (0 فأكثر)', 'amber');
      return;
    }
    setSavingMat(true);
    try {
      await saveRawMaterial({
        id: editingMat?.id,
        tenantId: activeTenant.id,
        branchId: activeBranch.id,
        name: matName.trim(),
        category: matCategory.trim() || 'عام',
        unit: matUnit.trim(),
        current_stock: roundMoney(parsedStock, 3),
        min_threshold: roundMoney(parsedMin, 3),
        unit_cost: roundMoney(parsedCost, 3),
      });
      setMatModalOpen(false);
      showToast('✅ تم حفظ المادة الخام بنجاح', 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر حفظ المادة الخام', 'rose');
    } finally {
      setSavingMat(false);
    }
  };

  const handleSaveAdjust = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManageInventory) {
      showToast('🔒 لا تملك صلاحية تسوية رصيد المخزون.', 'rose');
      return;
    }
    if (savingAdjust || !adjustMat) return;
    const parsedStock = Number(adjustVal);
    if (
      adjustVal.trim() === '' ||
      !Number.isFinite(parsedStock) ||
      parsedStock < 0 ||
      parsedStock > 99_999_999
    ) {
      showToast('⚠️ أدخل رصيداً رقمياً صحيحاً (0 إلى 99,999,999)', 'amber');
      return;
    }
    setSavingAdjust(true);
    try {
      await adjustRawMaterialStock({
        materialId: adjustMat.id,
        newStock: roundMoney(parsedStock, 3),
        note: adjustNote,
        actorName: activeStaff.name,
      });
      setAdjustMat(null);
      showToast('⚖️ تم تحديث الرصيد وتسجيل حركة المخزون', 'forest');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر تسوية الرصيد', 'rose');
    } finally {
      setSavingAdjust(false);
    }
  };

  const runTicketAction = async (ticketId: string, fn: () => Promise<unknown>) => {
    if (busyTicketIds.has(ticketId)) return;
    setBusyTicketIds((prev) => new Set(prev).add(ticketId));
    try {
      await fn();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر تحديث حالة التذكرة', 'rose');
    } finally {
      setBusyTicketIds((prev) => {
        const next = new Set(prev);
        next.delete(ticketId);
        return next;
      });
    }
  };

  const renderTicketCard = (k: KdsTicket) => {
    const createdMs = new Date(k.created_at).getTime();
    const mins = Number.isFinite(createdMs)
      ? Math.max(0, Math.floor((nowTick - createdMs) / 60000))
      : 0;
    const timerCls =
      mins >= 15
        ? 'bg-rose-600 text-white'
        : mins >= 8
        ? 'bg-amberAccent text-white'
        : 'bg-stoneBg text-gray-700';

    const linkedOrd = orders.find((o) => o.id === k.order_id);
    const waPhone = normalizePhoneForWhatsApp(
      linkedOrd?.customer_phone || '',
      activeTenant.currency_code
    );
    const tabRoundInfo = parseTableTabRoundFromInvoice(k.invoice_number);

    return (
      <div key={k.id} className="bg-white rounded-2xl p-3.5 border border-gray-200 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="px-2.5 py-1 rounded-xl bg-forest text-white font-mono text-xs font-extrabold">
              📟 {k.pager_number}
            </span>
            <span className="text-[11px] font-bold text-gray-600 bg-stoneBg px-2 py-0.5 rounded-lg">
              {channelLabel(k) || (k.order_type === 'dine_in' ? `🍽️ طاولة ${k.table_number || '1'}` : '🛍️ سفري')}
            </span>
            {tabRoundInfo && (
              <span className="text-[10px] font-extrabold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-lg">
                حساب مفتوح • جولة #{tabRoundInfo.round}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1">
            {k.items.length > 0 && (
              <button
                type="button"
                aria-label="طباعة تذكرة تحضير المطبخ KOT"
                onClick={() => {
                  setPrintingTicket(k);
                  if (printTimerRef.current !== null) {
                    window.clearTimeout(printTimerRef.current);
                  }
                  const paperMode =
                    getEscPosConfig().paperWidth === 58 ? 'print-thermal-58' : 'print-thermal-80';
                  printTimerRef.current = window.setTimeout(() => {
                    printTimerRef.current = null;
                    if (document.getElementById('printable-kitchen-ticket')) {
                      triggerElementPrint('printable-kitchen-ticket', paperMode);
                    }
                  }, 60);
                }}
                className="btn btn-ghost btn-icon-sm"
                title="طباعة تذكرة تحضير المطبخ KOT"
              >
                🖨️
              </button>
            )}
            <span className={`px-2 py-0.5 rounded-lg text-[11px] font-extrabold ${timerCls}`}>
              ⏱ {mins} د
            </span>
          </div>
        </div>

        <div className="text-[11px] font-mono text-gray-400">#{k.invoice_number}</div>

        <div className="space-y-2 py-2 border-y border-gray-100 text-xs">
          {k.items.map((item, idx) => (
            <div key={`${item.cart_key}_${idx}`} className="flex items-start justify-between gap-2">
              <div className="min-w-0 font-extrabold text-gray-900">
                <div>
                  {item.emoji} {uiLabel(item.name_ar, item.name_en, langMode)}
                </div>
                {visibleModifiers(item.modifiers).map((m) => (
                  <div key={m.id} className="text-[11px] text-emerald-700 pr-2">
                    + {uiLabel(m.name_ar, m.name_en || smartTranslateFoodPhraseEn(m.name_ar), langMode)}
                  </div>
                ))}
                {item.removals?.map((r) => (
                  <div key={r.id} className="text-[11px] text-rose-700 pr-2">
                    🚫 {uiLabel(r.name_ar, r.name_en || smartTranslateFoodPhraseEn(r.name_ar), langMode)}
                  </div>
                ))}
                {item.item_note && (
                  <div className="text-[11px] text-amber-800 pr-2">📝 {item.item_note}</div>
                )}
              </div>
              <span className="px-2.5 py-0.5 rounded-md bg-forest-soft text-forest font-extrabold text-sm shrink-0">
                ×{item.qty}
              </span>
            </div>
          ))}
        </div>

        {k.notes && (
          <p className="text-[11px] font-bold text-amber-900 bg-amber-50 px-2.5 py-1.5 rounded-xl border border-amber-200">
            📝 {k.notes}
          </p>
        )}

        <div className="flex items-center gap-1.5">
          {k.status === 'pending' && (
            <button
              type="button"
              disabled={busyTicketIds.has(k.id)}
              onClick={() => void runTicketAction(k.id, async () => { await advanceKdsTicketStatus(k.id, 'preparing'); })}
              className="btn btn-primary btn-sm flex-1"
            >
              🔥 بدء التحضير
            </button>
          )}
          {k.status === 'preparing' && (
            <>
              <button
                type="button"
                disabled={busyTicketIds.has(k.id)}
                onClick={() => void runTicketAction(k.id, async () => { await advanceKdsTicketStatus(k.id, 'pending'); })}
                className="btn btn-secondary btn-icon-sm"
                title="إرجاع للانتظار"
              >
                ↩️
              </button>
              <button
                type="button"
                disabled={busyTicketIds.has(k.id)}
                onClick={() =>
                  void runTicketAction(k.id, async () => {
                    await advanceKdsTicketStatus(k.id, 'ready');
                    playPagerChime(activeTenant.sound_enabled ?? true);
                    const waCfg = getTenantWhatsAppConfig(activeTenant);
                    if (
                      linkedOrd?.customer_phone &&
                      waCfg.autoSendReadyAlert &&
                      waCfg.provider !== 'wa_me' &&
                      waCfg.baseUrl
                    ) {
                      const res = await sendWhatsAppMessage({
                        phone: linkedOrd.customer_phone,
                        text: buildOrderReadyWhatsAppMessage(k, activeTenant),
                        tenant: activeTenant,
                        configOverride: waCfg,
                        allowFallbackToWaMe: false,
                      });
                      if (res.ok) {
                        showToast('💬 تم إبلاغ العميل تلقائياً عبر واتساب بجاهزية الطلب', 'forest');
                      }
                    }
                  })
                }
                className="btn btn-accent btn-sm flex-1"
              >
                ✅ جاهز للتسليم
              </button>
            </>
          )}
          {k.status === 'ready' && (
            <>
              <button
                type="button"
                disabled={busyTicketIds.has(k.id)}
                onClick={() => void runTicketAction(k.id, async () => { await advanceKdsTicketStatus(k.id, 'preparing'); })}
                className="btn btn-secondary btn-icon-sm"
                title="إرجاع للتحضير"
              >
                ↩️
              </button>
              <button
                type="button"
                disabled={busyTicketIds.has(k.id)}
                onClick={() =>
                  void runTicketAction(k.id, async () => {
                    await ringKdsTicketPager(k.id);
                    playPagerChime(activeTenant.sound_enabled ?? true);
                    showToast(`🔔 تم تنبيه بيجر #${k.pager_number}`, 'forest');
                  })
                }
                className="btn btn-accent btn-sm flex-1"
                title="إعادة تنبيه الجاهزية"
              >
                🔔 تنبيه
              </button>
              {waPhone && (
                <button
                  type="button"
                  onClick={async () => {
                    const text = buildOrderReadyWhatsAppMessage(k, activeTenant);
                    const res = await sendWhatsAppMessage({
                      phone: linkedOrd?.customer_phone || waPhone,
                      text,
                      tenant: activeTenant,
                      allowFallbackToWaMe: true,
                    });
                    if (res.ok && res.via !== 'wa_me') {
                      showToast('💬 تم إرسال إشعار الجاهزية للعميل عبر واتساب', 'forest');
                    }
                  }}
                  className="btn btn-soft btn-icon-sm"
                  title="إبلاغ العميل عبر واتساب بجاهزية طلبه"
                >
                  💬
                </button>
              )}
              <button
                type="button"
                disabled={busyTicketIds.has(k.id)}
                onClick={() => void runTicketAction(k.id, async () => { await advanceKdsTicketStatus(k.id, 'completed'); })}
                className="btn btn-primary btn-sm flex-1"
              >
                ✅ تم التسليم
              </button>
            </>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="bg-white rounded-2xl p-4 border border-gray-200 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-extrabold text-gray-900">
            {canViewKdsBoard && canManageInventory
              ? isSweetsOrBakeryBusiness(activeTenant)
                ? '🧁 المعمل والمخزون والمقادير وشاشة التحضير'
                : '👨‍🍳 المطبخ والمخزون والمقادير وشاشة التحضير'
              : canViewKdsBoard
                ? isSweetsOrBakeryBusiness(activeTenant)
                  ? '🧁 شاشة تحضير المعمل المباشرة'
                  : '👨‍🍳 شاشة التحضير المباشرة'
                : '📦 مخزون المواد الخام ومقادير الأصناف'}
          </h1>
          <p className="text-xs text-gray-500">
            {canViewKdsBoard && canManageInventory
              ? 'ربط الأصناف بمقاديرها، خصم تلقائي من المخزون عند البيع مع تنبيه النواقص، ومتابعة التحضير اليومي'
              : canViewKdsBoard
                ? 'متابعة طلبات التحضير المباشرة وتحديث حالتها حتى التسليم'
                : 'متابعة أرصدة المواد الخام وتنبيه النواقص وربط الأصناف بمقاديرها وتكلفتها'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canShowKdsTabs && tabOn('kds') && (
            <>
              <Link
                to={`/kds-screen/${encodeURIComponent(activeTenant.slug)}?branch=${encodeURIComponent(activeBranch.id)}`}
                className="btn btn-secondary btn-md"
              >
                <span>🖥️</span>
                <span>شاشة التحضير (مستقلة)</span>
              </Link>
            </>
          )}
          {canShowInventoryTabs && tabOn('inventory') && (
            <button
              type="button"
              onClick={() => openMaterialForm(null)}
              className="btn btn-primary btn-md"
            >
              <span>➕</span>
              <span>مادة خام جديدة</span>
            </button>
          )}
        </div>
      </div>

      {/* Sub-Navigation */}
      <div className="segmented-group overflow-x-auto max-w-full">
        {canViewKdsBoard && tabOn('kds') && (
          <button
            type="button"
            onClick={() => switchTab('kds')}
            className={`segmented-item ${tab === 'kds' ? 'is-active' : ''}`}
          >
            🧁 شاشة التحضير ({pending.length + preparing.length})
          </button>
        )}
        {(canManageInventory || canViewKdsBoard) && tabOn('production') && (
          <>
            <button
              type="button"
              onClick={() => switchTab('production')}
              className={`segmented-item ${tab === 'production' ? 'is-active' : ''}`}
            >
              🔥 الإنتاج اليومي ({todayBatchesCount})
            </button>
            <button
              type="button"
              onClick={() => switchTab('forecast')}
              className={`segmented-item ${tab === 'forecast' ? 'is-active' : ''}`}
            >
              🔮 توقّع الإنتاج والطلبات
            </button>
          </>
        )}
        {canManageInventory && (
          <>
            {tabOn('inventory') && (
            <button
              type="button"
              onClick={() => switchTab('inventory')}
              className={`segmented-item ${tab === 'inventory' ? 'is-active' : ''}`}
            >
              📦 مخزون المواد الخام{lowMaterials.length > 0 ? ` (${lowMaterials.length} ناقصة)` : ''}
            </button>
            )}
            {tabOn('batches') && (
            <button
              type="button"
              onClick={() => switchTab('batches')}
              className={`segmented-item ${tab === 'batches' ? 'is-active' : ''}`}
            >
              ⏳ تواريخ الصلاحية ({batchSummary.expiredCount + batchSummary.criticalCount})
            </button>
            )}
            {tabOn('recipes') && (
            <button
              type="button"
              onClick={() => switchTab('recipes')}
              className={`segmented-item ${tab === 'recipes' ? 'is-active' : ''}`}
            >
              📋 مقادير الأصناف وتكلفتها
            </button>
            )}
            {tabOn('stocktake') && (
            <button
              type="button"
              onClick={() => switchTab('stocktake')}
              className={`segmented-item ${tab === 'stocktake' ? 'is-active' : ''}`}
            >
              📝 الجرد الدوري
            </button>
            )}
            {tabOn('transfers') && (
            <button
              type="button"
              onClick={() => switchTab('transfers')}
              className={`segmented-item ${tab === 'transfers' ? 'is-active' : ''}`}
            >
              🔁 تحويل للفروع
            </button>
            )}
          </>
        )}
      </div>

      {tab === null && (
        <p className="bg-white rounded-2xl border border-gray-200 p-6 text-center text-sm font-bold text-gray-700">
          صاحب المحل أوقف الأقسام المتاحة لحسابك من هذه الشاشة.
        </p>
      )}

      {!canShowKdsTabs && !canShowInventoryTabs && (
        <div className="bg-white rounded-2xl border border-amber-200 p-6 text-center space-y-2">
          <p className="text-2xl">🔒</p>
          <h2 className="text-sm font-extrabold text-gray-900">
            هذه الوحدة غير مفعّلة في باقة المنشأة الحالية لصلاحياتك
          </h2>
          <p className="text-xs text-gray-600">
            يرجى التواصل مع مدير المنشأة لترقية الباقة وتفعيل وحدة شاشة المطبخ والبيجر أو المخزون.
          </p>
        </div>
      )}

      {/* TAB: Smart Bakery ERP Forecast & Auto-Procurement */}
      {tab === 'forecast' && (canManageInventory || canViewKdsBoard) && (
        <SmartBakeryErpPanel
          tenant={activeTenant}
          products={products}
          rawMaterials={rawMaterials}
          productRecipes={productRecipes}
          orders={orders}
          preOrders={preOrders}
          wasteLogs={wasteLogs}
          suppliers={suppliers}
          canManagePurchases={canOpenPurchases}
        />
      )}

      {/* TAB: Physical Stocktake & Shrinkage Audit */}
      {tab === 'stocktake' && canShowInventoryTabs && (
        <StocktakePanel
          tenant={activeTenant}
          branch={activeBranch}
          staff={activeStaff}
          rawMaterials={rawMaterials}
          stocktakes={stocktakes}
          canManage={canManageInventory}
        />
      )}

      {/* TAB: Branch-to-Branch Stock Transfers */}
      {tab === 'transfers' && canShowInventoryTabs && (
        <BranchTransferPanel
          tenant={activeTenant}
          activeBranch={activeBranch}
          branches={branches}
          staff={activeStaff}
          rawMaterials={rawMaterials}
          stockTransfers={stockTransfers}
          canManage={canManageInventory}
        />
      )}

      {/* TAB: Daily Workshop Production & Reconciliation */}
      {tab === 'production' && (canManageInventory || canViewKdsBoard) && (
        <DailyProductionTab
          tenant={activeTenant}
          branch={activeBranch}
          staff={activeStaff}
          products={products}
          rawMaterials={rawMaterials}
          productRecipes={productRecipes}
          orders={orders}
          creditNotes={creditNotes}
          wasteLogs={wasteLogs}
          productionBatches={productionBatches}
          canManage={canManageInventory || canViewKdsBoard}
        />
      )}

      {/* TAB 1: KDS Board */}
      {tab === 'kds' && canShowKdsTabs && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl px-4 py-2.5 border border-gray-200 flex flex-wrap items-center justify-between gap-2.5">
            <span className="text-xs font-extrabold text-gray-800">
              🌐 لغة شاشة تحضير المطبخ (KDS) للشيف:
            </span>
            <div className="flex items-center gap-2">
              <div className="segmented-group">
                {(
                  [
                    ['ar', 'عربي'],
                    ['en', 'English'],
                    ['both', 'مزدوج'],
                  ] as const
                ).map(([m, lbl]) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => void handleLangChange(m)}
                    className={`segmented-item !h-8 !px-2.5 ${langMode === m ? 'is-active' : ''}`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              {completed.length > 0 && (
                <button
                  type="button"
                  onClick={() => setHistoryOpen(true)}
                  className="btn btn-soft btn-sm"
                >
                  📜 المكتمل ({completed.length})
                </button>
              )}
              <button
                type="button"
                onClick={() => playPagerChime(true)}
                className="btn btn-secondary btn-icon-sm"
                title="اختبار صوت التنبيه"
              >
                🔊
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
            <div className="bg-amber-50/60 rounded-2xl p-3.5 border border-amber-200 space-y-3 min-h-[320px]">
              <div className="flex items-center justify-between pb-2 border-b border-amber-200">
                <h3 className="font-extrabold text-sm text-amber-900">🕒 طلبات جديدة</h3>
                <span className="px-2 py-0.5 rounded-full bg-amberAccent text-white text-xs font-extrabold">
                  {pending.length}
                </span>
              </div>
              {pending.length === 0 ? (
                <p className="text-center text-xs text-gray-400 py-10">لا توجد طلبات بالانتظار</p>
              ) : (
                pending.map(renderTicketCard)
              )}
            </div>

            <div className="bg-blue-50/60 rounded-2xl p-3.5 border border-blue-200 space-y-3 min-h-[320px]">
              <div className="flex items-center justify-between pb-2 border-b border-blue-200">
                <h3 className="font-extrabold text-sm text-blue-900">🔥 قيد التحضير الآن</h3>
                <span className="px-2 py-0.5 rounded-full bg-blue-600 text-white text-xs font-extrabold">
                  {preparing.length}
                </span>
              </div>
              {preparing.length === 0 ? (
                <p className="text-center text-xs text-gray-400 py-10">لا توجد طلبات قيد التحضير</p>
              ) : (
                preparing.map(renderTicketCard)
              )}
            </div>

            <div className="bg-emerald-50/60 rounded-2xl p-3.5 border border-emerald-200 space-y-3 min-h-[320px]">
              <div className="flex items-center justify-between pb-2 border-b border-emerald-200">
                <h3 className="font-extrabold text-sm text-emerald-900">✅ جاهز للاستلام</h3>
                <span className="px-2 py-0.5 rounded-full bg-emerald-600 text-white text-xs font-extrabold">
                  {ready.length}
                </span>
              </div>
              {ready.length === 0 ? (
                <p className="text-center text-xs text-gray-400 py-10">لا توجد طلبات جاهزة بعد</p>
              ) : (
                ready.map(renderTicketCard)
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Pager Board */}
      {tab === 'pager' && canShowKdsTabs && (
        <div className="space-y-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (ringingManual) return;
              setRingingManual(true);
              try {
                const res = await triggerManualPagerRing({
                  tenantId: activeTenant.id,
                  branchId: activeBranch.id,
                  pagerCode: manualPagerInput,
                });
                if (!res.ok) {
                  showToast(res.error || 'أدخل رقم البيجر أولاً', 'amber');
                  return;
                }
                setManualPagerInput('');
                playPagerChime(activeTenant.sound_enabled !== false);
                showToast(`🔔 تم نداء رقم (${res.ticket?.pager_number}) على شاشة الاستلام`, 'forest');
              } catch (err) {
                showToast(err instanceof Error ? err.message : 'تعذر إرسال نداء البيجر', 'rose');
              } finally {
                setRingingManual(false);
              }
            }}
            className="bg-white rounded-2xl p-3.5 border border-gray-200 flex flex-wrap items-center justify-between gap-2 text-xs"
          >
            <span className="font-extrabold text-gray-800">
              📟 نداء بيجر يدوي سريع (للطلبات الخارجية أو الأجهزة اللاسلكية):
            </span>
            <div className="flex items-center gap-2">
              <input name="kds_inventory_page_text_1"
                type="text"
                dir="ltr"
                value={manualPagerInput}
                onChange={(e) => setManualPagerInput(e.target.value)}
                placeholder="مثال: 15 أو P-15"
                className="w-40 h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono font-extrabold text-forest"
              />
              <button type="submit" disabled={ringingManual} className="btn btn-accent btn-md">
                {ringingManual ? 'جاري...' : '🔔 نداء فوري'}
              </button>
            </div>
          </form>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="bg-white rounded-3xl p-5 border-2 border-blue-200 space-y-4">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <h3 className="font-extrabold text-base text-blue-900">⏳ قيد التحضير (Preparing)</h3>
              <span className="px-3 py-1 rounded-full bg-blue-50 text-blue-700 text-xs font-extrabold">
                {pending.length + preparing.length}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {[...pending, ...preparing].map((k) => (
                <div
                  key={k.id}
                  className="bg-blue-50 border border-blue-200 rounded-2xl p-3.5 text-center space-y-1"
                >
                  <p className="font-mono text-2xl font-extrabold text-blue-900">{k.pager_number}</p>
                  <p className="text-[11px] font-bold text-blue-700">
                    {channelLabel(k) || (k.order_type === 'dine_in' ? `طاولة ${k.table_number || '1'}` : 'سفري')}
                  </p>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-forest text-white rounded-3xl p-5 border-4 border-amberAccent space-y-4">
            <div className="flex items-center justify-between border-b border-white/15 pb-3">
              <h3 className="font-extrabold text-base">🔔 جاهز للاستلام الآن (Ready)</h3>
              <span className="px-3 py-1 rounded-full bg-amberAccent text-white text-xs font-extrabold">
                {ready.length}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {ready.map((k) => (
                <div
                  key={k.id}
                  className="bg-white/15 border-2 border-amberAccent rounded-2xl p-3.5 text-center space-y-2"
                >
                  <p className="font-mono text-3xl font-extrabold text-white">{k.pager_number}</p>
                  <p className="text-xs font-bold text-amber-200">
                    {channelLabel(k) || (k.order_type === 'dine_in' ? `طاولة ${k.table_number || '1'}` : 'استلام')}
                  </p>
                  <div className="flex items-center justify-center gap-1.5">
                    <button
                      type="button"
                      disabled={busyTicketIds.has(k.id)}
                      onClick={() =>
                        void runTicketAction(k.id, async () => {
                          await ringKdsTicketPager(k.id);
                          playPagerChime(activeTenant.sound_enabled !== false);
                        })
                      }
                      className="btn btn-accent btn-sm"
                    >
                      🔔 نداء
                    </button>
                    <button
                      type="button"
                      disabled={busyTicketIds.has(k.id)}
                      onClick={() =>
                        void runTicketAction(k.id, () => advanceKdsTicketStatus(k.id, 'completed'))
                      }
                      className="btn btn-secondary btn-sm"
                    >
                      تسليم
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
          </div>
        </div>
      )}

      {/* TAB 3: Raw Materials Inventory */}
      {tab === 'inventory' && canShowInventoryTabs && (
        <div className="space-y-4">
          {lowMaterials.length > 0 && (
            <div className="bg-rose-50 border-2 border-rose-300 rounded-2xl p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-rose-800 font-extrabold text-sm">
                  🚨 تنبيه نواقص المخزون ({lowMaterials.length} مادة خام عند الحد الأدنى أو نفدت)
                </p>
                {canOpenPurchases && (
                  <button
                    type="button"
                    onClick={() => navigate('/purchases?autofill=low-stock')}
                    className="btn btn-danger-solid btn-sm"
                  >
                    🛒 إنشاء فاتورة مشتريات للتوريد
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {lowMaterials.map((m) => (
                  <span
                    key={m.id}
                    className="px-2.5 py-1 rounded-xl bg-white border border-rose-300 text-rose-800 text-xs font-extrabold"
                  >
                    ⚠️ {m.name}: متبقي {m.current_stock} {m.unit}
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div className="bg-white rounded-2xl p-4 border border-gray-200">
              <span className="text-xs font-bold text-gray-500">إجمالي المواد الخام المسجلة</span>
              <p className="text-xl font-extrabold text-gray-900 mt-1">{rawMaterials.length} مادة</p>
            </div>
            <div className="bg-white rounded-2xl p-4 border border-gray-200">
              <span className="text-xs font-bold text-gray-500">مواد منخفضة / نفدت</span>
              <p className="text-xl font-extrabold text-rose-600 mt-1">{lowMaterials.length} نواقص</p>
            </div>
            <div className="bg-white rounded-2xl p-4 border border-gray-200">
              <span className="text-xs font-bold text-gray-500">القيمة التقديرية للمخزون</span>
              <p className="text-xl font-extrabold text-forest mt-1">{fmt(totalInvValue)}</p>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
            <div className="p-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
              <div className="relative flex-1 min-w-[200px] max-w-sm">
                <span className="absolute inset-y-0 right-3 flex items-center text-gray-400 text-xs pointer-events-none">
                  🔍
                </span>
                <input name="kds_inventory_page_text_2"
                  type="text"
                  value={invSearch}
                  onChange={(e) => setInvSearch(e.target.value)}
                  placeholder="بحث في المواد الخام..."
                  className="w-full h-9 pr-8 pl-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold focus:outline-none focus:border-forest"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {canManageInventory && isFeatureOn(activeTenant, 'preps') && (
                  <button type="button" onClick={() => setPrepOpen(true)} className="btn btn-primary btn-sm">
                    🥣 تجهيز خامة
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setLowOnly((v) => !v);
                    setInvPage(1);
                  }}
                  className={`btn btn-sm ${lowOnly ? 'btn-danger-solid' : 'btn-secondary'}`}
                >
                  ⚠️ النواقص فقط
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const today = toLocalDateIso();
                    exportCsvFile(
                      `جرد-المخزون-${today}.csv`,
                      ['المادة الخام', 'الفئة', 'الرصيد الحالي', 'الوحدة', 'الحد الأدنى', 'تكلفة الوحدة', 'القيمة'],
                      filteredMaterials.map((m) => [
                        m.name,
                        m.category,
                        m.current_stock,
                        m.unit,
                        m.min_threshold,
                        formatAmountNumber(m.unit_cost, activeTenant.currency_code),
                        formatAmountNumber(roundMoney(m.current_stock * m.unit_cost, dec), activeTenant.currency_code),
                      ])
                    );
                    showToast('✅ تم تصدير جرد المخزون إلى CSV', 'forest');
                  }}
                  className="btn btn-soft btn-sm"
                >
                  ⬇️ تصدير Excel
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse">
                <thead>
                  <tr className="bg-stoneBg text-gray-600 text-xs font-extrabold border-b border-gray-200">
                    <th className="py-3 px-4">المادة الخام</th>
                    <th className="py-3 px-3">الفئة</th>
                    <th className="py-3 px-3 text-center">الرصيد الحالي</th>
                    <th className="py-3 px-3 text-center">الحد الأدنى</th>
                    <th className="py-3 px-3">تكلفة الوحدة</th>
                    <th className="py-3 px-3">القيمة</th>
                    <th className="py-3 px-3 text-center">الحالة</th>
                    <th className="py-3 px-4 text-center">إجراءات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 text-xs sm:text-sm">
                  {pagedMats.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-gray-400 font-bold">
                        لا توجد مواد خام مطابقة
                      </td>
                    </tr>
                  ) : (
                    pagedMats.map((m) => {
                      const isOut = Number(m.current_stock) <= 0;
                      const isLow = Number(m.current_stock) <= Number(m.min_threshold);
                      const val = roundMoney(m.current_stock * m.unit_cost, dec);
                      return (
                        <tr key={m.id} className="hover:bg-stoneBg/60">
                          <td className="py-3 px-4 font-extrabold text-gray-900">{m.name}</td>
                          <td className="py-3 px-3 text-gray-500 font-semibold">{m.category || '-'}</td>
                          <td
                            className={`py-3 px-3 text-center font-extrabold whitespace-nowrap ${
                              isLow ? 'text-rose-600' : 'text-forest'
                            }`}
                          >
                            {m.current_stock} {m.unit}
                          </td>
                          <td className="py-3 px-3 text-center text-gray-500 font-bold whitespace-nowrap">
                            {m.min_threshold} {m.unit}
                          </td>
                          <td className="py-3 px-3 font-bold text-gray-700 whitespace-nowrap">
                            {fmt(m.unit_cost)}
                          </td>
                          <td className="py-3 px-3 font-extrabold text-gray-900 whitespace-nowrap">
                            {fmt(val)}
                          </td>
                          <td className="py-3 px-3 text-center whitespace-nowrap">
                            {isOut ? (
                              <span className="px-2 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-extrabold">
                                نفد المخزون
                              </span>
                            ) : isLow ? (
                              <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-extrabold">
                                ⚠️ منخفض
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-extrabold">
                                ✓ متوفر
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-center whitespace-nowrap">
                            {canManageInventory ? (
                              <div className="tbl-actions">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAdjustMat(m);
                                    setAdjustVal(String(m.current_stock));
                                    setAdjustNote('');
                                  }}
                                  className="btn btn-soft btn-sm"
                                >
                                  ⚖️ تسوية
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openMaterialForm(m)}
                                  className="btn btn-secondary btn-sm"
                                >
                                  تعديل
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    openConfirm({
                                      title: 'حذف مادة خام',
                                      message: `هل تريد حذف «${m.name}» من مستودع الفرع؟`,
                                      danger: true,
                                      onConfirm: async () => {
                                        await deleteRawMaterial(m.id, activeTenant.id);
                                        showToast('🗑️ تم حذف المادة الخام', 'amber');
                                      },
                                    })
                                  }
                                  className="btn btn-danger btn-sm"
                                >
                                  حذف
                                </button>
                              </div>
                            ) : (
                              <span className="text-[11px] text-gray-400 font-bold">للقراءة فقط</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            <PaginationBar
              page={invPage}
              totalItems={filteredMaterials.length}
              onPageChange={setInvPage}
            />
          </div>

          {/* Recent Stock Movements Strip */}
          {stockMovements.length > 0 && (
            <div className="bg-white rounded-2xl p-4 border border-gray-200 space-y-2">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-extrabold text-gray-800">📜 أحدث حركات سجل المخزون:</h4>
                <button
                  type="button"
                  onClick={() => setStockLogModalOpen(true)}
                  className="btn btn-soft btn-sm"
                >
                  📜 السجل الكامل ({stockMovements.length})
                </button>
              </div>
              <div className="space-y-1.5 max-h-48 overflow-y-auto text-xs">
                {stockMovements.slice(0, 15).map((mov) => (
                  <div
                    key={mov.id}
                    className="flex flex-wrap items-center justify-between gap-2 bg-stoneBg rounded-xl px-3 py-1.5 border border-gray-200"
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={`font-mono font-extrabold ${
                          mov.delta_qty < 0 ? 'text-rose-600' : 'text-emerald-700'
                        }`}
                      >
                        {mov.delta_qty > 0 ? `+${mov.delta_qty}` : mov.delta_qty}
                      </span>
                      <strong className="text-gray-900">{mov.material_name}</strong>
                      <span className="text-gray-500">{mov.note}</span>
                    </div>
                    <span className="text-[10px] text-gray-400">
                      {formatDateTime(mov.created_at)} • {mov.actor_name}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3B: Inventory Batches & Expiry Tracking (FEFO) */}
      {tab === 'batches' && canShowInventoryTabs && (
        <div className="space-y-4">
          {(batchSummary.expiredCount > 0 || batchSummary.criticalCount > 0) && (
            <div className="bg-rose-50 border-2 border-rose-300 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs sm:text-sm font-extrabold text-rose-900">
                🚨 تنبيه صلاحية (FEFO): يوجد{' '}
                <strong>{batchSummary.expiredCount} دفعة منتهية</strong> و
                <strong>{batchSummary.criticalCount} دفعة تنتهي خلال 3 أيام</strong> (قيمة معرضة للخسارة:{' '}
                {fmt(batchSummary.totalAtRiskValue)})
              </div>
              <button
                type="button"
                onClick={() => openNewBatchModal()}
                className="btn btn-primary btn-sm"
              >
                ➕ تسجيل دفعة جديدة
              </button>
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-white rounded-2xl p-3.5 border border-gray-200">
              <span className="text-[11px] font-bold text-gray-500">منتهي الصلاحية</span>
              <p className="text-xl font-black text-rose-600 mt-0.5">{batchSummary.expiredCount}</p>
            </div>
            <div className="bg-white rounded-2xl p-3.5 border border-gray-200">
              <span className="text-[11px] font-bold text-gray-500">حرج (≤ 3 أيام)</span>
              <p className="text-xl font-black text-amber-700 mt-0.5">{batchSummary.criticalCount}</p>
            </div>
            <div className="bg-white rounded-2xl p-3.5 border border-gray-200">
              <span className="text-[11px] font-bold text-gray-500">قريب الانتهاء (4-7 أيام)</span>
              <p className="text-xl font-black text-amber-600 mt-0.5">{batchSummary.warningCount}</p>
            </div>
            <div className="bg-white rounded-2xl p-3.5 border border-gray-200">
              <span className="text-[11px] font-bold text-gray-500">قيمة الدفعات المعرضة للهالك</span>
              <p className="text-lg font-black text-forest mt-0.5">{fmt(batchSummary.totalAtRiskValue)}</p>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
            <div className="p-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-extrabold text-sm text-gray-900">
                  ⏳ سجل دفعات المواد الخام مرتبة حسب الأقرب انتهاءً (FEFO)
                </h3>
                <p className="text-[11px] text-gray-500">
                  تتبع تواريخ إنتاج وصلاحية القشطة والمكسرات والشوكولاتة والكريمة ومنع الهالك قبل حدوثه
                </p>
              </div>
              <button
                type="button"
                disabled={rawMaterials.length === 0}
                onClick={() => openNewBatchModal()}
                className="btn btn-primary btn-sm"
              >
                ➕ إضافة دفعة صلاحية
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs sm:text-sm border-collapse">
                <thead>
                  <tr className="bg-stoneBg text-gray-600 text-xs font-extrabold border-b border-gray-200">
                    <th className="py-2.5 px-3.5">كود الدفعة</th>
                    <th className="py-2.5 px-3">المادة الخام</th>
                    <th className="py-2.5 px-3 text-center">المتبقي / الأولي</th>
                    <th className="py-2.5 px-3">تاريخ الانتهاء</th>
                    <th className="py-2.5 px-3">حالة الصلاحية</th>
                    <th className="py-2.5 px-3.5 text-center">إجراءات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {batchSummary.sortedFefo.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-gray-500 font-bold text-xs">
                        لا توجد دفعات صلاحية مسجلة بعد — اضغط «➕ إضافة دفعة صلاحية» لتتبع صلاحية المكونات.
                      </td>
                    </tr>
                  ) : (
                    batchSummary.sortedFefo.map(({ batch, health, label }) => {
                      const badgeCls =
                        health === 'expired'
                          ? 'bg-rose-100 text-rose-800 border-rose-300'
                          : health === 'critical'
                            ? 'bg-amber-100 text-amber-950 border-amber-300'
                            : health === 'warning'
                              ? 'bg-yellow-50 text-yellow-900 border-yellow-300'
                              : health === 'depleted'
                                ? 'bg-gray-100 text-gray-600 border-gray-200'
                                : 'bg-emerald-50 text-emerald-800 border-emerald-200';
                      return (
                        <tr key={batch.id} className="hover:bg-stoneBg/60">
                          <td className="py-2.5 px-3.5 font-mono font-extrabold text-gray-800" dir="ltr">
                            {batch.batch_code}
                          </td>
                          <td className="py-2.5 px-3">
                            <p className="font-extrabold text-gray-900">{batch.material_name}</p>
                            {batch.notes && (
                              <p className="text-[10px] text-gray-500">{batch.notes}</p>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-center font-mono font-bold">
                            {batch.qty_remaining} / {batch.qty_initial} {batch.unit}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-xs" dir="ltr">
                            {batch.expiry_date || '—'}
                          </td>
                          <td className="py-2.5 px-3">
                            <span
                              className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-extrabold border ${badgeCls}`}
                            >
                              {label}
                            </span>
                          </td>
                          <td className="py-2.5 px-3.5 text-center">
                            <div className="tbl-actions">
                              {batch.status === 'active' && batch.qty_remaining > 0 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    openConfirm({
                                      title: 'إتلاف دفعة كـ هالك (Waste)',
                                      message: `سيتم تصفير الدفعة #${batch.batch_code} وخصم ${batch.qty_remaining} ${batch.unit} من رصيد "${batch.material_name}" وتسجيل حركة هالك رسمية.`,
                                      confirmLabel: 'تأكيد الإتلاف والخصم',
                                      danger: true,
                                      onConfirm: async () => {
                                        const res = await disposeInventoryBatch({
                                          batchId: batch.id,
                                          actorName: activeStaff?.name || 'مدير المخزون',
                                        });
                                        if (res.ok) {
                                          showToast(
                                            `🗑️ تم إتلاف الدفعة وخصم ${res.disposedQty} ${batch.unit} كـ هالك`,
                                            'amber'
                                          );
                                        }
                                      },
                                    })
                                  }
                                  className="btn btn-danger btn-sm"
                                >
                                  🗑️ إتلاف هالك
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  openConfirm({
                                    title: 'حذف سجل الدفعة',
                                    message: `حذف سجل الدفعة #${batch.batch_code} من السجل؟`,
                                    confirmLabel: 'حذف',
                                    danger: true,
                                    onConfirm: async () => {
                                      await deleteInventoryBatch(batch.id, activeTenant.id);
                                      showToast('تم حذف سجل الدفعة', 'forest');
                                    },
                                  })
                                }
                                className="btn btn-ghost btn-icon-sm"
                                title="حذف السجل"
                              >
                                ✕
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: BOM Recipes */}
      {tab === 'recipes' && canShowInventoryTabs && (
        <div className="bg-white rounded-2xl border border-gray-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="bg-stoneBg text-gray-600 text-xs font-extrabold border-b border-gray-200">
                  <th className="py-3 px-4">الصنف</th>
                  <th className="py-3 px-3">مكونات الوصفة (BOM)</th>
                  <th className="py-3 px-3">تكلفة الوصفة</th>
                  <th className="py-3 px-3">التكلفة المسجلة</th>
                  <th className="py-3 px-3 text-center">الإنتاج المتاح</th>
                  <th className="py-3 px-4 text-center">تعديل</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 text-xs sm:text-sm">
                {pagedProds.map((p) => {
                  const rec = productRecipes.filter(
                    (r) => r.product_id === p.id && branchMatIds.has(r.material_id)
                  );
                  const bomCost = calculateRecipeBomCost(rec, rawMaterials, dec);
                  const maxPortions = calculateMaxProduciblePortions(rec, rawMaterials);
                  return (
                    <tr key={p.id} className="hover:bg-stoneBg/60">
                      <td className="py-3 px-4 font-extrabold text-gray-900 whitespace-nowrap">
                        {p.emoji} {p.name_ar}
                      </td>
                      <td className="py-3 px-3">
                        {rec.length === 0 ? (
                          <span className="text-xs text-gray-400">غير مربوط بوصفة</span>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {rec.map((r) => {
                              const mat = rawMaterials.find((m) => m.id === r.material_id);
                              return mat ? (
                                <span
                                  key={r.id}
                                  className="px-2 py-0.5 rounded-md bg-stoneBg border border-gray-200 text-[10px] font-bold"
                                >
                                  {mat.name}: {r.qty_per_unit} {mat.unit}
                                </span>
                              ) : null;
                            })}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 font-extrabold text-forest whitespace-nowrap">
                        {rec.length > 0 ? fmt(bomCost) : '-'}
                      </td>
                      <td className="py-3 px-3 font-bold text-amber-700 whitespace-nowrap">
                        {fmt(p.cost)}
                      </td>
                      <td className="py-3 px-3 text-center whitespace-nowrap">
                        {maxPortions === null ? (
                          <span className="text-xs text-gray-400">-</span>
                        ) : (
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-xs font-extrabold ${
                              maxPortions <= 5
                                ? 'bg-rose-100 text-rose-700'
                                : 'bg-emerald-50 text-emerald-700'
                            }`}
                          >
                            {maxPortions} وجبة
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-center whitespace-nowrap">
                        <div className="flex items-center justify-center gap-1">
                          <button
                            type="button"
                            onClick={() => setLabelStudioProduct(p)}
                            className="btn btn-secondary btn-sm"
                            title="طباعة ملصقات العلب الحرارية لهذا الصنف"
                          >
                            🏷️ ملصق
                          </button>
                          {canManageCatalog ? (
                            <button
                              type="button"
                              onClick={() => setEditingProductId(p.id)}
                              className="btn btn-soft btn-sm"
                            >
                              📋 الوصفة
                            </button>
                          ) : (
                            <span className="text-[11px] text-gray-400 font-bold">للقراءة فقط</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <PaginationBar
            page={recipesPage}
            totalItems={products.length}
            onPageChange={setRecipesPage}
          />
        </div>
      )}

      {/* Completed KDS History / Recall Modal */}
      <Modal
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        title={`📜 الطلبات المكتملة اليوم (${completed.length})`}
        maxWidthClass="max-w-lg"
      >
        <div className="space-y-2 max-h-[55vh] overflow-y-auto">
          {completed.length === 0 ? (
            <p className="py-8 text-center text-xs font-bold text-gray-400">
              لا توجد طلبات مكتملة حالياً
            </p>
          ) : (
            completed.map((k) => (
              <div
                key={k.id}
                className="bg-stoneBg rounded-xl p-3 border border-gray-200 flex items-center justify-between gap-2 text-xs"
              >
                <div>
                  <p className="font-extrabold text-gray-900">
                    📟 {k.pager_number} • #{k.invoice_number}
                  </p>
                  <p className="text-[11px] text-gray-500">
                    {k.items.map((i) => `${i.name_ar} ×${i.qty}`).join('، ')}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busyTicketIds.has(k.id)}
                  onClick={() =>
                    void runTicketAction(k.id, async () => {
                      await advanceKdsTicketStatus(k.id, 'ready');
                      setHistoryOpen(false);
                      showToast(`↩️ تم استرجاع الطلب #${k.pager_number} إلى قائمة الجاهز للاستلام`, 'forest');
                    })
                  }
                  className="btn btn-soft btn-sm shrink-0"
                >
                  ↩️ استرجاع للجاهز
                </button>
              </div>
            ))
          )}
        </div>
      </Modal>

      {activeBranch && (
        <PrepModal
          open={prepOpen}
          onClose={() => setPrepOpen(false)}
          tenant={activeTenant}
          branchId={activeBranch.id}
          actorName={activeStaff?.name || 'المطبخ'}
        />
      )}

      {/* Add/Edit Material Modal */}
      <Modal
        open={matModalOpen && canManageInventory}
        onClose={() => setMatModalOpen(false)}
        title={editingMat ? 'تعديل مادة خام' : 'إضافة مادة خام جديدة'}
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleSaveMaterial} className="space-y-3 text-xs">
          <div>
            <label htmlFor="kds-mat-name" className="font-bold text-gray-700 block mb-1">اسم المادة الخام *</label>
            <input
              id="kds-mat-name"
              type="text"
              required
              value={matName}
              onChange={(e) => setMatName(e.target.value)}
              placeholder={
                isSweetsOrBakeryBusiness(activeTenant)
                  ? 'مثال: دقيق فاخر / جبن كيري / فستق حلبي'
                  : 'مثال: لحم أنجوس طازج'
              }
              className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor="kds-mat-cat" className="font-bold text-gray-700 block mb-1">التصنيف</label>
              <input
                id="kds-mat-cat"
                type="text"
                list="kds-mat-cat-options"
                value={matCategory}
                onChange={(e) => setMatCategory(e.target.value)}
                className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
              />
              <datalist id="kds-mat-cat-options">
                {SWEETS_RAW_MATERIAL_CATEGORIES.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </div>
            <div>
              <label htmlFor="kds-mat-unit" className="font-bold text-gray-700 block mb-1">الوحدة *</label>
              <input
                id="kds-mat-unit"
                type="text"
                list="kds-mat-unit-options"
                required
                value={matUnit}
                onChange={(e) => setMatUnit(e.target.value)}
                placeholder="كجم / جم / لتر / علبة"
                className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
              />
              <datalist id="kds-mat-unit-options">
                <option value="كجم" />
                <option value="جم" />
                <option value="لتر" />
                <option value="مل" />
                <option value="علبة" />
                <option value="حبة" />
                <option value="كرتون" />
              </datalist>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div>
              <label htmlFor="kds-mat-stock" className="font-bold text-gray-700 block mb-1">الرصيد الحالي</label>
              <input
                id="kds-mat-stock"
                type="number"
                min="0"
                max="99999999"
                step="0.001"
                dir="ltr"
                readOnly={Boolean(editingMat)}
                value={matStock}
                onChange={(e) => setMatStock(e.target.value)}
                title={editingMat ? 'لتعديل الرصيد مع تسجيل حركة جرد استخدم زر التسوية' : undefined}
                className={`w-full h-9 px-2 border border-gray-200 rounded-xl font-extrabold ${
                  editingMat ? 'bg-gray-100 text-gray-500 cursor-not-allowed' : 'bg-stoneBg'
                }`}
              />
            </div>
            <div>
              <label htmlFor="kds-mat-min" className="font-bold text-gray-700 block mb-1">الحد الأدنى</label>
              <input
                id="kds-mat-min"
                type="number"
                min="0"
                max="99999999"
                step="0.001"
                dir="ltr"
                value={matMin}
                onChange={(e) => setMatMin(e.target.value)}
                className="w-full h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-bold"
              />
            </div>
            <div>
              <label htmlFor="kds-mat-cost" className="font-bold text-gray-700 block mb-1">التكلفة / وحدة</label>
              <input
                id="kds-mat-cost"
                type="number"
                min="0"
                max="999999999"
                step="any"
                dir="ltr"
                value={matCost}
                onChange={(e) => setMatCost(e.target.value)}
                className="w-full h-9 px-2 bg-stoneBg border border-gray-200 rounded-xl font-bold"
              />
            </div>
          </div>
          <div className="flex items-center gap-2 pt-2">
            <button type="submit" disabled={savingMat} className="btn btn-primary btn-md flex-1">
              {savingMat ? 'جاري الحفظ...' : '💾 حفظ المادة'}
            </button>
            <button type="button" onClick={() => setMatModalOpen(false)} className="btn btn-ghost btn-md">
              إلغاء
            </button>
          </div>
        </form>
      </Modal>

      {/* Stock Adjustment Modal */}
      <Modal
        open={Boolean(adjustMat) && canManageInventory}
        onClose={() => setAdjustMat(null)}
        title={`⚖️ تسوية رصيد: ${adjustMat?.name || ''}`}
        maxWidthClass="max-w-sm"
      >
        <form onSubmit={handleSaveAdjust} className="space-y-3 text-xs">
          <div>
            <label htmlFor="kds-adj-val" className="font-bold text-gray-700 block mb-1">
              الرصيد الفعلي الجديد ({adjustMat?.unit}) *
            </label>
            <input
              id="kds-adj-val"
              type="number"
              required
              min="0"
              max="99999999"
              step="0.001"
              dir="ltr"
              value={adjustVal}
              onChange={(e) => setAdjustVal(e.target.value)}
              className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl text-base font-extrabold text-forest"
            />
          </div>
          <div>
            <label htmlFor="kds-adj-note" className="font-bold text-gray-700 block mb-1">السبب (اختياري)</label>
            <input
              id="kds-adj-note"
              type="text"
              value={adjustNote}
              onChange={(e) => setAdjustNote(e.target.value)}
              placeholder="مثال: جرد نهاية اليوم / هالك"
              className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
            />
          </div>
          <div className="flex items-center gap-2">
            <button type="submit" disabled={savingAdjust} className="btn btn-primary btn-md flex-1">
              {savingAdjust ? 'جاري الحفظ...' : '✓ اعتماد التسوية'}
            </button>
            <button type="button" onClick={() => setAdjustMat(null)} className="btn btn-ghost btn-md">
              إلغاء
            </button>
          </div>
        </form>
      </Modal>

      {/* Linked Product + BOM Modal */}
      <ProductFormModal
        open={Boolean(editingProductId) && canManageCatalog}
        onClose={() => setEditingProductId(null)}
        product={products.find((p) => p.id === editingProductId) || null}
      />

      {/* Sticker Label Studio Modal */}
      <LabelStudioModal
        open={Boolean(labelStudioProduct)}
        onClose={() => setLabelStudioProduct(null)}
        tenant={activeTenant}
        product={labelStudioProduct}
      />

      {/* Full Stock Movements Archive Modal */}
      <Modal
        open={stockLogModalOpen}
        onClose={() => setStockLogModalOpen(false)}
        title={`📜 السجل الكامل لحركات المخزون (${stockMovements.length})`}
        maxWidthClass="max-w-2xl"
      >
        <div className="space-y-3 text-xs">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => {
                exportCsvFile(
                  `حركات-المخزون-${toLocalDateIso()}.csv`,
                  ['التاريخ', 'المادة الخام', 'الحركة', 'الرصيد بعد', 'الوحدة', 'المرجع', 'الموظف', 'ملاحظة'],
                  stockMovements.map((m) => [
                    formatDateTime(m.created_at),
                    m.material_name,
                    m.delta_qty,
                    m.balance_after,
                    m.unit,
                    m.ref_id,
                    m.actor_name,
                    m.note,
                  ])
                );
                showToast('✅ تم تصدير سجل حركات المخزون إلى CSV', 'forest');
              }}
              className="btn btn-soft btn-sm"
            >
              ⬇️ تصدير السجل CSV
            </button>
          </div>
          <div className="space-y-1.5 max-h-[60vh] overflow-y-auto">
            {stockMovements.map((mov) => (
              <div
                key={mov.id}
                className="flex flex-wrap items-center justify-between gap-2 bg-stoneBg rounded-xl px-3 py-2 border border-gray-200"
              >
                <div className="flex items-center gap-2">
                  <span
                    className={`font-mono font-extrabold ${
                      mov.delta_qty < 0 ? 'text-rose-600' : 'text-emerald-700'
                    }`}
                  >
                    {mov.delta_qty > 0 ? `+${mov.delta_qty}` : mov.delta_qty} {mov.unit}
                  </span>
                  <strong className="text-gray-900">{mov.material_name}</strong>
                  <span className="text-gray-500">{mov.note}</span>
                </div>
                <span className="text-[10px] text-gray-400">
                  {formatDateTime(mov.created_at)} • {mov.actor_name} • بعد: {mov.balance_after}
                </span>
              </div>
            ))}
          </div>
        </div>
      </Modal>

      {/* Add Inventory Batch (FEFO) Modal with Unit Converter */}
      <Modal
        open={batchModalOpen && canManageInventory}
        onClose={() => setBatchModalOpen(false)}
        title="⏳ تسجيل دفعة صلاحية جديدة (FEFO)"
        subtitle="مع محوّل وحدات الشراء التلقائي (شوال / كرتون / كيلو ← جرام أو مل)"
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleSaveBatch} className="space-y-3 text-xs">
          <div>
            <label htmlFor="batch-mat-sel" className="block font-bold text-gray-700 mb-1">
              المادة الخام *
            </label>
            <select
              id="batch-mat-sel"
              required
              value={batchMaterialId}
              onChange={(e) => {
                setBatchMaterialId(e.target.value);
                const mat = rawMaterials.find((m) => m.id === e.target.value);
                if (mat) setBatchUnitCost(String(mat.unit_cost));
              }}
              className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl font-bold"
            >
              {rawMaterials.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} (الوحدة الأساسية: {m.unit})
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label htmlFor="batch-code-inp" className="block font-bold text-gray-700 mb-1">
                كود الدفعة / اللوت
              </label>
              <input
                id="batch-code-inp"
                type="text"
                dir="ltr"
                required
                value={batchCode}
                onChange={(e) => setBatchCode(e.target.value)}
                className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono font-bold"
              />
            </div>
            <div>
              <label htmlFor="batch-cost-inp" className="block font-bold text-gray-700 mb-1">
                تكلفة الوحدة الأساسية
              </label>
              <input
                id="batch-cost-inp"
                type="number"
                step="any"
                min="0"
                dir="ltr"
                value={batchUnitCost}
                onChange={(e) => setBatchUnitCost(e.target.value)}
                className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono font-bold"
              />
            </div>
          </div>

          <div className="bg-amber-50/70 border border-amber-200 rounded-2xl p-3 space-y-2">
            <p className="font-extrabold text-amber-950">🔄 محوّل وحدات الشراء (NexoPOS Unit Converter)</p>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="batch-pack-qty" className="block font-bold text-gray-700 mb-1">
                  الكمية المشتراة
                </label>
                <input
                  id="batch-pack-qty"
                  type="number"
                  step="any"
                  min="0.001"
                  required
                  dir="ltr"
                  value={batchPackQty}
                  onChange={(e) => setBatchPackQty(e.target.value)}
                  className="w-full h-9 px-3 bg-white border border-amber-300 rounded-xl font-mono font-bold"
                />
              </div>
              <div>
                <label htmlFor="batch-unit-preset" className="block font-bold text-gray-700 mb-1">
                  التحويل للوحدة الأساسية
                </label>
                <select
                  id="batch-unit-preset"
                  value={batchUnitPresetId}
                  onChange={(e) => setBatchUnitPresetId(e.target.value)}
                  className="w-full h-9 px-2 bg-white border border-amber-300 rounded-xl font-bold text-[11px]"
                >
                  <option value="none">نفس وحدة المخزون (×1)</option>
                  {UNIT_CONVERSION_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <p className="text-[11px] font-extrabold text-forest">
              ✓ الكمية النهائية المضافة للدفعة:{' '}
              <strong>
                {computedBatchQty}{' '}
                {rawMaterials.find((m) => m.id === batchMaterialId)?.unit || ''}
              </strong>
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label htmlFor="batch-mfg-date" className="block font-bold text-gray-700 mb-1">
                تاريخ الإنتاج / التوريد
              </label>
              <input
                id="batch-mfg-date"
                type="date"
                dir="ltr"
                value={batchMfgDate}
                onChange={(e) => setBatchMfgDate(e.target.value)}
                className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono"
              />
            </div>
            <div>
              <label htmlFor="batch-exp-date" className="block font-bold text-gray-700 mb-1">
                تاريخ انتهاء الصلاحية *
              </label>
              <input
                id="batch-exp-date"
                type="date"
                dir="ltr"
                required
                value={batchExpiryDate}
                onChange={(e) => setBatchExpiryDate(e.target.value)}
                className="w-full h-10 px-3 bg-stoneBg border border-gray-200 rounded-xl font-mono font-bold"
              />
            </div>
          </div>

          <div>
            <label htmlFor="batch-notes-inp" className="block font-bold text-gray-700 mb-1">
              ملاحظات (اسم المورد / مكان التخزين)
            </label>
            <input
              id="batch-notes-inp"
              type="text"
              value={batchNotes}
              onChange={(e) => setBatchNotes(e.target.value)}
              placeholder="مثال: ثلاجة القشطة رقم 1"
              className="w-full h-9 px-3 bg-stoneBg border border-gray-200 rounded-xl"
            />
          </div>

          <label className="flex items-center gap-2 bg-stoneBg rounded-xl p-2.5 border border-gray-200 cursor-pointer font-bold text-gray-700">
            <input name="kds_inventory_page_checkbox_3"
              type="checkbox"
              checked={batchAlsoIncreaseStock}
              onChange={(e) => setBatchAlsoIncreaseStock(e.target.checked)}
              className="w-4 h-4 accent-forest rounded"
            />
            <span>إضافة كمية الدفعة تلقائياً إلى رصيد المادة الخام بالمخزون</span>
          </label>

          <button type="submit" disabled={savingBatch} className="btn btn-primary btn-md w-full">
            {savingBatch ? '⏳ جاري الحفظ...' : '💾 حفظ الدفعة في سجل الصلاحية'}
          </button>
        </form>
      </Modal>

      {/* Offscreen Printable KOT for KDS cards */}
      {printingTicket && (
        <PrintableKitchenTicket
          order={{
            id: printingTicket.order_id || printingTicket.id,
            client_event_id: printingTicket.id,
            tenant_id: printingTicket.tenant_id,
            branch_id: printingTicket.branch_id,
            shift_id: '',
            invoice_number: printingTicket.invoice_number,
            pager_number: printingTicket.pager_number,
            source: 'POS',
            order_type: printingTicket.order_type,
            sale_info: { channel_name: printingTicket.channel },
            table_number: printingTicket.table_number,
            customer_name: orders.find((o) => o.id === printingTicket.order_id)?.customer_name || '',
            customer_phone: orders.find((o) => o.id === printingTicket.order_id)?.customer_phone || '',
            notes: printingTicket.notes,
            items: printingTicket.items,
            subtotal: 0,
            discount_amount: 0,
            coupon_code: null,
            loyalty_points_redeemed: 0,
            vat_amount: 0,
            total: 0,
            total_cost: 0,
            payment_method: 'cash',
            cash_paid: 0,
            card_paid: 0,
            cash_received: 0,
            cash_change: 0,
            cashier_staff_id: '',
            cashier_name: '',
            zatca_icv: 0,
            zatca_uuid: '',
            zatca_hash: '',
            zatca_pih: '',
            zatca_status: 'reported',
            zatca_xml: '',
            created_at: printingTicket.created_at,
          }}
          langMode={langMode}
        />
      )}
    </div>
  );
}

export default KdsInventoryPage;
