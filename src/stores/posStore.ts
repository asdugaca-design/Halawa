import { create } from 'zustand';
import type {
  Branch,
  Coupon,
  Customer,
  HeldOrder,
  KdsTicket,
  Order,
  OrderItem,
  OrderSource,
  OrderType,
  PaymentMethod,
  Product,
  ProductModifier,
  ProductRemoval,
  QrPendingOrder,
  RawMaterial,
  StaffMember,
  StockMovement,
  TableTab,
  Tenant,
} from '../contracts/types';
import { db, shouldSkipOutboxForTenant } from '../db/dexie';
import { resolveCustomerProductPrice } from '../services/b2bDistribution';
import { generateUuidV4 } from '../services/crypto';
import { getStampsConfig, isFeatureOn } from '../services/appPrefs';
import { buildChannelInfo, getActiveChannel, isAppChannel } from '../services/channels';
import { buildOptionItem, describeItem, resolveItemUses, stockLines, type OptionData } from '../services/itemOptions';
import { nextDocStamp } from '../services/invoiceSeries';
import { withBoxContentsNote } from '../services/productBoxes';
import { computeStamps } from '../services/stamps';
import {
  addDaysIso,
  computeCustomerBalanceSummary,
} from '../services/creditLedger';
import {
  buildNextPagerNumber,
  normalizePhoneKey,
  toLocalDateIso,
} from '../services/formatters';
import {
  buildZatcaUbl21Xml,
  computeCashChange,
  computeCouponDiscountAmount,
  computeOrderTotals,
  computeSha256Base64,
  computeSplitPayment,
  getCurrencyInfo,
  roundMoney,
} from '../services/mathEngine';
import {
  buildSentQuantitiesSnapshot,
  computeUnsentDeltaItems,
} from '../services/tableTabHelpers';
import { useCatalogStore } from './catalogStore';
import { useFinanceStore } from './financeStore';
import { useOpsStore } from './opsStore';
import { useSyncStore } from './syncStore';

interface ClearedCartSnapshot {
  cart: OrderItem[];
  orderType: OrderType;
  channel?: string;
  useFreeItem?: boolean;
  tableNumber: string;
  guestsCount: number;
  customerName: string;
  customerPhone: string;
  notes: string;
  discountMode: 'fixed' | 'percent';
  discountInput: number;
  appliedCoupon: Coupon | null;
  pendingLoyaltyPoints: number;
  activeQrSourceId: string | null;
  activeTableTabId: string | null;
  activeTableTabSentQty: Record<string, number>;
  activeTableTabUpdatedAt: string | null;
}

/** What sizes, choices and halves need from the menu and the branch's stock */
export function getOptionData(): OptionData {
  const cat = useCatalogStore.getState();
  return { products: cat.products, recipes: cat.productRecipes, materials: cat.rawMaterials };
}

function getDraftStorageKey(tenantId: string, branchId?: string | null): string {
  return branchId
    ? `nuzum_pos_cart_draft_${tenantId}_${branchId}`
    : `nuzum_pos_cart_draft_${tenantId}`;
}

/**
 * An app collects the money itself, so its orders default to the non-cash method.
 * Every way of replacing the order goes through here, or the next cash sale would be recorded as card.
 */
function switchChannel(s: Pick<PosState, 'channel' | 'paymentMethod'>, channel = ''): Pick<PosState, 'channel' | 'paymentMethod'> {
  if (isAppChannel(channel)) return { channel, paymentMethod: s.paymentMethod === 'cash' ? 'card' : s.paymentMethod };
  return { channel, paymentMethod: isAppChannel(s.channel) && s.paymentMethod === 'card' ? 'cash' : s.paymentMethod };
}

interface PosState {
  cart: OrderItem[];
  orderType: OrderType;
  /** How the order arrived; empty until the cashier picks one */
  channel: string;
  /** The customer is taking the free item of their stamp card in this sale */
  useFreeItem: boolean;
  tableNumber: string;
  guestsCount: number;
  selectedCustomerId: string | null;
  selectedCustomerCustomPrices: Record<string, number>;
  pricingTier: 'retail' | 'wholesale';
  customerName: string;
  customerPhone: string;
  notes: string;
  paymentMethod: PaymentMethod;
  cashPaid: number;
  cardPaid: number;
  creditDownPayment: number;
  creditDownMethod: 'cash' | 'card';
  creditDueDate: string;
  cashReceived: number;
  discountMode: 'fixed' | 'percent';
  discountInput: number;
  appliedCoupon: Coupon | null;
  pendingLoyaltyPoints: number;
  activeQrSourceId: string | null;
  activeTableTabId: string | null;
  activeTableTabSentQty: Record<string, number>;
  activeTableTabUpdatedAt: string | null;
  isSubmittingSale: boolean;
  lastReceiptOrder: Order | null;
  lastClearedCart: ClearedCartSnapshot | null;
  activeScopeKey: string | null;
  activeCurrencyDecimals: number;

  addProductToCart: (
    product: Product,
    modifiers?: ProductModifier[],
    removals?: ProductRemoval[],
    itemNote?: string,
    initialQty?: number
  ) => void;
  updateItemQty: (cartKey: string, delta: number) => void;
  setItemExactQty: (cartKey: string, exactQty: number) => void;
  removeItem: (cartKey: string) => void;
  applyCustomizedItemEdit: (params: {
    editCartKey: string;
    product: Product;
    modifiers: ProductModifier[];
    removals: ProductRemoval[];
    itemNote: string;
    qtyScope: 'split_one' | 'apply_all';
  }) => void;
  clearCart: (skipSnapshot?: boolean) => void;
  resetSessionState: () => void;
  syncScope: (tenantId: string, branchId?: string | null, currencyDecimals?: number) => boolean;
  undoClearCart: () => boolean;
  saveDraftCart: (tenantId: string, branchId?: string | null) => void;
  restoreDraftCart: (tenantId: string, branchId?: string | null) => void;
  loadHeldOrder: (held: HeldOrder) => void;
  loadTableTab: (tab: TableTab) => void;
  detachActiveTableTab: () => void;
  loadOrderForReorder: (order: Order) => void;
  loadQrPendingOrder: (qrOrder: QrPendingOrder) => void;
  setOrderType: (type: OrderType) => void;
  setChannel: (channel: string) => void;
  setUseFreeItem: (use: boolean) => void;
  setTableNumber: (table: string) => void;
  setGuestsCount: (count: number) => void;
  setCustomerName: (name: string) => void;
  setCustomerPhone: (phone: string) => void;
  selectCustomerForOrder: (customer: Customer | null, products?: Product[], decimals?: number) => void;
  setPricingTier: (tier: 'retail' | 'wholesale', products?: Product[], decimals?: number) => void;
  setCreditDownPayment: (amount: number, grandTotal?: number, decimals?: number) => void;
  setCreditDownMethod: (method: 'cash' | 'card') => void;
  setCreditDueDate: (dueDate: string) => void;
  setNotes: (notes: string) => void;
  setPaymentMethod: (method: PaymentMethod, grandTotal?: number, decimals?: number) => void;
  setSplitCash: (cash: number, grandTotal: number, decimals?: number) => void;
  setSplitCard: (card: number, grandTotal: number, decimals?: number) => void;
  setCashReceived: (amount: number) => void;
  setDiscountMode: (mode: 'fixed' | 'percent') => void;
  setDiscountInput: (value: number) => void;
  applyCoupon: (coupon: Coupon) => void;
  clearCoupon: () => void;
  setPendingLoyaltyPoints: (points: number) => void;
  setLastReceiptOrder: (order: Order | null) => void;

  completeSale: (params: {
    tenant: Tenant;
    branch: Branch;
    staff: StaffMember;
    allowTenantSync?: boolean;
    onTenantZatcaUpdated?: (updatedTenant: Tenant) => void;
  }) => Promise<{ ok: boolean; order?: Order; error?: string }>;
}

