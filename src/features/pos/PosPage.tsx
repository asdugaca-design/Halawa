import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CASH_DENOMINATIONS_BY_CURRENCY,
  DEFAULT_SUPPORT_WHATSAPP,
  type DisplayLangMode,
} from '../../contracts/constants';
import type { CreditNote, KdsTicket, Order, OrderItem, Product, QrPendingOrder, TableTab } from '../../contracts/types';
import { db, writeWithOutbox } from '../../db/dexie';
import {
  countCustomerCustomPrices,
  resolveCustomerProductPrice,
} from '../../services/b2bDistribution';
import { smartTranslateFoodPhraseEn, uiLabel } from '../../services/bilingual';
import {
  getTenantDaysUntilExpiry,
  hasStaffPermission,
  hasSubscriptionFeature,
  isTenantSuspendedOrExpired,
} from '../../services/entitlements';
import {
  getCustomerLoyaltyTier,
  normalizePhoneForWhatsApp,
  toLocalDateIso,
  triggerElementPrint,
} from '../../services/formatters';
import {
  calculateMaxProduciblePortions,
  computeCashChange,
  computeCouponDiscountAmount,
  computeOrderTotals,
  computeShiftMetrics,
  formatMoney,
  getCurrencyInfo,
  getOrderReturnSummary,
  normalizeQty,
  roundMoney,
} from '../../services/mathEngine';
import { getStampsConfig, isFeatureOn, type PosView } from '../../services/appPrefs';
import { getActiveChannel } from '../../services/channels';
import { getSizes, needsChoice, visibleModifiers } from '../../services/itemOptions';
import { computeStamps } from '../../services/stamps';
import { ChannelPicker } from './ChannelPicker';
import { StampsBar } from './StampsBar';
import { useViewLevel, useWords } from '../../stores/viewLevel';
import { useAuthStore } from '../../stores/authStore';
import { useCatalogStore } from '../../stores/catalogStore';
import { useFinanceStore } from '../../stores/financeStore';
import { selectActiveOpenShift, useOpsStore } from '../../stores/opsStore';
import { computeCustomerBalanceSummary } from '../../services/creditLedger';
import { subscribeTenantOpsRealtime } from '../../services/realtime';
import { playPagerChime } from '../../services/sound';
import {
  isAutoPrintPrepEnabled,
  isSweetsOrBakeryBusiness,
  isTablesDisabledForTenant,
} from '../../services/sweetsMode';
import { summarizePreOrders } from '../../services/workshopOps';
import {
  computeTableTabSubtotal,
  computeUnsentDeltaItems,
  normalizeTableNumber,
} from '../../services/tableTabHelpers';
import { usePosStore } from '../../stores/posStore';
import { useUiStore } from '../../stores/uiStore';
import { SupervisorPinModal } from '../auth/SupervisorPinModal';
import { CashMovementModal } from '../shifts-returns-staff/CashMovementModal';
import { CloseShiftModal } from '../shifts-returns-staff/CloseShiftModal';
import { CreditNoteModal } from '../shifts-returns-staff/CreditNoteModal';
import { OpenShiftModal } from '../shifts-returns-staff/OpenShiftModal';
import { ReturnModal } from '../shifts-returns-staff/ReturnModal';
import {
  connectDigitalScale,
  disconnectDigitalScale,
  isDigitalScaleWebSerialSupported,
  type ScaleReading,
} from '../../services/digitalScale';
import { matchProductFromBarcodeOrScale } from '../../services/scaleBarcode';
import { suggestCashTenders } from '../../services/cashTender';
import { isChargingVatWithoutValidNumber } from '../../services/saudiCompliance';
import {
  buildInvoiceWhatsAppMessage,
  getTenantWhatsAppConfig,
  sendWhatsAppMessage,
} from '../../services/whatsappAutomation';
import { HeldOrdersModal } from './HeldOrdersModal';
import { BarcodeCameraScannerModal } from './BarcodeCameraScannerModal';
import { PreCheckModal } from './PreCheckModal';
import { ProductCustomizationModal } from './ProductCustomizationModal';
import { QuickAvailabilityModal } from './QuickAvailabilityModal';
import { QuickItemModal } from './QuickItemModal';
import { PrintableKitchenTicket, ReceiptModal } from './ReceiptModal';
import { ShortcutsModal } from './ShortcutsModal';
import { SplitTableTabModal } from './SplitTableTabModal';
import { TablePickerModal } from './TablePickerModal';

/** Arabic name first with English on its own smaller line, so neither one gets cut mid-word. */
function ItemName({
  nameAr,
  nameEn,
  mode,
  prefix,
  wrap = false,
}: {
  nameAr: string;
  nameEn?: string;
  mode: DisplayLangMode;
  prefix?: string;
  wrap?: boolean;
}) {
  const both = mode === 'both';
  const english = both ? uiLabel(nameAr, nameEn || '', 'en') : '';
  const primary = both ? nameAr : uiLabel(nameAr, nameEn || '', mode);
  return (
    <>
      <p
        className={`text-sm font-extrabold text-gray-900 leading-snug ${wrap ? 'line-clamp-2' : 'truncate'}`}
        title={primary}
      >
        {prefix ? `${prefix} ` : ''}
        {primary}
      </p>
      {english && english !== nameAr && (
        <p dir="ltr" className="text-[11px] font-semibold text-gray-600 leading-snug truncate text-right" title={english}>
          {english}
        </p>
      )}
    </>
  );
}

