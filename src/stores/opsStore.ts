import { create } from 'zustand';
import { type CurrencyCode } from '../contracts/constants';
import type {
  Branch,
  CashMovement,
  CreditNote,
  Customer,
  Feedback,
  HeldOrder,
  KdsStatus,
  KdsTicket,
  Order,
  OrderItem,
  OrderType,
  QrPendingOrder,
  RawMaterial,
  Shift,
  StockMovement,
  TableTab,
  Tenant,
  WaiterCall,
} from '../contracts/types';
import { db, deleteWithOutbox, shouldSkipOutboxForTenant, writeWithOutbox } from '../db/dexie';
import { generateUuidV4 } from '../services/crypto';
import { describeItem, stockLines } from '../services/itemOptions';
import { buildSequentialNumber, normalizePhoneKey } from '../services/formatters';
import { nextDocStamp } from '../services/invoiceSeries';
import {
  buildCreditNoteItemsFromDraft,
  buildZatcaUbl21Xml,
  computeReturnTotalsForOrder,
  computeSha256Base64,
  computeShiftMetrics,
  getCurrencyInfo,
  getOrderReturnSummary,
  normalizeQty,
  roundMoney,
  type DraftReturnRow,
} from '../services/mathEngine';
import { getSupabaseClient } from '../services/supabaseClient';
import {
  buildNextSubTableNumber,
  buildSentQuantitiesSnapshot,
  computeUnsentDeltaItems,
  mergeItemsIntoTab,
  mergeSentQuantities,
  normalizeTableNumber,
  reconcileSentQuantities,
  splitTableTabItems,
} from '../services/tableTabHelpers';
import { useCatalogStore } from './catalogStore';
import { useSyncStore } from './syncStore';

interface OpsState {
  loading: boolean;
  loadedKey: string | null;
  shifts: Shift[];
  orders: Order[];
  creditNotes: CreditNote[];
  qrPendingOrders: QrPendingOrder[];
  kdsTickets: KdsTicket[];
  waiterCalls: WaiterCall[];
  heldOrders: HeldOrder[];
  tableTabs: TableTab[];
  feedbacks: Feedback[];

  loadOps: (tenantId: string, branchId: string | null) => Promise<void>;
  clearOps: () => void;

  openShift: (params: {
    tenantId: string;
    branchId: string;
    staffId: string;
    staffName: string;
    openingCash: number;
    notes: string;
    currencyCode?: CurrencyCode;
  }) => Promise<{ ok: boolean; shift?: Shift; error?: string }>;

  addCashMovement: (params: {
    shiftId: string;
    type: 'in' | 'out';
    amount: number;
    reason: string;
    actorName: string;
    currencyCode?: CurrencyCode;
  }) => Promise<{ ok: boolean; error?: string }>;

  deleteCashMovement: (params: {
    shiftId: string;
    movementId: string;
    currencyCode?: CurrencyCode;
  }) => Promise<{ ok: boolean; error?: string }>;

  closeShift: (params: {
    shiftId: string;
    actualCash: number;
    notes: string;
    staffId: string;
    staffName: string;
    currencyCode?: CurrencyCode;
  }) => Promise<{ ok: boolean; shift?: Shift; error?: string }>;

  submitCreditNote: (params: {
    tenant: Tenant;
    branch: Branch | null;
    order: Order;
    draftItems: DraftReturnRow[];
    refundMethod: 'cash' | 'card';
    reason: string;
    restockBom: boolean;
    actorStaffId: string;
    actorName: string;
    allowTenantSync?: boolean;
    onTenantZatcaUpdated?: (updatedTenant: Tenant) => void;
  }) => Promise<{ ok: boolean; creditNote?: CreditNote; updatedTenant?: Tenant; error?: string }>;

  holdOrder: (params: {
    tenantId: string;
    branchId: string;
    orderType: OrderType;
    channel?: string;
    tableNumber: string;
    customerName: string;
    customerPhone: string;
    notes: string;
    items: OrderItem[];
    activeQrSourceId?: string | null;
    couponCode?: string | null;
    discountMode?: 'fixed' | 'percent';
    discountInput?: number;
  }) => Promise<HeldOrder>;

  removeHeldOrder: (heldId: string) => Promise<void>;

  sendRoundToTableTab: (params: {
    tenantId: string;
    branchId: string;
    tableNumber: string;
    items: OrderItem[];
    staffId: string;
    staffName: string;
    existingTabId?: string | null;
    expectedUpdatedAt?: string | null;
    replaceFullItems?: boolean;
    guestsCount?: number;
    customerName?: string;
    customerPhone?: string;
    notes?: string;
    couponCode?: string | null;
    discountMode?: 'fixed' | 'percent';
    discountInput?: number;
    activeQrSourceId?: string | null;
  }) => Promise<{
    ok: boolean;
    tab?: TableTab;
    kdsTicket?: KdsTicket | null;
    sentItemsCount: number;
    error?: string;
  }>;

  transferTableTab: (params: {
    tabId: string;
    targetTableNumber: string;
    tenantId: string;
    branchId: string;
  }) => Promise<{ ok: boolean; tab?: TableTab; error?: string }>;

  mergeTableTabs: (params: {
    sourceTabId: string;
    targetTabId: string;
    tenantId: string;
  }) => Promise<{ ok: boolean; tab?: TableTab; error?: string }>;

  splitTableTab: (params: {
    sourceTabId: string;
    tenantId: string;
    branchId: string;
    splitQtyMap: Record<string, number>;
    targetTableNumber?: string | null;
    splitGuestsCount?: number;
    staffId: string;
    staffName: string;
  }) => Promise<{
    ok: boolean;
    remainingTab?: TableTab;
    splitTab?: TableTab;
    error?: string;
  }>;

  voidTableTab: (params: {
    tabId: string;
    tenantId: string;
  }) => Promise<{ ok: boolean; error?: string }>;

  mergeQrOrderIntoTableTab: (params: {
    qrOrder: QrPendingOrder;
    tenantId: string;
    branchId: string;
    staffId: string;
    staffName: string;
  }) => Promise<{
    ok: boolean;
    tab?: TableTab;
    kdsTicket?: KdsTicket | null;
    sentItemsCount: number;
    error?: string;
  }>;

  rejectQrPendingOrder: (qrOrderId: string) => Promise<void>;
  markQrPendingOrderAccepted: (qrOrderId: string, pagerNumber: string) => Promise<void>;

  advanceKdsTicketStatus: (kdsId: string, newStatus: KdsStatus) => Promise<KdsTicket | null>;
  ringKdsTicketPager: (kdsId: string) => Promise<KdsTicket | null>;
  ringPagerForOrder: (orderId: string) => Promise<{ ok: boolean; error?: string }>;
  triggerManualPagerRing: (params: {
    tenantId: string;
    branchId: string;
    pagerCode: string;
  }) => Promise<{ ok: boolean; ticket?: KdsTicket; error?: string }>;
  resolveWaiterCall: (callId: string) => Promise<void>;
  deleteFeedback: (feedbackId: string, tenantId: string) => Promise<void>;
}

export function selectActiveOpenShift(shifts: Shift[], branchId?: string | null): Shift | null {
  return (
    shifts.find((s) => s.status === 'open' && (!branchId || s.branch_id === branchId)) ?? null
  );
}