/** Closes the bookings whose items were just invoiced (cart lines loaded from a booking carry its id). */
async function settlePreOrders(order: Order, dec: number): Promise<void> {
  const ids = new Set(order.items.map((it) => /__preorder_(.+)_\d+$/.exec(it.cart_key)?.[1]));
  for (const id of ids) {
    if (!id) continue;
    try {
      const booking = await db.pre_orders.get(id);
      if (!booking || booking.tenant_id !== order.tenant_id) continue;
      if (booking.status === 'delivered' || booking.status === 'cancelled') continue;
      await useFinanceStore.getState().updatePreOrderStatus({
        preOrderId: id,
        status: 'delivered',
        settledOrderId: order.id,
        decimals: dec,
      });
    } catch (err) {
      // The invoice is already saved; the booking can still be closed by hand
      console.warn('Could not close the booking after its sale', err);
    }
  }
}

export const usePosStore = create<PosState>((set, get) => ({
  cart: [],
  orderType: 'dine_in',
  channel: '',
  useFreeItem: false,
  tableNumber: '1',
  guestsCount: 1,
  selectedCustomerId: null,
  selectedCustomerCustomPrices: {},
  pricingTier: 'retail',
  customerName: '',
  customerPhone: '',
  notes: '',
  paymentMethod: 'cash',
  cashPaid: 0,
  cardPaid: 0,
  creditDownPayment: 0,
  creditDownMethod: 'cash',
  creditDueDate: '',
  cashReceived: 0,
  discountMode: 'fixed',
  discountInput: 0,
  appliedCoupon: null,
  pendingLoyaltyPoints: 0,
  activeQrSourceId: null,
  activeTableTabId: null,
  activeTableTabSentQty: {},
  activeTableTabUpdatedAt: null,
  isSubmittingSale: false,
  lastReceiptOrder: null,
  lastClearedCart: null,
  activeScopeKey: null,
  activeCurrencyDecimals: 3,

  addProductToCart: (product, modifiers = [], removals = [], itemNote = '', initialQty = 1) => {
    const state = get();
    const safeAddQty = Number.isFinite(initialQty) && initialQty > 0
      ? Math.min(9999, Number(initialQty.toFixed(3)))
      : 1;
    const resolved = resolveCustomerProductPrice(
      product,
      {
        customer_type: state.pricingTier,
        custom_prices: state.selectedCustomerCustomPrices,
      },
      state.pricingTier
    );
    const effectiveProduct =
      resolved.unitPrice !== product.price
        ? { ...product, price: resolved.unitPrice }
        : product;
    const newEntry = buildOptionItem(
      effectiveProduct,
      modifiers,
      removals,
      withBoxContentsNote(product, useCatalogStore.getState().products, itemNote),
      safeAddQty,
      state.activeCurrencyDecimals,
      getOptionData()
    );
    set((state) => {
      const idx = state.cart.findIndex((c) => c.cart_key === newEntry.cart_key);
      if (idx >= 0) {
        const next = [...state.cart];
        next[idx] = {
          ...next[idx],
          qty: Math.min(9999, Number((next[idx].qty + safeAddQty).toFixed(3))),
        };
        return { cart: next };
      }
      return { cart: [...state.cart, newEntry] };
    });
  },

  updateItemQty: (cartKey, delta) => {
    set((state) => {
      const idx = state.cart.findIndex((c) => c.cart_key === cartKey);
      if (idx === -1) return state;
      const nextQty = Math.min(9999, Number((state.cart[idx].qty + delta).toFixed(3)));
      if (nextQty <= 0) {
        return { cart: state.cart.filter((c) => c.cart_key !== cartKey) };
      }
      const next = [...state.cart];
      next[idx] = { ...next[idx], qty: nextQty };
      return { cart: next };
    });
  },

  setItemExactQty: (cartKey, exactQty) => {
    const parsed = Number(exactQty);
    const cleanQty = Number.isFinite(parsed) && parsed > 0
      ? Math.min(9999, Number(parsed.toFixed(3)))
      : 0;
    set((state) => {
      if (cleanQty <= 0) {
        return { cart: state.cart.filter((c) => c.cart_key !== cartKey) };
      }
      return {
        cart: state.cart.map((c) => (c.cart_key === cartKey ? { ...c, qty: cleanQty } : c)),
      };
    });
  },

  removeItem: (cartKey) => {
    set((state) => ({ cart: state.cart.filter((c) => c.cart_key !== cartKey) }));
  },

  applyCustomizedItemEdit: ({
    editCartKey,
    product,
    modifiers,
    removals,
    itemNote,
    qtyScope,
  }) => {
    set((state) => {
      const srcIdx = state.cart.findIndex((i) => i.cart_key === editCartKey);
      if (srcIdx === -1) return state;
      const srcItem = state.cart[srcIdx];
      const nextEntry = buildOptionItem(
        product,
        modifiers,
        removals,
        itemNote,
        1,
        state.activeCurrencyDecimals,
        getOptionData()
      );
      if (nextEntry.cart_key === srcItem.cart_key) return state;

      const shouldSplitOne = srcItem.qty > 1 && qtyScope === 'split_one';
      const moveQty = shouldSplitOne ? 1 : srcItem.qty;

      const updatedCart = [...state.cart];
      if (shouldSplitOne) {
        updatedCart[srcIdx] = { ...srcItem, qty: srcItem.qty - 1 };
      } else {
        updatedCart.splice(srcIdx, 1);
      }

      const mergeIdx = updatedCart.findIndex((i) => i.cart_key === nextEntry.cart_key);
      if (mergeIdx >= 0) {
        updatedCart[mergeIdx] = {
          ...updatedCart[mergeIdx],
          qty: updatedCart[mergeIdx].qty + moveQty,
        };
      } else {
        nextEntry.qty = moveQty;
        const insertAt = shouldSplitOne ? srcIdx + 1 : srcIdx;
        updatedCart.splice(insertAt, 0, nextEntry);
      }
      return { cart: updatedCart };
    });
  },

  clearCart: (skipSnapshot = false) => {
    const state = get();
    const snapshot: ClearedCartSnapshot | null = skipSnapshot
      ? null
      : state.cart.length > 0
      ? {
          cart: state.cart.map((i) => ({ ...i })),
          orderType: state.orderType,
          channel: state.channel,
          tableNumber: state.tableNumber,
          guestsCount: state.guestsCount,
          customerName: state.customerName,
          customerPhone: state.customerPhone,
          notes: state.notes,
          discountMode: state.discountMode,
          discountInput: state.discountInput,
          appliedCoupon: state.appliedCoupon,
          pendingLoyaltyPoints: state.pendingLoyaltyPoints,
          activeQrSourceId: state.activeQrSourceId,
          activeTableTabId: state.activeTableTabId,
          activeTableTabSentQty: { ...state.activeTableTabSentQty },
          activeTableTabUpdatedAt: state.activeTableTabUpdatedAt,
        }
      : state.lastClearedCart;

    set({
      cart: [],
      ...switchChannel(state),
      useFreeItem: false,
      tableNumber: state.tableNumber.includes('-') ? '1' : state.tableNumber,
      guestsCount: 1,
      discountInput: 0,
      discountMode: 'fixed',
      appliedCoupon: null,
      pendingLoyaltyPoints: 0,
      cashPaid: 0,
      cardPaid: 0,
      creditDownPayment: 0,
      creditDownMethod: 'cash',
      creditDueDate: '',
      cashReceived: 0,
      selectedCustomerId: null,
      selectedCustomerCustomPrices: {},
      pricingTier: 'retail',
      customerName: '',
      customerPhone: '',
      notes: '',
      activeQrSourceId: null,
      activeTableTabId: null,
      activeTableTabSentQty: {},
      activeTableTabUpdatedAt: null,
      lastClearedCart: snapshot,
    });
  },

  resetSessionState: () => {
    set({
      cart: [],
      orderType: 'dine_in',
      channel: '',
      useFreeItem: false,
      tableNumber: '1',
      guestsCount: 1,
      selectedCustomerId: null,
      selectedCustomerCustomPrices: {},
      pricingTier: 'retail',
      customerName: '',
      customerPhone: '',
      notes: '',
      paymentMethod: 'cash',
      cashPaid: 0,
      cardPaid: 0,
      creditDownPayment: 0,
      creditDownMethod: 'cash',
      creditDueDate: '',
      cashReceived: 0,
      discountMode: 'fixed',
      discountInput: 0,
      appliedCoupon: null,
      pendingLoyaltyPoints: 0,
      activeQrSourceId: null,
      activeTableTabId: null,
      activeTableTabSentQty: {},
      activeTableTabUpdatedAt: null,
      isSubmittingSale: false,
      lastReceiptOrder: null,
      lastClearedCart: null,
      activeScopeKey: null,
    });
  },

  syncScope: (tenantId, branchId = null, currencyDecimals) => {
    if (!tenantId) return false;
    const nextDecimals =
      typeof currencyDecimals === 'number' && Number.isFinite(currencyDecimals)
        ? Math.max(0, Math.min(3, Math.floor(currencyDecimals)))
        : get().activeCurrencyDecimals;
    const nextKey = `${tenantId}:${branchId ?? ''}`;
    const prevKey = get().activeScopeKey;
    if (prevKey === nextKey) {
      if (nextDecimals !== get().activeCurrencyDecimals) {
        set({ activeCurrencyDecimals: nextDecimals });
      }
      return false;
    }

    if (prevKey) {
      const sepIdx = prevKey.indexOf(':');
      const prevTenantId = sepIdx >= 0 ? prevKey.slice(0, sepIdx) : prevKey;
      const prevBranchId = sepIdx >= 0 ? prevKey.slice(sepIdx + 1) || null : null;
      if (prevTenantId) {
        get().saveDraftCart(prevTenantId, prevBranchId);
      }
      set({
        cart: [],
        orderType: 'dine_in',
        channel: '',
        useFreeItem: false,
        tableNumber: '1',
        guestsCount: 1,
        customerName: '',
        customerPhone: '',
        notes: '',
        paymentMethod: 'cash',
        cashPaid: 0,
        cardPaid: 0,
        cashReceived: 0,
        discountMode: 'fixed',
        discountInput: 0,
        appliedCoupon: null,
        pendingLoyaltyPoints: 0,
        activeQrSourceId: null,
        activeTableTabId: null,
        activeTableTabSentQty: {},
        activeTableTabUpdatedAt: null,
        lastReceiptOrder: null,
        lastClearedCart: null,
        activeScopeKey: nextKey,
        activeCurrencyDecimals: nextDecimals,
      });
      get().restoreDraftCart(tenantId, branchId);
      return true;
    }

    set({ activeScopeKey: nextKey, activeCurrencyDecimals: nextDecimals });
    get().restoreDraftCart(tenantId, branchId);
    return false;
  },

  undoClearCart: () => {
    const snap = get().lastClearedCart;
    if (!snap || snap.cart.length === 0) return false;
    set({
      cart: snap.cart.map((i) => ({ ...i })),
      orderType: snap.orderType,
      ...switchChannel(get(), snap.channel),
      tableNumber: snap.tableNumber,
      guestsCount: snap.guestsCount ?? 1,
      customerName: snap.customerName,
      customerPhone: snap.customerPhone,
      notes: snap.notes,
      discountMode: snap.discountMode,
      discountInput: snap.discountInput,
      appliedCoupon: snap.appliedCoupon,
      pendingLoyaltyPoints: snap.pendingLoyaltyPoints,
      activeQrSourceId: snap.activeQrSourceId,
      activeTableTabId: snap.activeTableTabId ?? null,
      activeTableTabSentQty: snap.activeTableTabSentQty ? { ...snap.activeTableTabSentQty } : {},
      activeTableTabUpdatedAt: snap.activeTableTabUpdatedAt ?? null,
      lastClearedCart: null,
    });
    return true;
  },

  saveDraftCart: (tenantId, branchId = null) => {
    if (!tenantId || typeof sessionStorage === 'undefined') return;
    try {
      const s = get();
      const key = getDraftStorageKey(tenantId, branchId);
      if (s.cart.length === 0) {
        sessionStorage.removeItem(key);
        return;
      }
      sessionStorage.setItem(
        key,
        JSON.stringify({
          cart: s.cart,
          orderType: s.orderType,
          channel: s.channel,
          useFreeItem: s.useFreeItem,
          tableNumber: s.tableNumber,
          guestsCount: s.guestsCount,
          customerName: s.customerName,
          customerPhone: s.customerPhone,
          notes: s.notes,
          discountMode: s.discountMode,
          discountInput: s.discountInput,
          appliedCoupon: s.appliedCoupon,
          pendingLoyaltyPoints: s.pendingLoyaltyPoints,
          activeQrSourceId: s.activeQrSourceId,
          activeTableTabId: s.activeTableTabId,
          activeTableTabSentQty: s.activeTableTabSentQty,
          activeTableTabUpdatedAt: s.activeTableTabUpdatedAt,
        })
      );
    } catch {
      // Ignore storage quota errors
    }
  },

  restoreDraftCart: (tenantId, branchId = null) => {
    if (!tenantId || typeof sessionStorage === 'undefined') return;
    if (get().cart.length > 0) return;
    try {
      const raw = sessionStorage.getItem(getDraftStorageKey(tenantId, branchId));
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<ClearedCartSnapshot>;
      if (Array.isArray(parsed.cart) && parsed.cart.length > 0) {
        set({
          cart: parsed.cart,
          orderType: parsed.orderType === 'takeaway' ? 'takeaway' : 'dine_in',
          ...switchChannel(get(), parsed.channel),
          useFreeItem: parsed.useFreeItem === true,
          tableNumber: parsed.tableNumber || '1',
          guestsCount: Math.max(1, Math.min(99, Math.floor(Number(parsed.guestsCount) || 1))),
          customerName: parsed.customerName || '',
          customerPhone: parsed.customerPhone || '',
          notes: parsed.notes || '',
          discountMode: parsed.discountMode === 'percent' ? 'percent' : 'fixed',
          discountInput: Number(parsed.discountInput) || 0,
          appliedCoupon: parsed.appliedCoupon && parsed.appliedCoupon.tenant_id === tenantId ? parsed.appliedCoupon : null,
          pendingLoyaltyPoints: Math.max(0, Math.floor(Number(parsed.pendingLoyaltyPoints) || 0)),
          activeQrSourceId: typeof parsed.activeQrSourceId === 'string' ? parsed.activeQrSourceId : null,
          activeTableTabId: typeof parsed.activeTableTabId === 'string' ? parsed.activeTableTabId : null,
          activeTableTabSentQty:
            parsed.activeTableTabSentQty && typeof parsed.activeTableTabSentQty === 'object'
              ? { ...parsed.activeTableTabSentQty }
              : {},
          activeTableTabUpdatedAt:
            typeof parsed.activeTableTabUpdatedAt === 'string'
              ? parsed.activeTableTabUpdatedAt
              : null,
        });
      }
    } catch {
      // Ignore malformed draft
    }
  },

  loadHeldOrder: (held) => {
    const todayIso = toLocalDateIso();
    const rawCode = held.coupon_code ? String(held.coupon_code).trim().toUpperCase() : '';
    const matchedCoupon = rawCode
      ? useCatalogStore
          .getState()
          .coupons.find(
            (c) =>
              c.tenant_id === held.tenant_id &&
              c.code.toUpperCase() === rawCode &&
              c.active &&
              (!c.expires_at || c.expires_at >= todayIso)
          ) ?? null
      : null;
    set({
      cart: held.items.map((i) => ({ ...i })),
      orderType: held.order_type,
      ...switchChannel(get(), held.channel),
      useFreeItem: false,
      tableNumber: held.table_number || '1',
      guestsCount: 1,
      customerName: held.customer_name || '',
      customerPhone: held.customer_phone || '',
      notes: held.notes || '',
      appliedCoupon: matchedCoupon,
      pendingLoyaltyPoints: 0,
      discountMode: held.discount_mode === 'percent' ? 'percent' : 'fixed',
      discountInput: Number.isFinite(Number(held.discount_input))
        ? Math.max(0, Number(held.discount_input))
        : 0,
      cashReceived: 0,
      cashPaid: 0,
      cardPaid: 0,
      activeQrSourceId: held.active_qr_source_id ?? null,
      activeTableTabId: null,
      activeTableTabSentQty: {},
      activeTableTabUpdatedAt: null,
    });
  },

  loadTableTab: (tab) => {
    const todayIso = toLocalDateIso();
    const rawCode = tab.coupon_code ? String(tab.coupon_code).trim().toUpperCase() : '';
    const matchedCoupon = rawCode
      ? useCatalogStore
          .getState()
          .coupons.find(
            (c) =>
              c.tenant_id === tab.tenant_id &&
              c.code.toUpperCase() === rawCode &&
              c.active &&
              (!c.expires_at || c.expires_at >= todayIso)
          ) ?? null
      : null;
    set({
      cart: (tab.items || []).map((i) => ({ ...i })),
      orderType: 'dine_in',
      tableNumber: tab.table_number || '1',
      guestsCount: Math.max(1, Math.min(99, Math.floor(Number(tab.guests_count) || 1))),
      customerName: tab.customer_name || '',
      customerPhone: tab.customer_phone || '',
      notes: tab.notes || '',
      appliedCoupon: matchedCoupon,
      pendingLoyaltyPoints: 0,
      discountMode: tab.discount_mode === 'percent' ? 'percent' : 'fixed',
      discountInput: Number.isFinite(Number(tab.discount_input))
        ? Math.max(0, Number(tab.discount_input))
        : 0,
      cashReceived: 0,
      cashPaid: 0,
      cardPaid: 0,
      activeQrSourceId: null,
      activeTableTabId: tab.id,
      activeTableTabSentQty: { ...(tab.sent_quantities || {}) },
      activeTableTabUpdatedAt: tab.updated_at || null,
      lastClearedCart: null,
    });
  },

  detachActiveTableTab: () =>
    set({
      activeTableTabId: null,
      activeTableTabSentQty: {},
      activeTableTabUpdatedAt: null,
    }),

  loadOrderForReorder: (order) => {
    set({
      cart: (order.items || []).map((i) => ({ ...i })),
      orderType: order.order_type,
      ...switchChannel(get()),
      useFreeItem: false,
      tableNumber: order.table_number || '1',
      guestsCount: 1,
      customerName: order.customer_name || '',
      customerPhone: order.customer_phone || '',
      notes: order.notes || '',
      appliedCoupon: null,
      pendingLoyaltyPoints: 0,
      discountMode: 'fixed',
      discountInput: 0,
      cashReceived: 0,
      cashPaid: 0,
      cardPaid: 0,
      activeQrSourceId: null,
      activeTableTabId: null,
      activeTableTabSentQty: {},
      activeTableTabUpdatedAt: null,
    });
  },

  loadQrPendingOrder: (qrOrder) => {
    const catState = useCatalogStore.getState();
    const isTakeaway = qrOrder.table_number === 'سفري' || !String(qrOrder.table_number || '').trim();
    const optionData = getOptionData();
    const enrichedCart = (qrOrder.items || []).map((raw) => {
      const i = describeItem(raw, optionData, get().activeCurrencyDecimals);
      const currentCost = Number(i.unit_cost) || 0;
      if (currentCost > 0) return { ...i };
      const prod = catState.products.find((p) => p.id === i.product_id);
      if (!prod) return { ...i };
      const modsCost = (i.modifiers || []).reduce((s, m) => s + (Number(m.cost) || 0), 0);
      return {
        ...i,
        unit_cost: roundMoney((Number(prod.cost) || 0) + modsCost, 3),
      };
    });

    const todayIso = toLocalDateIso();
    const rawCode = qrOrder.coupon_code ? String(qrOrder.coupon_code).trim().toUpperCase() : '';
    const matchedCoupon = rawCode
      ? catState.coupons.find(
          (c) =>
            c.tenant_id === qrOrder.tenant_id &&
            c.code.toUpperCase() === rawCode &&
            c.active &&
            (!c.expires_at || c.expires_at >= todayIso)
        ) ?? null
      : null;
    const fallbackFixedDiscount =
      !matchedCoupon && (Number(qrOrder.discount_amount) || 0) > 0
        ? roundMoney(Number(qrOrder.discount_amount) || 0, 3)
        : 0;

    set({
      cart: enrichedCart,
      orderType: isTakeaway ? 'takeaway' : 'dine_in',
      ...switchChannel(get()),
      useFreeItem: false,
      tableNumber: isTakeaway ? '1' : qrOrder.table_number || '1',
      customerName: qrOrder.customer_name || '',
      customerPhone: qrOrder.customer_phone || '',
      notes: qrOrder.notes || '',
      discountMode: 'fixed',
      discountInput: fallbackFixedDiscount,
      appliedCoupon: matchedCoupon,
      pendingLoyaltyPoints: 0,
      cashReceived: 0,
      cashPaid: 0,
      cardPaid: 0,
      activeQrSourceId: qrOrder.id,
      activeTableTabId: null,
      activeTableTabSentQty: {},
      activeTableTabUpdatedAt: null,
      guestsCount: 1,
      lastClearedCart: null,
    });
  },

  setOrderType: (orderType) => set({ orderType }),
  setChannel: (channel) =>
    set((s) => ({
      ...switchChannel(s, channel),
      ...(isAppChannel(channel) ? { cashReceived: 0 } : {}),
    })),
  setUseFreeItem: (useFreeItem) => set({ useFreeItem }),
  setTableNumber: (tableNumber) => set({ tableNumber }),
  setGuestsCount: (count) =>
    set({ guestsCount: Math.max(1, Math.min(99, Math.floor(Number(count) || 1))) }),
  setCustomerName: (customerName) => set({ customerName }),
  setCustomerPhone: (customerPhone) => set({ customerPhone }),
  selectCustomerForOrder: (customer, products = [], decimals) => {
    const dec = decimals ?? get().activeCurrencyDecimals;
    if (!customer) {
      set({
        selectedCustomerId: null,
        selectedCustomerCustomPrices: {},
        customerName: '',
        customerPhone: '',
        creditDownPayment: 0,
        creditDueDate: '',
      });
      get().setPricingTier('retail', products, dec);
      if (get().paymentMethod === 'credit') {
        set({ paymentMethod: 'cash' });
      }
      return;
    }
    const nextTier: 'retail' | 'wholesale' =
      customer.customer_type === 'wholesale' ? 'wholesale' : 'retail';
    const dueIso = addDaysIso(toLocalDateIso(), customer.payment_terms_days ?? 30);
    const nextCustomPrices =
      customer.custom_prices && typeof customer.custom_prices === 'object'
        ? { ...customer.custom_prices }
        : {};
    set({
      selectedCustomerId: customer.id,
      selectedCustomerCustomPrices: nextCustomPrices,
      customerName: customer.name,
      customerPhone: customer.phone,
      creditDueDate: dueIso,
      pendingLoyaltyPoints: 0,
    });
    // Always re-price cart items so switching between two wholesale clients with different custom_prices updates immediately
    get().setPricingTier(nextTier, products, dec);
  },
  setPricingTier: (tier, products = [], decimals) => {
    const dec = decimals ?? get().activeCurrencyDecimals;
    const prodMap = new Map(products.map((p) => [p.id, p]));
    set((state) => ({
      pricingTier: tier,
      cart:
        prodMap.size === 0
          ? state.cart
          : state.cart.map((item) => {
              const p = prodMap.get(item.product_id);
              if (!p) return item;
              const { unitPrice: basePrice } = resolveCustomerProductPrice(
                p,
                {
                  customer_type: tier,
                  custom_prices: state.selectedCustomerCustomPrices,
                },
                tier
              );
              const modPrice = (item.modifiers || []).reduce(
                (s, m) => s + (Number(m.price) || 0),
                0
              );
              return {
                ...item,
                unit_price: roundMoney(basePrice + modPrice, dec),
              };
            }),
    }));
  },
  setCreditDownPayment: (amount, grandTotal = 0, decimals = 2) => {
    const safe = roundMoney(Math.max(0, Number.isFinite(amount) ? amount : 0), decimals);
    const clamped = grandTotal > 0 ? Math.min(grandTotal, safe) : safe;
    set({ creditDownPayment: clamped });
  },
  setCreditDownMethod: (creditDownMethod) => set({ creditDownMethod }),
  setCreditDueDate: (creditDueDate) => set({ creditDueDate }),
  setNotes: (notes) => set({ notes }),

  setPaymentMethod: (paymentMethod, grandTotal = 0, decimals = 2) => {
    if (paymentMethod === 'split') {
      const halfCash = roundMoney(grandTotal / 2, decimals);
      const remCard = roundMoney(Math.max(0, grandTotal - halfCash), decimals);
      set({ paymentMethod, cashPaid: halfCash, cardPaid: remCard, cashReceived: 0, creditDownPayment: 0 });
    } else if (paymentMethod === 'credit') {
      set({ paymentMethod, cashReceived: 0, cashPaid: 0, cardPaid: 0 });
    } else {
      set({ paymentMethod, cashReceived: 0, creditDownPayment: 0 });
    }
  },

  setSplitCash: (cash, grandTotal, decimals = 2) => {
    const res = computeSplitPayment(grandTotal, cash, 'cash', decimals);
    set({ cashPaid: res.cashPaid, cardPaid: res.cardPaid });
  },

  setSplitCard: (card, grandTotal, decimals = 2) => {
    const res = computeSplitPayment(grandTotal, card, 'card', decimals);
    set({ cashPaid: res.cashPaid, cardPaid: res.cardPaid });
  },

  setCashReceived: (cashReceived) => set({ cashReceived }),
  setDiscountMode: (discountMode) => set({ discountMode }),
  setDiscountInput: (discountInput) => set({ discountInput: Math.max(0, discountInput) }),
  applyCoupon: (appliedCoupon) =>
    set({ appliedCoupon, pendingLoyaltyPoints: 0, discountInput: 0 }),
  clearCoupon: () => set({ appliedCoupon: null }),
  setPendingLoyaltyPoints: (pendingLoyaltyPoints) =>
    set({ pendingLoyaltyPoints: Math.max(0, Math.floor(pendingLoyaltyPoints)) }),
  setLastReceiptOrder: (lastReceiptOrder) => set({ lastReceiptOrder }),

  completeSale: async ({
    tenant,
    branch,
    staff,
    allowTenantSync = false,
    onTenantZatcaUpdated,
  }) => {
    const state = get();
    if (state.isSubmittingSale) {
      return { ok: false, error: 'جاري معالجة الفاتورة الحالية...' };
    }
    if (state.cart.length === 0) {
      return { ok: false, error: 'السلة فارغة — أضف أصنافاً لإتمام البيع' };
    }

    set({ isSubmittingSale: true });

    try {
      // Verify open shift directly from fresh Dexie (catches shifts closed from another browser tab)
      const activeShift = await db.shifts
        .where('[tenant_id+branch_id+status]')
        .equals([tenant.id, branch.id, 'open'])
        .first();
      if (!activeShift) {
        set({ isSubmittingSale: false });
        return { ok: false, error: '🔒 يجب فتح وردية كاشير أولاً قبل إصدار فواتير البيع' };
      }

      const dec = getCurrencyInfo(tenant.currency_code).decimals;
      const rawSubtotal = roundMoney(
        state.cart.reduce((s, i) => s + roundMoney(i.unit_price * i.qty, dec), 0),
        dec
      );
      const todayLocalIso = toLocalDateIso();
      // Never fall back to stale in-memory state.appliedCoupon (prevents resurrecting deleted/expired coupons)
      const freshCoupon = state.appliedCoupon?.id
        ? await db.coupons.get(state.appliedCoupon.id)
        : undefined;
      const validCoupon =
        freshCoupon &&
        freshCoupon.tenant_id === tenant.id &&
        freshCoupon.active &&
        (!freshCoupon.expires_at || freshCoupon.expires_at >= todayLocalIso)
          ? freshCoupon
          : null;
      if (state.appliedCoupon && !validCoupon) {
        set({ appliedCoupon: null, isSubmittingSale: false });
        return {
          ok: false,
          error: '⚠️ انتهت صلاحية كود الخصم أو تم إيقافه/حذفه — تم إزالته من السلة، راجع الإجمالي ثم أعد المحاولة.',
        };
      }
      const couponDiscount = computeCouponDiscountAmount(validCoupon, rawSubtotal, dec);

      // Re-validate loyalty points against actual customer balance AND remaining discountable subtotal
      const cleanPhonePre = state.customerPhone.trim();
      const phoneKeyPre = cleanPhonePre ? normalizePhoneKey(cleanPhonePre) : '';
      let safeLoyaltyPoints = 0;
      let existingCustPre: Customer | undefined;
      let stamps = computeStamps({ config: null, items: [], products: [], saved: 0, useFree: false });
      if (phoneKeyPre) {
        const allCustomersPre = await db.customers.where('tenant_id').equals(tenant.id).toArray();
        existingCustPre = allCustomersPre.find((c) => normalizePhoneKey(c.phone) === phoneKeyPre);
        stamps = computeStamps({
          config: getStampsConfig(tenant),
          items: state.cart,
          products: useCatalogStore.getState().products,
          saved: Number(existingCustPre?.stamps) || 0,
          useFree: state.useFreeItem,
          decimals: dec,
        });
        if (state.pendingLoyaltyPoints > 0) {
          const manualDiscountPre =
            state.discountMode === 'percent'
              ? roundMoney(rawSubtotal * (Math.min(100, Math.max(0, state.discountInput)) / 100), dec)
              : roundMoney(Math.max(0, state.discountInput), dec);
          const remainingBeforeLoyalty = Math.max(
            0,
            roundMoney(rawSubtotal - manualDiscountPre - couponDiscount - stamps.discount, dec)
          );
          const maxPointsForSubtotal = Math.floor(roundMoney(remainingBeforeLoyalty * 2, 4));
          safeLoyaltyPoints = Math.min(
            state.pendingLoyaltyPoints,
            Math.max(0, existingCustPre?.loyalty_points || 0),
            maxPointsForSubtotal
          );
        }
      }
      const loyaltyDiscount = roundMoney(safeLoyaltyPoints * 0.5, dec);

      const totals = computeOrderTotals({
        items: state.cart,
        discountMode: state.discountMode,
        discountValue: state.discountInput,
        couponDiscount,
        loyaltyDiscount: loyaltyDiscount + stamps.discount,
        vatMode: tenant.vat_mode,
        vatRate: tenant.vat_rate,
        decimals: dec,
      });

      let cashPaid = 0;
      let cardPaid = 0;
      let creditAmount = 0;
      let dueDate: string | null = null;
      let resolvedCreditCustomer: Customer | undefined = existingCustPre;
      let cashReceived = 0;
      let cashChange = 0;

      if (state.paymentMethod === 'credit') {
        if (!resolvedCreditCustomer && state.selectedCustomerId) {
          const byId = await db.customers.get(state.selectedCustomerId);
          if (byId && byId.tenant_id === tenant.id) {
            resolvedCreditCustomer = byId;
          }
        }
        if (!resolvedCreditCustomer || !resolvedCreditCustomer.credit_enabled) {
          set({ isSubmittingSale: false });
          return {
            ok: false,
            error:
              '⚠️ البيع بالآجل مسموح فقط لعميل/محل معتمد لديه خيار «الآجل» — اختر عميلاً معتمداً أو فعّل الآجل من دليل العملاء.',
          };
        }
        const downPaid = roundMoney(
          Math.min(totals.grandTotal, Math.max(0, Number(state.creditDownPayment) || 0)),
          dec
        );
        if (state.creditDownMethod === 'card') {
          cardPaid = downPaid;
        } else {
          cashPaid = downPaid;
        }
        creditAmount = roundMoney(Math.max(0, totals.grandTotal - downPaid), dec);

        if ((resolvedCreditCustomer.credit_limit || 0) > 0 && creditAmount > 0) {
          const [custAllOrders, custAllReturns, custAllPays] = await Promise.all([
            db.orders.where('tenant_id').equals(tenant.id).toArray(),
            db.credit_notes.where('tenant_id').equals(tenant.id).toArray(),
            db.customer_payments.where('tenant_id').equals(tenant.id).toArray(),
          ]);
          const balSummary = computeCustomerBalanceSummary({
            customer: resolvedCreditCustomer,
            orders: custAllOrders,
            creditNotes: custAllReturns,
            payments: custAllPays,
            decimals: dec,
            todayIso: todayLocalIso,
          });
          const projected = roundMoney(balSummary.currentBalance + creditAmount, dec);
          const limit = roundMoney(resolvedCreditCustomer.credit_limit || 0, dec);
          if (projected > limit + Math.pow(10, -dec) / 2) {
            set({ isSubmittingSale: false });
            return {
              ok: false,
              error: `⚠️ تجاوز الحد الائتماني للعميل «${resolvedCreditCustomer.name}»: الرصيد الحالي (${balSummary.currentBalance}) + الفاتورة (${creditAmount}) = ${projected} يتجاوز الحد المعتمد (${limit}).`,
            };
          }
        }

        dueDate =
          state.creditDueDate && /^\d{4}-\d{2}-\d{2}$/.test(state.creditDueDate)
            ? state.creditDueDate
            : addDaysIso(todayLocalIso, resolvedCreditCustomer.payment_terms_days ?? 30);
      } else if (state.paymentMethod === 'cash') {
        cashPaid = totals.grandTotal;
        if (totals.grandTotal <= 0) {
          cashReceived = 0;
          cashChange = 0;
        } else {
          cashReceived = state.cashReceived > 0 ? roundMoney(state.cashReceived, dec) : 0;
          if (cashReceived > 0 && cashReceived < totals.grandTotal) {
            set({ isSubmittingSale: false });
            return {
              ok: false,
              error: `⚠️ المبلغ المستلم نقداً (${cashReceived}) أقل من الإجمالي المستحق (${totals.grandTotal})`,
            };
          }
          cashChange = computeCashChange(totals.grandTotal, cashReceived, dec);
        }
      } else if (state.paymentMethod === 'card') {
        cardPaid = totals.grandTotal;
      } else {
        if (state.cashPaid < 0 || state.cardPaid < 0) {
          set({ isSubmittingSale: false });
          return {
            ok: false,
            error: '⚠️ لا يمكن إدخال مبالغ سالبة في الدفع المقسّم',
          };
        }
        const enteredSum = roundMoney(state.cashPaid + state.cardPaid, dec);
        const tol = dec === 0 ? 0 : Math.pow(10, -dec) / 2;
        if (Math.abs(enteredSum - totals.grandTotal) > tol) {
          set({ isSubmittingSale: false });
          return {
            ok: false,
            error: `⚠️ مجموع الدفع المقسّم (${enteredSum}) لا يطابق الإجمالي (${totals.grandTotal}) — راجع مبالغ النقدي والشبكة`,
          };
        }
        cashPaid = roundMoney(Math.min(totals.grandTotal, Math.max(0, state.cashPaid)), dec);
        cardPaid = roundMoney(Math.max(0, totals.grandTotal - cashPaid), dec);
      }

      const [tenantOrders, freshTenantRow, qrOrderToUpdate, tableTabToClose] = await Promise.all([
        db.orders.where('tenant_id').equals(tenant.id).toArray(),
        db.tenants.get(tenant.id),
        state.activeQrSourceId ? db.qr_pending_orders.get(state.activeQrSourceId) : Promise.resolve(undefined),
        state.activeTableTabId ? db.table_tabs.get(state.activeTableTabId) : Promise.resolve(undefined),
      ]);
      if (
        state.activeTableTabId &&
        (!tableTabToClose ||
          tableTabToClose.status !== 'open' ||
          tableTabToClose.tenant_id !== tenant.id ||
          tableTabToClose.branch_id !== branch.id)
      ) {
        const staleTabId = state.activeTableTabId;
        set({
          cart: [],
          discountInput: 0,
          discountMode: 'fixed',
          appliedCoupon: null,
          pendingLoyaltyPoints: 0,
          cashPaid: 0,
          cardPaid: 0,
          cashReceived: 0,
          customerName: '',
          customerPhone: '',
          notes: '',
          activeQrSourceId: null,
          activeTableTabId: null,
          activeTableTabSentQty: {},
          activeTableTabUpdatedAt: null,
          guestsCount: 1,
          isSubmittingSale: false,
          lastClearedCart: null,
        });
        useOpsStore.setState((prev) => ({
          tableTabs: prev.tableTabs.filter((t) => t.id !== staleTabId),
        }));
        if (typeof sessionStorage !== 'undefined') {
          try {
            sessionStorage.removeItem(getDraftStorageKey(tenant.id, branch.id));
          } catch {
            // Ignore
          }
        }
        return {
          ok: false,
          error: '⚠️ تم إغلاق أو سداد حساب هذه الطاولة مسبقاً — تم تنظيف السلة تلقائياً لمنع التكرار.',
        };
      }
      // Optimistic concurrency guard: block billing a stale cart if another device/waiter added rounds
      if (
        tableTabToClose &&
        state.activeTableTabUpdatedAt &&
        tableTabToClose.updated_at !== state.activeTableTabUpdatedAt
      ) {
        set({ isSubmittingSale: false });
        return {
          ok: false,
          error:
            '⚠️ تم تحديث حساب هذه الطاولة من جهاز آخر — اضغط (تحديث السلة الآن) لمراجعة الأصناف الجديدة قبل السداد.',
        };
      }
      if (
        state.activeQrSourceId &&
        (!qrOrderToUpdate ||
          qrOrderToUpdate.status !== 'pending' ||
          qrOrderToUpdate.tenant_id !== tenant.id ||
          qrOrderToUpdate.branch_id !== branch.id)
      ) {
        const staleQrId = state.activeQrSourceId;
        // Clear stale QR cart immediately so cashier cannot accidentally double-bill the processed QR order
        set({
          cart: [],
          discountInput: 0,
          discountMode: 'fixed',
          appliedCoupon: null,
          pendingLoyaltyPoints: 0,
          cashPaid: 0,
          cardPaid: 0,
          cashReceived: 0,
          customerName: '',
          customerPhone: '',
          notes: '',
          activeQrSourceId: null,
          isSubmittingSale: false,
          lastClearedCart: null,
        });
        useOpsStore.setState((prev) => ({
          qrPendingOrders: prev.qrPendingOrders.filter((q) => q.id !== staleQrId),
        }));
        if (typeof sessionStorage !== 'undefined') {
          try {
            sessionStorage.removeItem(getDraftStorageKey(tenant.id, branch.id));
          } catch {
            // Ignore
          }
        }
        return {
          ok: false,
          error: '⚠️ تمت معالجة طلب الـ QR هذا مسبقاً أو أنه تابع لفرع آخر — تم تنظيف السلة تلقائياً لمنع التكرار.',
        };
      }
      const freshTenant = freshTenantRow || tenant;
      tenantOrders.sort((a, b) => b.created_at.localeCompare(a.created_at));

      const stamp = await nextDocStamp(
        freshTenant,
        'INV-',
        tenantOrders.map((o) => ({ number: o.invoice_number, icv: o.zatca_icv, hash: o.zatca_hash }))
      );
      const invoiceNumber = stamp.number;
      const qrAssignedPager =
        qrOrderToUpdate?.pager_number && qrOrderToUpdate.pager_number.toUpperCase() !== 'QR'
          ? qrOrderToUpdate.pager_number
          : '';
      const pagerNumber =
        qrAssignedPager || buildNextPagerNumber(tenantOrders.slice(0, 40).map((o) => o.pager_number));
      const orderId = generateUuidV4();
      const clientEventId = generateUuidV4();
      const createdAt = new Date().toISOString();
      const source: OrderSource = state.activeQrSourceId ? 'QR' : 'POS';

      // Pre-compute ZATCA Phase 2 UBL 2.1 XML & SHA-256 BEFORE opening Dexie transaction
      const nextIcv = stamp.icv;
      const prevPih = stamp.pih;
      const zatcaUuid = generateUuidV4();
      const xml = buildZatcaUbl21Xml({
        docNumber: invoiceNumber,
        createdAt,
        total: totals.grandTotal,
        vatAmount: totals.vatAmount,
        items: state.cart.map((i) => ({
          name_ar: i.name_ar,
          qty: i.qty,
          unit_price: i.unit_price,
        })),
        typeCode: '388',
        uuid: zatcaUuid,
        icv: nextIcv,
        pih: prevPih,
        tenant: freshTenant,
        branch,
        vatMode: tenant.vat_mode,
        vatRate: tenant.vat_rate,
        discountAmount: totals.totalDiscount,
      });
      const hashBase64 = await computeSha256Base64(xml);

      const catalogState = useCatalogStore.getState();
      const catalogProducts = catalogState.products;
      const [recipes, branchMats] = await Promise.all([
        catalogState.loadedTenantId === tenant.id
          ? catalogState.productRecipes
          : db.product_recipes.where('tenant_id').equals(tenant.id).toArray(),
        db.raw_materials.where('[tenant_id+branch_id]').equals([tenant.id, branch.id]).toArray(),
      ]);
      const optionData: OptionData = { products: catalogProducts, recipes, materials: branchMats };
      const channelOption = getActiveChannel(tenant, state.channel, state.orderType);
      const saleInfo = {
        ...buildChannelInfo(channelOption, totals.baseAmount, dec),
        ...(stamps.earned > 0 || stamps.used > 0 ? { stamps_earned: stamps.earned, stamps_used: stamps.used } : {}),
      };
      const orderRecord: Order = {
        id: orderId,
        client_event_id: clientEventId,
        tenant_id: tenant.id,
        branch_id: branch.id,
        shift_id: activeShift.id,
        invoice_number: invoiceNumber,
        pager_number: pagerNumber,
        source,
        order_type: state.orderType,
        table_number: state.orderType === 'dine_in' ? state.tableNumber || '1' : '',
        customer_id: resolvedCreditCustomer?.id || existingCustPre?.id || state.selectedCustomerId || null,
        customer_name: state.customerName.trim() || resolvedCreditCustomer?.name || '',
        customer_phone: state.customerPhone.trim() || resolvedCreditCustomer?.phone || '',
        notes: state.notes.trim(),
        // Boxes that came from the menu, a booking, or a quote also need their contents on the ticket
        items: state.cart.map((i) => {
          const sold = catalogProducts.find((p) => p.id === i.product_id);
          const uses = resolveItemUses(i, optionData);
          return {
            ...i,
            item_note: sold ? withBoxContentsNote(sold, catalogProducts, i.item_note || '') : i.item_note,
            ...(uses ? { uses } : {}),
            ...(stamps.freeKey === i.cart_key ? { free_qty: 1 } : {}),
          };
        }),
        subtotal: totals.rawSubtotal,
        discount_amount: totals.totalDiscount,
        coupon_code: couponDiscount > 0 && validCoupon ? validCoupon.code : null,
        loyalty_points_redeemed: safeLoyaltyPoints,
        vat_amount: totals.vatAmount,
        vat_mode: tenant.vat_mode,
        total: totals.grandTotal,
        total_cost: totals.totalCost,
        payment_method: state.paymentMethod,
        cash_paid: cashPaid,
        card_paid: cardPaid,
        credit_amount: creditAmount,
        due_date: dueDate,
        pricing_tier: state.pricingTier,
        cash_received: cashReceived,
        cash_change: cashChange,
        cashier_staff_id: staff.id,
        cashier_name: staff.name,
        zatca_icv: nextIcv,
        zatca_uuid: zatcaUuid,
        zatca_hash: hashBase64,
        zatca_pih: prevPih,
        zatca_status: 'pending_report',
        zatca_xml: xml,
        ...(Object.keys(saleInfo).length > 0 ? { sale_info: saleInfo } : {}),
        created_at: createdAt,
      };

      // Delta-KDS: when settling an Open Table Tab, fire ONLY items not yet sent to kitchen
      // (or skip KDS completely if every item was already cooked in earlier rounds).
      // Regular Pay-First sales keep 100% identical full-item KDS ticket creation.
      const kdsItemsForSale: OrderItem[] = tableTabToClose
        ? computeUnsentDeltaItems(
            orderRecord.items,
            tableTabToClose.sent_quantities || state.activeTableTabSentQty || {}
          )
        : orderRecord.items;
      const shouldCreateKds =
        isFeatureOn(tenant, 'prepScreen') && (!tableTabToClose || kdsItemsForSale.length > 0);
      const kdsTicket: KdsTicket | null = shouldCreateKds
        ? {
            id: generateUuidV4(),
            tenant_id: tenant.id,
            branch_id: branch.id,
            order_id: orderId,
            invoice_number: invoiceNumber,
            pager_number: pagerNumber,
            order_type: state.orderType,
            table_number: orderRecord.table_number,
            notes: orderRecord.notes,
            items: kdsItemsForSale,
            ...(channelOption ? { channel: channelOption.name } : {}),
            status: 'pending',
            last_ring_at: null,
            created_at: createdAt,
            ready_at: null,
            completed_at: null,
          }
        : null;

      const closedTableTab: TableTab | null = tableTabToClose
        ? {
            ...tableTabToClose,
            status: 'closed',
            items: orderRecord.items,
            sent_quantities: buildSentQuantitiesSnapshot(orderRecord.items),
            settled_order_id: orderId,
            closed_at: createdAt,
            updated_at: createdAt,
          }
        : null;

      // Pre-compute BOM deductions & customer loyalty record outside transaction
      const matMap = new Map(branchMats.map((m) => [m.id, { ...m }]));
      const touchedMatIds = new Set<string>();
      const stockMovements: StockMovement[] = [];

      for (const item of orderRecord.items) {
        for (const rec of stockLines(item, recipes)) {
          const mat = matMap.get(rec.material_id);
          if (!mat) continue;
          const deduct = roundMoney(rec.qty_per_unit * item.qty, 3);
          if (deduct <= 0) continue;
          const prevStock = Number(mat.current_stock) || 0;
          mat.current_stock = Math.max(0, roundMoney(prevStock - deduct, 3));
          const actualDelta = roundMoney(mat.current_stock - prevStock, 3);
          mat.updated_at = createdAt;
          touchedMatIds.add(mat.id);
          stockMovements.push({
            id: generateUuidV4(),
            tenant_id: tenant.id,
            branch_id: branch.id,
            material_id: mat.id,
            material_name: mat.name,
            unit: mat.unit,
            delta_qty: actualDelta,
            balance_after: mat.current_stock,
            reason_type: 'sale',
            ref_id: invoiceNumber,
            actor_name: staff.name,
            note: `خصم تلقائي لبيع ${item.name_ar}`,
            created_at: createdAt,
          });
        }
      }
      const updatedMaterials: RawMaterial[] = Array.from(touchedMatIds)
        .map((id) => matMap.get(id))
        .filter((m): m is RawMaterial => Boolean(m));

      // Customer loyalty update (1 point per 10 currency units spent)
      let updatedCustomer: Customer | null = null;
      const effectivePhoneKey = phoneKeyPre || (resolvedCreditCustomer ? normalizePhoneKey(resolvedCreditCustomer.phone) : '');
      if (effectivePhoneKey || resolvedCreditCustomer) {
        const existingCust = resolvedCreditCustomer || existingCustPre;
        const earned = Math.max(0, Math.floor(orderRecord.total / 10));
        const redeemed = safeLoyaltyPoints;
        const nextStamps =
          stamps.earned > 0 || stamps.used > 0
            ? { stamps: Math.max(0, (Number(existingCust?.stamps) || 0) + stamps.earned - stamps.used) }
            : {};

        if (existingCust) {
          updatedCustomer = {
            ...existingCust,
            ...nextStamps,
            name: orderRecord.customer_name || existingCust.name,
            loyalty_points: Math.max(0, existingCust.loyalty_points + earned - redeemed),
            redeemed_points: existingCust.redeemed_points + redeemed,
            total_spent: roundMoney(existingCust.total_spent + orderRecord.total, dec),
            visits_count: existingCust.visits_count + 1,
            last_order_at: createdAt,
          };
        } else {
          updatedCustomer = {
            id: generateUuidV4(),
            tenant_id: tenant.id,
            name: orderRecord.customer_name || 'عميل مميز',
            phone: effectivePhoneKey,
            ...nextStamps,
            loyalty_points: Math.max(0, earned - redeemed),
            redeemed_points: redeemed,
            total_spent: orderRecord.total,
            visits_count: 1,
            last_order_at: createdAt,
            created_at: createdAt,
          };
        }
      }

      const updatedCoupon: Coupon | null =
        couponDiscount > 0 && validCoupon
          ? {
              ...validCoupon,
              uses_count: (validCoupon.uses_count || 0) + 1,
            }
          : null;

      const updatedTenant: Tenant = {
        ...freshTenant,
        zatca_config: {
          ...freshTenant.zatca_config,
          ...(stamp.isMain ? { icv: nextIcv, last_pih: hashBase64 } : {}),
        },
        updated_at: createdAt,
      };

      void allowTenantSync; // process_pos_sale atomically advances tenants.zatca_config server-side via FOR UPDATE
      const skipOutbox = shouldSkipOutboxForTenant(tenant.id);

      // Single fast atomic IndexedDB transaction (< 20ms)
      await db.transaction(
        'rw',
        [
          db.orders,
          db.kds_tickets,
          db.raw_materials,
          db.stock_movements,
          db.customers,
          db.coupons,
          db.tenants,
          db.qr_pending_orders,
          db.table_tabs,
          db.sync_outbox,
        ],
        async () => {
          await db.orders.put(orderRecord);
          if (kdsTicket) await db.kds_tickets.put(kdsTicket);
          if (closedTableTab) await db.table_tabs.put(closedTableTab);
          if (updatedMaterials.length > 0) await db.raw_materials.bulkPut(updatedMaterials);
          if (stockMovements.length > 0) await db.stock_movements.bulkPut(stockMovements);
          if (updatedCustomer) await db.customers.put(updatedCustomer);
          if (updatedCoupon) await db.coupons.put(updatedCoupon);
          await db.tenants.put(updatedTenant);

          if (qrOrderToUpdate) {
            const acceptedQr: QrPendingOrder = {
              ...qrOrderToUpdate,
              status: 'accepted',
              pager_number: pagerNumber,
            };
            await db.qr_pending_orders.put(acceptedQr);
          }

          if (!skipOutbox) {
            const rpcPayload: Record<string, unknown> = {
              ...(orderRecord as unknown as Record<string, unknown>),
              kds_ticket_id: kdsTicket?.id ?? null,
              qr_order_id: qrOrderToUpdate?.id ?? null,
            };
            if (closedTableTab) {
              rpcPayload.table_tab_id = closedTableTab.id;
              rpcPayload.skip_kds = !kdsTicket;
              rpcPayload.kds_items = kdsTicket ? kdsItemsForSale : [];
            }
            await db.sync_outbox.put({
              client_event_id: clientEventId,
              tenant_id: tenant.id,
              entity_type: 'order',
              operation: 'rpc',
              rpc_name: 'process_pos_sale',
              payload: rpcPayload,
              status: 'pending',
              retry_count: 0,
              last_error: null,
              next_retry_at: Date.now(),
              created_at: createdAt,
            });
          }
        }
      );

      stamp.commit(hashBase64);

      // Instant in-memory store updates for immediate UI response
      useOpsStore.setState((prev) => ({
        orders: [orderRecord, ...prev.orders],
        kdsTickets: kdsTicket ? [kdsTicket, ...prev.kdsTickets] : prev.kdsTickets,
        qrPendingOrders: qrOrderToUpdate
          ? prev.qrPendingOrders.filter((q) => q.id !== qrOrderToUpdate.id)
          : prev.qrPendingOrders,
        tableTabs: closedTableTab
          ? prev.tableTabs.filter((t) => t.id !== closedTableTab.id)
          : prev.tableTabs,
      }));

      if (updatedMaterials.length > 0 || stockMovements.length > 0 || updatedCustomer || updatedCoupon) {
        useCatalogStore.setState((prev) => ({
          rawMaterials: updatedMaterials.length
            ? prev.rawMaterials.map((m) => matMap.get(m.id) || m)
            : prev.rawMaterials,
          stockMovements: stockMovements.length
            ? [...stockMovements, ...prev.stockMovements].slice(0, 120)
            : prev.stockMovements,
          coupons: updatedCoupon
            ? prev.coupons.map((c) => (c.id === updatedCoupon.id ? updatedCoupon : c))
            : prev.coupons,
          customers: updatedCustomer
            ? [
                updatedCustomer,
                ...prev.customers.filter((c) => c.id !== updatedCustomer!.id),
              ]
            : prev.customers,
        }));
      }

      onTenantZatcaUpdated?.(updatedTenant);
      await settlePreOrders(orderRecord, dec);
      void useSyncStore.getState().refreshStats();
      if (!skipOutbox) {
        // Background non-blocking sync trigger
        void useSyncStore.getState().syncNow(false);
      }

      if (typeof sessionStorage !== 'undefined') {
        try {
          sessionStorage.removeItem(getDraftStorageKey(tenant.id, branch.id));
          sessionStorage.removeItem(getDraftStorageKey(tenant.id));
        } catch {
          // Ignore storage error
        }
      }

      set({
        cart: [],
        channel: '',
        useFreeItem: false,
        tableNumber: state.tableNumber.includes('-') ? '1' : state.tableNumber,
        discountInput: 0,
        discountMode: 'fixed',
        appliedCoupon: null,
        pendingLoyaltyPoints: 0,
        cashPaid: 0,
        cardPaid: 0,
        creditDownPayment: 0,
        creditDownMethod: 'cash',
        creditDueDate: '',
        cashReceived: 0,
        selectedCustomerId: null,
        selectedCustomerCustomPrices: {},
        pricingTier: 'retail',
        paymentMethod: state.paymentMethod === 'credit' || isAppChannel(state.channel) ? 'cash' : state.paymentMethod,
        customerName: '',
        customerPhone: '',
        notes: '',
        guestsCount: 1,
        activeQrSourceId: null,
        activeTableTabId: null,
        activeTableTabSentQty: {},
        activeTableTabUpdatedAt: null,
        isSubmittingSale: false,
        lastReceiptOrder: orderRecord,
        lastClearedCart: null,
      });

      return { ok: true, order: orderRecord };
    } catch (err) {
      set({ isSubmittingSale: false });
      const msg = err instanceof Error ? err.message : 'تعذر إتمام عملية البيع';
      return { ok: false, error: msg };
    }
  },
}));