export function PosPage() {
  const activeTenant = useAuthStore((s) => s.activeTenant);
  const activeBranch = useAuthStore((s) => s.activeBranch);
  const activeStaff = useAuthStore((s) => s.activeStaff);
  const planMatrix = useAuthStore((s) => s.planMatrix);
  const isSuperAdmin = useAuthStore((s) => s.isSuperAdmin);
  const posLocked = useAuthStore((s) => s.posLocked);
  const superAdminConfig = useAuthStore((s) => s.superAdminConfig);
  const setPosLocked = useAuthStore((s) => s.setPosLocked);
  const openFeatureLockedModal = useAuthStore((s) => s.openFeatureLockedModal);
  const recordAuditEvent = useAuthStore((s) => s.recordAuditEvent);
  const reloadPlanMatrixAndTenants = useAuthStore((s) => s.reloadPlanMatrixAndTenants);

  const categories = useCatalogStore((s) => s.categories);
  const products = useCatalogStore((s) => s.products);
  const rawMaterials = useCatalogStore((s) => s.rawMaterials);
  const productRecipes = useCatalogStore((s) => s.productRecipes);
  const coupons = useCatalogStore((s) => s.coupons);
  const customers = useCatalogStore((s) => s.customers);
  const loadCatalog = useCatalogStore((s) => s.loadCatalog);
  const customerPayments = useFinanceStore((s) => s.customerPayments);
  const preOrders = useFinanceStore((s) => s.preOrders);
  const loadFinance = useFinanceStore((s) => s.loadFinance);
  const toggleProductAvailability = useCatalogStore((s) => s.toggleProductAvailability);
  const validateCouponCode = useCatalogStore((s) => s.validateCouponCode);
  const findCustomerByPhone = useCatalogStore((s) => s.findCustomerByPhone);

  const shifts = useOpsStore((s) => s.shifts);
  const orders = useOpsStore((s) => s.orders);
  const creditNotes = useOpsStore((s) => s.creditNotes);
  const qrPendingOrders = useOpsStore((s) => s.qrPendingOrders);
  const kdsTickets = useOpsStore((s) => s.kdsTickets);
  const waiterCalls = useOpsStore((s) => s.waiterCalls);
  const heldOrders = useOpsStore((s) => s.heldOrders);
  const tableTabs = useOpsStore((s) => s.tableTabs);
  const opsLoadedKey = useOpsStore((s) => s.loadedKey);
  const loadOps = useOpsStore((s) => s.loadOps);
  const openShift = useOpsStore((s) => s.openShift);
  const addCashMovement = useOpsStore((s) => s.addCashMovement);
  const closeShift = useOpsStore((s) => s.closeShift);
  const holdOrder = useOpsStore((s) => s.holdOrder);
  const removeHeldOrder = useOpsStore((s) => s.removeHeldOrder);
  const sendRoundToTableTab = useOpsStore((s) => s.sendRoundToTableTab);
  const transferTableTab = useOpsStore((s) => s.transferTableTab);
  const mergeTableTabs = useOpsStore((s) => s.mergeTableTabs);
  const splitTableTab = useOpsStore((s) => s.splitTableTab);
  const voidTableTab = useOpsStore((s) => s.voidTableTab);
  const mergeQrOrderIntoTableTab = useOpsStore((s) => s.mergeQrOrderIntoTableTab);
  const rejectQrPendingOrder = useOpsStore((s) => s.rejectQrPendingOrder);
  const advanceKdsTicketStatus = useOpsStore((s) => s.advanceKdsTicketStatus);
  const ringPagerForOrder = useOpsStore((s) => s.ringPagerForOrder);
  const resolveWaiterCall = useOpsStore((s) => s.resolveWaiterCall);
  const submitCreditNote = useOpsStore((s) => s.submitCreditNote);

  const cart = usePosStore((s) => s.cart);
  const orderType = usePosStore((s) => s.orderType);
  const channel = usePosStore((s) => s.channel);
  const setChannel = usePosStore((s) => s.setChannel);
  const useFreeItem = usePosStore((s) => s.useFreeItem);
  const setUseFreeItem = usePosStore((s) => s.setUseFreeItem);
  const tableNumber = usePosStore((s) => s.tableNumber);
  const guestsCount = usePosStore((s) => s.guestsCount);
  const selectedCustomerId = usePosStore((s) => s.selectedCustomerId);
  const selectedCustomerCustomPrices = usePosStore((s) => s.selectedCustomerCustomPrices);
  const pricingTier = usePosStore((s) => s.pricingTier);
  const customerName = usePosStore((s) => s.customerName);
  const customerPhone = usePosStore((s) => s.customerPhone);
  const notes = usePosStore((s) => s.notes);
  const paymentMethod = usePosStore((s) => s.paymentMethod);
  const cashPaid = usePosStore((s) => s.cashPaid);
  const cardPaid = usePosStore((s) => s.cardPaid);
  const creditDownPayment = usePosStore((s) => s.creditDownPayment);
  const creditDownMethod = usePosStore((s) => s.creditDownMethod);
  const creditDueDate = usePosStore((s) => s.creditDueDate);
  const cashReceived = usePosStore((s) => s.cashReceived);
  const discountMode = usePosStore((s) => s.discountMode);
  const discountInput = usePosStore((s) => s.discountInput);
  const appliedCoupon = usePosStore((s) => s.appliedCoupon);
  const pendingLoyaltyPoints = usePosStore((s) => s.pendingLoyaltyPoints);
  const activeQrSourceId = usePosStore((s) => s.activeQrSourceId);
  const activeTableTabId = usePosStore((s) => s.activeTableTabId);
  const activeTableTabSentQty = usePosStore((s) => s.activeTableTabSentQty);
  const activeTableTabUpdatedAt = usePosStore((s) => s.activeTableTabUpdatedAt);
  const isSubmittingSale = usePosStore((s) => s.isSubmittingSale);
  const lastReceiptOrder = usePosStore((s) => s.lastReceiptOrder);
  const lastClearedCart = usePosStore((s) => s.lastClearedCart);

  const addProductToCart = usePosStore((s) => s.addProductToCart);
  const updateItemQty = usePosStore((s) => s.updateItemQty);
  const setItemExactQty = usePosStore((s) => s.setItemExactQty);
  const removeItem = usePosStore((s) => s.removeItem);
  const applyCustomizedItemEdit = usePosStore((s) => s.applyCustomizedItemEdit);
  const clearCart = usePosStore((s) => s.clearCart);
  const syncScope = usePosStore((s) => s.syncScope);
  const undoClearCart = usePosStore((s) => s.undoClearCart);
  const saveDraftCart = usePosStore((s) => s.saveDraftCart);
  const loadHeldOrder = usePosStore((s) => s.loadHeldOrder);
  const loadTableTab = usePosStore((s) => s.loadTableTab);
  const loadQrPendingOrder = usePosStore((s) => s.loadQrPendingOrder);
  const setOrderType = usePosStore((s) => s.setOrderType);
  const setTableNumber = usePosStore((s) => s.setTableNumber);
  const setGuestsCount = usePosStore((s) => s.setGuestsCount);
  const setCustomerName = usePosStore((s) => s.setCustomerName);
  const setCustomerPhone = usePosStore((s) => s.setCustomerPhone);
  const selectCustomerForOrder = usePosStore((s) => s.selectCustomerForOrder);
  const setPricingTier = usePosStore((s) => s.setPricingTier);
  const setCreditDownPayment = usePosStore((s) => s.setCreditDownPayment);
  const setCreditDownMethod = usePosStore((s) => s.setCreditDownMethod);
  const setCreditDueDate = usePosStore((s) => s.setCreditDueDate);
  const setNotes = usePosStore((s) => s.setNotes);
  const setPaymentMethod = usePosStore((s) => s.setPaymentMethod);
  const setSplitCash = usePosStore((s) => s.setSplitCash);
  const setSplitCard = usePosStore((s) => s.setSplitCard);
  const setCashReceived = usePosStore((s) => s.setCashReceived);
  const setDiscountMode = usePosStore((s) => s.setDiscountMode);
  const setDiscountInput = usePosStore((s) => s.setDiscountInput);
  const applyCoupon = usePosStore((s) => s.applyCoupon);
  const clearCoupon = usePosStore((s) => s.clearCoupon);
  const setPendingLoyaltyPoints = usePosStore((s) => s.setPendingLoyaltyPoints);
  const completeSale = usePosStore((s) => s.completeSale);

  const showToast = useUiStore((s) => s.showToast);
  const openConfirm = useUiStore((s) => s.openConfirm);

  const [selectedCatId, setSelectedCatId] = useState('ALL');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [langMode, setLangMode] = useState<DisplayLangMode>('both');

  // UI toggles inside Checkout Panel
  const [shiftPopoverOpen, setShiftPopoverOpen] = useState(false);
  const [extraDetailsOpen, setExtraDetailsOpen] = useState(false);
  const [discountBarOpen, setDiscountBarOpen] = useState(false);
  const [couponInput, setCouponInput] = useState('');
  const [authorizedDiscount, setAuthorizedDiscount] = useState<{
    mode: 'fixed' | 'percent';
    value: number;
  } | null>(null);
  const [pendingDiscountPinAction, setPendingDiscountPinAction] = useState<(() => void) | null>(null);
  const [returnAuthorizedBySupOrderId, setReturnAuthorizedBySupOrderId] = useState<string | null>(null);

  // Modals state
  const [custModalProduct, setCustModalProduct] = useState<Product | null>(null);
  const [custModalCartItem, setCustModalCartItem] = useState<OrderItem | null>(null);
  const [tablePickerOpen, setTablePickerOpen] = useState(false);
  const [quickItemOpen, setQuickItemOpen] = useState(false);
  const [quickAvailOpen, setQuickAvailOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [heldModalOpen, setHeldModalOpen] = useState(false);
  const [openShiftOpen, setOpenShiftOpen] = useState(false);
  const [cashMoveOpen, setCashMoveOpen] = useState(false);
  const [closeShiftOpen, setCloseShiftOpen] = useState(false);
  const [receiptModalOrder, setReceiptModalOrder] = useState<Order | null>(null);
  const [returnTargetOrder, setReturnTargetOrder] = useState<Order | null>(null);
  const [pendingSupReturnOrder, setPendingSupReturnOrder] = useState<Order | null>(null);
  const [previewCreditNote, setPreviewCreditNote] = useState<CreditNote | null>(null);
  const [preCheckTab, setPreCheckTab] = useState<TableTab | null>(null);
  const [splitTargetTab, setSplitTargetTab] = useState<TableTab | null>(null);
  const [lastSentKdsTicket, setLastSentKdsTicket] = useState<KdsTicket | null>(null);
  const [isSendingToKitchen, setIsSendingToKitchen] = useState(false);
  const [pendingVoidTabPinTarget, setPendingVoidTabPinTarget] = useState<TableTab | null>(null);
  const [cameraScannerOpen, setCameraScannerOpen] = useState(false);
  const [scaleBarOpen, setScaleBarOpen] = useState(false);
  const [scaleLabel, setScaleLabel] = useState('');
  const [scaleReading, setScaleReading] = useState<ScaleReading | null>(null);
  const [scaleBusy, setScaleBusy] = useState(false);
  const [manualWeightKg, setManualWeightKg] = useState('');
  const [toolsOpen, setToolsOpen] = useState(false);
  const [cartMoreOpen, setCartMoreOpen] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const [cartPanelEl, setCartPanelEl] = useState<HTMLDivElement | null>(null);
  const cartScrollRef = useRef<HTMLDivElement>(null);
  const prevCartCountRef = useRef(0);

  // Desktop: size the cart to the space left on screen so the total and pay button never fall below the fold
  useLayoutEffect(() => {
    if (!cartPanelEl) return;
    const desktop = window.matchMedia('(min-width: 1024px)');
    const fit = () => {
      if (!desktop.matches) {
        cartPanelEl.style.maxHeight = '';
        return;
      }
      const top = Math.max(80, cartPanelEl.getBoundingClientRect().top);
      cartPanelEl.style.maxHeight = `${Math.max(420, window.innerHeight - top - 12)}px`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(document.body);
    window.addEventListener('scroll', fit, { passive: true });
    window.addEventListener('resize', fit);
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', fit);
      window.removeEventListener('resize', fit);
    };
  }, [cartPanelEl]);

  // Keep the item that was just added in view inside the scrolling cart
  useEffect(() => {
    const grew = cart.length > prevCartCountRef.current;
    prevCartCountRef.current = cart.length;
    const box = cartScrollRef.current;
    if (!grew || !box) return;
    const rows = box.querySelectorAll<HTMLElement>('[data-cart-row]');
    const last = rows[rows.length - 1];
    if (!last) return;
    const overflow = last.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom;
    if (overflow > 0) box.scrollTop += overflow + 8;
  }, [cart.length]);

  // Bring the customer / discount panel into view when it opens
  useEffect(() => {
    const box = cartScrollRef.current;
    if (!box || (!extraDetailsOpen && !discountBarOpen)) return;
    box.scrollTop = box.scrollHeight;
  }, [extraDetailsOpen, discountBarOpen]);
  const shiftPopoverRef = useRef<HTMLDivElement>(null);
  const holdingRef = useRef(false);
  const catalogLoadedTenantRef = useRef<string>('');
  const activeBranchIdRef = useRef<string | null>(activeBranch?.id ?? null);
  activeBranchIdRef.current = activeBranch?.id ?? null;
  const soundEnabledRef = useRef<boolean>(activeTenant?.sound_enabled ?? true);
  soundEnabledRef.current = activeTenant?.sound_enabled ?? true;

  // Reset supervisor discount/refund grants & open modals whenever staff, branch, tenant, or POS lock changes
  useEffect(() => {
    setAuthorizedDiscount(null);
    setPendingDiscountPinAction(null);
    setReturnAuthorizedBySupOrderId(null);
    setShiftPopoverOpen(false);
    setCustModalProduct(null);
    setCustModalCartItem(null);
    setTablePickerOpen(false);
    setQuickItemOpen(false);
    setQuickAvailOpen(false);
    setShortcutsOpen(false);
    setHeldModalOpen(false);
    setOpenShiftOpen(false);
    setCashMoveOpen(false);
    setCloseShiftOpen(false);
    setReceiptModalOrder(null);
    setReturnTargetOrder(null);
    setPendingSupReturnOrder(null);
    setPreviewCreditNote(null);
    setPreCheckTab(null);
    setSplitTargetTab(null);
    setLastSentKdsTicket(null);
    setPendingVoidTabPinTarget(null);
  }, [activeTenant?.id, activeBranch?.id, activeStaff?.id, posLocked]);

  useEffect(() => {
    if (!activeTenant) return;
    const switchedBranchOrTenant = syncScope(
      activeTenant.id,
      activeBranch?.id ?? null,
      getCurrencyInfo(activeTenant.currency_code).decimals
    );

    setLangMode(activeTenant.pos_lang_mode || 'both');
    if (switchedBranchOrTenant) {
      setSelectedCatId('ALL');
      setSearchInput('');
      setDebouncedQuery('');
      setCouponInput('');
    }
    catalogLoadedTenantRef.current = '';
    void loadCatalog(activeTenant.id, activeBranch?.id ?? null).then(() => {
      catalogLoadedTenantRef.current = activeTenant.id;
    });
    void loadOps(activeTenant.id, activeBranch?.id ?? null);
    void loadFinance(activeTenant.id, activeBranch?.id ?? null);
  }, [activeTenant?.id, activeBranch?.id, syncScope, loadCatalog, loadOps, loadFinance]);

  // Keep appliedCoupon in sync with live catalog coupons (prevents stale totals / silent overcharge on deletion/expiry)
  useEffect(() => {
    if (!appliedCoupon || !activeTenant) return;
    if (catalogLoadedTenantRef.current !== activeTenant.id) return;
    const todayIso = toLocalDateIso();
    const live = coupons.find((c) => c.id === appliedCoupon.id && c.tenant_id === activeTenant.id);
    if (!live || !live.active || (live.expires_at && live.expires_at < todayIso)) {
      clearCoupon();
      setCouponInput('');
      showToast('⚠️ تمت إزالة كود الخصم من السلة لانتهاء صلاحيته أو إيقافه', 'amber');
    }
  }, [appliedCoupon, activeTenant?.id, coupons, clearCoupon, showToast]);

  useEffect(() => {
    if (activeTenant) {
      saveDraftCart(activeTenant.id, activeBranch?.id ?? null);
    }
  }, [
    activeTenant?.id,
    activeBranch?.id,
    cart,
    orderType,
    channel,
    useFreeItem,
    tableNumber,
    guestsCount,
    customerName,
    customerPhone,
    notes,
    discountMode,
    discountInput,
    appliedCoupon,
    pendingLoyaltyPoints,
    activeQrSourceId,
    activeTableTabId,
    activeTableTabSentQty,
    activeTableTabUpdatedAt,
    saveDraftCart,
  ]);

  useEffect(() => {
    if (!activeTenant) return;
    return subscribeTenantOpsRealtime({
      tenantId: activeTenant.id,
      onSyncEvent: (tbl, meta) => {
        if (
          tbl === 'qr_pending_orders' ||
          tbl === 'waiter_calls' ||
          tbl === 'kds_tickets' ||
          tbl === 'table_tabs'
        ) {
          const branchId = activeBranchIdRef.current;
          void loadOps(activeTenant.id, branchId);
          // Chime strictly on genuine INSERT for the current branch (never on local accept/reject/resolve echoes)
          if (
            (tbl === 'qr_pending_orders' || tbl === 'waiter_calls') &&
            meta?.eventType === 'INSERT' &&
            (!branchId || !meta.branchId || meta.branchId === branchId)
          ) {
            playPagerChime(soundEnabledRef.current);
          }
        }
      },
    });
  }, [activeTenant?.id, loadOps]);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(searchInput.trim().toLowerCase()), 150);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (shiftPopoverRef.current && !shiftPopoverRef.current.contains(e.target as Node)) {
        setShiftPopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  // Auto-clean cart if an active Open Table Tab was closed/voided remotely on another device
  useEffect(() => {
    if (!activeTableTabId || !activeTenant) return;
    const expectedOpsKey = `${activeTenant.id}:${activeBranch?.id ?? 'all'}`;
    if (opsLoadedKey !== expectedOpsKey) return;
    if (tableTabs.some((t) => t.id === activeTableTabId)) return;
    let cancelled = false;
    void db.table_tabs.get(activeTableTabId).then((row) => {
      if (cancelled) return;
      if (!row || row.status !== 'open' || row.tenant_id !== activeTenant.id) {
        if (usePosStore.getState().activeTableTabId === activeTableTabId) {
          clearCart(true);
          setAuthorizedDiscount(null);
          setCouponInput('');
          showToast(
            'ℹ️ تم إغلاق أو سداد حساب هذه الطاولة من جهاز آخر — تم تنظيف السلة تلقائياً.',
            'amber'
          );
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeTableTabId, tableTabs, opsLoadedKey, activeTenant?.id, activeBranch?.id, clearCart, showToast]);

  const activeOpenShift = useMemo(
    () => selectActiveOpenShift(shifts, activeBranch?.id ?? null),
    [shifts, activeBranch?.id]
  );

  const qrOrderLabel = (qr: QrPendingOrder) =>
    tablesDisabled || qr.table_number === 'سفري'
      ? `🛍️ طلب${qr.pager_number ? ` #${qr.pager_number}` : ''}${qr.customer_name ? ` — ${qr.customer_name}` : ''}`
      : `🍽️ طاولة ${qr.table_number || '1'}`;

  const duePreOrdersBadgeCount = useMemo(() => {
    const s = summarizePreOrders(preOrders, toLocalDateIso());
    return s.overdueCount + s.dueTodayCount + s.dueTomorrowCount;
  }, [preOrders]);

  const activeCategories = useMemo(
    () => categories.filter((c) => c.active),
    [categories]
  );

  const popularProductIds = useMemo(() => {
    const qtyMap = new Map<string, number>();
    // Newest first: what sells now matters, and old years of invoices would only slow the screen
    for (const o of orders.slice(0, 1000)) {
      for (const it of o.items || []) {
        qtyMap.set(it.product_id, (qtyMap.get(it.product_id) || 0) + (it.qty || 0));
      }
    }
    const sorted = Array.from(qtyMap.entries())
      .filter(([, q]) => q > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([id]) => id);
    if (sorted.length > 0) return new Set(sorted);
    return new Set(products.filter((p) => p.available).slice(0, 8).map((p) => p.id));
  }, [orders, products]);

  const filteredProducts = useMemo(() => {
    return products.filter((p) => {
      if (selectedCatId === 'POPULAR') {
        if (!popularProductIds.has(p.id)) return false;
      } else if (selectedCatId !== 'ALL' && p.category_id !== selectedCatId) {
        return false;
      }
      if (!debouncedQuery) return true;
      const haystack = `${p.name_ar} ${p.name_en} ${p.barcode}`.toLowerCase();
      return haystack.includes(debouncedQuery);
    });
  }, [products, selectedCatId, popularProductIds, debouncedQuery]);

  const tablesDisabled = isTablesDisabledForTenant(activeTenant);
  const { view: posView, simple: simpleView, choose: chooseLevel } = useViewLevel();
  const w = useWords();
  const showTools = !simpleView || toolsOpen;
  const showCartMore = !simpleView || cartMoreOpen;
  const choosePosView = (view: PosView) => {
    chooseLevel(view);
    setToolsOpen(false);
    setCartMoreOpen(false);
  };
  const isSweetsShop = isSweetsOrBakeryBusiness(activeTenant);
  const autoPrintPrep = isAutoPrintPrepEnabled(activeTenant);

  // Enforce takeaway/direct counter mode when tenant has tables disabled (e.g. sweets shop)
  useEffect(() => {
    if (tablesDisabled && orderType === 'dine_in' && !activeTableTabId) {
      setOrderType('takeaway');
    }
  }, [tablesDisabled, orderType, activeTableTabId, setOrderType]);

  const readyTickets = useMemo(
    () => kdsTickets.filter((k) => k.status === 'ready'),
    [kdsTickets]
  );

  const inProgressPrepTickets = useMemo(
    () => kdsTickets.filter((k) => k.status === 'pending' || k.status === 'preparing'),
    [kdsTickets]
  );

  const activeTableTab = useMemo(
    () => (activeTableTabId ? tableTabs.find((t) => t.id === activeTableTabId) ?? null : null),
    [activeTableTabId, tableTabs]
  );

  const selectedTableOpenTab = useMemo(() => {
    if (orderType !== 'dine_in') return null;
    const norm = normalizeTableNumber(tableNumber);
    return tableTabs.find((t) => normalizeTableNumber(t.table_number) === norm) ?? null;
  }, [orderType, tableNumber, tableTabs]);

  const unsentDeltaCount = useMemo(() => {
    if (!activeTableTab) {
      return cart.reduce((s, i) => s + i.qty, 0);
    }
    return computeUnsentDeltaItems(cart, activeTableTabSentQty).reduce((s, i) => s + i.qty, 0);
  }, [activeTableTab, activeTableTabSentQty, cart]);

  const isActiveTabStale = Boolean(
    activeTableTab &&
      activeTableTabUpdatedAt &&
      activeTableTab.updated_at !== activeTableTabUpdatedAt
  );

  const currencyInfo = getCurrencyInfo(activeTenant?.currency_code || 'SAR');
  const dec = currencyInfo.decimals;
  const currencySymbol = activeTenant?.currency_symbol || currencyInfo.symbol;

  const rawSubtotal = useMemo(
    () =>
      roundMoney(
        cart.reduce((s, i) => s + roundMoney(i.unit_price * i.qty, dec), 0),
        dec
      ),
    [cart, dec]
  );

  const couponDiscount = useMemo(
    () => computeCouponDiscountAmount(appliedCoupon, rawSubtotal, dec),
    [appliedCoupon, rawSubtotal, dec]
  );

  const matchedCustomer = useMemo(
    () => findCustomerByPhone(customerPhone),
    [customerPhone, customers, findCustomerByPhone]
  );

  const stampsConfig = useMemo(() => getStampsConfig(activeTenant), [activeTenant]);
  const stamps = useMemo(
    () =>
      computeStamps({
        config: stampsConfig,
        items: cart,
        products,
        saved: Number(matchedCustomer?.stamps) || 0,
        useFree: useFreeItem && customerPhone.trim() !== '',
        decimals: dec,
      }),
    [stampsConfig, cart, products, matchedCustomer?.stamps, useFreeItem, customerPhone, dec]
  );

  // Mirror posStore integer-point clamping so displayed grandTotal matches charged grandTotal exactly
  const effectiveLoyaltyPoints = useMemo(() => {
    if (pendingLoyaltyPoints <= 0) return 0;
    const manualDisc =
      discountMode === 'percent'
        ? roundMoney(rawSubtotal * (Math.min(100, Math.max(0, discountInput)) / 100), dec)
        : roundMoney(Math.max(0, discountInput), dec);
    const remainingBeforeLoyalty = Math.max(
      0,
      roundMoney(rawSubtotal - manualDisc - couponDiscount - stamps.discount, dec)
    );
    const maxPtsForSubtotal = Math.floor(roundMoney(remainingBeforeLoyalty * 2, 4));
    const maxCustomerPts = Math.max(0, matchedCustomer?.loyalty_points || 0);
    return Math.min(pendingLoyaltyPoints, maxCustomerPts, maxPtsForSubtotal);
  }, [pendingLoyaltyPoints, discountMode, discountInput, rawSubtotal, couponDiscount, stamps.discount, matchedCustomer?.loyalty_points, dec]);

  const loyaltyDiscount = useMemo(
    () => roundMoney(effectiveLoyaltyPoints * 0.5, dec),
    [effectiveLoyaltyPoints, dec]
  );

  const totals = useMemo(() => {
    return computeOrderTotals({
      items: cart,
      discountMode,
      discountValue: discountInput,
      couponDiscount,
      loyaltyDiscount: loyaltyDiscount + stamps.discount,
      vatMode: activeTenant?.vat_mode || 'exclusive',
      vatRate: activeTenant?.vat_rate ?? 15,
      decimals: dec,
    });
  }, [cart, discountMode, discountInput, couponDiscount, loyaltyDiscount, stamps.discount, activeTenant?.vat_mode, activeTenant?.vat_rate, dec]);

  const openMetrics = useMemo(() => {
    if (!activeOpenShift) return null;
    return computeShiftMetrics(activeOpenShift, orders, creditNotes, dec, customerPayments);
  }, [activeOpenShift, orders, creditNotes, dec, customerPayments]);

  const canSellCredit = isSuperAdmin || hasStaffPermission(activeStaff, 'canSellCredit');
  const wholesaleOrCreditCustomers = useMemo(
    () => customers.filter((c) => c.customer_type === 'wholesale' || c.credit_enabled),
    [customers]
  );
  const selectedCreditCustomer = useMemo(() => {
    if (selectedCustomerId) {
      const byId = customers.find((c) => c.id === selectedCustomerId);
      if (byId) return byId;
    }
    if (customerPhone.trim()) {
      return findCustomerByPhone(customerPhone) ?? null;
    }
    return null;
  }, [selectedCustomerId, customers, customerPhone, findCustomerByPhone]);

  const selectedCustomerBalance = useMemo(() => {
    if (!selectedCreditCustomer) return null;
    return computeCustomerBalanceSummary({
      customer: selectedCreditCustomer,
      orders,
      creditNotes,
      payments: customerPayments,
      decimals: dec,
    });
  }, [selectedCreditCustomer, orders, creditNotes, customerPayments, dec]);

  const hasCouponsFeature =
    isSuperAdmin || hasSubscriptionFeature(activeTenant, planMatrix, 'couponsLoyalty');
  const hasReturnsFeature =
    isSuperAdmin || hasSubscriptionFeature(activeTenant, planMatrix, 'shiftsReturns');
  const canSell = isSuperAdmin || hasStaffPermission(activeStaff, 'canSell');
  const hasBaseDiscountPerm = isSuperAdmin || hasStaffPermission(activeStaff, 'canDiscount');
  const isDiscountAuthorizedFor = (mode: 'fixed' | 'percent', val: number) =>
    hasBaseDiscountPerm ||
    val <= 0 ||
    Boolean(
      authorizedDiscount &&
        authorizedDiscount.mode === mode &&
        val <= authorizedDiscount.value + 1e-6
    );
  const canDiscount = isDiscountAuthorizedFor(discountMode, discountInput);
  const canManageShift = isSuperAdmin || hasStaffPermission(activeStaff, 'canManageShift');
  const canRefund = isSuperAdmin || hasStaffPermission(activeStaff, 'canRefund');
  const canToggleQuickAvailability =
    isSuperAdmin || hasStaffPermission(activeStaff, 'canManageCatalog') || canSell;

  const maybeAutoPrintEscPos = async (ord: Order) => {
    if (!activeTenant) return;
    if (!isSuperAdmin && !hasSubscriptionFeature(activeTenant, planMatrix, 'escPos')) return;
    try {
      const { buildSmartEscPosReceiptBytes, getEscPosConfig, sendRawEscPosBytes } = await import(
        '../../services/escpos'
      );
      const cfg = getEscPosConfig();
      if (!cfg.autoPrint || cfg.driver === 'ipad_airprint') return;
      const bytes = buildSmartEscPosReceiptBytes(ord, activeTenant, cfg);
      await sendRawEscPosBytes(bytes, cfg);
    } catch {
      // Non-blocking auto print
    }
  };

  const maybeAutoSendWhatsAppInvoice = async (ord: Order) => {
    if (!activeTenant || !ord.customer_phone) return;
    const waCfg = getTenantWhatsAppConfig(activeTenant);
    if (!waCfg.autoSendInvoice || waCfg.provider === 'wa_me' || !waCfg.baseUrl) return;
    try {
      const text = buildInvoiceWhatsAppMessage(ord, activeTenant);
      const res = await sendWhatsAppMessage({
        phone: ord.customer_phone,
        text,
        tenant: activeTenant,
        configOverride: waCfg,
        allowFallbackToWaMe: false,
      });
      if (res.ok) {
        showToast('💬 تم إرسال الفاتورة تلقائياً عبر واتساب', 'forest');
      }
    } catch {
      // Non-blocking WhatsApp notification
    }
  };

  useEffect(() => {
    return () => {
      void disconnectDigitalScale();
    };
  }, []);

  const activeScaleWeightKg = useMemo(() => {
    const manualNum = Number(manualWeightKg);
    if (Number.isFinite(manualNum) && manualNum > 0) {
      return Number(manualNum.toFixed(3));
    }
    if (scaleReading && scaleReading.weightKg > 0) {
      return scaleReading.weightKg;
    }
    return null;
  }, [manualWeightKg, scaleReading]);

  const handleToggleDigitalScale = async () => {
    if (scaleBusy) return;
    if (scaleLabel) {
      await disconnectDigitalScale();
      setScaleLabel('');
      setScaleReading(null);
      showToast('⚖️ تم فصل الميزان الرقمي', 'amber');
      return;
    }
    setScaleBusy(true);
    try {
      const res = await connectDigitalScale({
        onReading: (reading) => setScaleReading(reading),
        onDisconnect: () => {
          setScaleLabel('');
          setScaleReading(null);
        },
      });
      if (!res.ok) {
        showToast(`⚠️ ${res.error}`, 'amber');
        return;
      }
      setScaleLabel(res.label || 'ميزان متصل');
      setScaleBarOpen(true);
      showToast(`✅ تم ربط ${res.label || 'الميزان الرقمي'} — ضع الصنف ثم اضغط عليه لإضافته بالوزن`, 'forest');
    } finally {
      setScaleBusy(false);
    }
  };

  /** Adds the item, or asks for its size first. False means the options window took over */
  const pickProduct = (product: Product, qty: number): boolean => {
    if (needsChoice(product)) {
      setCustModalCartItem(null);
      setCustModalProduct(product);
      return false;
    }
    addProductToCart(product, [], [], '', qty);
    return true;
  };

  const handleScannedBarcodeInput = (rawScanInput: string, fromCamera = false): boolean => {
    const rawScan = rawScanInput.trim();
    if (!rawScan) return false;
    // 1. Customer Digital Wallet Loyalty QR barcode (LOY-<phone> / NUZUM-LOY-<phone>)
    const loyMatch = /^(?:NUZUM-)?LOY-([0-9+\s-]{6,20})$/i.exec(rawScan);
    if (loyMatch) {
      const scannedPhone = loyMatch[1].replace(/[^0-9]/g, '');
      setCustomerPhone(scannedPhone);
      const existingCust = findCustomerByPhone(scannedPhone);
      if (existingCust?.name) {
        setCustomerName(existingCust.name);
      }
      setExtraDetailsOpen(true);
      setSearchInput('');
      setDebouncedQuery('');
      showToast(
        existingCust
          ? `💳 تم ربط بطاقة العميل "${existingCust.name || scannedPhone}" (${existingCust.loyalty_points} نقطة)`
          : `💳 تم ربط رقم العميل (${scannedPhone}) لجمع نقاط الولاء`,
        'forest'
      );
      return true;
    }

    if (!canSell) {
      showToast('🔒 حسابك للعرض فقط ولا يملك صلاحية البيع', 'amber');
      return false;
    }

    // 2. Exact barcode OR Digital Scale EAN-13 (variable weight / variable price)
    const matched = matchProductFromBarcodeOrScale(rawScan, products, pricingTier);
    if (matched) {
      const qtyToAdd =
        matched.source === 'exact_barcode' && activeScaleWeightKg ? activeScaleWeightKg : matched.qty;
      const added = pickProduct(matched.product, qtyToAdd);
      setSearchInput('');
      setDebouncedQuery('');
      if (!added) return true;
      if (manualWeightKg) setManualWeightKg('');
      if (matched.source === 'scale_weight') {
        showToast(
          `⚖️ باركود ميزان: أُضيف ${matched.product.name_ar} (${matched.qty} كجم)`,
          'forest'
        );
      } else if (matched.source === 'scale_price') {
        showToast(
          `⚖️ باركود ميزان بالسعر: أُضيف ${matched.product.name_ar} (${matched.qty} كجم)`,
          'forest'
        );
      } else if (fromCamera) {
        showToast(`📷 تمت إضافة ${matched.product.name_ar} للسلة`, 'forest');
      }
      return true;
    }

    if (fromCamera) {
      showToast(`⚠️ لم يتم العثور على صنف مطابق للباركود: ${rawScan}`, 'amber');
      return false;
    }

    // 3. Single text match fallback on Enter key
    const qClean = rawScan.toLowerCase();
    const immediateMatches = products.filter(
      (p) =>
        p.available &&
        (selectedCatId === 'ALL' ||
          (selectedCatId === 'POPULAR'
            ? popularProductIds.has(p.id)
            : p.category_id === selectedCatId)) &&
        (p.name_ar.toLowerCase().includes(qClean) ||
          p.name_en.toLowerCase().includes(qClean) ||
          (p.barcode && p.barcode.toLowerCase().includes(qClean)))
    );
    if (immediateMatches.length === 1) {
      pickProduct(immediateMatches[0], activeScaleWeightKg ?? 1);
      if (manualWeightKg) setManualWeightKg('');
      setSearchInput('');
      setDebouncedQuery('');
      return true;
    }
    return false;
  };

  const handleCheckout = async (bypassDiscountPin = false) => {
    if (!activeTenant || !activeBranch || !activeStaff) return;
    if (!canSell) {
      showToast('🔒 حسابك للعرض فقط ولا يملك صلاحية إتمام البيع', 'amber');
      return;
    }

    if (totals.manualDiscount > 0 && !canDiscount && !bypassDiscountPin) {
      const targetMode = discountMode;
      const targetVal = discountInput;
      setPendingDiscountPinAction(() => () => {
        setAuthorizedDiscount({ mode: targetMode, value: targetVal });
        void handleCheckout(true);
      });
      return;
    }

    const res = await completeSale({
      tenant: activeTenant,
      branch: activeBranch,
      staff: activeStaff,
      allowTenantSync: isSuperAdmin || activeStaff.role === 'owner',
      onTenantZatcaUpdated: (updatedTenant) => {
        useAuthStore.setState((prev) => ({
          activeTenant:
            prev.activeTenant?.id === updatedTenant.id ? updatedTenant : prev.activeTenant,
        }));
      },
    });

    if (!res.ok || !res.order) {
      setAuthorizedDiscount(null);
      showToast(res.error || 'تعذر إتمام عملية البيع', 'rose');
      return;
    }

    setAuthorizedDiscount(null);
    setCouponInput('');
    setReceiptModalOrder(res.order);
    void maybeAutoPrintEscPos(res.order);
    void maybeAutoSendWhatsAppInvoice(res.order);
    showToast(`✅ تم إصدار الفاتورة #${res.order.invoice_number}`, 'forest');
  };

  const handleHoldCurrent = async () => {
    if (!activeTenant || !activeBranch || !isFeatureOn(activeTenant, 'heldOrders')) return;
    if (!canSell) {
      showToast('🔒 حسابك لا يملك صلاحية البيع أو تعليق الطلبات', 'amber');
      return;
    }
    if (holdingRef.current || usePosStore.getState().isSubmittingSale) return;
    if (activeTableTabId) {
      showToast(
        `🍽️ طاولة ${activeTableTab?.table_number || tableNumber} مفتوحة بالفعل — استخدم "إرسال للمطبخ" لحفظ التعديلات أو ✕ لإغلاق المعاينة`,
        'amber'
      );
      return;
    }
    if (cart.length === 0) {
      showToast('⚠️ السلة فارغة — أضف أصنافاً قبل التعليق', 'amber');
      return;
    }
    holdingRef.current = true;
    try {
      await holdOrder({
        tenantId: activeTenant.id,
        branchId: activeBranch.id,
        orderType,
        channel,
        tableNumber,
        customerName,
        customerPhone,
        notes,
        items: cart.map((i) => ({ ...i })),
        activeQrSourceId,
        couponCode: appliedCoupon?.code ?? null,
        discountMode,
        discountInput,
      });
      clearCart(true);
      setCouponInput('');
      setAuthorizedDiscount(null);
      showToast('⏸️ تم تعليق الطلب بنجاح — اضغط معلق للاسترجاع', 'amber');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'تعذر تعليق الطلب', 'rose');
    } finally {
      holdingRef.current = false;
    }
  };

  const handleSendToTableTab = async () => {
    if (!activeTenant || !activeBranch || !activeStaff) return;
    if (!canSell) {
      showToast('🔒 حسابك للعرض فقط ولا يملك صلاحية فتح الطاولات أو الإرسال للمطبخ', 'amber');
      return;
    }
    if (isSendingToKitchen || usePosStore.getState().isSubmittingSale) return;
    if (cart.length === 0) {
      showToast('⚠️ السلة فارغة — أضف أصنافاً لإرسالها للمطبخ', 'amber');
      return;
    }
    setIsSendingToKitchen(true);
    try {
      const res = await sendRoundToTableTab({
        tenantId: activeTenant.id,
        branchId: activeBranch.id,
        tableNumber,
        items: cart,
        staffId: activeStaff.id,
        staffName: activeStaff.name,
        existingTabId: activeTableTabId ?? null,
        expectedUpdatedAt: activeTableTabId ? activeTableTabUpdatedAt : null,
        replaceFullItems: Boolean(activeTableTabId),
        guestsCount,
        customerName,
        customerPhone,
        notes,
        couponCode: appliedCoupon?.code ?? null,
        discountMode,
        discountInput,
        activeQrSourceId,
      });
      if (!res.ok || !res.tab) {
        showToast(res.error || 'تعذر حفظ حساب الطاولة وإرسال الطلب للمطبخ', 'rose');
        return;
      }
      clearCart(true);
      setAuthorizedDiscount(null);
      setCouponInput('');
      if (res.kdsTicket) {
        setLastSentKdsTicket(res.kdsTicket);
      }
      if (res.sentItemsCount > 0) {
        showToast(
          `👨‍🍳 تم إرسال ${res.sentItemsCount} صنف للمطبخ وتحديث حساب طاولة ${res.tab.table_number} (جولة #${res.tab.rounds_count})`,
          'forest'
        );
      } else {
        showToast(
          `✅ تم حفظ حساب طاولة ${res.tab.table_number} (جميع الأصناف أُرسلت للمطبخ مسبقاً)`,
          'forest'
        );
      }
    } finally {
      setIsSendingToKitchen(false);
    }
  };

  const handleOpenTableTabIntoCart = (tab: TableTab) => {
    if (!canSell) {
      showToast('🔒 حسابك لا يملك صلاحية فتح حساب الطاولة في السلة', 'amber');
      return;
    }
    const doLoad = () => {
      loadTableTab(tab);
      setAuthorizedDiscount(null);
      setCouponInput(tab.coupon_code || '');
      showToast(`🍽️ تم فتح حساب طاولة ${tab.table_number} — يمكنك الإضافة أو السداد`, 'forest');
    };
    if (cart.length > 0 && activeTableTabId !== tab.id) {
      openConfirm({
        title: 'استبدال السلة الحالية؟',
        message: `توجد أصناف في السلة الحالية. هل تريد فتح حساب طاولة ${tab.table_number} بدلاً منها؟`,
        confirmLabel: 'فتح حساب الطاولة',
        onConfirm: doLoad,
      });
    } else {
      doLoad();
    }
  };

  const executeVoidTableTab = async (tab: TableTab, supervisorName?: string) => {
    if (!activeTenant || !activeStaff) return;
    const res = await voidTableTab({ tabId: tab.id, tenantId: activeTenant.id });
    if (!res.ok) {
      showToast(res.error || 'تعذر إلغاء حساب الطاولة', 'rose');
      return;
    }
    if (activeTableTabId === tab.id) {
      clearCart(true);
      setAuthorizedDiscount(null);
      setCouponInput('');
    }
    try {
      await recordAuditEvent(
        supervisorName ? 'pin_override' : 'tenant_ops',
        supervisorName || activeStaff.name,
        `إلغاء حساب طاولة ${tab.table_number} المفتوح (${(tab.items || []).reduce((s, i) => s + i.qty, 0)} صنف • جولة ${tab.rounds_count})`,
        activeTenant.id
      );
    } catch {
      // Audit error must not block void feedback
    }
    showToast(`🗑️ تم إلغاء وإغلاق حساب طاولة ${tab.table_number}`, 'amber');
  };

  const handleRequestVoidTableTab = (tab: TableTab) => {
    if (!canSell) return;
    openConfirm({
      title: `إلغاء حساب طاولة ${tab.table_number}؟`,
      message:
        tab.rounds_count > 0
          ? `تم إرسال ${tab.rounds_count} جولة للمطبخ على هذه الطاولة. هل أنت متأكد من إلغاء الحساب بالكامل دون إصدار فاتورة؟`
          : `هل تريد إلغاء حساب طاولة ${tab.table_number} المفتوح؟`,
      confirmLabel: 'نعم، إلغاء الحساب',
      danger: true,
      onConfirm: () => {
        if (tab.rounds_count > 0 && !canRefund) {
          setPendingVoidTabPinTarget(tab);
          return;
        }
        void executeVoidTableTab(tab);
      },
    });
  };

  // Auto-reconcile split payment amounts whenever cart total changes (aligned with posStore tolerance)
  useEffect(() => {
    if (paymentMethod === 'split' && totals.grandTotal >= 0) {
      const sum = roundMoney(cashPaid + cardPaid, dec);
      const tol = dec === 0 ? 0 : Math.pow(10, -dec) / 2;
      if (Math.abs(sum - totals.grandTotal) > tol) {
        setPaymentMethod('split', totals.grandTotal, dec);
      }
    }
  }, [paymentMethod, totals.grandTotal, cashPaid, cardPaid, dec, setPaymentMethod]);

  const shortcutHandlersRef = useRef({
    handleCheckout,
    handleHoldCurrent,
    handleSendToTableTab,
    orderType,
    cartLength: cart.length,
    lastReceiptOrder,
    orders,
    activeTenantId: activeTenant?.id || '',
    activeBranchId: activeBranch?.id || '',
  });
  shortcutHandlersRef.current = {
    handleCheckout,
    handleHoldCurrent,
    handleSendToTableTab,
    orderType,
    cartLength: cart.length,
    lastReceiptOrder,
    orders,
    activeTenantId: activeTenant?.id || '',
    activeBranchId: activeBranch?.id || '',
  };

  // Global Keyboard Shortcuts on POS screen (blocked while PIN-locked or inside modal dialogs; only typed characters are blocked in inputs)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (useAuthStore.getState().posLocked) return;
      if (
        typeof document !== 'undefined' &&
        document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')
      ) {
        return;
      }

      const target = e.target as HTMLElement | null;
      const inInput = Boolean(
        target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable)
      );

      if (e.key === 'F2' || (e.key === '/' && !inInput)) {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'F4') {
        e.preventDefault();
        const {
          lastReceiptOrder: lastOrd,
          orders: ords,
          activeTenantId,
          activeBranchId,
        } = shortcutHandlersRef.current;
        const scopedLast =
          lastOrd &&
          lastOrd.tenant_id === activeTenantId &&
          (!activeBranchId || lastOrd.branch_id === activeBranchId)
            ? lastOrd
            : null;
        const scopedFirstOrder =
          ords.find(
            (o) =>
              o.tenant_id === activeTenantId &&
              (!activeBranchId || o.branch_id === activeBranchId)
          ) || null;
        const latest = scopedLast || scopedFirstOrder;
        if (latest) setReceiptModalOrder(latest);
      } else if (e.key === 'F6') {
        e.preventDefault();
        if (
          shortcutHandlersRef.current.orderType === 'dine_in' &&
          shortcutHandlersRef.current.cartLength > 0
        ) {
          void shortcutHandlersRef.current.handleSendToTableTab();
        }
      } else if (e.key === 'F8') {
        e.preventDefault();
        void shortcutHandlersRef.current.handleHoldCurrent();
      } else if (e.key === 'F9' || (e.ctrlKey && e.key === 'Enter' && !inInput)) {
        e.preventDefault();
        void shortcutHandlersRef.current.handleCheckout();
      } else if (e.key === '?' && !inInput) {
        e.preventDefault();
        setShortcutsOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  if (!activeTenant || !activeBranch || !activeStaff) return null;

  const fmt = (v: number) =>
    formatMoney(v, activeTenant.currency_code, activeTenant.currency_symbol);

  const handleLanguageChange = async (mode: DisplayLangMode) => {
    setLangMode(mode);
    const fresh = (await db.tenants.get(activeTenant.id)) || activeTenant;
    const nowIso = new Date().toISOString();
    const updated = { ...fresh, pos_lang_mode: mode, updated_at: nowIso };
    useAuthStore.setState({ activeTenant: updated });
    if (isSuperAdmin || activeStaff.role === 'owner') {
      await writeWithOutbox({
        table: db.tenants,
        record: updated,
        tenantId: activeTenant.id,
        entityType: 'tenant',
        outboxPayload: {
          id: activeTenant.id,
          pos_lang_mode: mode,
          updated_at: nowIso,
        },
      });
    } else {
      await db.tenants.put(updated);
    }
  };

  const handleApplyCoupon = () => {
    if (!hasCouponsFeature) {
      openFeatureLockedModal('couponsLoyalty');
      return;
    }
    if (rawSubtotal <= 0) {
      showToast('⚠️ أضف أصنافاً للسلة أولاً قبل تطبيق الكوبون', 'amber');
      return;
    }
    const res = validateCouponCode(couponInput, rawSubtotal, hasCouponsFeature);
    if (!res.ok) {
      showToast(`⚠️ ${res.error}`, 'rose');
      return;
    }
    applyCoupon(res.coupon);
    showToast(`🎟️ تم تطبيق كود الخصم ${res.coupon.code}`, 'forest');
  };

  // Whatever the current sale already uses stays visible, even in the simple view or after a switch-off
  const discountInUse = Boolean(appliedCoupon) || discountInput > 0;
  const customerInUse =
    Boolean(selectedCreditCustomer || customerName || customerPhone || notes) || pricingTier === 'wholesale';
  const weightInUse = Boolean(scaleLabel || activeScaleWeightKg);
  const customersOn = isFeatureOn(activeTenant, 'customers');
  const discountsOn = isFeatureOn(activeTenant, 'discounts');
  const itemOptionsOn = isFeatureOn(activeTenant, 'itemOptions') && !simpleView;
  const activeChannel = getActiveChannel(activeTenant, channel, tablesDisabled ? 'takeaway' : orderType);
  const showCustomerButton = customerInUse || (customersOn && showCartMore);
  const showDiscountButton = discountInUse || (discountsOn && showCartMore);
  const showWeightButton = weightInUse || (isFeatureOn(activeTenant, 'weightSales') && showTools);
  const showSplit = paymentMethod === 'split' || (isFeatureOn(activeTenant, 'splitPayment') && showCartMore);
  const showCredit = paymentMethod === 'credit' || (isFeatureOn(activeTenant, 'creditSales') && showCartMore);
  const cartHasMore =
    customersOn || discountsOn || isFeatureOn(activeTenant, 'splitPayment') || isFeatureOn(activeTenant, 'creditSales');

  const cashChange =
    paymentMethod === 'cash' ? computeCashChange(totals.grandTotal, cashReceived, dec) : 0;

  const daysUntilExpiry = getTenantDaysUntilExpiry(activeTenant);
  const subExpiredOrSusp = isTenantSuspendedOrExpired(activeTenant);
  const showSubWarning = subExpiredOrSusp || daysUntilExpiry <= 7;
  const supportPhone =
    (superAdminConfig?.support_whatsapp || DEFAULT_SUPPORT_WHATSAPP).replace(/[^0-9]/g, '') ||
    DEFAULT_SUPPORT_WHATSAPP;
  const quickCashBills = suggestCashTenders(
    totals.grandTotal,
    CASH_DENOMINATIONS_BY_CURRENCY[activeTenant.currency_code] || [10, 50, 100, 500]
  );

  return (
    <div className="space-y-3.5">
      {/* Subscription Expiry / Warning Banner */}
      {showSubWarning && (
        <div
          className={`rounded-2xl px-3.5 py-2.5 border flex flex-wrap items-center justify-between gap-2 text-xs ${
            subExpiredOrSusp
              ? 'bg-rose-50 border-rose-300 text-rose-900'
              : 'bg-amber-50 border-amber-300 text-amber-950'
          }`}
        >
          <span className="font-extrabold">
            {subExpiredOrSusp
              ? `⛔ اشتراك المنشأة موقوف أو منتهي (${activeTenant.expires_at || ''}) — يرجى التجديد لضمان استمرار الخدمة`
              : `⚠️ تنبيه الاشتراك: متبقي ${Math.max(0, daysUntilExpiry)} يوم على انتهاء باقة المنشأة (${activeTenant.expires_at})`}
          </span>
          <div className="flex items-center gap-2">
            {isSuperAdmin ? (
              <button
                type="button"
                onClick={async () => {
                  try {
                    const freshTenant = (await db.tenants.get(activeTenant.id)) || activeTenant;
                    const curExp = new Date(`${freshTenant.expires_at}T23:59:59`).getTime();
                    const baseTs = !Number.isNaN(curExp) && curExp > Date.now() ? curExp : Date.now();
                    const nextDate = toLocalDateIso(baseTs + 30 * 86400000);
                    const nowIso = new Date().toISOString();
                    const updated = {
                      ...freshTenant,
                      subscription_status: 'active' as const,
                      expires_at: nextDate,
                      updated_at: nowIso,
                    };
                    await writeWithOutbox({
                      table: db.tenants,
                      record: updated,
                      tenantId: activeTenant.id,
                      entityType: 'tenant',
                      outboxPayload: {
                        id: activeTenant.id,
                        subscription_status: 'active',
                        expires_at: nextDate,
                        updated_at: nowIso,
                      },
                    });
                    useAuthStore.setState({ activeTenant: updated });
                    await reloadPlanMatrixAndTenants();
                    showToast(`✅ تم تجديد اشتراك المنشأة حتى ${nextDate}`, 'forest');
                  } catch (err) {
                    showToast(err instanceof Error ? err.message : 'تعذر تجديد الاشتراك', 'rose');
                  }
                }}
                className="btn btn-primary btn-sm"
              >
                +30 يوم تجديد فوري
              </button>
            ) : (
              <a
                href={`https://wa.me/${supportPhone}?text=${encodeURIComponent(
                  `مرحباً إدارة حلويات POS، نرغب بتجديد اشتراك منشأة: ${activeTenant.name_ar}`
                )}`}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-accent btn-sm"
              >
                💬 تجديد عبر واتساب
              </a>
            )}
          </div>
        </div>
      )}

      {/* Compact 1-line Shift Utility Bar */}
      {!activeOpenShift ? (
        <div data-tour="shift-bar" className="rounded-xl px-3.5 py-2 border border-rose-200 bg-rose-50 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs text-rose-900 font-extrabold">
            <span className="w-2.5 h-2.5 rounded-full bg-rose-500" />
            <span>
              {langMode === 'en'
                ? 'Shift Closed — Open a shift to start selling'
                : 'الوردية مغلقة — افتح وردية لبدء البيع'}
            </span>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {tableTabs.length > 0 && (
              <button
                type="button"
                onClick={() => setTablePickerOpen(true)}
                className="btn btn-soft btn-sm border-forest/40 text-forest"
                title="عرض الطاولات المفتوحة المرحلة من الوردية السابقة"
              >
                <span>🍽️</span>
                <span>طاولات مفتوحة ({tableTabs.length})</span>
              </button>
            )}
            {duePreOrdersBadgeCount > 0 && (
              <Link
                to="/invoices?tab=preorders"
                className="btn btn-sm bg-amber-50 hover:bg-amber-100 text-amber-900 border-amber-300"
                title="حجوزات المناسبات المطلوبة اليوم وغداً"
              >
                <span>🎂</span>
                <span>حجوزات قريبة ({duePreOrdersBadgeCount})</span>
              </Link>
            )}
            {canManageShift && (
              <button
                type="button"
                onClick={() => setOpenShiftOpen(true)}
                className="btn btn-primary btn-sm"
              >
                <span>🟢</span>
                <span>{langMode === 'en' ? 'Open Shift' : 'فتح وردية'}</span>
              </button>
            )}
          </div>
        </div>
      ) : (
        <div data-tour="shift-bar" className="flex flex-wrap items-center justify-between gap-2 bg-white rounded-2xl px-3 py-2 border border-gray-200">
          <div className="flex items-center gap-1.5 flex-wrap">
            {/* Clickable Shift Popover Trigger */}
            <div ref={shiftPopoverRef} className="relative">
              <button
                type="button"
                onClick={() => setShiftPopoverOpen((v) => !v)}
                className="btn btn-sm bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border-emerald-200"
                title="تفاصيل الوردية والرصيد المتوقع بالدرج"
              >
                <span className="w-2 h-2 rounded-full bg-emerald-500" />
                <span className="font-mono">{activeOpenShift.shift_number}</span>
                <span className="text-[10px]">▾</span>
              </button>

              {shiftPopoverOpen && openMetrics && (
                <div className="absolute right-0 mt-1.5 w-64 bg-white rounded-2xl shadow-xl border border-gray-200 p-3 z-40 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between border-b border-gray-100 pb-2">
                    <span className="font-extrabold text-gray-900">
                      🟢 {activeOpenShift.shift_number}
                    </span>
                    <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full">
                      مفتوحة
                    </span>
                  </div>
                  <div className="space-y-1.5 text-[11px]">
                    <div className="flex justify-between">
                      <span className="text-gray-500">فُتحت بواسطة:</span>
                      <strong className="text-gray-800 truncate max-w-[130px]">
                        {activeOpenShift.opened_by_name}
                      </strong>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-gray-500">فواتير الوردية:</span>
                      <strong className="text-gray-800">{openMetrics.orders_count}</strong>
                    </div>
                    <div className="flex justify-between pt-1 border-t border-gray-100">
                      <span className="text-gray-500">المتوقع بالدرج:</span>
                      <strong className="text-forest">{fmt(openMetrics.expected_cash)}</strong>
                    </div>
                  </div>
                  <div className="pt-1 border-t border-gray-100">
                    <Link
                      to="/shifts"
                      onClick={() => setShiftPopoverOpen(false)}
                      className="btn btn-ghost btn-sm w-full"
                    >
                      📋 تفاصيل الورديات
                    </Link>
                  </div>
                </div>
              )}
            </div>

            {showTools && (
            <button
              type="button"
              onClick={() => {
                const scopedLast =
                  lastReceiptOrder &&
                  lastReceiptOrder.tenant_id === activeTenant.id &&
                  lastReceiptOrder.branch_id === activeBranch.id
                    ? lastReceiptOrder
                    : null;
                const scopedFirst =
                  orders.find(
                    (o) => o.tenant_id === activeTenant.id && o.branch_id === activeBranch.id
                  ) || null;
                const latest = scopedLast || scopedFirst;
                if (!latest) {
                  showToast('لا توجد فواتير مطبوعة بعد', 'amber');
                  return;
                }
                setReceiptModalOrder(latest);
              }}
              className="btn btn-secondary btn-sm"
            >
              <span>🖨️</span>
              <span>{langMode === 'en' ? 'Last Receipt' : 'آخر فاتورة'}</span>
            </button>
            )}

            {canToggleQuickAvailability && showTools && (
              <button
                type="button"
                onClick={() => setQuickAvailOpen(true)}
                className="btn btn-secondary btn-sm"
              >
                <span>🚫</span>
                <span>{langMode === 'en' ? "86'd" : 'التوفر'}</span>
              </button>
            )}

            {canManageShift && (
              <>
                {showTools && (
                  <button
                    type="button"
                    onClick={() => setCashMoveOpen(true)}
                    className="btn btn-secondary btn-sm"
                  >
                    <span>💵</span>
                    <span>{langMode === 'en' ? 'Cash' : 'صندوق'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setCloseShiftOpen(true)}
                  className="btn btn-danger btn-sm"
                >
                  <span>🔒</span>
                  <span>{langMode === 'en' ? 'Close Z' : simpleView ? 'قفل الوردية' : 'إغلاق Z'}</span>
                </button>
              </>
            )}

            {duePreOrdersBadgeCount > 0 && (
              <Link
                to="/invoices?tab=preorders"
                className="btn btn-sm bg-amber-50 hover:bg-amber-100 text-amber-900 border-amber-300"
                title="حجوزات المناسبات المطلوبة اليوم وغداً"
              >
                <span>🎂</span>
                <span>حجوزات قريبة ({duePreOrdersBadgeCount})</span>
              </Link>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {lastSentKdsTicket && showTools && (
              <button
                type="button"
                onClick={() => {
                  void import('../../services/escpos')
                    .then(({ getEscPosConfig }) => {
                      const paperCls =
                        getEscPosConfig().paperWidth === 58 ? 'print-thermal-58' : 'print-thermal-80';
                      triggerElementPrint('printable-pos-round-kot', paperCls);
                    })
                    .catch(() => triggerElementPrint('printable-pos-round-kot', 'print-thermal-80'));
                }}
                className="btn btn-secondary btn-sm"
                title={`طباعة آخر تذكرة مطبخ مرسلة (${lastSentKdsTicket.invoice_number})`}
              >
                <span>👨‍🍳</span>
                <span>طباعة KOT</span>
              </button>
            )}
            {(!tablesDisabled || tableTabs.length > 0) && (
              <button
                type="button"
                onClick={() => setTablePickerOpen(true)}
                className={`btn btn-sm ${
                  tableTabs.length > 0 ? 'btn-soft border-forest/40 text-forest' : 'btn-ghost'
                }`}
                title="خريطة الطاولات والحسابات المفتوحة (الدفع بعد الأكل)"
              >
                <span>🍽️</span>
                <span>طاولات ({tableTabs.length})</span>
              </button>
            )}
            {(heldOrders.length > 0 || (isFeatureOn(activeTenant, 'heldOrders') && showTools)) && (
              <button
                type="button"
                onClick={() => setHeldModalOpen(true)}
                className={`btn btn-sm ${heldOrders.length > 0 ? 'btn-accent' : 'btn-ghost'}`}
                title="الطلبات المعلقة (F8 لتعليق الحالي)"
              >
                <span>⏸️</span>
                <span>معلق ({heldOrders.length})</span>
              </button>
            )}
            {showTools && (
              <>
                <button
                  type="button"
                  onClick={() => setPosLocked(true)}
                  title="قفل شاشة الكاشير برمز PIN (F10)"
                  aria-label="قفل شاشة الكاشير"
                  className="btn btn-ghost btn-icon-sm"
                >
                  🔐
                </button>
                <button
                  type="button"
                  onClick={() => setShortcutsOpen(true)}
                  title="دليل اختصارات لوحة المفاتيح (?)"
                  aria-label="اختصارات لوحة المفاتيح"
                  className="hidden sm:inline-flex btn btn-ghost btn-icon-sm"
                >
                  ⌨️
                </button>
              </>
            )}
            {simpleView && (
              <button
                type="button"
                aria-expanded={toolsOpen}
                onClick={() => setToolsOpen((v) => !v)}
                className={`btn btn-sm ${toolsOpen ? 'btn-soft' : 'btn-ghost'}`}
              >
                {toolsOpen ? 'إخفاء الأدوات' : 'أدوات أكثر'}
              </button>
            )}
            <div className="segmented-group" role="group" aria-label="مستوى الاستخدام">
              {(
                [
                  ['simple', 'مبتدئ'],
                  ['pro', 'محترف'],
                ] as const
              ).map(([view, label]) => (
                <button
                  key={view}
                  type="button"
                  aria-pressed={posView === view}
                  onClick={() => choosePosView(view)}
                  className={`segmented-item !h-7 !px-2 !text-[11px] ${posView === view ? 'is-active' : ''}`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Read-only notice for staff without canSell permission */}
      {!canSell && (
        <div className="bg-amber-50 border border-amber-300 rounded-2xl px-4 py-2.5 text-xs font-extrabold text-amber-900 flex items-center gap-2">
          <span>🔒</span>
          <span>وضع الاستعراض فقط — حسابك لا يملك صلاحية البيع وإصدار الفواتير في شاشة الكاشير.</span>
        </div>
      )}

      {/* Main Split Grid: Products (7 cols) & Checkout Cart (5 cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* LEFT/START: Search + Categories + Products Grid */}
        <div className="lg:col-span-7 xl:col-span-8 min-w-0 space-y-3">
          {/* Live order strips sit above the products so they never squeeze the cart */}
      {isChargingVatWithoutValidNumber(activeTenant) && (
        <div className="rounded-2xl px-3.5 py-2.5 border bg-amber-50 border-amber-300 text-amber-950 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-extrabold">
            الضريبة مفعّلة بدون رقم ضريبي صحيح، لذلك يُطبع «إيصال بيع» بدلًا من فاتورة ضريبية.
          </span>
          {(isSuperAdmin || activeStaff?.role === 'owner') && (
            <Link to="/saas-hub" className="btn btn-accent btn-sm">
              إضافة الرقم الضريبي
            </Link>
          )}
        </div>
      )}

      {/* Conditional Pending QR Orders Notification Bar (Hidden when 0) */}
      {qrPendingOrders.length > 0 && (
        <div className="bg-amber-50 border border-amber-300 rounded-2xl p-3 space-y-2">
          <div className="flex items-center justify-between text-xs font-extrabold text-amber-950">
            <span>📱 طلبات منيو الزبون QR الواردة ({qrPendingOrders.length})</span>
            <span className="text-[11px] text-amber-800">اعتمد مباشرة شبكة/نقدي أو حمّل للسلة</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {qrPendingOrders.map((qr) => (
              <div
                key={qr.id}
                className="bg-white rounded-xl px-3 py-2 border border-amber-200 flex items-center gap-1.5 text-xs flex-wrap"
              >
                <span className="font-extrabold text-gray-900 ml-1">
                  {qrOrderLabel(qr)} ({fmt(qr.total)})
                </span>
                <button
                  type="button"
                  disabled={isSubmittingSale || !canSell}
                  onClick={() => {
                    if (!canSell) return;
                    if (!activeOpenShift) {
                      showToast('🔒 افتح وردية كاشير أولاً قبل اعتماد طلبات QR', 'amber');
                      return;
                    }
                    const runApproveCard = async () => {
                      loadQrPendingOrder(qr);
                      setAuthorizedDiscount(null);
                      setPaymentMethod('card', qr.total, dec);
                      const loadedState = usePosStore.getState();
                      if (loadedState.discountInput > 0 && !hasBaseDiscountPerm) {
                        const targetVal = loadedState.discountInput;
                        setPendingDiscountPinAction(() => () => {
                          setAuthorizedDiscount({ mode: 'fixed', value: targetVal });
                          void handleCheckout(true);
                        });
                        showToast('🔐 كوبون الطلب غير متاح — يتطلب موافقة المشرف لتطبيق الخصم', 'amber');
                        return;
                      }
                      const res = await completeSale({
                        tenant: activeTenant,
                        branch: activeBranch,
                        staff: activeStaff,
                        allowTenantSync: isSuperAdmin || activeStaff.role === 'owner',
                        onTenantZatcaUpdated: (updatedTenant) => {
                          useAuthStore.setState((prev) => ({
                            activeTenant:
                              prev.activeTenant?.id === updatedTenant.id ? updatedTenant : prev.activeTenant,
                          }));
                        },
                      });
                      if (res.ok && res.order) {
                        setReceiptModalOrder(res.order);
                        void maybeAutoPrintEscPos(res.order);
                        showToast(`✅ تم اعتماد طلب QR #${res.order.invoice_number} (شبكة)`, 'forest');
                      } else {
                        showToast(res.error || 'تعذر اعتماد طلب QR', 'amber');
                      }
                    };
                    if (cart.length > 0) {
                      openConfirm({
                        title: 'استبدال السلة الحالية؟',
                        message: 'توجد أصناف في السلة الحالية. هل تريد اعتماد طلب QR واستبدال السلة؟',
                        confirmLabel: 'اعتماد طلب QR',
                        onConfirm: runApproveCard,
                      });
                    } else {
                      void runApproveCard();
                    }
                  }}
                  className="btn btn-primary btn-sm"
                >
                  💳 شبكة
                </button>
                <button
                  type="button"
                  disabled={isSubmittingSale || !canSell}
                  onClick={() => {
                    if (!canSell) return;
                    if (!activeOpenShift) {
                      showToast('🔒 افتح وردية كاشير أولاً قبل اعتماد طلبات QR', 'amber');
                      return;
                    }
                    const runApproveCash = async () => {
                      loadQrPendingOrder(qr);
                      setAuthorizedDiscount(null);
                      setPaymentMethod('cash', qr.total, dec);
                      const loadedState = usePosStore.getState();
                      if (loadedState.discountInput > 0 && !hasBaseDiscountPerm) {
                        const targetVal = loadedState.discountInput;
                        setPendingDiscountPinAction(() => () => {
                          setAuthorizedDiscount({ mode: 'fixed', value: targetVal });
                          void handleCheckout(true);
                        });
                        showToast('🔐 كوبون الطلب غير متاح — يتطلب موافقة المشرف لتطبيق الخصم', 'amber');
                        return;
                      }
                      const res = await completeSale({
                        tenant: activeTenant,
                        branch: activeBranch,
                        staff: activeStaff,
                        allowTenantSync: isSuperAdmin || activeStaff.role === 'owner',
                        onTenantZatcaUpdated: (updatedTenant) => {
                          useAuthStore.setState((prev) => ({
                            activeTenant:
                              prev.activeTenant?.id === updatedTenant.id ? updatedTenant : prev.activeTenant,
                          }));
                        },
                      });
                      if (res.ok && res.order) {
                        setReceiptModalOrder(res.order);
                        void maybeAutoPrintEscPos(res.order);
                        showToast(`✅ تم اعتماد طلب QR #${res.order.invoice_number} (نقدي)`, 'forest');
                      } else {
                        showToast(res.error || 'تعذر اعتماد طلب QR', 'amber');
                      }
                    };
                    if (cart.length > 0) {
                      openConfirm({
                        title: 'استبدال السلة الحالية؟',
                        message: 'توجد أصناف في السلة الحالية. هل تريد اعتماد طلب QR واستبدال السلة؟',
                        confirmLabel: 'اعتماد طلب QR',
                        onConfirm: runApproveCash,
                      });
                    } else {
                      void runApproveCash();
                    }
                  }}
                  className="btn btn-soft btn-sm"
                >
                  💵 نقدي
                </button>
                <button
                  type="button"
                  disabled={isSubmittingSale || !canSell}
                  onClick={() => {
                    if (!canSell) return;
                    const doLoad = () => {
                      loadQrPendingOrder(qr);
                      setAuthorizedDiscount(null);
                      showToast(`📱 تم تحميل ${qrOrderLabel(qr)} للسلة`, 'forest');
                    };
                    if (cart.length > 0) {
                      openConfirm({
                        title: 'استبدال السلة الحالية؟',
                        message: 'توجد أصناف في السلة الحالية. هل تريد استبدالها بطلب QR؟',
                        confirmLabel: 'نعم، تحميل للسلة',
                        onConfirm: doLoad,
                      });
                    } else {
                      doLoad();
                    }
                  }}
                  className="btn btn-secondary btn-sm"
                >
                  🛒 للسلة
                </button>
                {!tablesDisabled && qr.table_number && qr.table_number !== 'سفري' && (
                  <button
                    type="button"
                    disabled={isSubmittingSale || isSendingToKitchen || !canSell}
                    onClick={async () => {
                      if (!canSell) return;
                      const res = await mergeQrOrderIntoTableTab({
                        qrOrder: qr,
                        tenantId: activeTenant.id,
                        branchId: activeBranch.id,
                        staffId: activeStaff.id,
                        staffName: activeStaff.name,
                      });
                      if (!res.ok || !res.tab) {
                        showToast(res.error || 'تعذر دمج طلب QR في حساب الطاولة', 'rose');
                        return;
                      }
                      if (activeTableTabId === res.tab.id) {
                        loadTableTab(res.tab);
                      }
                      showToast(
                        `🍽️ تم دمج طلب QR في حساب طاولة ${res.tab.table_number} وإرسال ${res.sentItemsCount} صنف للمطبخ`,
                        'forest'
                      );
                    }}
                    className="btn btn-accent btn-sm"
                    title="إضافة طلب الزبون مباشرة إلى حساب الطاولة المفتوح وإرساله للمطبخ (الدفع بعد الأكل)"
                  >
                    🍽️ لحساب الطاولة
                  </button>
                )}
                <button
                  type="button"
                  disabled={isSubmittingSale || !canSell}
                  onClick={() => {
                    if (!canSell) return;
                    void rejectQrPendingOrder(qr.id);
                  }}
                  className="btn btn-danger btn-icon-sm"
                  title="رفض الطلب"
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Conditional Waiter Calls Strip (Hidden when 0 or when tables are disabled) */}
      {!tablesDisabled && waiterCalls.length > 0 && (
        <div className="bg-blue-50 border border-blue-200 rounded-2xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-extrabold text-blue-900">
            🔔 نداءات الطاولات المفتوحة ({waiterCalls.length}):
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {waiterCalls.map((wc) => {
              const matchingTab = tableTabs.find(
                (t) => normalizeTableNumber(t.table_number) === normalizeTableNumber(wc.table_number)
              );
              return (
                <div
                  key={wc.id}
                  className="bg-white border border-blue-200 rounded-xl px-2.5 py-1 flex items-center gap-1.5 text-xs"
                >
                  <span className="font-extrabold text-blue-900">
                    🍽️ طاولة {wc.table_number} —{' '}
                    {wc.call_type === 'bill'
                      ? 'طلب الفاتورة'
                      : wc.call_type === 'supplies'
                      ? 'ماء / مناديل'
                      : 'نداء المضيف'}
                  </span>
                  {wc.call_type === 'bill' && matchingTab && (
                    <>
                      <button
                        type="button"
                        onClick={() => setPreCheckTab(matchingTab)}
                        className="btn btn-accent btn-sm !h-7 !px-2 text-[11px]"
                        title="طباعة شيك مبدئي للطاولة"
                      >
                        🧾 شيك
                      </button>
                      <button
                        type="button"
                        onClick={() => handleOpenTableTabIntoCart(matchingTab)}
                        className="btn btn-primary btn-sm !h-7 !px-2 text-[11px]"
                        title="فتح حساب الطاولة للسداد"
                      >
                        💳 سداد
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => void resolveWaiterCall(wc.id)}
                    className="btn btn-soft btn-sm !h-7"
                  >
                    ✓ تم
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Conditional Active Prep Queue Strip in POS (lets cashiers manage prep without a 2nd screen) */}
      {isFeatureOn(activeTenant, 'prepScreen') && showTools && (isSweetsShop || autoPrintPrep) && inProgressPrepTickets.length > 0 && (
        <div className="bg-amber-50/80 border border-amber-200 rounded-2xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-extrabold text-amber-950">
            🧁 طلبات بانتظار / قيد التحضير ({inProgressPrepTickets.length}):
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {inProgressPrepTickets.slice(0, 6).map((tk) => (
              <div
                key={tk.id}
                className="bg-white border border-amber-200 rounded-xl px-2.5 py-1 flex items-center gap-1.5 text-xs"
              >
                <span className="font-mono font-extrabold text-forest">
                  #{tk.pager_number || tk.invoice_number}
                </span>
                <span className="text-[11px] font-bold text-gray-600">
                  {tk.status === 'pending' ? 'جديد' : 'قيد التحضير'} ({(tk.items || []).reduce((s, i) => s + i.qty, 0)})
                </span>
                {tk.status === 'pending' ? (
                  <button
                    type="button"
                    onClick={() => void advanceKdsTicketStatus(tk.id, 'preparing')}
                    className="btn btn-secondary btn-sm !h-7 !px-2 text-[11px]"
                  >
                    🔥 بدء
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={async () => {
                    await advanceKdsTicketStatus(tk.id, 'ready');
                    playPagerChime(activeTenant.sound_enabled ?? true);
                    showToast(`🔔 الطلب #${tk.pager_number || tk.invoice_number} جاهز للاستلام`, 'forest');
                  }}
                  className="btn btn-accent btn-sm !h-7 !px-2 text-[11px]"
                >
                  🔔 جاهز
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Conditional Ready Pager Delivery Strip (Hidden when 0) */}
      {isFeatureOn(activeTenant, 'prepScreen') && readyTickets.length > 0 && (
        <div className="bg-emerald-50 border border-emerald-300 rounded-2xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-extrabold text-emerald-950">
            📟 {isSweetsShop ? 'طلبات جاهزة للاستلام' : 'طلبات جاهزة للاستلام من المطبخ'} ({readyTickets.length}):
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {readyTickets.map((tk) => {
              const linkedOrd = orders.find((o) => o.id === tk.order_id);
              const waPhone = normalizePhoneForWhatsApp(
                linkedOrd?.customer_phone || '',
                activeTenant.currency_code
              );
              return (
                <div
                  key={tk.id}
                  className="bg-white border border-emerald-200 rounded-xl px-2.5 py-1 flex items-center gap-1.5 text-xs"
                >
                  <span className="font-mono font-extrabold text-forest">{tk.pager_number}</span>
                  <span className="text-[11px] font-bold text-gray-600">
                    {tk.order_type === 'dine_in' ? `طاولة ${tk.table_number || '1'}` : 'سفري'}
                  </span>
                  {waPhone && (
                    <a
                      href={`https://wa.me/${waPhone}?text=${encodeURIComponent(
                        `مرحباً ${linkedOrd?.customer_name || ''}، طلبك رقم (${tk.pager_number}) جاهز للاستلام في ${activeTenant.name_ar}! 🍽️`
                      )}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-soft btn-sm !h-7 !px-2"
                      title="إشعار العميل عبر واتساب بأن طلبه جاهز"
                    >
                      💬
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => void advanceKdsTicketStatus(tk.id, 'completed')}
                    className="btn btn-primary btn-sm !h-7"
                  >
                    ✓ تم التسليم
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

          {/* Search & Language Switcher Row */}
          <div className="bg-white rounded-2xl p-3 border border-gray-200 flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[180px]">
              <span className="absolute inset-y-0 right-3 flex items-center text-gray-400 text-xs pointer-events-none">
                🔍
              </span>
              <input name="pos_page_text_1"
                ref={searchInputRef}
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && searchInput.trim()) {
                    e.preventDefault();
                    handleScannedBarcodeInput(searchInput, false);
                  }
                }}
                placeholder={simpleView ? 'ابحث عن صنف...' : 'ابحث بالاسم أو امسح الباركود / ملصق الميزان (F2)...'}
                className="w-full h-9 pr-9 pl-3 bg-stoneBg border border-gray-200 rounded-xl text-xs font-bold focus:outline-none focus:border-forest focus:bg-white"
              />
            </div>

            {showTools && (
            <button
              type="button"
              onClick={() => setCameraScannerOpen(true)}
              className="btn btn-secondary btn-sm"
              title="مسح باركود المنتج أو ملصق الميزان (EAN-13) بالكاميرا"
            >
              <span>📷</span>
              <span className="hidden sm:inline">كاميرا</span>
            </button>
            )}

            {showWeightButton && (
            <button
              type="button"
              onClick={() => setScaleBarOpen((v) => !v)}
              className={`btn btn-sm ${
                scaleLabel || activeScaleWeightKg ? 'btn-accent' : 'btn-secondary'
              }`}
              title="الميزان الرقمي والبيع بالوزن (كجم)"
            >
              <span>⚖️</span>
              <span>
                {activeScaleWeightKg ? `${activeScaleWeightKg} كجم` : scaleLabel ? 'ميزان متصل' : 'وزن / ميزان'}
              </span>
            </button>
            )}

            {isFeatureOn(activeTenant, 'quickItem') && showTools && (
            <button
              type="button"
              disabled={!canSell}
              onClick={() => {
                if (!canSell) return;
                setQuickItemOpen(true);
              }}
              className="btn btn-soft btn-sm disabled:opacity-50"
            >
              <span>⚡</span>
              <span>صنف سريع</span>
            </button>
            )}

            {showTools && (
            <div className="segmented-group">
              {(
                [
                  ['ar', 'عربي'],
                  ['en', 'EN'],
                  ['both', 'مزدوج'],
                ] as const
              ).map(([m, lbl]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => void handleLanguageChange(m)}
                  className={`segmented-item !h-7 !px-2 !text-[11px] ${
                    langMode === m ? 'is-active' : ''
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
            )}
          </div>

          {/* Categories Filter Strip */}
          <div data-tour="products" className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
            <button
              type="button"
              onClick={() => setSelectedCatId('ALL')}
              className={`btn btn-sm shrink-0 ${
                selectedCatId === 'ALL' ? 'btn-primary' : 'btn-secondary'
              }`}
            >
              <span>📋</span>
              <span>{langMode === 'en' ? 'All Items' : 'الكل'}</span>
            </button>
            <button
              type="button"
              onClick={() => setSelectedCatId('POPULAR')}
              className={`btn btn-sm shrink-0 ${
                selectedCatId === 'POPULAR' ? 'btn-accent' : 'btn-secondary'
              }`}
            >
              <span>🔥</span>
              <span>{langMode === 'en' ? 'Most Popular' : 'الأكثر طلباً'}</span>
            </button>
            {activeCategories.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setSelectedCatId(cat.id)}
                className={`btn btn-sm shrink-0 ${
                  selectedCatId === cat.id ? 'btn-primary' : 'btn-secondary'
                }`}
              >
                <span>{cat.emoji || '🍽️'}</span>
                <span>{uiLabel(cat.name_ar, cat.name_en, langMode)}</span>
              </button>
            ))}
          </div>

          {/* Digital Scale & Quick Weight Bar for Sweets / Bakery Weight Sales */}
          {scaleBarOpen && showWeightButton && (
            <div className="bg-amber-50/90 border border-amber-200 rounded-2xl p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-extrabold text-amber-950">⚖️ البيع بالوزن (كجم):</span>
                {([0.25, 0.5, 0.75, 1, 1.5, 2] as const).map((w) => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => setManualWeightKg(String(w))}
                    className={`px-2 py-1 rounded-lg font-extrabold text-[11px] border ${
                      Number(manualWeightKg) === w
                        ? 'bg-forest text-white border-forest'
                        : 'bg-white text-amber-950 border-amber-300 hover:bg-amber-100'
                    }`}
                  >
                    {w} كجم
                  </button>
                ))}
                <input name="pos_page_number_2"
                  type="number"
                  step="0.05"
                  min="0"
                  dir="ltr"
                  inputMode="decimal"
                  aria-label="وزن مخصص بالكيلوجرام"
                  value={manualWeightKg}
                  onChange={(e) => setManualWeightKg(e.target.value)}
                  placeholder="وزن آخر..."
                  className="w-20 h-7 px-2 bg-white border border-amber-300 rounded-lg text-center font-mono text-xs font-bold"
                />
                {manualWeightKg && (
                  <button
                    type="button"
                    onClick={() => setManualWeightKg('')}
                    className="text-[11px] font-bold text-rose-700 hover:underline px-1"
                  >
                    تصفير
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                {scaleReading && (
                  <span className="px-2 py-1 rounded-lg bg-emerald-100 border border-emerald-300 text-emerald-900 font-mono font-extrabold text-[11px]">
                    قراءة الميزان: {scaleReading.weightKg.toFixed(3)} كجم {scaleReading.stable ? '✓' : '…'}
                  </span>
                )}
                {isDigitalScaleWebSerialSupported() && (
                  <button
                    type="button"
                    disabled={scaleBusy}
                    onClick={() => void handleToggleDigitalScale()}
                    className={`btn btn-sm !h-7 ${scaleLabel ? 'btn-danger' : 'btn-primary'}`}
                  >
                    {scaleBusy ? '⏳...' : scaleLabel ? '🔌 فصل الميزان' : '🔌 ربط ميزان USB/Serial'}
                  </button>
                )}
              </div>
            </div>
          )}

          {/* High-Performance Matte Products Grid (Zero backdrop-blur or infinite CSS animations) */}
          <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-2.5">
            {filteredProducts.length === 0 ? (
              <div className="col-span-full bg-white rounded-2xl border border-gray-200 p-10 text-center text-xs font-bold text-gray-600">
                لا توجد أصناف مطابقة للبحث
              </div>
            ) : (
              filteredProducts.map((prod) => {
                const recipe = productRecipes.filter((r) => r.product_id === prod.id);
                const portions = calculateMaxProduciblePortions(recipe, rawMaterials);
                const isLowBom = portions !== null && portions <= 5;

                return (
                  <div
                    key={prod.id}
                    className={`bg-white rounded-2xl border p-2.5 flex flex-col justify-between gap-2 transition-colors ${
                      !prod.available
                        ? 'border-rose-200 opacity-60 bg-rose-50/30'
                        : 'border-gray-200 hover:border-forest'
                    }`}
                  >
                    <button
                      type="button"
                      disabled={!prod.available || !canSell}
                      onClick={() => {
                        if (!canSell) return;
                        if (pickProduct(prod, activeScaleWeightKg ?? 1) && manualWeightKg) {
                          showToast(`⚖️ أُضيف ${prod.name_ar} (${activeScaleWeightKg} كجم)`, 'forest');
                          setManualWeightKg('');
                        }
                      }}
                      className="text-right space-y-1.5 flex-1 flex flex-col justify-start disabled:cursor-not-allowed"
                    >
                      <div className={`${simpleView ? 'h-24' : 'h-20'} w-full shrink-0 rounded-xl bg-stoneBg flex items-center justify-center overflow-hidden relative`}>
                        {prod.image_url ? (
                          <img
                            src={prod.image_url}
                            alt={prod.name_ar}
                            loading="lazy"
                            decoding="async"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <span className={simpleView ? 'text-5xl' : 'text-3xl'}>{prod.emoji || '🍽️'}</span>
                        )}

                        {!prod.available ? (
                          <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-md bg-rose-600 text-white text-[10px] font-extrabold">
                            نفد
                          </span>
                        ) : isLowBom ? (
                          <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-md bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-extrabold">
                            متبقي {portions}
                          </span>
                        ) : null}
                      </div>

                      <ItemName nameAr={prod.name_ar} nameEn={prod.name_en} mode={langMode} wrap />
                    </button>

                    <div className="flex items-center justify-between gap-1 pt-1 border-t border-gray-100">
                      <span
                        className={`${simpleView ? 'text-base' : 'text-xs'} font-extrabold text-forest whitespace-nowrap`}
                      >
                        {(() => {
                          const resolved = resolveCustomerProductPrice(
                            prod,
                            {
                              customer_type: pricingTier,
                              custom_prices: selectedCustomerCustomPrices,
                            },
                            pricingTier
                          );
                          if (getSizes(prod).length > 1) return `من ${fmt(resolved.unitPrice)}`;
                          if (resolved.source === 'custom') return `${fmt(resolved.unitPrice)} ⭐`;
                          if (resolved.source === 'wholesale') return `${fmt(resolved.unitPrice)} 🏷️`;
                          return fmt(resolved.unitPrice);
                        })()}
                      </span>
                      {itemOptionsOn && (
                      <button
                        type="button"
                        disabled={!prod.available || !canSell}
                        onClick={() => {
                          if (!canSell) return;
                          setCustModalCartItem(null);
                          setCustModalProduct(prod);
                        }}
                        title="تخصيص الإضافات والملاحظات"
                        className="btn btn-ghost btn-icon-sm"
                      >
                        ⚙️
                      </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* RIGHT/END: Sticky Checkout Cart Panel */}
        <div
          id="pos-cart-panel"
          ref={setCartPanelEl}
          className="lg:col-span-5 xl:col-span-4 min-w-0 bg-white rounded-2xl border border-gray-200 p-3 space-y-2.5 lg:sticky lg:top-20 scroll-mt-20 lg:flex lg:flex-col lg:overflow-hidden"
        >
          {/* Order Type & Table Picker Row */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-gray-100 lg:shrink-0">
            {activeChannel && !activeTableTab ? (
              <ChannelPicker
                tenant={activeTenant}
                value={activeChannel.id}
                onChange={(next) => {
                  setChannel(next);
                  if (!tablesDisabled) setOrderType(next === 'dine_in' ? 'dine_in' : 'takeaway');
                }}
              />
            ) : tablesDisabled && !activeTableTab ? (
              <div className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl bg-forest-soft border border-forest/20 text-xs font-extrabold text-forest">
                <span>🛍️</span>
                <span>بيع مباشر / استلام من المحل</span>
              </div>
            ) : (
              <div className="segmented-group">
                <button
                  type="button"
                  onClick={() => setOrderType('dine_in')}
                  className={`segmented-item !h-8 !px-2.5 ${
                    orderType === 'dine_in' ? 'is-active' : ''
                  }`}
                >
                  🍽️ محلي
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (activeTableTab) {
                      showToast('🍽️ أغلق معاينة حساب الطاولة المفتوح أولاً لبدء طلب سفري جديد', 'amber');
                      return;
                    }
                    setOrderType('takeaway');
                  }}
                  className={`segmented-item !h-8 !px-2.5 ${
                    orderType === 'takeaway' ? 'is-active' : ''
                  }`}
                >
                  🛍️ سفري
                </button>
              </div>
            )}

            <div className="flex items-center gap-1.5">
              {!tablesDisabled && orderType === 'dine_in' && (
                <button
                  type="button"
                  onClick={() => setTablePickerOpen(true)}
                  className="btn btn-soft btn-sm"
                >
                  <span>🪑</span>
                  <span>طاولة {tableNumber || '1'}</span>
                </button>
              )}
              {cart.length > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    clearCart();
                    setAuthorizedDiscount(null);
                  }}
                  className="btn btn-danger btn-sm"
                  title="تفريغ السلة"
                >
                  🗑️ تفريغ
                </button>
              ) : lastClearedCart ? (
                <button
                  type="button"
                  onClick={() => {
                    if (undoClearCart()) {
                      showToast('↩️ تم التراجع واستعادة السلة السابقة', 'forest');
                    }
                  }}
                  className="btn btn-accent btn-sm"
                  title="استعادة السلة التي تم تفريغها"
                >
                  ↩️ تراجع
                </button>
              ) : null}
            </div>
          </div>

          {/* Scrolling middle: items + optional details. Total and payment stay pinned below. */}
          <div
            ref={cartScrollRef}
            className="space-y-2.5 lg:flex-1 lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain"
          >
          {/* Active Open Table Tab Banner OR Occupied Table Quick Hint */}
          {activeTableTab ? (
            <div className="bg-emerald-50 border border-forest/40 rounded-xl p-2.5 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-black text-forest truncate">
                    🍽️ حساب طاولة {activeTableTab.table_number} مفتوح
                    {activeTableTab.rounds_count > 0 ? ` • جولة ${activeTableTab.rounds_count}` : ''}
                    {guestsCount > 1 ? ` • 👥 ${guestsCount}` : ''}
                  </p>
                  <p className="text-[10px] font-bold text-emerald-800">
                    {unsentDeltaCount > 0
                      ? `🆕 يوجد ${unsentDeltaCount} صنف جديد بانتظار الإرسال للمطبخ`
                      : '✓ كل الأصناف أُرسلت للمطبخ — جاهز للشيك المبدئي أو السداد'}
                  </p>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {!isActiveTabStale &&
                    (activeTableTab.items || []).reduce((s, i) => s + i.qty, 0) >= 2 && (
                      <button
                        type="button"
                        onClick={() => setSplitTargetTab(activeTableTab)}
                        className="btn btn-secondary btn-sm !h-7 !px-2 text-[11px]"
                        title="تقسيم حساب الطاولة إلى فاتورتين أو أكثر"
                      >
                        ✂️ تقسيم
                      </button>
                    )}
                  <button
                    type="button"
                    onClick={() =>
                      setPreCheckTab({
                        ...activeTableTab,
                        items: cart.map((i) => ({ ...i })),
                        guests_count: guestsCount,
                        customer_name: customerName,
                        customer_phone: customerPhone,
                        notes,
                        coupon_code: appliedCoupon?.code ?? null,
                        discount_mode: discountMode,
                        discount_input: discountInput,
                      })
                    }
                    className="btn btn-soft btn-sm !h-7 !px-2 text-[11px]"
                    title="طباعة كشف حساب مبدئي للطاولة قبل السداد"
                  >
                    🧾 شيك مبدئي
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      clearCart(true);
                      setAuthorizedDiscount(null);
                      setCouponInput('');
                    }}
                    className="btn btn-secondary btn-icon-sm !w-7 !h-7"
                    title="إغلاق المعاينة وإبقاء حساب الطاولة مفتوحاً"
                  >
                    ✕
                  </button>
                </div>
              </div>
              {isActiveTabStale && (
                <div className="bg-amber-50 border border-amber-300 rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-extrabold text-amber-950">
                    🔄 تم تحديث حساب الطاولة من جهاز آخر!
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      loadTableTab(activeTableTab);
                      showToast(`🔄 تم تحديث سلة طاولة ${activeTableTab.table_number} بأحدث الأصناف`, 'forest');
                    }}
                    className="btn btn-accent btn-sm !h-7 shrink-0 text-[11px]"
                  >
                    تحديث السلة الآن
                  </button>
                </div>
              )}
            </div>
          ) : (
            orderType === 'dine_in' &&
            selectedTableOpenTab && (
              <div className="bg-amber-50 border border-amber-300 rounded-xl px-2.5 py-2 flex items-center justify-between gap-2 text-[11px]">
                <span className="font-extrabold text-amber-950 truncate">
                  🍽️ طاولة {selectedTableOpenTab.table_number} مفتوحة (
                  {fmt(computeTableTabSubtotal(selectedTableOpenTab.items || [], dec))})
                </span>
                <button
                  type="button"
                  onClick={() => handleOpenTableTabIntoCart(selectedTableOpenTab)}
                  className="btn btn-accent btn-sm !h-7 shrink-0 text-[11px]"
                >
                  فتح الحساب
                </button>
              </div>
            )
          )}

          {/* Cart Items List */}
          <div className="space-y-2 max-h-[34vh] overflow-y-auto lg:max-h-none lg:overflow-visible">
            {cart.length === 0 ? (
              <div className="py-6 text-center space-y-1.5">
                <p className="text-2xl">🛒</p>
                <p className="text-xs font-extrabold text-gray-700">سلة الطلب فارغة</p>
                <p className="text-[11px] text-gray-600">اضغط على أي صنف لإضافته فوراً</p>
              </div>
            ) : (
              cart.map((item) => {
                const lineTotal = roundMoney(item.unit_price * item.qty, dec);
                const prodObj = products.find((p) => p.id === item.product_id);
                const sentQtyForItem = activeTableTab
                  ? normalizeQty(activeTableTabSentQty[item.cart_key])
                  : 0;
                const unsentQtyForItem = activeTableTab
                  ? normalizeQty(item.qty - sentQtyForItem)
                  : 0;
                return (
                  <div
                    key={item.cart_key}
                    data-cart-row
                    className="bg-stoneBg rounded-xl p-2 border border-gray-200 space-y-1.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <ItemName
                          nameAr={item.name_ar}
                          nameEn={item.name_en}
                          mode={langMode}
                          prefix={item.emoji}
                        />
                        {activeTableTab && (sentQtyForItem > 0 || unsentQtyForItem > 0) && (
                          <div className="flex flex-wrap gap-1 mt-1">
                            {sentQtyForItem > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10px] font-bold">
                                ✓ بالمطبخ ×{Math.min(item.qty, sentQtyForItem)}
                              </span>
                            )}
                            {unsentQtyForItem > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-300 text-[10px] font-bold">
                                🆕 جديد +{unsentQtyForItem}
                              </span>
                            )}
                          </div>
                        )}
                        {(visibleModifiers(item.modifiers).length > 0 ||
                          item.removals?.length > 0 ||
                          item.item_note) && (
                          <div className="flex flex-wrap gap-1 mt-1">
                            {visibleModifiers(item.modifiers).map((m) => (
                              <span
                                key={m.id}
                                className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10px] font-bold"
                              >
                                +{uiLabel(m.name_ar, m.name_en || smartTranslateFoodPhraseEn(m.name_ar), langMode)}
                              </span>
                            ))}
                            {item.removals?.map((r) => (
                              <span
                                key={r.id}
                                className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 text-[10px] font-bold"
                              >
                                🚫 {uiLabel(r.name_ar, r.name_en || smartTranslateFoodPhraseEn(r.name_ar), langMode)}
                              </span>
                            ))}
                            {item.item_note && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-bold">
                                📝 {item.item_note}
                              </span>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {prodObj && (isFeatureOn(activeTenant, 'itemOptions') || needsChoice(prodObj)) && (
                          <button
                            type="button"
                            onClick={() => {
                              setCustModalProduct(prodObj);
                              setCustModalCartItem(item);
                            }}
                            title="تخصيص الصنف"
                            className="btn btn-secondary btn-icon-sm"
                          >
                            ⚙️
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            if (sentQtyForItem > 0) {
                              showToast(
                                '⚠️ تم حذف صنف سبق إرساله للمطبخ — تأكد من إبلاغ المطبخ.',
                                'amber'
                              );
                            }
                            removeItem(item.cart_key);
                          }}
                          className="btn btn-danger btn-icon-sm"
                          title="حذف الصنف"
                        >
                          ✕
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            if (sentQtyForItem > 0 && item.qty <= sentQtyForItem) {
                              showToast(
                                '⚠️ تم تقليل كمية صنف سبق إرساله للمطبخ — تأكد من إبلاغ المطبخ.',
                                'amber'
                              );
                            }
                            updateItemQty(item.cart_key, -1);
                          }}
                          aria-label={`تقليل كمية ${item.name_ar}`}
                          className="btn btn-secondary btn-icon-sm !w-9 !h-9 !text-base"
                        >
                          −
                        </button>
                        <input name="pos_page_number_3"
                          type="number"
                          min={0.05}
                          max={9999}
                          step="any"
                          dir="ltr"
                          inputMode="decimal"
                          aria-label={`كمية أو وزن ${item.name_ar}`}
                          value={item.qty}
                          onChange={(e) => {
                            if (e.target.value === '') return;
                            const n = Number(e.target.value);
                            if (Number.isFinite(n) && n > 0) {
                              setItemExactQty(item.cart_key, Math.min(9999, Number(n.toFixed(3))));
                            }
                          }}
                          className="w-14 h-9 bg-white border border-gray-200 rounded-lg text-center text-sm font-extrabold font-mono"
                        />
                        <button
                          type="button"
                          onClick={() => updateItemQty(item.cart_key, 1)}
                          aria-label={`زيادة كمية ${item.name_ar}`}
                          className="btn btn-secondary btn-icon-sm !w-9 !h-9 !text-base"
                        >
                          +
                        </button>
                      </div>

                      <span className="text-sm font-extrabold text-forest whitespace-nowrap">
                        {fmt(lineTotal)}
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {stampsConfig && (
            <StampsBar
              phone={customerPhone}
              onPhone={(phone) => {
                setCustomerPhone(phone);
                setPendingLoyaltyPoints(0);
                setUseFreeItem(false);
              }}
              saved={Number(matchedCustomer?.stamps) || 0}
              target={stampsConfig.target}
              result={stamps}
              useFree={useFreeItem}
              onUseFree={setUseFreeItem}
              formatPrice={fmt}
            />
          )}

          {/* Collapsible Extra Options: Customer & Loyalty & Notes + Discounts & Coupons */}
          {/* Active Wholesale / Credit Customer Banner */}
          {(selectedCreditCustomer?.customer_type === 'wholesale' ||
            pricingTier === 'wholesale' ||
            countCustomerCustomPrices(selectedCreditCustomer) > 0) && (
            <div className="bg-blue-50 border border-blue-200 rounded-xl px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]">
              <span className="font-extrabold text-blue-900 truncate">
                🏪 {selectedCreditCustomer ? selectedCreditCustomer.name : 'تسعير الجملة'} •{' '}
                {countCustomerCustomPrices(selectedCreditCustomer) > 0
                  ? `⭐ ${countCustomerCustomPrices(selectedCreditCustomer)} سعر خاص مفعّل`
                  : 'أسعار الجملة مفعّلة'}
              </span>
              <button
                type="button"
                onClick={() => selectCustomerForOrder(null, products, dec)}
                className="text-[10px] font-extrabold text-blue-700 hover:underline shrink-0"
              >
                إلغاء
              </button>
            </div>
          )}

          {extraDetailsOpen && showCustomerButton && (
            <div className="bg-stoneBg rounded-2xl p-3 border border-gray-200 space-y-2 text-xs">
              {wholesaleOrCreditCustomers.length > 0 && (
                <div className="space-y-1">
                  <label htmlFor="pos-wholesale-cust" className="font-extrabold text-blue-900 block text-[11px]">
                    🏪 اختيار عميل جملة / آجل معتمد:
                  </label>
                  <select
                    id="pos-wholesale-cust"
                    value={selectedCreditCustomer?.id || ''}
                    onChange={(e) => {
                      const picked = customers.find((c) => c.id === e.target.value) || null;
                      selectCustomerForOrder(picked, products, dec);
                    }}
                    className="w-full h-9 px-2.5 bg-white border border-blue-200 rounded-xl font-bold text-gray-800"
                  >
                    <option value="">— بيع قطاعي عادي —</option>
                    {wholesaleOrCreditCustomers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.customer_type === 'wholesale' ? '🏪 ' : '⭐ '}
                        {c.name} ({c.phone})
                        {c.credit_enabled ? ' • آجل' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div className="flex items-center justify-between bg-white rounded-xl px-2.5 py-1.5 border border-gray-200">
                <span className="font-bold text-gray-600 text-[11px]">قائمة الأسعار:</span>
                <div className="segmented-group">
                  <button
                    type="button"
                    onClick={() => setPricingTier('retail', products, dec)}
                    className={`segmented-item !h-6 !px-2 !text-[10px] ${pricingTier === 'retail' ? 'is-active' : ''}`}
                  >
                    قطاعي
                  </button>
                  <button
                    type="button"
                    onClick={() => setPricingTier('wholesale', products, dec)}
                    className={`segmented-item !h-6 !px-2 !text-[10px] ${pricingTier === 'wholesale' ? 'is-active' : ''}`}
                  >
                    🏪 جملة
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input name="pos_page_text_4"
                  type="text"
                  list="pos-customer-names"
                  value={customerName}
                  onChange={(e) => {
                    const val = e.target.value;
                    setCustomerName(val);
                    if (!customerPhone.trim()) {
                      const byName = customers.find(
                        (c) => c.name.trim().toLowerCase() === val.trim().toLowerCase()
                      );
                      if (byName) setCustomerPhone(byName.phone);
                    }
                  }}
                  placeholder="اسم العميل (اختياري)"
                  className="h-9 px-2.5 bg-white border border-gray-200 rounded-xl font-bold focus:outline-none focus:border-forest"
                />
                <input name="pos_page_tel_5"
                  type="tel"
                  dir="ltr"
                  list="pos-customer-phones"
                  value={customerPhone}
                  onChange={(e) => {
                    const val = e.target.value;
                    setCustomerPhone(val);
                    setPendingLoyaltyPoints(0);
                    const found = findCustomerByPhone(val);
                    if (found && !customerName.trim()) {
                      setCustomerName(found.name);
                    }
                  }}
                  placeholder="05xxxxxxxx"
                  className="h-9 px-2.5 bg-white border border-gray-200 rounded-xl font-mono font-bold focus:outline-none focus:border-forest"
                />
                <datalist id="pos-customer-names">
                  {customers.slice(0, 40).map((c) => (
                    <option key={c.id} value={c.name}>
                      {c.phone}
                    </option>
                  ))}
                </datalist>
                <datalist id="pos-customer-phones">
                  {customers.slice(0, 40).map((c) => (
                    <option key={c.id} value={c.phone}>
                      {c.name}
                    </option>
                  ))}
                </datalist>
              </div>

              {matchedCustomer && (
                <div className="bg-white rounded-xl p-2 border border-emerald-200 flex items-center justify-between gap-2">
                  <div className="text-[11px]">
                    <span className={`px-1.5 py-0.5 rounded font-extrabold ${getCustomerLoyaltyTier(matchedCustomer.loyalty_points).badgeClass}`}>
                      {getCustomerLoyaltyTier(matchedCustomer.loyalty_points).label}
                    </span>
                    <span className="mr-1.5 font-extrabold text-amber-700">
                      🏆 {matchedCustomer.loyalty_points} نقطة
                    </span>
                  </div>
                  {matchedCustomer.loyalty_points >= 10 && hasCouponsFeature && (
                    <button
                      type="button"
                      onClick={() =>
                        setPendingLoyaltyPoints(pendingLoyaltyPoints > 0 ? 0 : 10)
                      }
                      className={`btn btn-sm !h-7 ${
                        pendingLoyaltyPoints > 0 ? 'btn-accent' : 'btn-soft'
                      }`}
                    >
                      {pendingLoyaltyPoints > 0 ? '✓ مستبدل (10 ن)' : 'استبدال 10 ن (5)'}
                    </button>
                  )}
                </div>
              )}

              {orderType === 'dine_in' && (
                <div className="bg-white rounded-xl px-2.5 py-1.5 border border-gray-200 flex items-center justify-between gap-2">
                  <span className="font-extrabold text-gray-700">👥 عدد الضيوف على الطاولة:</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={guestsCount <= 1}
                      onClick={() => setGuestsCount(guestsCount - 1)}
                      className="btn btn-secondary btn-icon-sm !w-7 !h-7 disabled:opacity-40"
                    >
                      −
                    </button>
                    <span className="w-7 text-center font-black text-forest">{guestsCount}</span>
                    <button
                      type="button"
                      disabled={guestsCount >= 99}
                      onClick={() => setGuestsCount(guestsCount + 1)}
                      className="btn btn-secondary btn-icon-sm !w-7 !h-7 disabled:opacity-40"
                    >
                      +
                    </button>
                  </div>
                </div>
              )}

              <input name="pos_page_text_6"
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="📝 ملاحظة عامة للطلب (اختياري)..."
                className="w-full h-9 px-2.5 bg-white border border-gray-200 rounded-xl font-bold focus:outline-none focus:border-forest"
              />
            </div>
          )}

          {discountBarOpen && showDiscountButton && (
            <div className="bg-stoneBg rounded-2xl p-3 border border-gray-200 space-y-2.5 text-xs">
              {/* Manual Discount Row (Supervisor PIN guarded if cashier) */}
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-extrabold text-gray-700">🏷️ خصم يدوي:</span>
                  {!hasBaseDiscountPerm && (
                    <span className="text-[10px] font-extrabold text-amber-700">
                      {authorizedDiscount
                        ? `🔓 مفوّض حتى ${authorizedDiscount.value}${authorizedDiscount.mode === 'percent' ? '%' : ` ${currencySymbol}`}`
                        : '🔐 يتطلب رمز المشرف عند التطبيق'}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <div className="segmented-group">
                    <button
                      type="button"
                      onClick={() => {
                        setDiscountMode('fixed');
                        if (!hasBaseDiscountPerm) setAuthorizedDiscount(null);
                      }}
                      className={`segmented-item !h-7 !px-2 ${
                        discountMode === 'fixed' ? 'is-active' : ''
                      }`}
                    >
                      {currencySymbol}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDiscountMode('percent');
                        if (!hasBaseDiscountPerm) setAuthorizedDiscount(null);
                      }}
                      className={`segmented-item !h-7 !px-2 ${
                        discountMode === 'percent' ? 'is-active' : ''
                      }`}
                    >
                      %
                    </button>
                  </div>
                  <input name="pos_page_number_7"
                    type="number"
                    min="0"
                    step="any"
                    dir="ltr"
                    value={discountInput || ''}
                    onChange={(e) => {
                      const val = Math.max(0, Number(e.target.value) || 0);
                      if (val > 0 && !isDiscountAuthorizedFor(discountMode, val)) {
                        const modeSnapshot = discountMode;
                        setPendingDiscountPinAction(() => () => {
                          setAuthorizedDiscount({ mode: modeSnapshot, value: val });
                          setDiscountInput(val);
                        });
                        return;
                      }
                      setDiscountInput(val);
                    }}
                    placeholder="0"
                    className="flex-1 h-9 px-2.5 bg-white border border-gray-200 rounded-xl font-extrabold text-forest"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                  {[5, 10, 15, 20].map((pct) => (
                    <button
                      key={pct}
                      type="button"
                      onClick={() => {
                        const applyPct = () => {
                          setDiscountMode('percent');
                          setDiscountInput(pct);
                        };
                        if (!isDiscountAuthorizedFor('percent', pct)) {
                          setPendingDiscountPinAction(() => () => {
                            setAuthorizedDiscount({ mode: 'percent', value: pct });
                            applyPct();
                          });
                          return;
                        }
                        applyPct();
                      }}
                      className={`px-2 py-0.5 rounded-lg border text-[10px] font-extrabold ${
                        discountMode === 'percent' && discountInput === pct
                          ? 'bg-forest text-white border-forest'
                          : 'bg-white border-gray-200 text-gray-700 hover:border-forest'
                      }`}
                    >
                      {pct}%
                    </button>
                  ))}
                  {discountInput > 0 && (
                    <button
                      type="button"
                      onClick={() => setDiscountInput(0)}
                      className="px-2 py-0.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-[10px] font-extrabold"
                    >
                      مسح
                    </button>
                  )}
                </div>
              </div>

              {/* Coupon Input Row */}
              <div className="space-y-1">
                <span className="font-extrabold text-gray-700 block">🎟️ كود خصم (كوبون):</span>
                <div className="flex items-center gap-1.5">
                  <input name="pos_page_text_8"
                    type="text"
                    dir="ltr"
                    value={couponInput}
                    onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
                    placeholder="WELCOME10"
                    className="flex-1 h-9 px-2.5 bg-white border border-gray-200 rounded-xl font-mono font-extrabold uppercase"
                  />
                  {appliedCoupon ? (
                    <button
                      type="button"
                      onClick={() => {
                        clearCoupon();
                        setCouponInput('');
                      }}
                      className="btn btn-danger btn-sm"
                    >
                      إلغاء
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleApplyCoupon}
                      className="btn btn-primary btn-sm"
                    >
                      تطبيق
                    </button>
                  )}
                </div>
                {appliedCoupon && (
                  <p className="text-[11px] font-extrabold text-emerald-700">
                    ✓ مفعّل: {appliedCoupon.code} (خصم {fmt(couponDiscount)})
                  </p>
                )}
              </div>
            </div>
          )}

          </div>

          {/* Pinned footer: payment, total, and checkout */}
          <div className="space-y-2 lg:shrink-0 lg:border-t lg:border-gray-100 lg:pt-2.5">
          {/* Customer & discount toggles stay reachable however long the cart is */}
          {(showCustomerButton || showDiscountButton) && (
          <div className="grid grid-flow-col auto-cols-fr gap-1.5">
            {showCustomerButton && (
            <button
              type="button"
              aria-expanded={extraDetailsOpen}
              onClick={() => setExtraDetailsOpen((v) => !v)}
              className={`btn btn-sm ${extraDetailsOpen || selectedCreditCustomer ? 'btn-soft' : 'btn-ghost'}`}
            >
              <span>👤</span>
              <span>{selectedCreditCustomer ? selectedCreditCustomer.name.slice(0, 14) : 'عميل / جملة'}</span>
            </button>
            )}
            {showDiscountButton && (
            <button
              type="button"
              aria-expanded={discountBarOpen}
              onClick={() => setDiscountBarOpen((v) => !v)}
              className={`btn btn-sm ${discountBarOpen || appliedCoupon || discountInput > 0 ? 'btn-soft' : 'btn-ghost'}`}
            >
              <span>🎟️</span>
              <span>خصم / كوبون</span>
            </button>
            )}
          </div>
          )}
          {/* Payment Method Segmented Selector */}
          <div className="space-y-2">
            <div data-tour="pay" className="segmented-group w-full grid grid-flow-col auto-cols-fr">
              <button
                type="button"
                onClick={() => setPaymentMethod('cash', totals.grandTotal)}
                className={`segmented-item !px-1 ${paymentMethod === 'cash' ? 'is-active' : ''}`}
              >
                💵 نقدي
              </button>
              <button
                type="button"
                onClick={() => setPaymentMethod('card', totals.grandTotal)}
                className={`segmented-item !px-1 ${paymentMethod === 'card' ? 'is-active' : ''}`}
              >
                💳 شبكة
              </button>
              {showSplit && (
              <button
                type="button"
                onClick={() => setPaymentMethod('split', totals.grandTotal, dec)}
                className={`segmented-item !px-1 ${paymentMethod === 'split' ? 'is-active' : ''}`}
              >
                🔀 مقسّم
              </button>
              )}
              {showCredit && (
              <button
                type="button"
                onClick={() => {
                  if (!canSellCredit) {
                    showToast('🔒 صلاحية البيع بالآجل متاحة للمالك والمشرف فقط', 'amber');
                    return;
                  }
                  setPaymentMethod('credit', totals.grandTotal, dec);
                  if (!selectedCreditCustomer) setExtraDetailsOpen(true);
                }}
                className={`segmented-item !px-1 ${paymentMethod === 'credit' ? 'is-active' : ''} ${
                  !canSellCredit ? 'opacity-50' : ''
                }`}
              >
                📋 آجل
              </button>
              )}
            </div>

            {simpleView && cartHasMore && (
              <button
                type="button"
                aria-expanded={cartMoreOpen}
                onClick={() => setCartMoreOpen((v) => !v)}
                className="w-full h-8 text-xs font-bold text-gray-600 hover:text-forest"
              >
                {cartMoreOpen ? 'إخفاء الخيارات' : 'خيارات أكثر'}
              </button>
            )}

            {paymentMethod === 'credit' && (
              <div className="bg-amber-50/70 rounded-xl p-2.5 border border-amber-300 space-y-2 text-xs lg:max-h-[26vh] lg:overflow-y-auto">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-extrabold text-amber-950">📋 {w('creditSale')}</span>
                  <Link
                    to="/invoices"
                    className="text-[10px] font-extrabold text-forest hover:underline"
                  >
                    إدارة العملاء ↗
                  </Link>
                </div>
                <select name="pos_page_select_9"
                  aria-label="اختيار عميل الآجل"
                  value={selectedCreditCustomer?.id || ''}
                  onChange={(e) => {
                    const picked = customers.find((c) => c.id === e.target.value) || null;
                    selectCustomerForOrder(picked, products, dec);
                  }}
                  className="w-full h-9 px-2.5 bg-white border border-amber-300 rounded-xl font-bold text-gray-900"
                >
                  <option value="">— اختر العميل / المحل المعتمد للآجل —</option>
                  {customers
                    .filter((c) => c.credit_enabled)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.customer_type === 'wholesale' ? '🏪 ' : '⭐ '}
                        {c.name} ({c.phone})
                      </option>
                    ))}
                </select>
                {selectedCreditCustomer && selectedCreditCustomer.credit_enabled && selectedCustomerBalance ? (
                  <>
                    <div className="bg-white rounded-lg p-2 border border-amber-200 grid grid-cols-2 gap-1.5 text-[11px]">
                      <div>
                        <span className="text-gray-500 block">الرصيد الحالي:</span>
                        <strong className="text-rose-700">{fmt(selectedCustomerBalance.currentBalance)}</strong>
                      </div>
                      <div>
                        <span className="text-gray-500 block">الحد الائتماني:</span>
                        <strong className="text-gray-900">
                          {selectedCustomerBalance.creditLimit > 0
                            ? fmt(selectedCustomerBalance.creditLimit)
                            : 'مفتوح'}
                        </strong>
                      </div>
                      <div>
                        <span className="text-gray-500 block">المُرحّل آجل:</span>
                        <strong className="text-amber-800">
                          {fmt(roundMoney(Math.max(0, totals.grandTotal - creditDownPayment), dec))}
                        </strong>
                      </div>
                      <div>
                        <span className="text-gray-500 block">الرصيد بعد الفاتورة:</span>
                        <strong className="text-forest">
                          {fmt(
                            roundMoney(
                              selectedCustomerBalance.currentBalance +
                                Math.max(0, totals.grandTotal - creditDownPayment),
                              dec
                            )
                          )}
                        </strong>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <div>
                        <label htmlFor="pos-credit-down" className="text-[10px] font-bold text-gray-700 block mb-0.5">
                          دفعة مقدمة (اختياري):
                        </label>
                        <div className="flex gap-1">
                          <input
                            id="pos-credit-down"
                            type="number"
                            min="0"
                            max={totals.grandTotal}
                            step="any"
                            dir="ltr"
                            value={creditDownPayment || ''}
                            onChange={(e) =>
                              setCreditDownPayment(Number(e.target.value) || 0, totals.grandTotal, dec)
                            }
                            placeholder="0"
                            className="w-full h-8 px-2 bg-white border border-gray-200 rounded-lg font-extrabold text-forest"
                          />
                          <select name="pos_page_select_10"
                            aria-label="طريقة الدفعة المقدمة"
                            value={creditDownMethod}
                            onChange={(e) =>
                              setCreditDownMethod(e.target.value === 'card' ? 'card' : 'cash')
                            }
                            className="h-8 px-1 bg-white border border-gray-200 rounded-lg text-[10px] font-bold"
                          >
                            <option value="cash">نقد</option>
                            <option value="card">شبكة</option>
                          </select>
                        </div>
                      </div>
                      <div>
                        <label htmlFor="pos-credit-due" className="text-[10px] font-bold text-gray-700 block mb-0.5">
                          تاريخ الاستحقاق:
                        </label>
                        <input
                          id="pos-credit-due"
                          type="date"
                          dir="ltr"
                          value={creditDueDate}
                          onChange={(e) => setCreditDueDate(e.target.value)}
                          className="w-full h-8 px-2 bg-white border border-gray-200 rounded-lg font-mono text-[11px] font-bold"
                        />
                      </div>
                    </div>
                  </>
                ) : (
                  <p className="text-[11px] font-bold text-amber-900">
                    ⚠️ اختر عميلاً معتمداً للآجل من القائمة أعلاه (أو أضف محل جملة وفعّل الآجل من شاشة الفواتير ← العملاء والآجل).
                  </p>
                )}
              </div>
            )}

            {paymentMethod === 'cash' && totals.grandTotal > 0 && (
              <div className="bg-stoneBg rounded-xl p-2 border border-gray-200 space-y-1.5 text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-bold text-gray-600 shrink-0">المستلم نقداً:</span>
                  <input name="pos_page_number_11"
                    type="number"
                    min="0"
                    step="any"
                    dir="ltr"
                    value={cashReceived || ''}
                    onChange={(e) => setCashReceived(Math.max(0, Number(e.target.value) || 0))}
                    placeholder={String(totals.grandTotal)}
                    className="w-24 h-9 px-2 bg-white border border-gray-200 rounded-lg text-sm font-extrabold text-left text-forest"
                  />
                  <span className="mr-auto text-sm font-extrabold text-emerald-700 whitespace-nowrap">
                    الباقي: {fmt(cashChange)}
                  </span>
                </div>
                <div className="grid grid-flow-col auto-cols-fr gap-1.5">
                    <button
                      type="button"
                      onClick={() => setCashReceived(totals.grandTotal)}
                      className={`h-9 rounded-lg border text-xs font-extrabold ${
                        cashReceived === totals.grandTotal
                          ? 'bg-forest border-forest text-white'
                          : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      }`}
                    >
                      مطابق
                    </button>
                    {quickCashBills.map((bill) => (
                      <button
                        key={bill}
                        type="button"
                        onClick={() => setCashReceived(bill)}
                        className={`h-9 rounded-lg border text-sm font-extrabold ${
                          cashReceived === bill
                            ? 'bg-forest border-forest text-white'
                            : 'bg-white border-gray-200 hover:border-forest'
                        }`}
                      >
                        {bill}
                      </button>
                    ))}
                </div>
              </div>
            )}

            {paymentMethod === 'split' && (
              <div className="bg-stoneBg rounded-xl p-2.5 border border-gray-200 grid grid-cols-2 gap-2 text-xs">
                <div>
                  <label className="text-[11px] font-bold text-gray-600 block mb-0.5">
                    💵 نقدي
                  </label>
                  <input name="pos_page_number_12"
                    type="number"
                    min="0"
                    step="any"
                    dir="ltr"
                    value={cashPaid}
                    onChange={(e) => setSplitCash(Number(e.target.value) || 0, totals.grandTotal, dec)}
                    className="w-full h-8 px-2 bg-white border border-gray-200 rounded-lg font-extrabold text-forest"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-gray-600 block mb-0.5">
                    💳 شبكة
                  </label>
                  <input name="pos_page_number_13"
                    type="number"
                    min="0"
                    step="any"
                    dir="ltr"
                    value={cardPaid}
                    onChange={(e) => setSplitCard(Number(e.target.value) || 0, totals.grandTotal, dec)}
                    className="w-full h-8 px-2 bg-white border border-gray-200 rounded-lg font-extrabold text-blue-700"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Totals Box */}
          <div className="px-1 text-xs">
            {(!simpleView || totals.totalDiscount > 0 || activeTenant.vat_mode === 'exclusive') && (
            <div className="flex flex-wrap justify-between gap-x-4 text-gray-600">
            <div className="flex gap-1.5">
              <span>المجموع الفرعي:</span>
              <strong className="text-gray-800">{fmt(totals.rawSubtotal)}</strong>
            </div>
            {totals.totalDiscount > 0 && (
              <div className="flex gap-1.5 text-rose-700 font-bold">
                <span>الخصم:</span>
                <span>- {fmt(totals.totalDiscount)}</span>
              </div>
            )}
            <div className="flex gap-1.5">
              <span>
                {activeTenant.vat_mode === 'none'
                  ? 'الضريبة (معفى 0%):'
                  : activeTenant.vat_mode === 'inclusive'
                  ? `الضريبة المضمّنة (${activeTenant.vat_rate}%):`
                  : `الضريبة (${activeTenant.vat_rate}%):`}
              </span>
              <strong className="text-gray-800">{fmt(totals.vatAmount)}</strong>
            </div>
            </div>
            )}
            <div className="flex justify-between items-baseline font-extrabold text-forest">
              <span className="text-sm">الإجمالي المطلوب:</span>
              <span className="text-2xl leading-tight">{fmt(totals.grandTotal)}</span>
            </div>
          </div>

          {/* Pay-After-Eating Action: Send Order to Kitchen & Keep Table Tab Open */}
          {orderType === 'dine_in' && (
            <button
              type="button"
              disabled={!canSell || cart.length === 0 || isSendingToKitchen || isSubmittingSale}
              onClick={() => void handleSendToTableTab()}
              className="btn btn-accent btn-md w-full disabled:opacity-50"
            >
              <span>
                {isSendingToKitchen
                  ? '⏳ جاري الإرسال للمطبخ...'
                  : activeTableTab
                  ? unsentDeltaCount > 0
                    ? `👨‍🍳 إرسال ${unsentDeltaCount} صنف للمطبخ (طاولة ${tableNumber || '1'})`
                    : `💾 حفظ التعديلات وإبقاء طاولة ${tableNumber || '1'} مفتوحة`
                  : selectedTableOpenTab
                  ? `👨‍🍳 إضافة للمطبخ وحساب طاولة ${tableNumber || '1'} المفتوح`
                  : `👨‍🍳 إرسال للمطبخ وفتح حساب طاولة ${tableNumber || '1'}`}
              </span>
            </button>
          )}

          {/* Final Checkout Button */}
          <button
            data-tour="sell"
            type="button"
            disabled={!canSell || cart.length === 0 || isSubmittingSale || isSendingToKitchen || !activeOpenShift}
            onClick={() => void handleCheckout()}
            className="btn btn-primary btn-lg w-full"
          >
            <span>
              {!canSell
                ? '🔒 غير مصرح بالبيع'
                : isSubmittingSale
                ? '⏳ جاري الحفظ...'
                : activeTableTab
                ? `✅ سداد وإغلاق حساب طاولة ${activeTableTab.table_number}`
                : '✅ إتمام البيع وإصدار الفاتورة'}
            </span>
          </button>
          </div>
        </div>
      </div>

      {/* Mobile Floating Sticky Jump-to-Cart Bar */}
      {cart.length > 0 && (
        <div className="lg:hidden fixed bottom-3 inset-x-3 z-30 print:hidden">
          <button
            type="button"
            onClick={() =>
              document
                .getElementById('pos-cart-panel')
                ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
            }
            className="w-full h-12 px-4 rounded-2xl bg-forest text-white shadow-xl border border-white/15 flex items-center justify-between gap-2 text-xs font-extrabold active:scale-[0.99] transition-transform"
          >
            <span className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded-full bg-white/20 text-[11px]">
                {roundMoney(
                  cart.reduce((s, i) => s + (Number(i.qty) || 0), 0),
                  2
                )}
              </span>
              <span>🛒 عرض السلة والدفع</span>
            </span>
            <span dir="ltr" className="inline-block text-sm font-black">
              {fmt(totals.grandTotal)}
            </span>
          </button>
        </div>
      )}

      {/* POS Modals */}
      <ProductCustomizationModal
        open={Boolean(custModalProduct)}
        onClose={() => {
          setCustModalProduct(null);
          setCustModalCartItem(null);
        }}
        product={custModalProduct}
        existingCartItem={custModalCartItem}
        langMode={langMode}
        currencyCode={activeTenant.currency_code}
        currencySymbol={currencySymbol}
        onConfirmAdd={({ product, modifiers, removals, itemNote }) => {
          addProductToCart(product, modifiers, removals, itemNote);
        }}
        onConfirmEditCartItem={(params) => {
          applyCustomizedItemEdit(params);
        }}
      />

      <TablePickerModal
        open={tablePickerOpen}
        onClose={() => setTablePickerOpen(false)}
        tableCount={activeTenant.table_count}
        selectedTable={tableNumber}
        heldOrders={heldOrders}
        tableTabs={tableTabs}
        activeKdsTickets={kdsTickets}
        currencyCode={activeTenant.currency_code}
        currencySymbol={currencySymbol}
        canSell={canSell}
        onSelectTable={(t) => {
          if (activeTableTab) {
            clearCart(true);
            setAuthorizedDiscount(null);
            setCouponInput('');
          }
          setOrderType('dine_in');
          setTableNumber(t);
        }}
        onRecallHeldOrder={(held) => {
          const doRecall = async () => {
            if (!canSell) return;
            loadHeldOrder(held);
            setAuthorizedDiscount(null);
            await removeHeldOrder(held.id);
            showToast(`▶ تم استرجاع طلب طاولة ${held.table_number}`, 'forest');
          };
          if (cart.length > 0) {
            openConfirm({
              title: 'استبدال السلة الحالية؟',
              message: `توجد أصناف في السلة الحالية. هل تريد استبدالها بطلب طاولة ${held.table_number}؟`,
              confirmLabel: 'استرجاع الطلب',
              onConfirm: doRecall,
            });
          } else {
            void doRecall();
          }
        }}
        onOpenTableTab={(tab) => handleOpenTableTabIntoCart(tab)}
        onPrintPreCheck={(tab) => setPreCheckTab(tab)}
        onTransferTab={async (tabId, targetTable) => {
          const res = await transferTableTab({
            tabId,
            targetTableNumber: targetTable,
            tenantId: activeTenant.id,
            branchId: activeBranch.id,
          });
          if (!res.ok) {
            showToast(res.error || 'تعذر نقل الطاولة', 'rose');
            return;
          }
          if (activeTableTabId === tabId && res.tab) {
            setTableNumber(res.tab.table_number);
            usePosStore.setState({ activeTableTabUpdatedAt: res.tab.updated_at });
          }
          showToast(`🔄 تم نقل الحساب بنجاح إلى طاولة ${targetTable}`, 'forest');
        }}
        onMergeTabs={async (sourceTabId, targetTabId) => {
          const res = await mergeTableTabs({
            sourceTabId,
            targetTabId,
            tenantId: activeTenant.id,
          });
          if (!res.ok || !res.tab) {
            showToast(res.error || 'تعذر دمج الطاولتين', 'rose');
            return;
          }
          if (activeTableTabId === sourceTabId || activeTableTabId === targetTabId) {
            loadTableTab(res.tab);
          }
          showToast(`🔗 تم دمج الطاولتين بنجاح في حساب طاولة ${res.tab.table_number}`, 'forest');
        }}
        onSplitTab={(tab) => setSplitTargetTab(tab)}
        onVoidTab={(tab) => handleRequestVoidTableTab(tab)}
      />

      <SplitTableTabModal
        open={Boolean(splitTargetTab)}
        onClose={() => setSplitTargetTab(null)}
        tab={splitTargetTab}
        tenant={activeTenant}
        allOpenTabs={tableTabs}
        tableCount={activeTenant.table_count}
        langMode={langMode}
        onConfirmSplit={async ({
          sourceTabId,
          splitQtyMap,
          targetTableNumber,
          openForPaymentImmediately,
        }) => {
          const res = await splitTableTab({
            sourceTabId,
            tenantId: activeTenant.id,
            branchId: activeBranch.id,
            splitQtyMap,
            targetTableNumber,
            staffId: activeStaff.id,
            staffName: activeStaff.name,
          });
          if (!res.ok || !res.splitTab || !res.remainingTab) {
            showToast(res.error || 'تعذر تقسيم حساب الطاولة', 'rose');
            return false;
          }
          if (openForPaymentImmediately) {
            loadTableTab(res.splitTab);
            setAuthorizedDiscount(null);
            setCouponInput('');
            showToast(
              `✂️ تم فصل الأصناف إلى شيك طاولة ${res.splitTab.table_number} — جاهز للسداد الآن`,
              'forest'
            );
          } else {
            if (activeTableTabId === res.remainingTab.id) {
              loadTableTab(res.remainingTab);
            }
            showToast(
              `✂️ تم فصل الأصناف بنجاح إلى طاولة ${res.splitTab.table_number} وبقاء الباقي على طاولة ${res.remainingTab.table_number}`,
              'forest'
            );
          }
          return true;
        }}
      />

      <PreCheckModal
        open={Boolean(preCheckTab)}
        onClose={() => setPreCheckTab(null)}
        tab={preCheckTab}
        tenant={activeTenant}
        coupons={coupons}
        langMode={langMode}
        onProceedToPay={(tab) => {
          if (activeTableTabId !== tab.id) {
            handleOpenTableTabIntoCart(tab);
          }
        }}
      />

      <QuickItemModal
        open={quickItemOpen}
        onClose={() => setQuickItemOpen(false)}
        currencyCode={activeTenant.currency_code}
        currencySymbol={currencySymbol}
        onAddQuickItem={(item) => {
          usePosStore.setState((prev) => ({ cart: [...prev.cart, item] }));
          showToast(`⚡ تمت إضافة ${item.name_ar} للسلة`, 'forest');
        }}
      />

      <QuickAvailabilityModal
        open={quickAvailOpen}
        onClose={() => setQuickAvailOpen(false)}
        products={products}
        currencyCode={activeTenant.currency_code}
        currencySymbol={currencySymbol}
        onToggleAvailability={async (id) => {
          await toggleProductAvailability(id);
        }}
      />

      <ShortcutsModal
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
        tablesDisabled={tablesDisabled}
        holdDisabled={!isFeatureOn(activeTenant, 'heldOrders')}
      />

      <HeldOrdersModal
        open={heldModalOpen}
        onClose={() => setHeldModalOpen(false)}
        heldOrders={heldOrders}
        currencyCode={activeTenant.currency_code}
        currencySymbol={currencySymbol}
        onRecall={(held) => {
          if (!canSell) {
            showToast('🔒 حسابك لا يملك صلاحية استرجاع الطلبات للسلة', 'amber');
            return;
          }
          const doRecall = async () => {
            loadHeldOrder(held);
            setAuthorizedDiscount(null);
            await removeHeldOrder(held.id);
            showToast('▶ تم استرجاع الطلب المعلق إلى السلة', 'forest');
          };
          if (cart.length > 0) {
            openConfirm({
              title: 'استبدال السلة الحالية؟',
              message: 'توجد أصناف في السلة الحالية. هل تريد استبدالها بالطلب المعلق؟',
              confirmLabel: 'استرجاع الطلب',
              onConfirm: doRecall,
            });
          } else {
            void doRecall();
          }
        }}
        onDelete={(id) => void removeHeldOrder(id)}
      />

      <OpenShiftModal
        open={openShiftOpen}
        onClose={() => setOpenShiftOpen(false)}
        staffName={activeStaff.name}
        currencyCode={activeTenant.currency_code}
        currencySymbol={currencySymbol}
        onSubmit={async ({ openingCash, notes: sNotes }) => {
          try {
            const res = await openShift({
              tenantId: activeTenant.id,
              branchId: activeBranch.id,
              staffId: activeStaff.id,
              staffName: activeStaff.name,
              openingCash,
              notes: sNotes,
              currencyCode: activeTenant.currency_code,
            });
            if (!res.ok) {
              showToast(res.error || 'تعذر فتح الوردية', 'rose');
              return false;
            }
            showToast(`🟢 تم فتح الوردية ${res.shift?.shift_number}`, 'forest');
            return true;
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'تعذر فتح الوردية', 'rose');
            return false;
          }
        }}
      />

      <CashMovementModal
        open={cashMoveOpen}
        onClose={() => setCashMoveOpen(false)}
        currencyCode={activeTenant.currency_code}
        currencySymbol={currencySymbol}
        requireSupervisorOnCashOut={activeStaff.role === 'cashier' && !isSuperAdmin}
        onSubmit={async ({ type, amount, reason }) => {
          if (!activeOpenShift) return false;
          try {
            const res = await addCashMovement({
              shiftId: activeOpenShift.id,
              type,
              amount,
              reason,
              actorName: activeStaff.name,
              currencyCode: activeTenant.currency_code,
            });
            if (!res.ok) {
              showToast(res.error || 'تعذر حفظ الحركة', 'rose');
              return false;
            }
            showToast('✅ تم تسجيل حركة الصندوق', 'forest');
            return true;
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'تعذر حفظ الحركة', 'rose');
            return false;
          }
        }}
      />

      <CloseShiftModal
        open={closeShiftOpen}
        onClose={() => setCloseShiftOpen(false)}
        shift={activeOpenShift}
        metrics={openMetrics}
        openTableTabs={tableTabs}
        currencyCode={activeTenant.currency_code}
        currencySymbol={currencySymbol}
        onSubmit={async ({ actualCash, notes: cNotes }) => {
          if (!activeOpenShift) return false;
          try {
            const res = await closeShift({
              shiftId: activeOpenShift.id,
              actualCash,
              notes: cNotes,
              staffId: activeStaff.id,
              staffName: activeStaff.name,
              currencyCode: activeTenant.currency_code,
            });
            if (res.ok) {
              showToast(`🔒 تم إغلاق الوردية ${res.shift?.shift_number}`, 'forest');
              return true;
            }
            showToast(res.error || 'تعذر إغلاق الوردية', 'rose');
            return false;
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'تعذر إغلاق الوردية', 'rose');
            return false;
          }
        }}
      />

      <ReceiptModal
        open={Boolean(receiptModalOrder)}
        onClose={() => setReceiptModalOrder(null)}
        order={receiptModalOrder}
        tenant={activeTenant}
        langMode={langMode}
        canRefund={true}
        isFullyReturned={
          receiptModalOrder
            ? getOrderReturnSummary(receiptModalOrder, creditNotes, dec).isFullyReturned
            : false
        }
        onRingPager={async (ord) => {
          try {
            const res = await ringPagerForOrder(ord.id);
            if (res.ok) {
              showToast(`🔔 تم نداء بيجر #${ord.pager_number || ord.invoice_number}`, 'forest');
            } else {
              showToast(res.error || 'لا توجد تذكرة مطبخ لإرسال النداء', 'amber');
            }
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'تعذر إرسال نداء البيجر', 'rose');
          }
        }}
        onOpenReturn={(ord) => {
          if (!hasReturnsFeature) {
            openFeatureLockedModal('shiftsReturns');
            return;
          }
          if (canRefund) {
            setReturnTargetOrder(ord);
          } else {
            setPendingSupReturnOrder(ord);
          }
        }}
      />

      <ReturnModal
        open={Boolean(returnTargetOrder)}
        onClose={() => {
          setReturnTargetOrder(null);
          setReturnAuthorizedBySupOrderId(null);
        }}
        order={returnTargetOrder}
        creditNotes={creditNotes}
        tenant={activeTenant}
        onSubmit={async ({ order: ord, draftItems, refundMethod, reason, restockBom }) => {
          if (!hasReturnsFeature) {
            openFeatureLockedModal('shiftsReturns');
            return false;
          }
          if (!canRefund && returnAuthorizedBySupOrderId !== ord.id) {
            showToast('🔒 يتطلب إصدار المرتجع صلاحية مرتجعات أو موافقة مشرف', 'rose');
            setReturnTargetOrder(null);
            return false;
          }
          const res = await submitCreditNote({
            tenant: activeTenant,
            branch: activeBranch,
            order: ord,
            draftItems,
            refundMethod,
            reason,
            restockBom,
            actorStaffId: activeStaff.id,
            actorName: activeStaff.name,
            allowTenantSync: isSuperAdmin || activeStaff.role === 'owner',
            onTenantZatcaUpdated: (updatedTenant) => {
              useAuthStore.setState((prev) => ({
                activeTenant:
                  prev.activeTenant?.id === updatedTenant.id ? updatedTenant : prev.activeTenant,
              }));
            },
          });
          if (!res.ok || !res.creditNote) {
            showToast(res.error || 'تعذر إصدار إشعار الدائن', 'rose');
            return false;
          }
          await reloadPlanMatrixAndTenants();
          await recordAuditEvent(
            'refund',
            activeStaff.name,
            `إصدار إشعار دائن ${res.creditNote.credit_note_number} للفاتورة ${ord.invoice_number}`,
            activeTenant.id
          );
          setReturnTargetOrder(null);
          setReturnAuthorizedBySupOrderId(null);
          setPreviewCreditNote(res.creditNote);
          showToast(`↩️ ${w('returnDone')} ${res.creditNote.credit_note_number}`, 'forest');
          return true;
        }}
      />

      <CreditNoteModal
        open={Boolean(previewCreditNote)}
        onClose={() => setPreviewCreditNote(null)}
        creditNote={previewCreditNote}
        tenant={activeTenant}
      />

      <SupervisorPinModal
        open={Boolean(pendingSupReturnOrder)}
        title="موافقة المشرف لإصدار مرتجع"
        actionDescription={`تفويض استرجاع أصناف من الفاتورة #${pendingSupReturnOrder?.invoice_number || ''}`}
        onVerified={async (supName) => {
          const target = pendingSupReturnOrder;
          setPendingSupReturnOrder(null);
          try {
            await recordAuditEvent('pin_override', supName, 'تفويض إصدار مرتجع من شاشة الكاشير', activeTenant.id);
          } catch {
            // Audit failure must not block authorized return flow
          }
          if (target) {
            setReturnAuthorizedBySupOrderId(target.id);
            setReturnTargetOrder(target);
          }
        }}
        onCancel={() => setPendingSupReturnOrder(null)}
      />

      <SupervisorPinModal
        open={Boolean(pendingDiscountPinAction)}
        title="موافقة المشرف لتطبيق خصم يدوي"
        actionDescription="تطبيق خصم يدوي على الفاتورة الحالية"
        onVerified={async (supName) => {
          const cb = pendingDiscountPinAction;
          setPendingDiscountPinAction(null);
          try {
            await recordAuditEvent('pin_override', supName, 'تفويض خصم يدوي في شاشة الكاشير', activeTenant.id);
          } catch {
            // Audit failure must not block authorized discount
          }
          cb?.();
        }}
        onCancel={() => setPendingDiscountPinAction(null)}
      />

      <SupervisorPinModal
        open={Boolean(pendingVoidTabPinTarget)}
        title="موافقة المشرف لإلغاء حساب طاولة"
        actionDescription={`إلغاء حساب طاولة ${pendingVoidTabPinTarget?.table_number || ''} بعد إرسال أصناف للمطبخ`}
        onVerified={async (supName) => {
          const target = pendingVoidTabPinTarget;
          setPendingVoidTabPinTarget(null);
          if (target) {
            await executeVoidTableTab(target, supName);
          }
        }}
        onCancel={() => setPendingVoidTabPinTarget(null)}
      />

      <BarcodeCameraScannerModal
        open={cameraScannerOpen}
        onClose={() => setCameraScannerOpen(false)}
        onDetected={(code) => {
          handleScannedBarcodeInput(code, true);
        }}
      />

      {/* Offscreen Printable Delta-KOT for Open Table Tab Rounds (when restaurant prints kitchen tickets from POS) */}
      {lastSentKdsTicket && (
        <PrintableKitchenTicket
          elementId="printable-pos-round-kot"
          langMode={activeTenant.kds_lang_mode || langMode}
          order={{
            id: lastSentKdsTicket.id,
            client_event_id: lastSentKdsTicket.id,
            tenant_id: lastSentKdsTicket.tenant_id,
            branch_id: lastSentKdsTicket.branch_id,
            shift_id: null,
            invoice_number: lastSentKdsTicket.invoice_number,
            pager_number: lastSentKdsTicket.pager_number,
            source: 'POS',
            order_type: lastSentKdsTicket.order_type,
            table_number: lastSentKdsTicket.table_number,
            customer_name: '',
            customer_phone: '',
            notes: lastSentKdsTicket.notes,
            items: lastSentKdsTicket.items,
            subtotal: 0,
            discount_amount: 0,
            coupon_code: null,
            vat_amount: 0,
            total: 0,
            total_cost: 0,
            payment_method: 'cash',
            cash_paid: 0,
            card_paid: 0,
            cash_received: 0,
            cash_change: 0,
            cashier_staff_id: activeStaff.id,
            cashier_name: activeStaff.name,
            zatca_icv: null,
            zatca_uuid: null,
            zatca_hash: null,
            zatca_pih: null,
            zatca_status: 'pending_report',
            created_at: lastSentKdsTicket.created_at,
          }}
        />
      )}
    </div>
  );
}

export default PosPage;