async function syncPublicOrderStatusBestEffort(params: {
  tenantId: string;
  kdsTicketId: string;
  pagerNumber: string;
  status: string;
}) {
  if (shouldSkipOutboxForTenant(params.tenantId)) return;
  const client = getSupabaseClient();
  if (!client || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
  try {
    await client
      .from('public_order_status')
      .update({
        status: params.status,
        pager_number: params.pagerNumber,
        updated_at: new Date().toISOString(),
      })
      .eq('tenant_id', params.tenantId)
      .eq('kds_ticket_id', params.kdsTicketId);
  } catch {
    // Non-blocking best-effort tracker sync
  }
}

let opsLoadSeq = 0;
let isOpeningShift = false;
let isSubmittingCreditNote = false;
const shiftMutationLocks = new Set<string>();

/**
 * Shift records plus the original invoices (and earlier returns) behind its refunds, which may belong
 * to older shifts: needed to know how much of a refund was cash and how much cancelled customer debt.
 */
async function loadShiftRecords(shiftId: string) {
  const [ownOrders, ownNotes, shiftPays] = await Promise.all([
    db.orders.where('shift_id').equals(shiftId).toArray(),
    db.credit_notes.where('shift_id').equals(shiftId).toArray(),
    db.customer_payments.where('shift_id').equals(shiftId).toArray(),
  ]);
  if (ownNotes.length === 0) return { shiftOrders: ownOrders, shiftNotes: ownNotes, shiftPays };
  const ownIds = new Set(ownOrders.map((o) => o.id));
  const originalIds = new Set(ownNotes.map((n) => n.original_order_id));
  const [olderOrders, tenantNotes] = await Promise.all([
    db.orders.bulkGet([...originalIds].filter((id) => !ownIds.has(id))),
    db.credit_notes.where('tenant_id').equals(ownNotes[0].tenant_id).toArray(),
  ]);
  return {
    shiftOrders: [...ownOrders, ...olderOrders.filter((o): o is Order => Boolean(o))],
    shiftNotes: tenantNotes.filter((n) => originalIds.has(n.original_order_id)),
    shiftPays,
  };
}

export const useOpsStore = create<OpsState>((set, get) => ({
  loading: false,
  loadedKey: null,
  shifts: [],
  orders: [],
  creditNotes: [],
  qrPendingOrders: [],
  kdsTickets: [],
  waiterCalls: [],
  heldOrders: [],
  tableTabs: [],
  feedbacks: [],

  loadOps: async (tenantId, branchId) => {
    const seq = ++opsLoadSeq;
    set({ loading: true });
    try {
      const [
        shifts,
        orders,
        creditNotes,
        qrPending,
        kdsTickets,
        waiterCalls,
        heldOrders,
        tableTabs,
        feedbacks,
      ] = await Promise.all([
        db.shifts.where('tenant_id').equals(tenantId).toArray(),
        db.orders.where('tenant_id').equals(tenantId).toArray(),
        db.credit_notes.where('tenant_id').equals(tenantId).toArray(),
        db.qr_pending_orders.where('tenant_id').equals(tenantId).toArray(),
        db.kds_tickets.where('tenant_id').equals(tenantId).toArray(),
        db.waiter_calls.where('tenant_id').equals(tenantId).toArray(),
        db.held_orders.where('tenant_id').equals(tenantId).toArray(),
        db.table_tabs.where('tenant_id').equals(tenantId).toArray(),
        db.feedbacks.where('tenant_id').equals(tenantId).toArray(),
      ]);

      if (seq !== opsLoadSeq) return;

      const byBranch = <T extends { branch_id: string }>(arr: T[]) =>
        branchId ? arr.filter((r) => r.branch_id === branchId) : arr;

      const fShifts = byBranch(shifts).sort((a, b) => b.opened_at.localeCompare(a.opened_at));
      const fOrders = byBranch(orders).sort((a, b) => b.created_at.localeCompare(a.created_at));
      const fCreditNotes = byBranch(creditNotes).sort((a, b) =>
        b.created_at.localeCompare(a.created_at)
      );
      const fQrPending = byBranch(qrPending)
        .filter((q) => q.status === 'pending')
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      const fKds = byBranch(kdsTickets).sort((a, b) => b.created_at.localeCompare(a.created_at));
      const fWaiter = byBranch(waiterCalls)
        .filter((w) => w.status === 'open')
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      const fHeld = byBranch(heldOrders).sort((a, b) => b.held_at.localeCompare(a.held_at));
      const fTableTabs = byBranch(tableTabs)
        .filter((t) => t.status === 'open')
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      const fFb = feedbacks.sort((a, b) => b.created_at.localeCompare(a.created_at));

      set({
        loading: false,
        loadedKey: `${tenantId}:${branchId ?? 'all'}`,
        shifts: fShifts,
        orders: fOrders,
        creditNotes: fCreditNotes,
        qrPendingOrders: fQrPending,
        kdsTickets: fKds,
        waiterCalls: fWaiter,
        heldOrders: fHeld,
        tableTabs: fTableTabs,
        feedbacks: fFb,
      });
    } catch {
      if (seq === opsLoadSeq) {
        set({ loading: false });
      }
    }
  },

  clearOps: () => {
    opsLoadSeq += 1;
    set({
      loading: false,
      loadedKey: null,
      shifts: [],
      orders: [],
      creditNotes: [],
      qrPendingOrders: [],
      kdsTickets: [],
      waiterCalls: [],
      heldOrders: [],
      tableTabs: [],
      feedbacks: [],
    });
  },

  openShift: async ({
    tenantId,
    branchId,
    staffId,
    staffName,
    openingCash,
    notes,
    currencyCode = 'SAR',
  }) => {
    if (isOpeningShift) {
      return { ok: false, error: 'جاري فتح الوردية...' };
    }
    isOpeningShift = true;
    try {
      const allTenantShifts = await db.shifts.where('tenant_id').equals(tenantId).toArray();
      const existingOpen = selectActiveOpenShift(allTenantShifts, branchId);
      if (existingOpen) {
        return { ok: false, error: 'يوجد وردية مفتوحة بالفعل في هذا الفرع' };
      }

      const dec = getCurrencyInfo(currencyCode).decimals;
      const safeOpening = roundMoney(Math.max(0, Number.isFinite(openingCash) ? openingCash : 0), dec);
      const shiftNumber = buildSequentialNumber(
        'SHF-',
        allTenantShifts.map((s) => s.shift_number),
        1001
      );

      const newShift: Shift = {
        id: generateUuidV4(),
        tenant_id: tenantId,
        branch_id: branchId,
        shift_number: shiftNumber,
        status: 'open',
        opened_by_staff_id: staffId,
        opened_by_name: staffName,
        closed_by_staff_id: null,
        closed_by_name: '',
        opening_cash: safeOpening,
        cash_movements: [],
        expected_cash: safeOpening,
        actual_cash: null,
        variance: null,
        z_snapshot: null,
        notes: notes.trim(),
        opened_at: new Date().toISOString(),
        closed_at: null,
      };

      await writeWithOutbox({
        table: db.shifts,
        record: newShift,
        tenantId,
        entityType: 'shift',
      });

      set((state) => ({ shifts: [newShift, ...state.shifts] }));
      void useSyncStore.getState().refreshStats();
      return { ok: true, shift: newShift };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'تعذر فتح الوردية' };
    } finally {
      isOpeningShift = false;
    }
  },

  addCashMovement: async ({
    shiftId,
    type,
    amount,
    reason,
    actorName,
    currencyCode = 'SAR',
  }) => {
    if (shiftMutationLocks.has(shiftId)) {
      return { ok: false, error: 'جاري معالجة حركة سابقة على الصندوق...' };
    }
    shiftMutationLocks.add(shiftId);
    try {
      const shift = await db.shifts.get(shiftId);
      if (!shift || shift.status !== 'open') {
        return { ok: false, error: 'لا توجد وردية مفتوحة حالياً' };
      }

      const dec = getCurrencyInfo(currencyCode).decimals;
      const cleanAmt = roundMoney(Math.max(0, Number.isFinite(amount) ? amount : 0), dec);
      const cleanReason = reason.trim();
      if (cleanAmt <= 0 || !cleanReason) {
        return { ok: false, error: 'أدخل مبلغاً صحيحاً وسبب الحركة' };
      }

      const { shiftOrders, shiftNotes, shiftPays } = await loadShiftRecords(shiftId);

      const mv: CashMovement = {
        id: generateUuidV4(),
        type,
        amount: cleanAmt,
        reason: cleanReason,
        actor_name: actorName,
        created_at: new Date().toISOString(),
      };

      const nextMovements = [mv, ...(shift.cash_movements || [])];
      const draftShift: Shift = { ...shift, cash_movements: nextMovements };
      const metrics = computeShiftMetrics(draftShift, shiftOrders, shiftNotes, dec, shiftPays);
      const updatedShift: Shift = { ...draftShift, expected_cash: metrics.expected_cash };

      await writeWithOutbox({
        table: db.shifts,
        record: updatedShift,
        tenantId: shift.tenant_id,
        entityType: 'shift',
      });

      set((state) => ({
        shifts: state.shifts.map((s) => (s.id === shiftId ? updatedShift : s)),
      }));
      void useSyncStore.getState().refreshStats();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'تعذر تسجيل حركة الصندوق' };
    } finally {
      shiftMutationLocks.delete(shiftId);
    }
  },

  deleteCashMovement: async ({ shiftId, movementId, currencyCode = 'SAR' }) => {
    if (shiftMutationLocks.has(shiftId)) {
      return { ok: false, error: 'جاري تنفيذ عملية أخرى على الوردية...' };
    }
    shiftMutationLocks.add(shiftId);
    try {
      const shift = await db.shifts.get(shiftId);
      if (!shift || shift.status !== 'open') {
        return { ok: false, error: 'الوردية مغلقة أو غير موجودة' };
      }
      const prevLen = (shift.cash_movements || []).length;
      const dec = getCurrencyInfo(currencyCode).decimals;
      const { shiftOrders, shiftNotes, shiftPays } = await loadShiftRecords(shiftId);
      const nextMovements = (shift.cash_movements || []).filter((m) => m.id !== movementId);
      if (nextMovements.length === prevLen) {
        return { ok: false, error: 'حركة الصندوق غير موجودة' };
      }
      const draftShift: Shift = { ...shift, cash_movements: nextMovements };
      const metrics = computeShiftMetrics(draftShift, shiftOrders, shiftNotes, dec, shiftPays);
      const updatedShift: Shift = { ...draftShift, expected_cash: metrics.expected_cash };

      await writeWithOutbox({
        table: db.shifts,
        record: updatedShift,
        tenantId: shift.tenant_id,
        entityType: 'shift',
      });

      set((state) => ({
        shifts: state.shifts.map((s) => (s.id === shiftId ? updatedShift : s)),
      }));
      void useSyncStore.getState().refreshStats();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'تعذر حذف حركة الصندوق' };
    } finally {
      shiftMutationLocks.delete(shiftId);
    }
  },

  closeShift: async ({ shiftId, actualCash, notes, staffId, staffName, currencyCode = 'SAR' }) => {
    if (shiftMutationLocks.has(shiftId)) {
      return { ok: false, error: 'جاري إغلاق الوردية...' };
    }
    if (!Number.isFinite(actualCash) || actualCash < 0) {
      return { ok: false, error: 'أدخل مبلغ الجرد النقدي بشكل صحيح' };
    }
    shiftMutationLocks.add(shiftId);
    try {
      const shift = await db.shifts.get(shiftId);
      if (!shift || shift.status !== 'open') {
        return { ok: false, error: 'الوردية غير مفتوحة أو غير موجودة' };
      }

      const { shiftOrders, shiftNotes, shiftPays } = await loadShiftRecords(shiftId);

      const dec = getCurrencyInfo(currencyCode).decimals;
      const metrics = computeShiftMetrics(shift, shiftOrders, shiftNotes, dec, shiftPays);
      const actual = roundMoney(Math.max(0, actualCash), dec);
      let diff = roundMoney(actual - metrics.expected_cash, dec);
      const tolerance = Math.pow(10, -dec) / 2;
      if (Math.abs(diff) < tolerance) diff = 0;

      const closedShift: Shift = {
        ...shift,
        status: 'closed',
        closed_at: new Date().toISOString(),
        closed_by_staff_id: staffId,
        closed_by_name: staffName,
        expected_cash: metrics.expected_cash,
        actual_cash: actual,
        variance: diff,
        notes: notes.trim() || shift.notes,
        z_snapshot: metrics,
      };

      await writeWithOutbox({
        table: db.shifts,
        record: closedShift,
        tenantId: shift.tenant_id,
        entityType: 'shift',
      });

      set((state) => ({
        shifts: state.shifts.map((s) => (s.id === shiftId ? closedShift : s)),
      }));
      void useSyncStore.getState().refreshStats();
      return { ok: true, shift: closedShift };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'تعذر إغلاق الوردية' };
    } finally {
      shiftMutationLocks.delete(shiftId);
    }
  },

  submitCreditNote: async ({
    tenant,
    branch,
    order,
    draftItems,
    refundMethod,
    reason,
    restockBom,
    actorStaffId,
    actorName,
    allowTenantSync = false,
    onTenantZatcaUpdated,
  }) => {
    void allowTenantSync; // process_credit_note advances tenants.zatca_config server-side via FOR UPDATE
    if (isSubmittingCreditNote) {
      return { ok: false, error: 'جاري إصدار إشعار المرتجع الحالي...' };
    }
    if (order.tenant_id !== tenant.id) {
      return { ok: false, error: '⚠️ لا يمكن استرجاع فاتورة تابعة لمنشأة أخرى.' };
    }
    if (branch && order.branch_id && order.branch_id !== branch.id) {
      return {
        ok: false,
        error: '⚠️ هذه الفاتورة تابعة لفرع آخر — بدّل إلى نفس الفرع لإصدار إشعار المرتجع.',
      };
    }

    isSubmittingCreditNote = true;
    try {
      const dec = getCurrencyInfo(tenant.currency_code).decimals;
      const orderBranchId = order.branch_id || branch?.id || '';

      const [allNotes, freshTenantRow, allTenantShifts] = await Promise.all([
        db.credit_notes.where('tenant_id').equals(tenant.id).toArray(),
        db.tenants.get(tenant.id),
        db.shifts.where('tenant_id').equals(tenant.id).toArray(),
      ]);

      const summary = getOrderReturnSummary(order, allNotes, dec);
      if (summary.isFullyReturned) {
        return { ok: false, error: 'تم استرجاع كامل أصناف هذه الفاتورة مسبقاً.' };
      }

      const activeShift = selectActiveOpenShift(allTenantShifts, orderBranchId);
      if (refundMethod === 'cash' && !activeShift) {
        return {
          ok: false,
          error: '🔒 يجب فتح وردية كاشير أولاً لإصدار مرتجع نقدي من الصندوق (أو اختر الاسترداد عبر الشبكة).',
        };
      }

      const sanitizedDraft: DraftReturnRow[] = draftItems.map((row) => {
        const origItem = (order.items || []).find(
          (i, idx) => (i.cart_key || `${i.product_id}_${idx}`) === row.item_key
        );
        const returnedAlready =
          summary.returnedQtyByKey[row.item_key] ??
          (origItem && !origItem.cart_key ? summary.returnedQtyByKey[origItem.product_id] ?? 0 : 0);
        const maxAllowed = normalizeQty((Number(origItem?.qty) || 0) - returnedAlready);
        return {
          ...row,
          max_qty: maxAllowed,
          return_qty: Math.min(maxAllowed, normalizeQty(row.return_qty)),
        };
      });

      // What was really taken from stock goes back, not today's recipe
      const selectedItems = buildCreditNoteItemsFromDraft(sanitizedDraft).map((row) => {
        const sold = (order.items || []).find((i, idx) => (i.cart_key || `${i.product_id}_${idx}`) === row.item_key);
        return sold?.uses ? { ...row, uses: sold.uses } : row;
      });
      if (selectedItems.length === 0) {
        return { ok: false, error: '⚠️ حدد كمية صنف واحد على الأقل للاسترجاع.' };
      }

      const calc = computeReturnTotalsForOrder(order, sanitizedDraft, dec, allNotes);
      const freshTenant = freshTenantRow || tenant;
      const deviceOrders = await db.orders.where('tenant_id').equals(tenant.id).toArray();
      const stamp = await nextDocStamp(freshTenant, 'CN-', [
        ...allNotes.map((n) => ({ number: n.credit_note_number, icv: n.zatca_icv, hash: n.zatca_hash })),
        ...deviceOrders.map((o) => ({ number: o.invoice_number, icv: o.zatca_icv, hash: o.zatca_hash })),
      ]);
      const creditNoteNumber = stamp.number;

      const cnId = generateUuidV4();
      const clientEventId = generateUuidV4();
      const createdAt = new Date().toISOString();
      const branchId = orderBranchId;
      const cleanReason = reason.trim() || 'طلب العميل / إلغاء';

    const nextIcv = stamp.icv;
    const prevPih = stamp.pih;
    const zatcaUuid = generateUuidV4();
    const xml = buildZatcaUbl21Xml({
      docNumber: creditNoteNumber,
      originalInvoiceNumber: order.invoice_number,
      createdAt,
      total: calc.totalRefund,
      vatAmount: calc.vatAmount,
      items: selectedItems.map((i) => ({
        name_ar: i.name_ar,
        qty: i.qty,
        unit_price: i.unit_price,
      })),
      typeCode: '381',
      uuid: zatcaUuid,
      icv: nextIcv,
      pih: prevPih,
      tenant: freshTenant,
      branch,
      vatMode: order.vat_mode ?? freshTenant.vat_mode,
      vatRate: freshTenant.vat_rate,
      discountAmount: calc.discountShare,
      creditNoteReason: cleanReason,
      paymentMethod: refundMethod,
    });
    const hashBase64 = await computeSha256Base64(xml);

    const creditNote: CreditNote = {
      id: cnId,
      client_event_id: clientEventId,
      tenant_id: tenant.id,
      branch_id: branchId,
      shift_id: activeShift ? activeShift.id : null,
      original_order_id: order.id,
      original_invoice_number: order.invoice_number,
      credit_note_number: creditNoteNumber,
      reason: cleanReason,
      refund_method: refundMethod,
      restock_bom: restockBom,
      items: selectedItems,
      subtotal: calc.returnedSubtotal,
      discount_share: calc.discountShare,
      vat_amount: calc.vatAmount,
      total: calc.totalRefund,
      total_cost: calc.totalCost,
      actor_staff_id: actorStaffId,
      actor_name: actorName,
      zatca_icv: nextIcv,
      zatca_uuid: zatcaUuid,
      zatca_hash: hashBase64,
      zatca_pih: prevPih,
      zatca_status: 'pending_report',
      zatca_xml: xml,
      created_at: createdAt,
    };

    const updatedMaterials: RawMaterial[] = [];
    const newMovements: StockMovement[] = [];
    if (restockBom) {
      const catState = useCatalogStore.getState();
      const recipes =
        catState.loadedTenantId === tenant.id
          ? catState.productRecipes
          : await db.product_recipes.where('tenant_id').equals(tenant.id).toArray();
      const mats = await db.raw_materials
        .where('[tenant_id+branch_id]')
        .equals([tenant.id, branchId])
        .toArray();
      const matMap = new Map(mats.map((m) => [m.id, { ...m }]));

      for (const retItem of selectedItems) {
        for (const rec of stockLines(retItem, recipes)) {
          const mat = matMap.get(rec.material_id);
          if (!mat) continue;
          const addQty = roundMoney(rec.qty_per_unit * retItem.qty, 3);
          if (addQty <= 0) continue;
          mat.current_stock = roundMoney((Number(mat.current_stock) || 0) + addQty, 3);
          mat.updated_at = createdAt;
          newMovements.push({
            id: generateUuidV4(),
            tenant_id: tenant.id,
            branch_id: branchId,
            material_id: mat.id,
            material_name: mat.name,
            unit: mat.unit,
            delta_qty: addQty,
            balance_after: mat.current_stock,
            reason_type: 'return_restock',
            ref_id: creditNoteNumber,
            actor_name: actorName,
            note: `إرجاع مخزون لمرتجع ${retItem.name_ar}`,
            created_at: createdAt,
          });
        }
      }
      for (const m of matMap.values()) {
        if (m.updated_at === createdAt) updatedMaterials.push(m);
      }
    }

    // Reverse customer earned loyalty points, restore redeemed points proportionally, and adjust visits on full return
    let updatedCustomer: Customer | null = null;
    if (order.customer_phone && calc.totalRefund > 0) {
      const phoneKey = normalizePhoneKey(order.customer_phone);
      if (phoneKey) {
        const tenantCusts = await db.customers.where('tenant_id').equals(tenant.id).toArray();
        const existingCust = tenantCusts.find((c) => normalizePhoneKey(c.phone) === phoneKey);
        if (existingCust) {
          const reversedPoints = Math.max(0, Math.floor(calc.totalRefund / 10));
          const orderTotal = Number(order.total) || 0;
          const redeemedOnOrder = Math.max(0, Number(order.loyalty_points_redeemed) || 0);
          const restoredPoints =
            orderTotal > 0 && redeemedOnOrder > 0
              ? Math.max(0, Math.floor(redeemedOnOrder * Math.min(1, calc.totalRefund / orderTotal)))
              : 0;
          const priorRefunded = allNotes
            .filter((cn) => cn.original_order_id === order.id)
            .reduce((s, cn) => s + (Number(cn.total) || 0), 0);
          const isFullReturn =
            orderTotal > 0 &&
            priorRefunded < orderTotal - 0.01 &&
            priorRefunded + calc.totalRefund >= orderTotal - 0.01;
          updatedCustomer = {
            ...existingCust,
            total_spent: roundMoney(
              Math.max(0, (Number(existingCust.total_spent) || 0) - calc.totalRefund),
              dec
            ),
            loyalty_points: Math.max(
              0,
              (Number(existingCust.loyalty_points) || 0) - reversedPoints + restoredPoints
            ),
            visits_count: isFullReturn
              ? Math.max(0, (Number(existingCust.visits_count) || 0) - 1)
              : existingCust.visits_count,
            ...(isFullReturn && (order.sale_info?.stamps_earned || order.sale_info?.stamps_used)
              ? {
                  stamps: Math.max(
                    0,
                    (Number(existingCust.stamps) || 0) -
                      (Number(order.sale_info.stamps_earned) || 0) +
                      (Number(order.sale_info.stamps_used) || 0)
                  ),
                }
              : {}),
          };
        }
      }
    }

    const updatedTenant: Tenant = {
      ...freshTenant,
      zatca_config: {
        ...freshTenant.zatca_config,
        ...(stamp.isMain ? { icv: nextIcv, last_pih: hashBase64 } : {}),
      },
      updated_at: createdAt,
    };

    const cnOutboxPayload = { ...creditNote } as unknown as Record<string, unknown>;
    const skipOutbox = shouldSkipOutboxForTenant(tenant.id);

    await db.transaction(
      'rw',
      [db.credit_notes, db.raw_materials, db.stock_movements, db.customers, db.tenants, db.sync_outbox],
      async () => {
        await db.credit_notes.put(creditNote);
        if (updatedMaterials.length > 0) {
          await db.raw_materials.bulkPut(updatedMaterials);
        }
        if (newMovements.length > 0) {
          await db.stock_movements.bulkPut(newMovements);
        }
        if (updatedCustomer) {
          await db.customers.put(updatedCustomer);
        }
        await db.tenants.put(updatedTenant);
          if (!skipOutbox) {
            await db.sync_outbox.put({
              client_event_id: clientEventId,
              tenant_id: tenant.id,
              entity_type: 'credit_note',
              operation: 'rpc',
              rpc_name: 'process_credit_note',
              payload: cnOutboxPayload,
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

      set((state) => ({ creditNotes: [creditNote, ...state.creditNotes] }));
      if (updatedMaterials.length > 0) {
        await useCatalogStore.getState().loadCatalog(tenant.id, branch?.id ?? branchId);
      } else if (updatedCustomer) {
        useCatalogStore.setState((s) => ({
          customers: s.customers.map((c) => (c.id === updatedCustomer!.id ? updatedCustomer! : c)),
        }));
      }
      onTenantZatcaUpdated?.(updatedTenant);
      void useSyncStore.getState().refreshStats();
      if (!skipOutbox) {
        void useSyncStore.getState().syncNow(false);
      }
      return { ok: true, creditNote, updatedTenant };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'تعذر إصدار إشعار المرتجع',
      };
    } finally {
      isSubmittingCreditNote = false;
    }
  },

  holdOrder: async ({
    tenantId,
    branchId,
    orderType,
    channel = '',
    tableNumber,
    customerName,
    customerPhone,
    notes,
    items,
    activeQrSourceId = null,
    couponCode = null,
    discountMode = 'fixed',
    discountInput = 0,
  }) => {
    const held: HeldOrder = {
      id: generateUuidV4(),
      tenant_id: tenantId,
      branch_id: branchId,
      order_type: orderType,
      channel,
      table_number: tableNumber,
      customer_name: customerName,
      customer_phone: customerPhone,
      notes,
      items,
      held_at: new Date().toISOString(),
      active_qr_source_id: activeQrSourceId,
      coupon_code: couponCode,
      discount_mode: discountMode,
      discount_input: discountInput,
    };
    await db.held_orders.put(held);
    set((state) => ({ heldOrders: [held, ...state.heldOrders] }));
    return held;
  },

  removeHeldOrder: async (heldId) => {
    await db.held_orders.delete(heldId);
    set((state) => ({ heldOrders: state.heldOrders.filter((h) => h.id !== heldId) }));
  },

  sendRoundToTableTab: async ({
    tenantId,
    branchId,
    tableNumber,
    items,
    staffId,
    staffName,
    existingTabId = null,
    expectedUpdatedAt = null,
    replaceFullItems = false,
    guestsCount = 1,
    customerName = '',
    customerPhone = '',
    notes = '',
    couponCode = null,
    discountMode = 'fixed',
    discountInput = 0,
    activeQrSourceId = null,
  }) => {
    const cleanItems = items
      .filter((i) => normalizeQty(i.qty) > 0)
      .map((i) => ({ ...i, qty: Math.min(9999, normalizeQty(i.qty)) }));
    if (cleanItems.length === 0) {
      return { ok: false, sentItemsCount: 0, error: 'السلة فارغة — أضف أصنافاً لإرسالها للمطبخ' };
    }

    const normTable = normalizeTableNumber(tableNumber);
    const nowIso = new Date().toISOString();

    try {
      const [branchOpenTabs, explicitTab, qrOrder] = await Promise.all([
        db.table_tabs
          .where('[tenant_id+branch_id+status]')
          .equals([tenantId, branchId, 'open'])
          .toArray(),
        existingTabId ? db.table_tabs.get(existingTabId) : Promise.resolve(undefined),
        activeQrSourceId ? db.qr_pending_orders.get(activeQrSourceId) : Promise.resolve(undefined),
      ]);

      const validExplicitTab =
        explicitTab &&
        explicitTab.tenant_id === tenantId &&
        explicitTab.branch_id === branchId &&
        explicitTab.status === 'open'
          ? explicitTab
          : undefined;

      if (existingTabId && !validExplicitTab) {
        return {
          ok: false,
          sentItemsCount: 0,
          error:
            '⚠️ تم إغلاق أو إلغاء حساب هذه الطاولة مسبقاً من جهاز آخر — يرجى تنظيف السلة قبل فتح طلب جديد.',
        };
      }

      if (
        replaceFullItems &&
        validExplicitTab &&
        expectedUpdatedAt &&
        validExplicitTab.updated_at !== expectedUpdatedAt
      ) {
        return {
          ok: false,
          sentItemsCount: 0,
          error:
            '⚠️ تم تحديث حساب هذه الطاولة من جهاز آخر — اضغط (تحديث السلة الآن) قبل حفظ التعديلات لتفادي فقدان الأصناف المضافة.',
        };
      }

      const tableConflictTab = branchOpenTabs.find(
        (t) => normalizeTableNumber(t.table_number) === normTable && t.id !== validExplicitTab?.id
      );

      if (validExplicitTab && tableConflictTab) {
        return {
          ok: false,
          sentItemsCount: 0,
          error: `⚠️ الطاولة (${normTable}) لديها حساب مفتوح بالفعل — استخدم خيار دمج الطاولات.`,
        };
      }

      const targetTab = validExplicitTab || tableConflictTab;
      let mergedItems: OrderItem[];
      let baseSentQuantities: Record<string, number>;

      if (targetTab) {
        if (replaceFullItems && validExplicitTab) {
          mergedItems = cleanItems;
          baseSentQuantities = reconcileSentQuantities(mergedItems, targetTab.sent_quantities);
        } else {
          mergedItems = mergeItemsIntoTab(targetTab.items || [], cleanItems);
          baseSentQuantities = targetTab.sent_quantities || {};
        }
      } else {
        mergedItems = cleanItems;
        baseSentQuantities = {};
      }

      const unsentDelta = computeUnsentDeltaItems(mergedItems, baseSentQuantities);
      const sentItemsCount = unsentDelta.reduce((sum, i) => sum + i.qty, 0);
      const nextSentSnapshot = buildSentQuantitiesSnapshot(mergedItems);
      const nextRounds =
        unsentDelta.length > 0
          ? (targetTab?.rounds_count || 0) + 1
          : targetTab?.rounds_count || 0;

      const cleanCustomerName = customerName.trim();
      const cleanCustomerPhone = customerPhone.trim();
      const cleanNotes = notes.trim();
      const mergedNotes =
        targetTab && !replaceFullItems
          ? [targetTab.notes, cleanNotes]
              .map((s) => String(s || '').trim())
              .filter(Boolean)
              .filter((v, idx, arr) => arr.indexOf(v) === idx)
              .join(' | ')
          : cleanNotes;

      const isReplacingExisting = Boolean(replaceFullItems && validExplicitTab);
      const safeIncomingGuests = Math.max(1, Math.min(99, Math.floor(Number(guestsCount) || 1)));
      const resolvedGuestsCount =
        targetTab && !isReplacingExisting
          ? Math.max(targetTab.guests_count || 1, safeIncomingGuests)
          : safeIncomingGuests;
      const resolvedCustomerName =
        isReplacingExisting || !targetTab
          ? cleanCustomerName
          : cleanCustomerName || targetTab.customer_name || '';
      const resolvedCustomerPhone =
        isReplacingExisting || !targetTab
          ? cleanCustomerPhone
          : cleanCustomerPhone || targetTab.customer_phone || '';
      const resolvedCouponCode =
        isReplacingExisting || !targetTab
          ? couponCode ?? null
          : targetTab.coupon_code ?? couponCode ?? null;

      const nextTab: TableTab = {
        id: targetTab?.id || generateUuidV4(),
        tenant_id: tenantId,
        branch_id: branchId,
        table_number: normTable,
        status: 'open',
        guests_count: resolvedGuestsCount,
        customer_name: resolvedCustomerName,
        customer_phone: resolvedCustomerPhone,
        notes: mergedNotes,
        items: mergedItems,
        sent_quantities: nextSentSnapshot,
        rounds_count: nextRounds,
        coupon_code: resolvedCouponCode,
        discount_mode:
          isReplacingExisting || !targetTab
            ? discountMode === 'percent'
              ? 'percent'
              : 'fixed'
            : targetTab.discount_mode || 'fixed',
        discount_input:
          isReplacingExisting || !targetTab
            ? Math.max(0, Number(discountInput) || 0)
            : Number(targetTab.discount_input) > 0
            ? targetTab.discount_input
            : Math.max(0, Number(discountInput) || 0),
        opened_by_staff_id: targetTab?.opened_by_staff_id ?? staffId ?? null,
        opened_by_name: targetTab?.opened_by_name || staffName || '',
        opened_at: targetTab?.opened_at || nowIso,
        updated_at: nowIso,
        closed_at: null,
        settled_order_id: null,
      };

      const pagerTag = `T-${normTable}`;
      const kdsTicket: KdsTicket | null =
        unsentDelta.length > 0
          ? {
              id: generateUuidV4(),
              tenant_id: tenantId,
              branch_id: branchId,
              order_id: '',
              invoice_number: `TAB-${normTable}#${nextRounds}`,
              pager_number: pagerTag,
              order_type: 'dine_in',
              table_number: normTable,
              notes: cleanNotes || nextTab.notes,
              items: unsentDelta,
              status: 'pending',
              last_ring_at: null,
              created_at: nowIso,
              ready_at: null,
              completed_at: null,
            }
          : null;

      const acceptedQr: QrPendingOrder | null =
        qrOrder &&
        qrOrder.tenant_id === tenantId &&
        qrOrder.branch_id === branchId &&
        qrOrder.status === 'pending'
          ? {
              ...qrOrder,
              status: 'accepted',
              pager_number: pagerTag,
            }
          : null;

      const skipOutbox = shouldSkipOutboxForTenant(tenantId);
      await db.transaction(
        'rw',
        [db.table_tabs, db.kds_tickets, db.qr_pending_orders, db.sync_outbox],
        async () => {
          await db.table_tabs.put(nextTab);
          if (kdsTicket) {
            await db.kds_tickets.put(kdsTicket);
          }
          if (acceptedQr) {
            await db.qr_pending_orders.put(acceptedQr);
          }
          if (!skipOutbox) {
            const nowMs = Date.now();
            await db.sync_outbox.put({
              client_event_id: generateUuidV4(),
              tenant_id: tenantId,
              entity_type: 'table_tab',
              operation: 'upsert',
              payload: nextTab as unknown as Record<string, unknown>,
              status: 'pending',
              retry_count: 0,
              last_error: null,
              next_retry_at: nowMs,
              created_at: nowIso,
            });
            if (kdsTicket) {
              await db.sync_outbox.put({
                client_event_id: generateUuidV4(),
                tenant_id: tenantId,
                entity_type: 'kds_ticket',
                operation: 'upsert',
                payload: kdsTicket as unknown as Record<string, unknown>,
                status: 'pending',
                retry_count: 0,
                last_error: null,
                next_retry_at: nowMs,
                created_at: nowIso,
              });
            }
            if (acceptedQr) {
              await db.sync_outbox.put({
                client_event_id: generateUuidV4(),
                tenant_id: tenantId,
                entity_type: 'qr_pending_order',
                operation: 'upsert',
                payload: acceptedQr as unknown as Record<string, unknown>,
                status: 'pending',
                retry_count: 0,
                last_error: null,
                next_retry_at: nowMs,
                created_at: nowIso,
              });
            }
          }
        }
      );

      set((state) => ({
        tableTabs: [nextTab, ...state.tableTabs.filter((t) => t.id !== nextTab.id)].sort((a, b) =>
          b.updated_at.localeCompare(a.updated_at)
        ),
        kdsTickets: kdsTicket ? [kdsTicket, ...state.kdsTickets] : state.kdsTickets,
        qrPendingOrders: acceptedQr
          ? state.qrPendingOrders.filter((q) => q.id !== acceptedQr.id)
          : state.qrPendingOrders,
      }));

      if (acceptedQr && !skipOutbox) {
        const client = getSupabaseClient();
        if (client && (typeof navigator === 'undefined' || navigator.onLine)) {
          void client
            .from('public_order_status')
            .update({
              status: 'accepted',
              pager_number: pagerTag,
              updated_at: nowIso,
            })
            .eq('tenant_id', tenantId)
            .eq('qr_order_id', acceptedQr.id);
        }
      }

      void useSyncStore.getState().refreshStats();
      if (!skipOutbox) {
        void useSyncStore.getState().syncNow(false);
      }

      return { ok: true, tab: nextTab, kdsTicket, sentItemsCount };
    } catch (err) {
      return {
        ok: false,
        sentItemsCount: 0,
        error: err instanceof Error ? err.message : 'تعذر حفظ حساب الطاولة وإرسال الطلب للمطبخ',
      };
    }
  },

  transferTableTab: async ({ tabId, targetTableNumber, tenantId, branchId }) => {
    const normTarget = normalizeTableNumber(targetTableNumber);
    try {
      const [tab, branchOpenTabs] = await Promise.all([
        db.table_tabs.get(tabId),
        db.table_tabs
          .where('[tenant_id+branch_id+status]')
          .equals([tenantId, branchId, 'open'])
          .toArray(),
      ]);
      if (!tab || tab.tenant_id !== tenantId || tab.status !== 'open') {
        return { ok: false, error: '⚠️ حساب الطاولة غير موجود أو تم إغلاقه مسبقاً' };
      }
      if (normalizeTableNumber(tab.table_number) === normTarget) {
        return { ok: true, tab };
      }
      const conflict = branchOpenTabs.find(
        (t) => t.id !== tab.id && normalizeTableNumber(t.table_number) === normTarget
      );
      if (conflict) {
        return {
          ok: false,
          error: `⚠️ الطاولة (${normTarget}) مشغولة بحساب مفتوح بالفعل — استخدم خيار الدمج.`,
        };
      }
      const nowIso = new Date().toISOString();
      const updated: TableTab = {
        ...tab,
        table_number: normTarget,
        updated_at: nowIso,
      };
      await writeWithOutbox({
        table: db.table_tabs,
        record: updated,
        tenantId,
        entityType: 'table_tab',
      });
      set((state) => ({
        tableTabs: state.tableTabs
          .map((t) => (t.id === updated.id ? updated : t))
          .sort((a, b) => b.updated_at.localeCompare(a.updated_at)),
      }));
      void useSyncStore.getState().refreshStats();
      return { ok: true, tab: updated };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'تعذر نقل الطاولة',
      };
    }
  },

  mergeTableTabs: async ({ sourceTabId, targetTabId, tenantId }) => {
    if (!sourceTabId || !targetTabId || sourceTabId === targetTabId) {
      return { ok: false, error: 'اختر طاولتين مختلفتين للدمج' };
    }
    try {
      const [source, target] = await Promise.all([
        db.table_tabs.get(sourceTabId),
        db.table_tabs.get(targetTabId),
      ]);
      if (
        !source ||
        !target ||
        source.tenant_id !== tenantId ||
        target.tenant_id !== tenantId ||
        source.branch_id !== target.branch_id ||
        source.status !== 'open' ||
        target.status !== 'open'
      ) {
        return { ok: false, error: '⚠️ تعذر الدمج: يجب أن يكون كلا الحسابين مفتوحين في نفس الفرع' };
      }

      const nowIso = new Date().toISOString();
      const mergedItems = mergeItemsIntoTab(target.items || [], source.items || []);
      const mergedSent = mergeSentQuantities(target.sent_quantities, source.sent_quantities);
      const mergedNotes = [target.notes, source.notes]
        .map((s) => String(s || '').trim())
        .filter(Boolean)
        .filter((v, idx, arr) => arr.indexOf(v) === idx)
        .join(' | ');

      const updatedTarget: TableTab = {
        ...target,
        items: mergedItems,
        sent_quantities: mergedSent,
        guests_count: Math.max(1, (target.guests_count || 1) + (source.guests_count || 1)),
        rounds_count: Math.max(1, (target.rounds_count || 0) + (source.rounds_count || 0)),
        customer_name: target.customer_name || source.customer_name || '',
        customer_phone: target.customer_phone || source.customer_phone || '',
        notes: mergedNotes,
        updated_at: nowIso,
      };
      const voidedSource: TableTab = {
        ...source,
        status: 'void',
        closed_at: nowIso,
        updated_at: nowIso,
      };

      const skipOutbox = shouldSkipOutboxForTenant(tenantId);
      await db.transaction('rw', [db.table_tabs, db.sync_outbox], async () => {
        await db.table_tabs.put(voidedSource);
        await db.table_tabs.put(updatedTarget);
        if (!skipOutbox) {
          const nowMs = Date.now();
          await db.sync_outbox.put({
            client_event_id: generateUuidV4(),
            tenant_id: tenantId,
            entity_type: 'table_tab',
            operation: 'upsert',
            payload: voidedSource as unknown as Record<string, unknown>,
            status: 'pending',
            retry_count: 0,
            last_error: null,
            next_retry_at: nowMs,
            created_at: nowIso,
          });
          await db.sync_outbox.put({
            client_event_id: generateUuidV4(),
            tenant_id: tenantId,
            entity_type: 'table_tab',
            operation: 'upsert',
            payload: updatedTarget as unknown as Record<string, unknown>,
            status: 'pending',
            retry_count: 0,
            last_error: null,
            next_retry_at: nowMs,
            created_at: nowIso,
          });
        }
      });

      set((state) => ({
        tableTabs: state.tableTabs
          .filter((t) => t.id !== sourceTabId)
          .map((t) => (t.id === updatedTarget.id ? updatedTarget : t))
          .sort((a, b) => b.updated_at.localeCompare(a.updated_at)),
      }));
      void useSyncStore.getState().refreshStats();
      if (!skipOutbox) {
        void useSyncStore.getState().syncNow(false);
      }
      return { ok: true, tab: updatedTarget };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'تعذر دمج الطاولتين',
      };
    }
  },

  splitTableTab: async ({
    sourceTabId,
    tenantId,
    branchId,
    splitQtyMap,
    targetTableNumber = null,
    splitGuestsCount = 1,
    staffId,
    staffName,
  }) => {
    try {
      const [source, branchOpenTabs] = await Promise.all([
        db.table_tabs.get(sourceTabId),
        db.table_tabs
          .where('[tenant_id+branch_id+status]')
          .equals([tenantId, branchId, 'open'])
          .toArray(),
      ]);

      if (
        !source ||
        source.tenant_id !== tenantId ||
        source.branch_id !== branchId ||
        source.status !== 'open'
      ) {
        return { ok: false, error: '⚠️ حساب الطاولة غير مفتوح أو تم إغلاقه مسبقاً' };
      }

      const { splitItems, splitSentQuantities, remainingItems, remainingSentQuantities } =
        splitTableTabItems(source.items || [], source.sent_quantities, splitQtyMap);

      if (splitItems.length === 0) {
        return { ok: false, error: '⚠️ اختر صنفاً واحداً على الأقل لتقسيم الحساب' };
      }
      if (remainingItems.length === 0) {
        return {
          ok: false,
          error: '⚠️ اخترت جميع الأصناف — افتح الحساب للسداد الكامل أو استخدم خيار نقل الطاولة.',
        };
      }

      const occupiedTables = branchOpenTabs.map((t) => normalizeTableNumber(t.table_number));
      let resolvedTargetTable: string;
      if (targetTableNumber && String(targetTableNumber).trim()) {
        const cleanTarget = normalizeTableNumber(targetTableNumber);
        if (occupiedTables.some((t) => t.toUpperCase() === cleanTarget.toUpperCase())) {
          return {
            ok: false,
            error: `⚠️ الطاولة (${cleanTarget}) مشغولة بحساب مفتوح بالفعل — اختر طاولة فارغة أو شيكاً فرعياً.`,
          };
        }
        resolvedTargetTable = cleanTarget;
      } else {
        resolvedTargetTable = buildNextSubTableNumber(source.table_number, occupiedTables);
      }

      const nowIso = new Date().toISOString();
      const safeSplitGuests = Math.max(1, Math.min(99, Math.floor(Number(splitGuestsCount) || 1)));
      const remainingGuests = Math.max(1, (source.guests_count || 1) - safeSplitGuests);

      const remainingTab: TableTab = {
        ...source,
        items: remainingItems,
        sent_quantities: remainingSentQuantities,
        guests_count: remainingGuests,
        updated_at: nowIso,
      };

      const splitTab: TableTab = {
        id: generateUuidV4(),
        tenant_id: tenantId,
        branch_id: branchId,
        table_number: resolvedTargetTable,
        status: 'open',
        guests_count: safeSplitGuests,
        customer_name: '',
        customer_phone: '',
        notes: source.notes ? `تقسيم من طاولة ${source.table_number} • ${source.notes}` : `تقسيم من طاولة ${source.table_number}`,
        items: splitItems,
        sent_quantities: splitSentQuantities,
        rounds_count: source.rounds_count || 0,
        coupon_code: null,
        discount_mode: 'fixed',
        discount_input: 0,
        opened_by_staff_id: staffId || source.opened_by_staff_id || null,
        opened_by_name: staffName || source.opened_by_name || '',
        opened_at: source.opened_at,
        updated_at: nowIso,
        closed_at: null,
        settled_order_id: null,
      };

      const skipOutbox = shouldSkipOutboxForTenant(tenantId);
      await db.transaction('rw', [db.table_tabs, db.sync_outbox], async () => {
        await db.table_tabs.put(remainingTab);
        await db.table_tabs.put(splitTab);
        if (!skipOutbox) {
          const nowMs = Date.now();
          await db.sync_outbox.put({
            client_event_id: generateUuidV4(),
            tenant_id: tenantId,
            entity_type: 'table_tab',
            operation: 'upsert',
            payload: remainingTab as unknown as Record<string, unknown>,
            status: 'pending',
            retry_count: 0,
            last_error: null,
            next_retry_at: nowMs,
            created_at: nowIso,
          });
          await db.sync_outbox.put({
            client_event_id: generateUuidV4(),
            tenant_id: tenantId,
            entity_type: 'table_tab',
            operation: 'upsert',
            payload: splitTab as unknown as Record<string, unknown>,
            status: 'pending',
            retry_count: 0,
            last_error: null,
            next_retry_at: nowMs,
            created_at: nowIso,
          });
        }
      });

      set((state) => ({
        tableTabs: [
          splitTab,
          remainingTab,
          ...state.tableTabs.filter((t) => t.id !== remainingTab.id && t.id !== splitTab.id),
        ].sort((a, b) => b.updated_at.localeCompare(a.updated_at)),
      }));
      void useSyncStore.getState().refreshStats();
      if (!skipOutbox) {
        void useSyncStore.getState().syncNow(false);
      }
      return { ok: true, remainingTab, splitTab };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'تعذر تقسيم حساب الطاولة',
      };
    }
  },

  voidTableTab: async ({ tabId, tenantId }) => {
    try {
      const existing = await db.table_tabs.get(tabId);
      if (!existing || existing.tenant_id !== tenantId || existing.status !== 'open') {
        return { ok: false, error: '⚠️ الحساب غير مفتوح أو تم إغلاقه مسبقاً' };
      }
      const nowIso = new Date().toISOString();
      const voided: TableTab = {
        ...existing,
        status: 'void',
        closed_at: nowIso,
        updated_at: nowIso,
      };
      await writeWithOutbox({
        table: db.table_tabs,
        record: voided,
        tenantId,
        entityType: 'table_tab',
      });
      set((state) => ({
        tableTabs: state.tableTabs.filter((t) => t.id !== tabId),
      }));
      void useSyncStore.getState().refreshStats();
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'تعذر إلغاء حساب الطاولة',
      };
    }
  },

  mergeQrOrderIntoTableTab: async ({ qrOrder, tenantId, branchId, staffId, staffName }) => {
    const freshQr = await db.qr_pending_orders.get(qrOrder.id);
    if (
      !freshQr ||
      freshQr.status !== 'pending' ||
      freshQr.tenant_id !== tenantId ||
      freshQr.branch_id !== branchId
    ) {
      set((state) => ({
        qrPendingOrders: state.qrPendingOrders.filter((q) => q.id !== qrOrder.id),
      }));
      return {
        ok: false,
        sentItemsCount: 0,
        error: '⚠️ تمت معالجة طلب الـ QR هذا مسبقاً.',
      };
    }

    const catState = useCatalogStore.getState();
    const optionData = { products: catState.products, recipes: catState.productRecipes, materials: catState.rawMaterials };
    const enrichedItems: OrderItem[] = (freshQr.items || []).map((raw) => {
      const i = describeItem(raw, optionData, 3);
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

    const rawTable = String(freshQr.table_number || '').trim();
    const tableNum = !rawTable || rawTable === 'سفري' ? '1' : normalizeTableNumber(rawTable);

    return get().sendRoundToTableTab({
      tenantId,
      branchId,
      tableNumber: tableNum,
      items: enrichedItems,
      staffId,
      staffName,
      replaceFullItems: false,
      customerName: freshQr.customer_name || '',
      customerPhone: freshQr.customer_phone || '',
      notes: freshQr.notes || '',
      couponCode: freshQr.coupon_code || null,
      discountMode: 'fixed',
      discountInput:
        !freshQr.coupon_code && (Number(freshQr.discount_amount) || 0) > 0
          ? roundMoney(Number(freshQr.discount_amount) || 0, 3)
          : 0,
      activeQrSourceId: freshQr.id,
    });
  },

  rejectQrPendingOrder: async (qrOrderId) => {
    const existing = await db.qr_pending_orders.get(qrOrderId);
    if (!existing) return;
    const updated: QrPendingOrder = { ...existing, status: 'rejected' };
    await writeWithOutbox({
      table: db.qr_pending_orders,
      record: updated,
      tenantId: existing.tenant_id,
      entityType: 'qr_pending_order',
    });
    set((state) => ({
      qrPendingOrders: state.qrPendingOrders.filter((q) => q.id !== qrOrderId),
    }));
    void useSyncStore.getState().refreshStats();
  },

  markQrPendingOrderAccepted: async (qrOrderId, pagerNumber) => {
    const existing = await db.qr_pending_orders.get(qrOrderId);
    if (!existing) return;
    const updated: QrPendingOrder = {
      ...existing,
      status: 'accepted',
      pager_number: pagerNumber,
    };
    await writeWithOutbox({
      table: db.qr_pending_orders,
      record: updated,
      tenantId: existing.tenant_id,
      entityType: 'qr_pending_order',
    });
    set((state) => ({
      qrPendingOrders: state.qrPendingOrders.filter((q) => q.id !== qrOrderId),
    }));
    void useSyncStore.getState().refreshStats();
  },

  advanceKdsTicketStatus: async (kdsId, newStatus) => {
    const existing = get().kdsTickets.find((k) => k.id === kdsId);
    if (!existing) return null;
    const nowIso = new Date().toISOString();
    const updated: KdsTicket = {
      ...existing,
      status: newStatus,
      ready_at: newStatus === 'ready' ? nowIso : existing.ready_at,
      completed_at: newStatus === 'completed' ? nowIso : newStatus === 'ready' || newStatus === 'preparing' || newStatus === 'pending' ? null : existing.completed_at,
      last_ring_at: newStatus === 'ready' ? nowIso : existing.last_ring_at,
    };

    await writeWithOutbox({
      table: db.kds_tickets,
      record: updated,
      tenantId: updated.tenant_id,
      entityType: 'kds_ticket',
    });

    set((state) => ({
      kdsTickets: state.kdsTickets.map((t) => (t.id === kdsId ? updated : t)),
    }));
    void syncPublicOrderStatusBestEffort({
      tenantId: updated.tenant_id,
      kdsTicketId: updated.id,
      pagerNumber: updated.pager_number,
      status: newStatus,
    });
    void useSyncStore.getState().refreshStats();
    return updated;
  },

  ringKdsTicketPager: async (kdsId) => {
    const existing = get().kdsTickets.find((k) => k.id === kdsId);
    if (!existing) return null;
    const nowIso = new Date().toISOString();
    const updated: KdsTicket = {
      ...existing,
      last_ring_at: nowIso,
    };
    await writeWithOutbox({
      table: db.kds_tickets,
      record: updated,
      tenantId: updated.tenant_id,
      entityType: 'kds_ticket',
    });
    set((state) => ({
      kdsTickets: state.kdsTickets.map((t) => (t.id === kdsId ? updated : t)),
    }));
    void syncPublicOrderStatusBestEffort({
      tenantId: updated.tenant_id,
      kdsTicketId: updated.id,
      pagerNumber: updated.pager_number,
      status: updated.status,
    });
    void useSyncStore.getState().refreshStats();
    return updated;
  },

  ringPagerForOrder: async (orderId) => {
    const ticket = await db.kds_tickets.where('order_id').equals(orderId).first();
    if (!ticket) {
      return { ok: false, error: 'لا توجد تذكرة مطبخ مرتبطة بهذه الفاتورة لإرسال النداء.' };
    }
    const nowIso = new Date().toISOString();
    const updated: KdsTicket = {
      ...ticket,
      status: ticket.status === 'pending' || ticket.status === 'preparing' ? 'ready' : ticket.status,
      ready_at: ticket.ready_at || nowIso,
      last_ring_at: nowIso,
    };
    await writeWithOutbox({
      table: db.kds_tickets,
      record: updated,
      tenantId: updated.tenant_id,
      entityType: 'kds_ticket',
    });
    set((state) => ({
      kdsTickets: state.kdsTickets.map((t) => (t.id === updated.id ? updated : t)),
    }));
    void syncPublicOrderStatusBestEffort({
      tenantId: updated.tenant_id,
      kdsTicketId: updated.id,
      pagerNumber: updated.pager_number,
      status: updated.status,
    });
    void useSyncStore.getState().refreshStats();
    return { ok: true };
  },

  triggerManualPagerRing: async ({ tenantId, branchId, pagerCode }) => {
    const raw = String(pagerCode || '').trim().toUpperCase();
    if (!raw) return { ok: false, error: 'أدخل رقم البيجر أو الطلب أولاً' };
    const normalized = /^\d+$/.test(raw) ? `P-${raw.padStart(2, '0')}` : raw;
    const nowIso = new Date().toISOString();

    const existing = get().kdsTickets.find(
      (t) =>
        t.tenant_id === tenantId &&
        t.branch_id === branchId &&
        t.status !== 'completed' &&
        (t.pager_number.toUpperCase() === normalized ||
          t.pager_number.toUpperCase() === raw ||
          t.invoice_number.toUpperCase() === raw)
    );

    if (existing) {
      const updated: KdsTicket = {
        ...existing,
        status: 'ready',
        ready_at: existing.ready_at || nowIso,
        last_ring_at: nowIso,
      };
      await writeWithOutbox({
        table: db.kds_tickets,
        record: updated,
        tenantId,
        entityType: 'kds_ticket',
      });
      set((state) => ({
        kdsTickets: state.kdsTickets.map((t) => (t.id === existing.id ? updated : t)),
      }));
      void syncPublicOrderStatusBestEffort({
        tenantId,
        kdsTicketId: updated.id,
        pagerNumber: updated.pager_number,
        status: 'ready',
      });
      void useSyncStore.getState().refreshStats();
      return { ok: true, ticket: updated };
    }

    const manualTicket: KdsTicket = {
      id: generateUuidV4(),
      tenant_id: tenantId,
      branch_id: branchId,
      order_id: '',
      invoice_number: 'MANUAL',
      pager_number: normalized,
      order_type: 'takeaway',
      table_number: '',
      notes: 'نداء بيجر يدوي سريع',
      items: [],
      status: 'ready',
      last_ring_at: nowIso,
      created_at: nowIso,
      ready_at: nowIso,
      completed_at: null,
    };

    await writeWithOutbox({
      table: db.kds_tickets,
      record: manualTicket,
      tenantId,
      entityType: 'kds_ticket',
    });
    set((state) => ({ kdsTickets: [manualTicket, ...state.kdsTickets] }));
    void useSyncStore.getState().refreshStats();
    return { ok: true, ticket: manualTicket };
  },

  resolveWaiterCall: async (callId) => {
    const existing = get().waiterCalls.find((w) => w.id === callId);
    if (!existing) return;
    const updated: WaiterCall = { ...existing, status: 'resolved' };
    await writeWithOutbox({
      table: db.waiter_calls,
      record: updated,
      tenantId: existing.tenant_id,
      entityType: 'waiter_call',
    });
    set((state) => ({
      waiterCalls: state.waiterCalls.filter((w) => w.id !== callId),
    }));
    void useSyncStore.getState().refreshStats();
  },

  deleteFeedback: async (feedbackId, tenantId) => {
    await deleteWithOutbox({
      table: db.feedbacks,
      id: feedbackId,
      tenantId,
      entityType: 'feedback',
    });
    set((state) => ({
      feedbacks: state.feedbacks.filter((f) => f.id !== feedbackId),
    }));
    void useSyncStore.getState().refreshStats();
  },
}));
