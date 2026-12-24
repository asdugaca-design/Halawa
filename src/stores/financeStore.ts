import { create } from 'zustand';
import type { VatMode } from '../contracts/constants';
import type {
  Customer,
  CustomerPayment,
  CustomerPaymentMethod,
  DeliveryRoute,
  DeliveryRouteStatus,
  DeliveryRouteStop,
  Expense,
  ExpenseCostType,
  PreOrder,
  PreOrderItem,
  PreOrderStatus,
  Product,
  ProductionBatch,
  Purchase,
  PurchaseItem,
  PurchasePayment,
  Quotation,
  QuotationItem,
  QuotationStatus,
  RawMaterial,
  StaffPayrollEntry,
  StockMovement,
  Stocktake,
  StocktakeItem,
  StockTransfer,
  StockTransferItem,
  Supplier,
  TrayCustody,
  TrayCustodyStatus,
  WasteLog,
  PayrollEntryType,
  WasteLogKind,
  WasteReason,
} from '../contracts/types';
import { deleteWithOutbox, db, shouldSkipOutboxForTenant, writeWithOutbox } from '../db/dexie';
import { recalculateDeliveryRouteTotals } from '../services/b2bDistribution';
import { addDaysIso } from '../services/creditLedger';
import { assertDaysOpen } from '../services/dayLock';
import { generateUuidV4 } from '../services/crypto';
import { inferExpenseCostType } from '../services/financialAnalysis';
import { buildSequentialNumber, toLocalDateIso } from '../services/formatters';
import { calculateTaxBreakdown, roundMoney } from '../services/mathEngine';
import {
  getPurchaseToMaterialUnitFactor,
  inferRawMaterialCategory,
  normalizeArabicCoreTokens,
  normalizeArabicTextForMatch,
} from '../services/purchaseOcr';
import { computeProductionYieldMetrics } from '../services/workshopOps';
import { useCatalogStore } from './catalogStore';
import { useSyncStore } from './syncStore';

export { getPurchaseToMaterialUnitFactor };

export interface PurchaseItemInput extends PurchaseItem {
  auto_create_material?: boolean;
}

interface FinanceState {
  loading: boolean;
  loadedKey: string | null;
  suppliers: Supplier[];
  purchases: Purchase[];
  expenses: Expense[];
  wasteLogs: WasteLog[];
  productionBatches: ProductionBatch[];
  preOrders: PreOrder[];
  quotations: Quotation[];
  deliveryRoutes: DeliveryRoute[];
  stocktakes: Stocktake[];
  stockTransfers: StockTransfer[];
  payrollEntries: StaffPayrollEntry[];
  trayCustodies: TrayCustody[];
  customerPayments: CustomerPayment[];

  loadFinance: (tenantId: string, branchId: string | null) => Promise<void>;
  clearFinance: () => void;

  saveCustomerPayment: (params: {
    tenantId: string;
    branchId: string;
    customer: Customer;
    amount: number;
    method: CustomerPaymentMethod;
    paymentDate: string;
    referenceNote: string;
    actorStaffId: string | null;
    actorName: string;
    decimals?: number;
  }) => Promise<{ ok: boolean; payment?: CustomerPayment; error?: string }>;
  deleteCustomerPayment: (paymentId: string, tenantId: string) => Promise<void>;

  saveSupplier: (params: {
    id?: string;
    tenantId: string;
    name: string;
    phone: string;
    vat_number: string;
    opening_balance?: number;
    payment_terms_days?: number;
    credit_limit?: number;
    notes: string;
  }) => Promise<Supplier>;
  deleteSupplier: (supplierId: string, tenantId: string) => Promise<{ ok: boolean; error?: string }>;

  savePurchase: (params: {
    tenantId: string;
    branchId: string;
    purchaseDate: string;
    dueDate?: string | null;
    supplierId: string | null;
    supplierName: string;
    category: string;
    vatMode: VatMode;
    vatRate: number;
    items: PurchaseItemInput[];
    initialPaidAmount: number;
    paymentMethod: 'cash' | 'transfer' | 'card';
    notes: string;
    actorName: string;
    decimals?: number;
  }) => Promise<Purchase>;

  addPurchasePayment: (params: {
    purchaseId: string;
    amount: number;
    method: 'cash' | 'transfer' | 'card';
    date: string;
    note: string;
    decimals?: number;
  }) => Promise<{ ok: boolean; error?: string }>;

  recordSupplierBulkPayment: (params: {
    tenantId: string;
    supplierId: string;
    amount: number;
    method: 'cash' | 'transfer' | 'card';
    date: string;
    note: string;
    decimals?: number;
  }) => Promise<{
    ok: boolean;
    allocatedCount: number;
    totalAllocated: number;
    remainingUnallocated: number;
    affectedReferences: string[];
    error?: string;
  }>;

  deletePurchasePayment: (params: {
    purchaseId: string;
    paymentId: string;
    decimals?: number;
  }) => Promise<void>;

  deletePurchase: (
    purchaseId: string,
    tenantId: string,
    actorName?: string
  ) => Promise<void>;

  saveExpense: (params: {
    id?: string;
    tenantId: string;
    branchId: string;
    title: string;
    category: string;
    cost_type?: ExpenseCostType;
    amount: number;
    expense_date: string;
    notes: string;
    decimals?: number;
  }) => Promise<Expense>;

  deleteExpense: (expenseId: string, tenantId: string) => Promise<void>;

  saveWasteLog: (params: {
    tenantId: string;
    branchId: string;
    kind: WasteLogKind;
    item_id: string | null;
    item_name: string;
    unit: string;
    qty: number;
    unit_cost: number;
    reason: WasteReason;
    waste_date: string;
    actor_name: string;
    notes?: string;
    deductStock?: boolean;
    decimals?: number;
  }) => Promise<WasteLog>;

  deleteWasteLog: (wasteId: string, tenantId: string) => Promise<void>;

  saveProductionBatch: (params: {
    tenantId: string;
    branchId: string;
    product_id: string | null;
    product_name: string;
    unit: string;
    planned_qty: number;
    actual_qty: number;
    bom_cost_total: number;
    deductBom?: boolean;
    production_date: string;
    actor_name: string;
    notes?: string;
    decimals?: number;
  }) => Promise<{ batch: ProductionBatch; deductedMaterialsCount: number }>;

  deleteProductionBatch: (batchId: string, tenantId: string) => Promise<void>;

  savePreOrder: (params: {
    id?: string;
    tenantId: string;
    branchId: string;
    customer_id?: string | null;
    customer_name: string;
    customer_phone: string;
    occasion_label: string;
    delivery_date: string;
    delivery_time: string;
    fulfillment_type: 'pickup' | 'delivery';
    delivery_address?: string;
    items: PreOrderItem[];
    deposit_amount: number;
    deposit_method: 'cash' | 'card' | 'transfer';
    status?: PreOrderStatus;
    actor_name: string;
    notes?: string;
    decimals?: number;
  }) => Promise<PreOrder>;

  updatePreOrderStatus: (params: {
    preOrderId: string;
    status: PreOrderStatus;
    settledOrderId?: string | null;
    depositAmount?: number;
    decimals?: number;
  }) => Promise<PreOrder | null>;

  deletePreOrder: (preOrderId: string, tenantId: string) => Promise<void>;

  saveQuotation: (params: {
    id?: string;
    tenantId: string;
    branchId: string;
    customer_id?: string | null;
    customer_name: string;
    customer_phone?: string;
    customer_vat_number?: string;
    title?: string;
    issue_date: string;
    valid_until: string;
    items: QuotationItem[];
    discount_amount?: number;
    vat_mode: VatMode;
    vat_rate: number;
    status?: QuotationStatus;
    terms_note?: string;
    actor_name: string;
    decimals?: number;
  }) => Promise<Quotation>;

  updateQuotationStatus: (params: {
    quotationId: string;
    status: QuotationStatus;
    convertedOrderId?: string | null;
    convertedPreOrderId?: string | null;
  }) => Promise<Quotation | null>;

  deleteQuotation: (quotationId: string, tenantId: string) => Promise<void>;

  saveDeliveryRoute: (params: {
    id?: string;
    tenantId: string;
    branchId: string;
    route_date: string;
    driver_name: string;
    driver_phone?: string;
    vehicle_plate?: string;
    status?: DeliveryRouteStatus;
    stops: DeliveryRouteStop[];
    notes?: string;
    actor_name: string;
    decimals?: number;
  }) => Promise<DeliveryRoute>;

  updateDeliveryRouteStatus: (params: {
    routeId: string;
    status: DeliveryRouteStatus;
  }) => Promise<DeliveryRoute | null>;

  updateDeliveryRouteStop: (params: {
    routeId: string;
    stop: DeliveryRouteStop;
    decimals?: number;
  }) => Promise<DeliveryRoute | null>;

  settleDeliveryRouteDriver: (params: {
    routeId: string;
    settled: boolean;
  }) => Promise<DeliveryRoute | null>;

  logDeliveryStopReturnsAsWaste: (params: {
    routeId: string;
    stopId: string;
    actorName: string;
    decimals?: number;
  }) => Promise<{ ok: boolean; loggedCount: number; totalWasteCost: number; error?: string }>;

  deleteDeliveryRoute: (routeId: string, tenantId: string) => Promise<void>;

  commitStocktake: (params: {
    tenantId: string;
    branchId: string;
    stocktakeDate: string;
    items: StocktakeItem[];
    logShortageAsWaste: boolean;
    notes?: string;
    actorName: string;
    decimals?: number;
  }) => Promise<{ stocktake: Stocktake; wasteLoggedCount: number }>;

  deleteStocktake: (stocktakeId: string, tenantId: string) => Promise<void>;

  commitStockTransfer: (params: {
    tenantId: string;
    fromBranchId: string;
    fromBranchName: string;
    toBranchId: string;
    toBranchName: string;
    transferDate: string;
    items: Array<{ source_material_id: string; qty: number }>;
    notes?: string;
    actorName: string;
    decimals?: number;
  }) => Promise<StockTransfer>;

  savePayrollEntry: (params: {
    id?: string;
    tenantId: string;
    branchId: string;
    staff_id?: string | null;
    employee_name: string;
    employee_role?: string;
    employee_phone?: string;
    entry_type: PayrollEntryType;
    payroll_month: string;
    entry_date: string;
    amount: number;
    payment_method?: 'cash' | 'transfer' | 'card';
    notes?: string;
    actor_name: string;
    postToExpenses?: boolean;
    decimals?: number;
  }) => Promise<StaffPayrollEntry>;

  deletePayrollEntry: (entryId: string, tenantId: string) => Promise<void>;

  saveTrayCustody: (params: {
    id?: string;
    tenantId: string;
    branchId: string;
    customer_id?: string | null;
    customer_name: string;
    customer_phone?: string;
    tray_type: string;
    qty_out: number;
    deposit_amount?: number;
    issue_date: string;
    expected_return_date?: string | null;
    notes?: string;
    actor_name: string;
    decimals?: number;
  }) => Promise<TrayCustody>;

  recordTrayReturn: (params: {
    custodyId: string;
    returnedQtyDelta: number;
    refundDeposit?: boolean;
    markLost?: boolean;
    note?: string;
  }) => Promise<TrayCustody | null>;

  deleteTrayCustody: (custodyId: string, tenantId: string) => Promise<void>;
}

let financeLoadSeq = 0;
const deletingPurchaseIds = new Set<string>();
const paymentMutationLocks = new Set<string>();

export const useFinanceStore = create<FinanceState>((set, get) => ({
  loading: false,
  loadedKey: null,
  suppliers: [],
  purchases: [],
  expenses: [],
  wasteLogs: [],
  productionBatches: [],
  preOrders: [],
  quotations: [],
  deliveryRoutes: [],
  stocktakes: [],
  stockTransfers: [],
  payrollEntries: [],
  trayCustodies: [],
  customerPayments: [],

  loadFinance: async (tenantId, branchId) => {
    const seq = ++financeLoadSeq;
    set({ loading: true });
    try {
      const [
        suppliers,
        purchases,
        expenses,
        wasteLogs,
        productionBatches,
        preOrders,
        quotations,
        deliveryRoutes,
        stocktakes,
        stockTransfers,
        payrollEntries,
        trayCustodies,
        customerPayments,
      ] = await Promise.all([
        db.suppliers.where('tenant_id').equals(tenantId).toArray(),
        db.purchases.where('tenant_id').equals(tenantId).toArray(),
        db.expenses.where('tenant_id').equals(tenantId).toArray(),
        db.waste_logs.where('tenant_id').equals(tenantId).toArray(),
        db.production_batches.where('tenant_id').equals(tenantId).toArray(),
        db.pre_orders.where('tenant_id').equals(tenantId).toArray(),
        db.quotations.where('tenant_id').equals(tenantId).toArray(),
        db.delivery_routes.where('tenant_id').equals(tenantId).toArray(),
        db.stocktakes.where('tenant_id').equals(tenantId).toArray(),
        db.stock_transfers.where('tenant_id').equals(tenantId).toArray(),
        db.staff_payroll_entries.where('tenant_id').equals(tenantId).toArray(),
        db.tray_custodies.where('tenant_id').equals(tenantId).toArray(),
        db.customer_payments.where('tenant_id').equals(tenantId).toArray(),
      ]);

      if (seq !== financeLoadSeq) return;

      suppliers.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
      const fPurchases = (branchId ? purchases.filter((p) => p.branch_id === branchId) : purchases)
        .sort((a, b) => b.purchase_date.localeCompare(a.purchase_date) || b.created_at.localeCompare(a.created_at));
      const fExpenses = (branchId ? expenses.filter((e) => e.branch_id === branchId) : expenses)
        .sort((a, b) => b.expense_date.localeCompare(a.expense_date) || b.created_at.localeCompare(a.created_at));
      const fWaste = (branchId ? wasteLogs.filter((w) => w.branch_id === branchId) : wasteLogs)
        .sort((a, b) => b.waste_date.localeCompare(a.waste_date) || b.created_at.localeCompare(a.created_at));
      const fBatches = (
        branchId
          ? productionBatches.filter((b) => b.branch_id === branchId)
          : productionBatches
      ).sort(
        (a, b) =>
          b.production_date.localeCompare(a.production_date) ||
          b.created_at.localeCompare(a.created_at)
      );
      const fPreOrders = (
        branchId ? preOrders.filter((p) => p.branch_id === branchId) : preOrders
      ).sort(
        (a, b) =>
          a.delivery_date.localeCompare(b.delivery_date) ||
          a.delivery_time.localeCompare(b.delivery_time) ||
          b.created_at.localeCompare(a.created_at)
      );
      const fQuotations = (
        branchId ? quotations.filter((q) => q.branch_id === branchId) : quotations
      ).sort(
        (a, b) =>
          b.issue_date.localeCompare(a.issue_date) ||
          b.created_at.localeCompare(a.created_at)
      );
      const fDeliveryRoutes = (
        branchId ? deliveryRoutes.filter((r) => r.branch_id === branchId) : deliveryRoutes
      ).sort(
        (a, b) =>
          b.route_date.localeCompare(a.route_date) ||
          b.created_at.localeCompare(a.created_at)
      );
      const fStocktakes = (
        branchId ? stocktakes.filter((s) => s.branch_id === branchId) : stocktakes
      ).sort(
        (a, b) =>
          b.stocktake_date.localeCompare(a.stocktake_date) ||
          b.created_at.localeCompare(a.created_at)
      );
      stockTransfers.sort(
        (a, b) =>
          b.transfer_date.localeCompare(a.transfer_date) ||
          b.created_at.localeCompare(a.created_at)
      );
      payrollEntries.sort(
        (a, b) =>
          b.entry_date.localeCompare(a.entry_date) ||
          b.created_at.localeCompare(a.created_at)
      );
      const fTrayCustodies = (
        branchId ? trayCustodies.filter((t) => t.branch_id === branchId) : trayCustodies
      ).sort(
        (a, b) =>
          b.issue_date.localeCompare(a.issue_date) ||
          b.created_at.localeCompare(a.created_at)
      );
      customerPayments.sort(
        (a, b) => b.payment_date.localeCompare(a.payment_date) || b.created_at.localeCompare(a.created_at)
      );

      set({
        loading: false,
        loadedKey: `${tenantId}:${branchId ?? 'all'}`,
        suppliers,
        purchases: fPurchases,
        expenses: fExpenses,
        wasteLogs: fWaste,
        productionBatches: fBatches,
        preOrders: fPreOrders,
        quotations: fQuotations,
        deliveryRoutes: fDeliveryRoutes,
        stocktakes: fStocktakes,
        stockTransfers,
        payrollEntries,
        trayCustodies: fTrayCustodies,
        customerPayments,
      });
    } catch {
      if (seq === financeLoadSeq) {
        set({ loading: false });
      }
    }
  },

  clearFinance: () => {
    financeLoadSeq += 1;
    set({
      loading: false,
      loadedKey: null,
      suppliers: [],
      purchases: [],
      expenses: [],
      wasteLogs: [],
      productionBatches: [],
      preOrders: [],
      quotations: [],
      deliveryRoutes: [],
      stocktakes: [],
      stockTransfers: [],
      payrollEntries: [],
      trayCustodies: [],
      customerPayments: [],
    });
  },

  saveCustomerPayment: async ({
    tenantId,
    branchId,
    customer,
    amount,
    method,
    paymentDate,
    referenceNote,
    actorStaffId,
    actorName,
    decimals = 2,
  }) => {
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100_000_000) {
      return { ok: false, error: '⚠️ أدخل مبلغ تحصيل صحيحاً أكبر من صفر.' };
    }
    const cleanAmt = roundMoney(amount, decimals);
    if (cleanAmt <= 0) {
      return { ok: false, error: '⚠️ المبلغ أقل من الحد الأدنى المسموح.' };
    }
    try {
      await assertDaysOpen(tenantId, branchId, [paymentDate || toLocalDateIso()]);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'اليوم مقفل' };
    }

    const openShift = await db.shifts
      .where('[tenant_id+branch_id+status]')
      .equals([tenantId, branchId, 'open'])
      .first();

    const nowIso = new Date().toISOString();
    const record: CustomerPayment = {
      id: generateUuidV4(),
      client_event_id: generateUuidV4(),
      tenant_id: tenantId,
      branch_id: branchId,
      shift_id: openShift?.id ?? null,
      customer_id: customer.id,
      customer_name: customer.name,
      customer_phone: customer.phone,
      amount: cleanAmt,
      method,
      payment_date: paymentDate || toLocalDateIso(),
      reference_note: referenceNote.trim() || 'سداد دفعة من حساب الآجل',
      actor_staff_id: actorStaffId,
      actor_name: actorName || 'النظام',
      created_at: nowIso,
    };

    await writeWithOutbox({
      table: db.customer_payments,
      record,
      tenantId,
      entityType: 'customer_payment',
    });

    set((state) => ({
      customerPayments: [record, ...state.customerPayments],
    }));
    void useSyncStore.getState().refreshStats();
    return { ok: true, payment: record };
  },

  deleteCustomerPayment: async (paymentId, tenantId) => {
    const existing = await db.customer_payments.get(paymentId);
    if (existing) {
      await assertDaysOpen(tenantId, existing.branch_id, [existing.payment_date || existing.created_at]);
    }
    await deleteWithOutbox({
      table: db.customer_payments,
      id: paymentId,
      tenantId,
      entityType: 'customer_payment',
    });
    set((state) => ({
      customerPayments: state.customerPayments.filter((p) => p.id !== paymentId),
    }));
    void useSyncStore.getState().refreshStats();
  },

  saveSupplier: async ({
    id,
    tenantId,
    name,
    phone,
    vat_number,
    opening_balance,
    payment_terms_days,
    credit_limit,
    notes,
  }) => {
    const existing = id ? get().suppliers.find((s) => s.id === id) : undefined;
    const rawOpening = Number(opening_balance ?? existing?.opening_balance ?? 0);
    const rawTerms = Number(payment_terms_days ?? existing?.payment_terms_days ?? 0);
    const rawLimit = Number(credit_limit ?? existing?.credit_limit ?? 0);
    const record: Supplier = {
      id: id || generateUuidV4(),
      tenant_id: tenantId,
      name: name.trim(),
      phone: phone.trim(),
      vat_number: vat_number.trim(),
      opening_balance: Number.isFinite(rawOpening) ? roundMoney(Math.max(0, rawOpening), 2) : 0,
      payment_terms_days: Number.isFinite(rawTerms)
        ? Math.max(0, Math.min(365, Math.floor(rawTerms)))
        : 0,
      credit_limit: Number.isFinite(rawLimit) ? roundMoney(Math.max(0, rawLimit), 2) : 0,
      notes: notes.trim(),
      created_at: existing?.created_at || new Date().toISOString(),
    };

    await writeWithOutbox({
      table: db.suppliers,
      record,
      tenantId,
      entityType: 'supplier',
    });

    set((state) => {
      const exists = state.suppliers.some((s) => s.id === record.id);
      const next = exists
        ? state.suppliers.map((s) => (s.id === record.id ? record : s))
        : [...state.suppliers, record];
      next.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
      return { suppliers: next };
    });
    void useSyncStore.getState().refreshStats();
    return record;
  },

  deleteSupplier: async (supplierId, tenantId) => {
    const linkedPurchases = await db.purchases
      .where('tenant_id')
      .equals(tenantId)
      .filter((p) => p.supplier_id === supplierId)
      .toArray();
    const hasUnpaidAp = linkedPurchases.some((p) => (Number(p.remaining_amount) || 0) > 0);
    if (hasUnpaidAp) {
      return {
        ok: false,
        error: 'لا يمكن حذف مورد لديه فواتير مشتريات بآجل/متبقي غير مسدد',
      };
    }

    await deleteWithOutbox({
      table: db.suppliers,
      id: supplierId,
      tenantId,
      entityType: 'supplier',
    });

    if (linkedPurchases.length > 0) {
      const detached = linkedPurchases.map((p) => ({ ...p, supplier_id: null }));
      await db.purchases.bulkPut(detached);
    }

    set((state) => ({
      suppliers: state.suppliers.filter((s) => s.id !== supplierId),
      purchases: state.purchases.map((p) =>
        p.supplier_id === supplierId ? { ...p, supplier_id: null } : p
      ),
    }));
    void useSyncStore.getState().refreshStats();
    return { ok: true };
  },

  savePurchase: async ({
    tenantId,
    branchId,
    purchaseDate,
    dueDate,
    supplierId,
    supplierName,
    category,
    vatMode,
    vatRate,
    items,
    initialPaidAmount,
    paymentMethod,
    notes,
    actorName,
    decimals = 2,
  }) => {
    await assertDaysOpen(tenantId, branchId, [purchaseDate]);
    const autoCreateFlags: boolean[] = [];
    const cleanItems: PurchaseItem[] = items.map((it) => {
      autoCreateFlags.push(Boolean(it.auto_create_material));
      const safeQty = Number.isFinite(Number(it.qty)) ? Number(it.qty) : 0.001;
      const safeCost = Number.isFinite(Number(it.unit_cost)) ? Number(it.unit_cost) : 0;
      const qty = roundMoney(Math.max(0.001, safeQty), 3);
      const unitCost = roundMoney(Math.max(0, safeCost), 3);
      return {
        name: it.name,
        unit: it.unit,
        qty,
        unit_cost: unitCost,
        line_total: roundMoney(qty * unitCost, decimals),
        linked_material_id: it.linked_material_id,
        linked_product_id: it.linked_product_id,
        update_product_cost: it.update_product_cost,
      };
    });

    const safeVatRate =
      vatMode === 'none'
        ? 0
        : roundMoney(
            Math.max(0, Math.min(100, Number.isFinite(Number(vatRate)) ? Number(vatRate) : 0)),
            2
          );
    const itemsSum = roundMoney(
      cleanItems.reduce((s, it) => s + it.line_total, 0),
      decimals
    );
    const tax = calculateTaxBreakdown(itemsSum, vatMode, safeVatRate, decimals);
    if (
      !Number.isFinite(itemsSum) ||
      !Number.isFinite(tax.grandTotal) ||
      itemsSum > 999_999_999 ||
      tax.grandTotal > 999_999_999
    ) {
      throw new Error('⚠️ إجمالي فاتورة المشتريات يتجاوز الحد الأقصى المسموح به (999,999,999).');
    }

    const paidAmt = roundMoney(Math.min(tax.grandTotal, Math.max(0, initialPaidAmount)), decimals);
    const remAmt = roundMoney(Math.max(0, tax.grandTotal - paidAmt), decimals);
    const payStatus: Purchase['payment_status'] =
      remAmt === 0 ? 'paid' : paidAmt > 0 ? 'partial' : 'unpaid';

    const payments: PurchasePayment[] =
      paidAmt > 0
        ? [
            {
              id: generateUuidV4(),
              date: purchaseDate,
              amount: paidAmt,
              method: paymentMethod,
              note: 'دفعة أولية مع الفاتورة',
            },
          ]
        : [];

    const allPurchases = await db.purchases.where('tenant_id').equals(tenantId).toArray();
    const refNum = buildSequentialNumber(
      'PUR-',
      allPurchases.map((p) => p.reference_number),
      1001
    );
    const nowIso = new Date().toISOString();
    const clientEventId = generateUuidV4();

    const linkedSup = supplierId ? get().suppliers.find((s) => s.id === supplierId) : null;
    const cleanDueDate =
      dueDate && /^\d{4}-\d{2}-\d{2}$/.test(dueDate)
        ? dueDate
        : linkedSup && (linkedSup.payment_terms_days || 0) > 0
          ? addDaysIso(purchaseDate, linkedSup.payment_terms_days || 0)
          : null;

    const purchase: Purchase = {
      id: generateUuidV4(),
      client_event_id: clientEventId,
      tenant_id: tenantId,
      branch_id: branchId,
      reference_number: refNum,
      purchase_date: purchaseDate,
      due_date: cleanDueDate,
      supplier_id: supplierId,
      supplier_name: supplierName.trim() || 'مورد نقدي',
      category,
      vat_mode: vatMode,
      vat_rate: safeVatRate,
      items: cleanItems,
      subtotal: tax.baseAmount,
      vat_amount: tax.vatAmount,
      total: tax.grandTotal,
      paid_amount: paidAmt,
      remaining_amount: remAmt,
      payment_status: payStatus,
      payments,
      notes: notes.trim(),
      created_at: nowIso,
    };

    // Prepare BOM material stock additions + auto-created new raw materials + optional product cost updates
    const branchMats = await db.raw_materials
      .where('[tenant_id+branch_id]')
      .equals([tenantId, branchId])
      .toArray();
    const matMap = new Map(branchMats.map((m) => [m.id, { ...m }]));
    const coreNameToMatId = new Map<string, string>();
    for (const m of branchMats) {
      const coreKey =
        normalizeArabicCoreTokens(m.name).join(' ') || normalizeArabicTextForMatch(m.name);
      if (coreKey && !coreNameToMatId.has(coreKey)) {
        coreNameToMatId.set(coreKey, m.id);
      }
    }
    const newlyCreatedOutboxSnaps: RawMaterial[] = [];
    const touchedMats = new Set<string>();
    const newMovements: StockMovement[] = [];

    const tenantProds = await db.products.where('tenant_id').equals(tenantId).toArray();
    const prodMap = new Map(tenantProds.map((p) => [p.id, { ...p }]));
    const touchedProds = new Set<string>();

    const netCostDivisor = vatMode === 'inclusive' && safeVatRate > 0 ? 1 + safeVatRate / 100 : 1;

    for (let idx = 0; idx < cleanItems.length; idx++) {
      const item = cleanItems[idx];
      const shouldAutoCreate = autoCreateFlags[idx] === true;
      const netUnitCost =
        item.unit_cost > 0 ? roundMoney(item.unit_cost / netCostDivisor, 3) : 0;

      if (!item.linked_material_id && shouldAutoCreate && item.name.trim()) {
        const cleanName = item.name.trim();
        const coreKey =
          normalizeArabicCoreTokens(cleanName).join(' ') || normalizeArabicTextForMatch(cleanName);
        const existingMatId = coreKey ? coreNameToMatId.get(coreKey) : undefined;
        if (existingMatId && matMap.has(existingMatId)) {
          item.linked_material_id = existingMatId;
        } else {
          const newMatId = generateUuidV4();
          const newMat: RawMaterial = {
            id: newMatId,
            tenant_id: tenantId,
            branch_id: branchId,
            name: cleanName,
            category: inferRawMaterialCategory(cleanName, category),
            unit: item.unit.trim() || 'حبة',
            current_stock: 0,
            min_threshold: 0,
            unit_cost: netUnitCost,
            updated_at: nowIso,
          };
          matMap.set(newMatId, { ...newMat });
          if (coreKey) coreNameToMatId.set(coreKey, newMatId);
          // Outbox snapshot starts at current_stock: 0 so the subsequent FIFO apply_raw_material_stock_delta RPC
          // adds +convertedQty cleanly without double-counting stock in Postgres!
          newlyCreatedOutboxSnaps.push({ ...newMat });
          touchedMats.add(newMatId);
          item.linked_material_id = newMatId;
        }
      }

      if (item.linked_material_id) {
        const mat = matMap.get(item.linked_material_id);
        if (mat) {
          const unitFactor = getPurchaseToMaterialUnitFactor(item.unit, mat.unit);
          const convertedQty = roundMoney(item.qty * unitFactor, 3);
          const convertedUnitCost =
            netUnitCost > 0 ? roundMoney(netUnitCost / unitFactor, 4) : 0;
          mat.current_stock = roundMoney((Number(mat.current_stock) || 0) + convertedQty, 3);
          if (convertedUnitCost > 0) mat.unit_cost = convertedUnitCost;
          mat.updated_at = nowIso;
          touchedMats.add(mat.id);
          newMovements.push({
            id: generateUuidV4(),
            tenant_id: tenantId,
            branch_id: branchId,
            material_id: mat.id,
            material_name: mat.name,
            unit: mat.unit,
            delta_qty: convertedQty,
            balance_after: mat.current_stock,
            reason_type: 'purchase',
            ref_id: refNum,
            actor_name: actorName,
            note: `توريد مشتريات (${purchase.supplier_name})`,
            created_at: nowIso,
          });
        }
      }
      if (item.linked_product_id && item.update_product_cost && netUnitCost > 0) {
        const prod = prodMap.get(item.linked_product_id);
        if (prod) {
          prod.cost = netUnitCost;
          prod.updated_at = nowIso;
          touchedProds.add(prod.id);
        }
      }
    }

    const updatedMats: RawMaterial[] = Array.from(touchedMats)
      .map((id) => matMap.get(id))
      .filter((m): m is RawMaterial => Boolean(m));
    const updatedProds: Product[] = Array.from(touchedProds)
      .map((id) => prodMap.get(id))
      .filter((p): p is Product => Boolean(p));

    await db.transaction(
      'rw',
      [db.purchases, db.raw_materials, db.stock_movements, db.products, db.sync_outbox],
      async () => {
        await db.purchases.put(purchase);
        if (updatedMats.length > 0) await db.raw_materials.bulkPut(updatedMats);
        if (newMovements.length > 0) await db.stock_movements.bulkPut(newMovements);
        if (updatedProds.length > 0) await db.products.bulkPut(updatedProds);

        if (!shouldSkipOutboxForTenant(tenantId)) {
          // CRITICAL FIFO ORDER: Enqueue newly created raw_materials (at stock=0) BEFORE purchase & stock_movement RPCs
          for (const newMatSnap of newlyCreatedOutboxSnaps) {
            await db.sync_outbox.put({
              client_event_id: generateUuidV4(),
              tenant_id: tenantId,
              entity_type: 'raw_material',
              operation: 'upsert',
              payload: newMatSnap as unknown as Record<string, unknown>,
              status: 'pending',
              retry_count: 0,
              last_error: null,
              next_retry_at: Date.now(),
              created_at: nowIso,
            });
          }

          await db.sync_outbox.put({
            client_event_id: clientEventId,
            tenant_id: tenantId,
            entity_type: 'purchase',
            operation: 'upsert',
            payload: purchase as unknown as Record<string, unknown>,
            status: 'pending',
            retry_count: 0,
            last_error: null,
            next_retry_at: Date.now(),
            created_at: nowIso,
          });

          // Sync stock additions via atomic delta RPC (H-08) so concurrent POS BOM deductions are never overwritten
          for (const mv of newMovements) {
            const matSnap = matMap.get(mv.material_id);
            await db.sync_outbox.put({
              client_event_id: mv.id,
              tenant_id: tenantId,
              entity_type: 'stock_movement',
              operation: 'rpc',
              rpc_name: 'apply_raw_material_stock_delta',
              payload: {
                movement_id: mv.id,
                tenant_id: tenantId,
                branch_id: branchId,
                material_id: mv.material_id,
                material_name: mv.material_name,
                unit: mv.unit,
                delta_qty: mv.delta_qty,
                unit_cost: matSnap?.unit_cost ?? null,
                reason_type: mv.reason_type,
                ref_id: mv.ref_id,
                actor_name: mv.actor_name,
                note: mv.note,
                created_at: mv.created_at,
              },
              status: 'pending',
              retry_count: 0,
              last_error: null,
              next_retry_at: Date.now(),
              created_at: nowIso,
            });
          }

          for (const pr of updatedProds) {
            await db.sync_outbox.put({
              client_event_id: generateUuidV4(),
              tenant_id: tenantId,
              entity_type: 'product',
              operation: 'upsert',
              payload: pr as unknown as Record<string, unknown>,
              status: 'pending',
              retry_count: 0,
              last_error: null,
              next_retry_at: Date.now(),
              created_at: nowIso,
            });
          }
        }
      }
    );

    set((state) => ({ purchases: [purchase, ...state.purchases] }));
    if (updatedMats.length > 0 || updatedProds.length > 0) {
      await useCatalogStore.getState().loadCatalog(tenantId, branchId);
    }
    void useSyncStore.getState().refreshStats();
    if (!shouldSkipOutboxForTenant(tenantId)) {
      useSyncStore.getState().scheduleAutoSync();
    }
    return purchase;
  },

  addPurchasePayment: async ({ purchaseId, amount, method, date, note, decimals = 2 }) => {
    if (paymentMutationLocks.has(purchaseId)) {
      return { ok: false, error: 'جاري تسجيل دفعة أخرى لهذه الفاتورة...' };
    }
    paymentMutationLocks.add(purchaseId);
    try {
      const existing = (await db.purchases.get(purchaseId)) || get().purchases.find((p) => p.id === purchaseId);
      if (!existing) {
        return { ok: false, error: 'لم يتم العثور على فاتورة المشتريات.' };
      }
      try {
        await assertDaysOpen(existing.tenant_id, existing.branch_id, [date]);
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'اليوم مقفل' };
      }

      if (!Number.isFinite(amount) || amount <= 0) {
        return { ok: false, error: '⚠️ أدخل مبلغ دفعة صحيحاً أكبر من صفر.' };
      }
      const cleanPay = roundMoney(Math.min(existing.remaining_amount, Math.max(0, amount)), decimals);
      if (cleanPay <= 0) {
        return { ok: false, error: '⚠️ الفاتورة مسددة بالكامل أو المبلغ أقل من الحد الأدنى.' };
      }

      const payment: PurchasePayment = {
        id: generateUuidV4(),
        date,
        amount: cleanPay,
        method,
        note: note.trim() || 'سداد دفعة للمورد',
      };

      const nextPaid = roundMoney(existing.paid_amount + cleanPay, decimals);
      const nextRem = roundMoney(Math.max(0, existing.total - nextPaid), decimals);
      const nextStatus: Purchase['payment_status'] = nextRem === 0 ? 'paid' : 'partial';

      const updated: Purchase = {
        ...existing,
        paid_amount: nextPaid,
        remaining_amount: nextRem,
        payment_status: nextStatus,
        payments: [...(existing.payments || []), payment],
      };

      await writeWithOutbox({
        table: db.purchases,
        record: updated,
        tenantId: updated.tenant_id,
        entityType: 'purchase',
      });

      set((state) => ({
        purchases: state.purchases.map((p) => (p.id === purchaseId ? updated : p)),
      }));
      void useSyncStore.getState().refreshStats();
      return { ok: true };
    } finally {
      paymentMutationLocks.delete(purchaseId);
    }
  },

  recordSupplierBulkPayment: async ({
    tenantId,
    supplierId,
    amount,
    method,
    date,
    note,
    decimals = 2,
  }) => {
    const cleanAmount = roundMoney(Number(amount), decimals);
    if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
      return {
        ok: false,
        allocatedCount: 0,
        totalAllocated: 0,
        remainingUnallocated: 0,
        affectedReferences: [],
        error: 'أدخل مبلغ صرف صحيحاً أكبر من صفر',
      };
    }

    const openPurchases = (await db.purchases.where('tenant_id').equals(tenantId).toArray())
      .filter((p) => p.supplier_id === supplierId && (Number(p.remaining_amount) || 0) > 0)
      .sort(
        (a, b) =>
          a.purchase_date.localeCompare(b.purchase_date) ||
          a.created_at.localeCompare(b.created_at)
      );

    try {
      for (const lockedBranch of new Set(openPurchases.map((p) => p.branch_id))) {
        await assertDaysOpen(tenantId, lockedBranch, [date]);
      }
    } catch (err) {
      return {
        ok: false,
        allocatedCount: 0,
        totalAllocated: 0,
        remainingUnallocated: cleanAmount,
        affectedReferences: [],
        error: err instanceof Error ? err.message : 'اليوم مقفل',
      };
    }

    if (openPurchases.length === 0) {
      return {
        ok: false,
        allocatedCount: 0,
        totalAllocated: 0,
        remainingUnallocated: cleanAmount,
        affectedReferences: [],
        error: 'لا توجد فواتير مشتريات مفتوحة أو مستحقة لهذا المورد حالياً',
      };
    }

    let pool = cleanAmount;
    let totalAllocated = 0;
    const affectedReferences: string[] = [];
    const updatedMap = new Map<string, Purchase>();

    for (const p of openPurchases) {
      if (pool <= 0) break;
      const rem = roundMoney(Math.max(0, Number(p.remaining_amount) || 0), decimals);
      if (rem <= 0) continue;
      const alloc = roundMoney(Math.min(pool, rem), decimals);
      if (alloc <= 0) continue;

      const payment: PurchasePayment = {
        id: generateUuidV4(),
        date: date || toLocalDateIso(),
        amount: alloc,
        method,
        note: note.trim() ? `سند صرف عام: ${note.trim()}` : 'سند صرف عام (توزيع تلقائي)',
      };
      const nextPaid = roundMoney((Number(p.paid_amount) || 0) + alloc, decimals);
      const nextRem = roundMoney(Math.max(0, (Number(p.total) || 0) - nextPaid), decimals);
      const nextStatus: Purchase['payment_status'] = nextRem === 0 ? 'paid' : 'partial';

      const updated: Purchase = {
        ...p,
        paid_amount: nextPaid,
        remaining_amount: nextRem,
        payment_status: nextStatus,
        payments: [...(p.payments || []), payment],
      };

      await writeWithOutbox({
        table: db.purchases,
        record: updated,
        tenantId: updated.tenant_id,
        entityType: 'purchase',
      });

      updatedMap.set(updated.id, updated);
      affectedReferences.push(updated.reference_number);
      pool = roundMoney(Math.max(0, pool - alloc), decimals);
      totalAllocated = roundMoney(totalAllocated + alloc, decimals);
    }

    if (updatedMap.size > 0) {
      set((state) => ({
        purchases: state.purchases.map((p) => updatedMap.get(p.id) || p),
      }));
      void useSyncStore.getState().refreshStats();
    }

    return {
      ok: true,
      allocatedCount: updatedMap.size,
      totalAllocated,
      remainingUnallocated: pool,
      affectedReferences,
    };
  },

  deletePurchasePayment: async ({ purchaseId, paymentId, decimals = 2 }) => {
    if (paymentMutationLocks.has(purchaseId)) return;
    paymentMutationLocks.add(purchaseId);
    try {
      const existing = (await db.purchases.get(purchaseId)) || get().purchases.find((p) => p.id === purchaseId);
      if (!existing) return;
      const removed = (existing.payments || []).find((pay) => pay.id === paymentId);
      if (removed) await assertDaysOpen(existing.tenant_id, existing.branch_id, [removed.date]);
      const nextPayments = (existing.payments || []).filter((pay) => pay.id !== paymentId);
      const nextPaid = roundMoney(
        nextPayments.reduce((s, pay) => s + (Number(pay.amount) || 0), 0),
        decimals
      );
      const nextRem = roundMoney(Math.max(0, existing.total - nextPaid), decimals);
      const nextStatus: Purchase['payment_status'] =
        nextRem === 0 ? 'paid' : nextPaid > 0 ? 'partial' : 'unpaid';

      const updated: Purchase = {
        ...existing,
        paid_amount: nextPaid,
        remaining_amount: nextRem,
        payment_status: nextStatus,
        payments: nextPayments,
      };

      await writeWithOutbox({
        table: db.purchases,
        record: updated,
        tenantId: updated.tenant_id,
        entityType: 'purchase',
      });

      set((state) => ({
        purchases: state.purchases.map((p) => (p.id === purchaseId ? updated : p)),
      }));
      void useSyncStore.getState().refreshStats();
    } finally {
      paymentMutationLocks.delete(purchaseId);
    }
  },

  deletePurchase: async (purchaseId, tenantId, actorName = 'النظام') => {
    if (deletingPurchaseIds.has(purchaseId)) return;
    deletingPurchaseIds.add(purchaseId);
    try {
      const existing =
        (await db.purchases.get(purchaseId)) || get().purchases.find((p) => p.id === purchaseId);
      if (!existing || existing.tenant_id !== tenantId) return;
      await assertDaysOpen(tenantId, existing.branch_id, [
        existing.purchase_date,
        ...(existing.payments || []).map((pay) => pay.date),
      ]);

      const nowIso = new Date().toISOString();
      const branchMats = await db.raw_materials
        .where('[tenant_id+branch_id]')
        .equals([tenantId, existing.branch_id])
        .toArray();
      const matMap = new Map(branchMats.map((m) => [m.id, { ...m }]));
      const touchedMats = new Set<string>();
      const reversalMovements: StockMovement[] = [];

      for (const item of existing.items || []) {
        if (!item.linked_material_id) continue;
        const mat = matMap.get(item.linked_material_id);
        if (!mat) continue;
        const rawQty = roundMoney(Math.max(0, Number(item.qty) || 0), 3);
        if (rawQty <= 0) continue;
        const unitFactor = getPurchaseToMaterialUnitFactor(item.unit, mat.unit);
        const qty = roundMoney(rawQty * unitFactor, 3);
        if (qty <= 0) continue;
        const prevStock = Number(mat.current_stock) || 0;
        mat.current_stock = roundMoney(Math.max(0, prevStock - qty), 3);
        const actualDelta = roundMoney(mat.current_stock - prevStock, 3);
        mat.updated_at = nowIso;
        touchedMats.add(mat.id);
        if (actualDelta !== 0) {
          reversalMovements.push({
            id: generateUuidV4(),
            tenant_id: tenantId,
            branch_id: existing.branch_id,
            material_id: mat.id,
            material_name: mat.name,
            unit: mat.unit,
            delta_qty: actualDelta,
            balance_after: mat.current_stock,
            reason_type: 'manual_adjust',
            ref_id: existing.reference_number,
            actor_name: actorName,
            note: `عكس توريد بسبب حذف فاتورة مشتريات (${existing.reference_number})`,
            created_at: nowIso,
          });
        }
      }

      const updatedMats: RawMaterial[] = Array.from(touchedMats)
        .map((id) => matMap.get(id))
        .filter((m): m is RawMaterial => Boolean(m));

      const skipOutbox = shouldSkipOutboxForTenant(tenantId);

      await db.transaction(
        'rw',
        [db.purchases, db.raw_materials, db.stock_movements, db.sync_outbox],
        async () => {
          await db.purchases.delete(purchaseId);
          if (updatedMats.length > 0) await db.raw_materials.bulkPut(updatedMats);
          if (reversalMovements.length > 0) await db.stock_movements.bulkPut(reversalMovements);

          if (!skipOutbox) {
            await db.sync_outbox.put({
              client_event_id: generateUuidV4(),
              tenant_id: tenantId,
              entity_type: 'purchase',
              operation: 'delete',
              payload: { id: purchaseId },
              status: 'pending',
              retry_count: 0,
              last_error: null,
              next_retry_at: Date.now(),
              created_at: nowIso,
            });
            // Sync purchase reversal via atomic delta RPC (H-08) so concurrent POS stock changes stay intact
            for (const mv of reversalMovements) {
              await db.sync_outbox.put({
                client_event_id: mv.id,
                tenant_id: tenantId,
                entity_type: 'stock_movement',
                operation: 'rpc',
                rpc_name: 'apply_raw_material_stock_delta',
                payload: {
                  movement_id: mv.id,
                  tenant_id: tenantId,
                  branch_id: mv.branch_id,
                  material_id: mv.material_id,
                  material_name: mv.material_name,
                  unit: mv.unit,
                  delta_qty: mv.delta_qty,
                  unit_cost: null,
                  reason_type: mv.reason_type,
                  ref_id: mv.ref_id,
                  actor_name: mv.actor_name,
                  note: mv.note,
                  created_at: mv.created_at,
                },
                status: 'pending',
                retry_count: 0,
                last_error: null,
                next_retry_at: Date.now(),
                created_at: nowIso,
              });
            }
          }
        }
      );

      set((state) => ({ purchases: state.purchases.filter((p) => p.id !== purchaseId) }));
      if (updatedMats.length > 0) {
        await useCatalogStore.getState().loadCatalog(tenantId, existing.branch_id);
      }
      void useSyncStore.getState().refreshStats();
      if (!skipOutbox) {
        useSyncStore.getState().scheduleAutoSync();
      }
    } finally {
      deletingPurchaseIds.delete(purchaseId);
    }
  },

  saveExpense: async ({
    id,
    tenantId,
    branchId,
    title,
    category,
    cost_type,
    amount,
    expense_date,
    notes,
    decimals = 2,
  }) => {
    const existing = id ? get().expenses.find((e) => e.id === id) : undefined;
    await assertDaysOpen(tenantId, branchId, [expense_date, existing?.expense_date]);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100_000_000) {
      throw new Error('⚠️ أدخل مبلغ مصروف صحيحاً أكبر من صفر');
    }
    const minUnit = decimals === 0 ? 1 : Number((1 / Math.pow(10, decimals)).toFixed(decimals));
    const resolvedCostType = inferExpenseCostType(category, cost_type ?? existing?.cost_type);
    const record: Expense = {
      id: id || generateUuidV4(),
      client_event_id: existing?.client_event_id || generateUuidV4(),
      tenant_id: tenantId,
      branch_id: branchId,
      title: title.trim(),
      category,
      cost_type: resolvedCostType,
      amount: roundMoney(Math.max(minUnit, amount), decimals),
      expense_date,
      notes: notes.trim(),
      created_at: existing?.created_at || new Date().toISOString(),
    };

    await writeWithOutbox({
      table: db.expenses,
      record,
      tenantId,
      entityType: 'expense',
    });

    set((state) => {
      const exists = state.expenses.some((e) => e.id === record.id);
      const next = exists
        ? state.expenses.map((e) => (e.id === record.id ? record : e))
        : [record, ...state.expenses];
      next.sort(
        (a, b) =>
          b.expense_date.localeCompare(a.expense_date) ||
          b.created_at.localeCompare(a.created_at)
      );
      return { expenses: next };
    });
    void useSyncStore.getState().refreshStats();
    return record;
  },

  deleteExpense: async (expenseId, tenantId) => {
    const existing = await db.expenses.get(expenseId);
    if (existing) await assertDaysOpen(tenantId, existing.branch_id, [existing.expense_date]);
    await deleteWithOutbox({
      table: db.expenses,
      id: expenseId,
      tenantId,
      entityType: 'expense',
    });
    set((state) => ({ expenses: state.expenses.filter((e) => e.id !== expenseId) }));
    void useSyncStore.getState().refreshStats();
  },

  saveWasteLog: async ({
    tenantId,
    branchId,
    kind,
    item_id,
    item_name,
    unit,
    qty,
    unit_cost,
    reason,
    waste_date,
    actor_name,
    notes = '',
    deductStock = false,
    decimals = 2,
  }) => {
    const cleanQty = roundMoney(Math.max(0.001, Number.isFinite(qty) ? qty : 0), 3);
    const cleanUnitCost = roundMoney(Math.max(0, Number.isFinite(unit_cost) ? unit_cost : 0), 3);
    const totalCost = roundMoney(cleanQty * cleanUnitCost, decimals);
    const nowIso = new Date().toISOString();
    const record: WasteLog = {
      id: generateUuidV4(),
      client_event_id: generateUuidV4(),
      tenant_id: tenantId,
      branch_id: branchId,
      kind,
      item_id: item_id || null,
      item_name: item_name.trim(),
      unit: unit.trim() || 'كجم',
      qty: cleanQty,
      unit_cost: cleanUnitCost,
      total_cost: totalCost,
      reason,
      waste_date,
      actor_name: actor_name.trim() || 'الإدارة',
      notes: notes.trim(),
      created_at: nowIso,
    };

    await writeWithOutbox({
      table: db.waste_logs,
      record,
      tenantId,
      entityType: 'waste_log',
    });

    // Optional stock deduction when logging raw material waste directly
    if (deductStock && kind === 'material' && item_id) {
      const mat = await db.raw_materials.get(item_id);
      if (mat && mat.tenant_id === tenantId) {
        const nextStock = roundMoney(Math.max(0, (Number(mat.current_stock) || 0) - cleanQty), 3);
        await useCatalogStore.getState().adjustRawMaterialStock({
          materialId: mat.id,
          newStock: nextStock,
          note: `هالك (${reason}): ${notes.trim() || item_name.trim()}`,
          actorName: record.actor_name,
        });
      }
    }

    set((state) => {
      const next = [record, ...state.wasteLogs];
      next.sort(
        (a, b) =>
          b.waste_date.localeCompare(a.waste_date) ||
          b.created_at.localeCompare(a.created_at)
      );
      return { wasteLogs: next };
    });
    void useSyncStore.getState().refreshStats();
    return record;
  },

  deleteWasteLog: async (wasteId, tenantId) => {
    await deleteWithOutbox({
      table: db.waste_logs,
      id: wasteId,
      tenantId,
      entityType: 'waste_log',
    });
    set((state) => ({ wasteLogs: state.wasteLogs.filter((w) => w.id !== wasteId) }));
    void useSyncStore.getState().refreshStats();
  },

  saveProductionBatch: async ({
    tenantId,
    branchId,
    product_id,
    product_name,
    unit,
    planned_qty,
    actual_qty,
    bom_cost_total,
    deductBom = false,
    production_date,
    actor_name,
    notes = '',
    decimals = 2,
  }) => {
    const cleanPlanned = roundMoney(Math.max(0.001, Number.isFinite(planned_qty) ? planned_qty : 0), 3);
    const cleanActual = roundMoney(Math.max(0, Number.isFinite(actual_qty) ? actual_qty : 0), 3);
    const cleanBomCost = roundMoney(Math.max(0, Number.isFinite(bom_cost_total) ? bom_cost_total : 0), decimals);
    const metrics = computeProductionYieldMetrics(cleanPlanned, cleanActual, cleanBomCost, decimals);
    const nowIso = new Date().toISOString();

    let deductedMaterialsCount = 0;
    if (deductBom && product_id) {
      const recipes = await db.product_recipes.where('product_id').equals(product_id).toArray();
      for (const r of recipes) {
        const mat = await db.raw_materials.get(r.material_id);
        if (!mat || mat.tenant_id !== tenantId || mat.branch_id !== branchId) continue;
        const neededQty = roundMoney((Number(r.qty_per_unit) || 0) * cleanPlanned, 3);
        if (neededQty <= 0) continue;
        const nextStock = roundMoney(Math.max(0, (Number(mat.current_stock) || 0) - neededQty), 3);
        await useCatalogStore.getState().adjustRawMaterialStock({
          materialId: mat.id,
          newStock: nextStock,
          note: `إنتاج معمل (${product_name.trim()} × ${cleanPlanned} ${unit.trim() || 'كجم'})`,
          actorName: actor_name.trim() || 'المعمل',
        });
        deductedMaterialsCount += 1;
      }
    }

    const record: ProductionBatch = {
      id: generateUuidV4(),
      client_event_id: generateUuidV4(),
      tenant_id: tenantId,
      branch_id: branchId,
      product_id: product_id || null,
      product_name: product_name.trim(),
      unit: unit.trim() || 'كجم',
      planned_qty: cleanPlanned,
      actual_qty: cleanActual,
      shrinkage_pct: metrics.shrinkagePct,
      bom_cost_total: cleanBomCost,
      unit_cost_actual: metrics.actualUnitCost,
      deducted_bom: deductedMaterialsCount > 0,
      production_date,
      actor_name: actor_name.trim() || 'المعمل',
      notes: notes.trim(),
      created_at: nowIso,
    };

    await writeWithOutbox({
      table: db.production_batches,
      record,
      tenantId,
      entityType: 'production_batch',
    });

    set((state) => {
      const next = [record, ...state.productionBatches];
      next.sort(
        (a, b) =>
          b.production_date.localeCompare(a.production_date) ||
          b.created_at.localeCompare(a.created_at)
      );
      return { productionBatches: next };
    });
    void useSyncStore.getState().refreshStats();
    return { batch: record, deductedMaterialsCount };
  },

  deleteProductionBatch: async (batchId, tenantId) => {
    await deleteWithOutbox({
      table: db.production_batches,
      id: batchId,
      tenantId,
      entityType: 'production_batch',
    });
    set((state) => ({
      productionBatches: state.productionBatches.filter((b) => b.id !== batchId),
    }));
    void useSyncStore.getState().refreshStats();
  },

  savePreOrder: async ({
    id,
    tenantId,
    branchId,
    customer_id = null,
    customer_name,
    customer_phone,
    occasion_label,
    delivery_date,
    delivery_time,
    fulfillment_type,
    delivery_address = '',
    items,
    deposit_amount,
    deposit_method,
    status,
    actor_name,
    notes = '',
    decimals = 2,
  }) => {
    const existing = id
      ? (await db.pre_orders.get(id)) || get().preOrders.find((p) => p.id === id)
      : undefined;

    const cleanItems: PreOrderItem[] = items
      .filter((it) => it.name_ar.trim().length > 0 && Number(it.qty) > 0)
      .map((it) => {
        const qty = roundMoney(Math.max(0.001, Number(it.qty) || 0), 3);
        const unitPrice = roundMoney(Math.max(0, Number(it.unit_price) || 0), decimals);
        return {
          product_id: it.product_id || null,
          name_ar: it.name_ar.trim(),
          unit: (it.unit || 'وحدة').trim(),
          qty,
          unit_price: unitPrice,
          line_total: roundMoney(qty * unitPrice, decimals),
          ...(it.notes?.trim() ? { notes: it.notes.trim() } : {}),
        };
      });

    if (cleanItems.length === 0) {
      throw new Error('⚠️ يجب إضافة صنف واحد على الأقل لحجز المناسبة.');
    }

    // Same total the cashier will invoice: prices exclude VAT when the shop is set to "exclusive"
    const tenant = await db.tenants.get(tenantId);
    const totalAmount = calculateTaxBreakdown(
      cleanItems.reduce((s, it) => s + it.line_total, 0),
      tenant?.vat_mode ?? 'none',
      tenant?.vat_rate ?? 0,
      decimals
    ).grandTotal;
    const cleanDeposit = roundMoney(
      Math.min(totalAmount, Math.max(0, Number.isFinite(deposit_amount) ? deposit_amount : 0)),
      decimals
    );
    const remainingAmount = roundMoney(Math.max(0, totalAmount - cleanDeposit), decimals);

    let orderNumber = existing?.order_number;
    if (!orderNumber) {
      const allExisting = await db.pre_orders.where('tenant_id').equals(tenantId).toArray();
      orderNumber = buildSequentialNumber(
        'PRE-',
        allExisting.map((p) => p.order_number),
        101
      );
    }

    const nowIso = new Date().toISOString();
    const record: PreOrder = {
      id: existing?.id || id || generateUuidV4(),
      client_event_id: existing?.client_event_id || generateUuidV4(),
      tenant_id: tenantId,
      branch_id: branchId,
      order_number: orderNumber,
      customer_id: customer_id || null,
      customer_name: customer_name.trim() || 'عميل حجز مناسبة',
      customer_phone: customer_phone.trim(),
      occasion_label: occasion_label.trim() || 'طلب خاص',
      delivery_date,
      delivery_time: delivery_time.trim() || '17:00',
      fulfillment_type,
      delivery_address: fulfillment_type === 'delivery' ? delivery_address.trim() : '',
      items: cleanItems,
      total_amount: totalAmount,
      deposit_amount: cleanDeposit,
      deposit_method,
      remaining_amount: remainingAmount,
      status: status || existing?.status || 'booked',
      settled_order_id: existing?.settled_order_id ?? null,
      actor_name: actor_name.trim() || 'الإدارة',
      notes: notes.trim(),
      created_at: existing?.created_at || nowIso,
      updated_at: nowIso,
    };

    await writeWithOutbox({
      table: db.pre_orders,
      record,
      tenantId,
      entityType: 'pre_order',
    });

    set((state) => {
      const exists = state.preOrders.some((p) => p.id === record.id);
      const next = exists
        ? state.preOrders.map((p) => (p.id === record.id ? record : p))
        : [record, ...state.preOrders];
      next.sort(
        (a, b) =>
          a.delivery_date.localeCompare(b.delivery_date) ||
          a.delivery_time.localeCompare(b.delivery_time) ||
          b.created_at.localeCompare(a.created_at)
      );
      return { preOrders: next };
    });
    void useSyncStore.getState().refreshStats();
    return record;
  },

  updatePreOrderStatus: async ({
    preOrderId,
    status,
    settledOrderId,
    depositAmount,
    decimals = 2,
  }) => {
    const existing =
      (await db.pre_orders.get(preOrderId)) || get().preOrders.find((p) => p.id === preOrderId);
    if (!existing) return null;

    const nextDeposit =
      depositAmount !== undefined && Number.isFinite(depositAmount)
        ? roundMoney(Math.min(existing.total_amount, Math.max(0, depositAmount)), decimals)
        : existing.deposit_amount;
    const nextRemaining =
      status === 'delivered'
        ? 0
        : roundMoney(Math.max(0, existing.total_amount - nextDeposit), decimals);

    const updated: PreOrder = {
      ...existing,
      status,
      deposit_amount: status === 'delivered' ? existing.total_amount : nextDeposit,
      remaining_amount: nextRemaining,
      settled_order_id:
        settledOrderId !== undefined ? settledOrderId : existing.settled_order_id,
      updated_at: new Date().toISOString(),
    };

    await writeWithOutbox({
      table: db.pre_orders,
      record: updated,
      tenantId: updated.tenant_id,
      entityType: 'pre_order',
    });

    set((state) => ({
      preOrders: state.preOrders.map((p) => (p.id === preOrderId ? updated : p)),
    }));
    void useSyncStore.getState().refreshStats();
    return updated;
  },

  deletePreOrder: async (preOrderId, tenantId) => {
    await deleteWithOutbox({
      table: db.pre_orders,
      id: preOrderId,
      tenantId,
      entityType: 'pre_order',
    });
    set((state) => ({
      preOrders: state.preOrders.filter((p) => p.id !== preOrderId),
    }));
    void useSyncStore.getState().refreshStats();
  },

  saveQuotation: async ({
    id,
    tenantId,
    branchId,
    customer_id = null,
    customer_name,
    customer_phone = '',
    customer_vat_number = '',
    title = '',
    issue_date,
    valid_until,
    items,
    discount_amount = 0,
    vat_mode,
    vat_rate,
    status,
    terms_note = '',
    actor_name,
    decimals = 2,
  }) => {
    const existing = id
      ? (await db.quotations.get(id)) || get().quotations.find((q) => q.id === id)
      : undefined;

    const cleanItems: QuotationItem[] = items
      .filter((it) => it.name_ar.trim().length > 0 && Number(it.qty) > 0)
      .map((it) => {
        const qty = roundMoney(Math.max(0.001, Number(it.qty) || 0), 3);
        const unitPrice = roundMoney(Math.max(0, Number(it.unit_price) || 0), decimals);
        return {
          product_id: it.product_id || null,
          name_ar: it.name_ar.trim(),
          unit: (it.unit || 'وحدة').trim(),
          qty,
          unit_price: unitPrice,
          line_total: roundMoney(qty * unitPrice, decimals),
          ...(it.notes?.trim() ? { notes: it.notes.trim() } : {}),
        };
      });

    if (cleanItems.length === 0) {
      throw new Error('⚠️ يجب إضافة صنف واحد على الأقل لعرض السعر.');
    }

    const itemsSum = roundMoney(
      cleanItems.reduce((s, it) => s + it.line_total, 0),
      decimals
    );
    const cleanDiscount = roundMoney(
      Math.min(itemsSum, Math.max(0, Number.isFinite(discount_amount) ? discount_amount : 0)),
      decimals
    );
    const afterDiscount = roundMoney(Math.max(0, itemsSum - cleanDiscount), decimals);
    const safeVatRate =
      vat_mode === 'none'
        ? 0
        : roundMoney(Math.max(0, Math.min(100, Number(vat_rate) || 0)), 2);
    const tax = calculateTaxBreakdown(afterDiscount, vat_mode, safeVatRate, decimals);

    let quoteNumber = existing?.quote_number;
    if (!quoteNumber) {
      const allExisting = await db.quotations.where('tenant_id').equals(tenantId).toArray();
      quoteNumber = buildSequentialNumber(
        'QTN-',
        allExisting.map((q) => q.quote_number),
        1001
      );
    }

    const nowIso = new Date().toISOString();
    const record: Quotation = {
      id: existing?.id || id || generateUuidV4(),
      client_event_id: existing?.client_event_id || generateUuidV4(),
      tenant_id: tenantId,
      branch_id: branchId,
      quote_number: quoteNumber,
      customer_id: customer_id || null,
      customer_name: customer_name.trim() || 'عميل عرض سعر',
      customer_phone: customer_phone.trim(),
      customer_vat_number: customer_vat_number.trim(),
      title: title.trim() || 'عرض سعر توريد حلويات',
      issue_date: issue_date || toLocalDateIso(),
      valid_until: valid_until || addDaysIso(issue_date || toLocalDateIso(), 14),
      items: cleanItems,
      subtotal: tax.baseAmount,
      discount_amount: cleanDiscount,
      vat_mode,
      vat_rate: safeVatRate,
      vat_amount: tax.vatAmount,
      total: tax.grandTotal,
      status: status || existing?.status || 'draft',
      converted_order_id: existing?.converted_order_id ?? null,
      converted_pre_order_id: existing?.converted_pre_order_id ?? null,
      terms_note: terms_note.trim(),
      actor_name: actor_name.trim() || 'الإدارة',
      created_at: existing?.created_at || nowIso,
      updated_at: nowIso,
    };

    await writeWithOutbox({
      table: db.quotations,
      record,
      tenantId,
      entityType: 'quotation',
    });

    set((state) => {
      const exists = state.quotations.some((q) => q.id === record.id);
      const next = exists
        ? state.quotations.map((q) => (q.id === record.id ? record : q))
        : [record, ...state.quotations];
      next.sort(
        (a, b) =>
          b.issue_date.localeCompare(a.issue_date) ||
          b.created_at.localeCompare(a.created_at)
      );
      return { quotations: next };
    });
    void useSyncStore.getState().refreshStats();
    return record;
  },

  updateQuotationStatus: async ({
    quotationId,
    status,
    convertedOrderId,
    convertedPreOrderId,
  }) => {
    const existing =
      (await db.quotations.get(quotationId)) || get().quotations.find((q) => q.id === quotationId);
    if (!existing) return null;

    const updated: Quotation = {
      ...existing,
      status,
      converted_order_id:
        convertedOrderId !== undefined ? convertedOrderId : existing.converted_order_id,
      converted_pre_order_id:
        convertedPreOrderId !== undefined ? convertedPreOrderId : existing.converted_pre_order_id,
      updated_at: new Date().toISOString(),
    };

    await writeWithOutbox({
      table: db.quotations,
      record: updated,
      tenantId: updated.tenant_id,
      entityType: 'quotation',
    });

    set((state) => ({
      quotations: state.quotations.map((q) => (q.id === quotationId ? updated : q)),
    }));
    void useSyncStore.getState().refreshStats();
    return updated;
  },

  deleteQuotation: async (quotationId, tenantId) => {
    await deleteWithOutbox({
      table: db.quotations,
      id: quotationId,
      tenantId,
      entityType: 'quotation',
    });
    set((state) => ({
      quotations: state.quotations.filter((q) => q.id !== quotationId),
    }));
    void useSyncStore.getState().refreshStats();
  },

  saveDeliveryRoute: async ({
    id,
    tenantId,
    branchId,
    route_date,
    driver_name,
    driver_phone = '',
    vehicle_plate = '',
    status,
    stops,
    notes = '',
    actor_name,
    decimals = 2,
  }) => {
    const existing = id
      ? (await db.delivery_routes.get(id)) || get().deliveryRoutes.find((r) => r.id === id)
      : undefined;

    if (!driver_name.trim()) {
      throw new Error('⚠️ يرجى إدخال اسم المندوب أو السائق.');
    }
    if (!stops || stops.length === 0) {
      throw new Error('⚠️ أضف محلاً أو عميلاً واحداً على الأقل لخط التوزيع.');
    }

    const totals = recalculateDeliveryRouteTotals(stops, decimals);

    let routeNumber = existing?.route_number;
    if (!routeNumber) {
      const allExisting = await db.delivery_routes.where('tenant_id').equals(tenantId).toArray();
      routeNumber = buildSequentialNumber(
        'RTE-',
        allExisting.map((r) => r.route_number),
        1001
      );
    }

    const nowIso = new Date().toISOString();
    const record: DeliveryRoute = {
      id: existing?.id || id || generateUuidV4(),
      client_event_id: existing?.client_event_id || generateUuidV4(),
      tenant_id: tenantId,
      branch_id: branchId,
      route_number: routeNumber,
      route_date: route_date || toLocalDateIso(),
      driver_name: driver_name.trim(),
      driver_phone: driver_phone.trim(),
      vehicle_plate: vehicle_plate.trim(),
      status: status || existing?.status || 'planned',
      stops: totals.stops,
      total_loaded_value: totals.total_loaded_value,
      total_delivered_value: totals.total_delivered_value,
      total_returned_value: totals.total_returned_value,
      total_cash_collected: totals.total_cash_collected,
      total_transfer_collected: totals.total_transfer_collected,
      total_credit_delivered: totals.total_credit_delivered,
      driver_settled: existing?.driver_settled ?? false,
      driver_settled_at: existing?.driver_settled_at ?? null,
      notes: notes.trim(),
      actor_name: actor_name.trim() || 'الإدارة',
      created_at: existing?.created_at || nowIso,
      updated_at: nowIso,
    };

    await writeWithOutbox({
      table: db.delivery_routes,
      record,
      tenantId,
      entityType: 'delivery_route',
    });

    set((state) => {
      const exists = state.deliveryRoutes.some((r) => r.id === record.id);
      const next = exists
        ? state.deliveryRoutes.map((r) => (r.id === record.id ? record : r))
        : [record, ...state.deliveryRoutes];
      next.sort(
        (a, b) =>
          b.route_date.localeCompare(a.route_date) ||
          b.created_at.localeCompare(a.created_at)
      );
      return { deliveryRoutes: next };
    });
    void useSyncStore.getState().refreshStats();
    return record;
  },

  updateDeliveryRouteStatus: async ({ routeId, status }) => {
    const existing =
      (await db.delivery_routes.get(routeId)) ||
      get().deliveryRoutes.find((r) => r.id === routeId);
    if (!existing) return null;

    const updated: DeliveryRoute = {
      ...existing,
      status,
      updated_at: new Date().toISOString(),
    };

    await writeWithOutbox({
      table: db.delivery_routes,
      record: updated,
      tenantId: updated.tenant_id,
      entityType: 'delivery_route',
    });

    set((state) => ({
      deliveryRoutes: state.deliveryRoutes.map((r) => (r.id === routeId ? updated : r)),
    }));
    void useSyncStore.getState().refreshStats();
    return updated;
  },

  updateDeliveryRouteStop: async ({ routeId, stop, decimals = 2 }) => {
    const existing =
      (await db.delivery_routes.get(routeId)) ||
      get().deliveryRoutes.find((r) => r.id === routeId);
    if (!existing) return null;

    const nextStops = existing.stops.map((s) => (s.id === stop.id ? stop : s));
    const totals = recalculateDeliveryRouteTotals(nextStops, decimals);
    const allDone =
      totals.stops.length > 0 &&
      totals.stops.every((s) => s.status !== 'pending');

    const updated: DeliveryRoute = {
      ...existing,
      stops: totals.stops,
      total_loaded_value: totals.total_loaded_value,
      total_delivered_value: totals.total_delivered_value,
      total_returned_value: totals.total_returned_value,
      total_cash_collected: totals.total_cash_collected,
      total_transfer_collected: totals.total_transfer_collected,
      total_credit_delivered: totals.total_credit_delivered,
      status:
        allDone && existing.status !== 'cancelled'
          ? 'completed'
          : existing.status === 'planned' &&
              totals.stops.some((s) => s.status !== 'pending')
            ? 'out_for_delivery'
            : existing.status,
      updated_at: new Date().toISOString(),
    };

    await writeWithOutbox({
      table: db.delivery_routes,
      record: updated,
      tenantId: updated.tenant_id,
      entityType: 'delivery_route',
    });

    set((state) => ({
      deliveryRoutes: state.deliveryRoutes.map((r) => (r.id === routeId ? updated : r)),
    }));
    void useSyncStore.getState().refreshStats();
    return updated;
  },

  settleDeliveryRouteDriver: async ({ routeId, settled }) => {
    const existing =
      (await db.delivery_routes.get(routeId)) ||
      get().deliveryRoutes.find((r) => r.id === routeId);
    if (!existing) return null;

    const nowIso = new Date().toISOString();
    const updated: DeliveryRoute = {
      ...existing,
      driver_settled: settled,
      driver_settled_at: settled ? nowIso : null,
      status: settled && existing.status !== 'cancelled' ? 'completed' : existing.status,
      updated_at: nowIso,
    };

    await writeWithOutbox({
      table: db.delivery_routes,
      record: updated,
      tenantId: updated.tenant_id,
      entityType: 'delivery_route',
    });

    set((state) => ({
      deliveryRoutes: state.deliveryRoutes.map((r) => (r.id === routeId ? updated : r)),
    }));
    void useSyncStore.getState().refreshStats();
    return updated;
  },

  logDeliveryStopReturnsAsWaste: async ({ routeId, stopId, actorName, decimals = 2 }) => {
    const existing =
      (await db.delivery_routes.get(routeId)) ||
      get().deliveryRoutes.find((r) => r.id === routeId);
    if (!existing) {
      return { ok: false, loggedCount: 0, totalWasteCost: 0, error: 'خط التوزيع غير موجود.' };
    }
    const stop = existing.stops.find((s) => s.id === stopId);
    if (!stop) {
      return { ok: false, loggedCount: 0, totalWasteCost: 0, error: 'نقطة التسليم غير موجودة.' };
    }
    if (stop.waste_logged) {
      return { ok: false, loggedCount: 0, totalWasteCost: 0, error: 'تم ترحيل مرتجع هذا المحل للهالك مسبقاً.' };
    }

    const returnItems = (stop.items || []).filter((it) => (Number(it.returned_qty) || 0) > 0);
    if (returnItems.length === 0) {
      return { ok: false, loggedCount: 0, totalWasteCost: 0, error: 'لا توجد كميات مرتجع تالف مسجّلة لهذا المحل.' };
    }

    let totalWasteCost = 0;
    for (const it of returnItems) {
      const unitCost = it.unit_cost > 0 ? it.unit_cost : roundMoney(it.unit_price * 0.55, decimals);
      const log = await get().saveWasteLog({
        tenantId: existing.tenant_id,
        branchId: existing.branch_id,
        kind: 'product',
        item_id: it.product_id,
        item_name: it.name_ar,
        unit: it.unit || 'وحدة',
        qty: it.returned_qty,
        unit_cost: unitCost,
        reason: 'damaged',
        waste_date: existing.route_date,
        actor_name: actorName,
        notes: `مرتجع تالف/بايت من محل «${stop.customer_name}» — خط التوزيع ${existing.route_number} (${existing.driver_name})`,
        deductStock: false,
        decimals,
      });
      totalWasteCost = roundMoney(totalWasteCost + log.total_cost, decimals);
    }

    await get().updateDeliveryRouteStop({
      routeId,
      stop: { ...stop, waste_logged: true },
      decimals,
    });

    return { ok: true, loggedCount: returnItems.length, totalWasteCost };
  },

  deleteDeliveryRoute: async (routeId, tenantId) => {
    await deleteWithOutbox({
      table: db.delivery_routes,
      id: routeId,
      tenantId,
      entityType: 'delivery_route',
    });
    set((state) => ({
      deliveryRoutes: state.deliveryRoutes.filter((r) => r.id !== routeId),
    }));
    void useSyncStore.getState().refreshStats();
  },

  commitStocktake: async ({
    tenantId,
    branchId,
    stocktakeDate,
    items,
    logShortageAsWaste,
    notes = '',
    actorName,
    decimals = 2,
  }) => {
    if (!items || items.length === 0) {
      throw new Error('⚠️ لا توجد مواد خام للجرد.');
    }

    const branchMats = await db.raw_materials
      .where('[tenant_id+branch_id]')
      .equals([tenantId, branchId])
      .toArray();
    const matMap = new Map(branchMats.map((m) => [m.id, { ...m }]));

    const allExisting = await db.stocktakes.where('tenant_id').equals(tenantId).toArray();
    const stocktakeNumber = buildSequentialNumber(
      'STK-',
      allExisting.map((s) => s.stocktake_number),
      1001
    );
    const nowIso = new Date().toISOString();

    let shortageValue = 0;
    let surplusValue = 0;
    let adjustedCount = 0;
    const touchedMats: RawMaterial[] = [];
    const newMovements: StockMovement[] = [];
    const cleanItems: StocktakeItem[] = [];

    for (const it of items) {
      const mat = matMap.get(it.material_id);
      const sysQty = mat ? roundMoney(Number(mat.current_stock) || 0, 3) : roundMoney(it.system_qty, 3);
      const actualQty = roundMoney(Math.max(0, Number(it.actual_qty) || 0), 3);
      const varianceQty = roundMoney(actualQty - sysQty, 3);
      const unitCost = roundMoney(Math.max(0, mat ? Number(mat.unit_cost) || 0 : Number(it.unit_cost) || 0), 4);
      const varianceValue = roundMoney(varianceQty * unitCost, decimals);

      cleanItems.push({
        material_id: it.material_id,
        material_name: mat?.name || it.material_name,
        unit: mat?.unit || it.unit,
        system_qty: sysQty,
        actual_qty: actualQty,
        variance_qty: varianceQty,
        unit_cost: unitCost,
        variance_value: varianceValue,
      });

      if (varianceQty !== 0 && mat) {
        adjustedCount += 1;
        if (varianceQty < 0) {
          shortageValue = roundMoney(shortageValue + Math.abs(varianceValue), decimals);
        } else {
          surplusValue = roundMoney(surplusValue + varianceValue, decimals);
        }
        mat.current_stock = actualQty;
        mat.updated_at = nowIso;
        touchedMats.push(mat);
        newMovements.push({
          id: generateUuidV4(),
          tenant_id: tenantId,
          branch_id: branchId,
          material_id: mat.id,
          material_name: mat.name,
          unit: mat.unit,
          delta_qty: varianceQty,
          balance_after: actualQty,
          reason_type: 'manual_adjust',
          ref_id: stocktakeNumber,
          actor_name: actorName,
          note: `تسوية جرد دوري ${stocktakeNumber} (${varianceQty > 0 ? 'زيادة' : 'عجز'})`,
          created_at: nowIso,
        });
      }
    }

    const record: Stocktake = {
      id: generateUuidV4(),
      client_event_id: generateUuidV4(),
      tenant_id: tenantId,
      branch_id: branchId,
      stocktake_number: stocktakeNumber,
      stocktake_date: stocktakeDate || toLocalDateIso(),
      items: cleanItems,
      shortage_value: shortageValue,
      surplus_value: surplusValue,
      net_variance_value: roundMoney(surplusValue - shortageValue, decimals),
      adjusted_count: adjustedCount,
      waste_logged: Boolean(logShortageAsWaste && shortageValue > 0),
      notes: notes.trim(),
      actor_name: actorName.trim() || 'الإدارة',
      created_at: nowIso,
    };

    await db.transaction(
      'rw',
      [db.stocktakes, db.raw_materials, db.stock_movements, db.sync_outbox],
      async () => {
        await db.stocktakes.put(record);
        if (touchedMats.length > 0) await db.raw_materials.bulkPut(touchedMats);
        if (newMovements.length > 0) await db.stock_movements.bulkPut(newMovements);

        if (!shouldSkipOutboxForTenant(tenantId)) {
          await db.sync_outbox.put({
            client_event_id: record.client_event_id,
            tenant_id: tenantId,
            entity_type: 'stocktake',
            operation: 'upsert',
            payload: record as unknown as Record<string, unknown>,
            status: 'pending',
            retry_count: 0,
            last_error: null,
            next_retry_at: Date.now(),
            created_at: nowIso,
          });
          for (const mv of newMovements) {
            await db.sync_outbox.put({
              client_event_id: mv.id,
              tenant_id: tenantId,
              entity_type: 'stock_movement',
              operation: 'rpc',
              rpc_name: 'apply_raw_material_stock_delta',
              payload: {
                movement_id: mv.id,
                tenant_id: tenantId,
                branch_id: branchId,
                material_id: mv.material_id,
                material_name: mv.material_name,
                unit: mv.unit,
                delta_qty: mv.delta_qty,
                reason_type: mv.reason_type,
                ref_id: mv.ref_id,
                actor_name: mv.actor_name,
                note: mv.note,
                created_at: mv.created_at,
              },
              status: 'pending',
              retry_count: 0,
              last_error: null,
              next_retry_at: Date.now(),
              created_at: nowIso,
            });
          }
        }
      }
    );

    let wasteLoggedCount = 0;
    if (logShortageAsWaste) {
      for (const ci of cleanItems) {
        if (ci.variance_qty < 0) {
          await get().saveWasteLog({
            tenantId,
            branchId,
            kind: 'material',
            item_id: ci.material_id,
            item_name: ci.material_name,
            unit: ci.unit,
            qty: Math.abs(ci.variance_qty),
            unit_cost: ci.unit_cost,
            reason: 'other',
            waste_date: record.stocktake_date,
            actor_name: actorName,
            notes: `عجز جرد مخزني دوري ${stocktakeNumber}`,
            deductStock: false, // Already adjusted via stocktake!
            decimals,
          });
          wasteLoggedCount += 1;
        }
      }
    }

    set((state) => ({
      stocktakes: [record, ...state.stocktakes],
    }));
    if (touchedMats.length > 0) {
      await useCatalogStore.getState().loadCatalog(tenantId, branchId);
    }
    void useSyncStore.getState().refreshStats();
    if (!shouldSkipOutboxForTenant(tenantId)) {
      useSyncStore.getState().scheduleAutoSync();
    }
    return { stocktake: record, wasteLoggedCount };
  },

  deleteStocktake: async (stocktakeId, tenantId) => {
    await deleteWithOutbox({
      table: db.stocktakes,
      id: stocktakeId,
      tenantId,
      entityType: 'stocktake',
    });
    set((state) => ({
      stocktakes: state.stocktakes.filter((s) => s.id !== stocktakeId),
    }));
    void useSyncStore.getState().refreshStats();
  },

  commitStockTransfer: async ({
    tenantId,
    fromBranchId,
    fromBranchName,
    toBranchId,
    toBranchName,
    transferDate,
    items,
    notes = '',
    actorName,
    decimals = 2,
  }) => {
    if (!fromBranchId || !toBranchId || fromBranchId === toBranchId) {
      throw new Error('⚠️ اختر فرعاً مرسلاً وفرعاً مستلماً مختلفَين.');
    }
    const validInputs = items.filter((it) => it.source_material_id && Number(it.qty) > 0);
    if (validInputs.length === 0) {
      throw new Error('⚠️ أضف مادة خام واحدة على الأقل بكمية أكبر من صفر.');
    }

    const [sourceMats, targetMats, allTransfers] = await Promise.all([
      db.raw_materials.where('[tenant_id+branch_id]').equals([tenantId, fromBranchId]).toArray(),
      db.raw_materials.where('[tenant_id+branch_id]').equals([tenantId, toBranchId]).toArray(),
      db.stock_transfers.where('tenant_id').equals(tenantId).toArray(),
    ]);

    const sourceMap = new Map(sourceMats.map((m) => [m.id, { ...m }]));
    const targetMap = new Map(targetMats.map((m) => [m.id, { ...m }]));
    const targetNameMap = new Map<string, string>();
    for (const tm of targetMats) {
      const k = normalizeArabicCoreTokens(tm.name).join(' ') || normalizeArabicTextForMatch(tm.name);
      if (k && !targetNameMap.has(k)) targetNameMap.set(k, tm.id);
    }

    const transferNumber = buildSequentialNumber(
      'TRF-',
      allTransfers.map((t) => t.transfer_number),
      1001
    );
    const nowIso = new Date().toISOString();

    const transferItems: StockTransferItem[] = [];
    const touchedMats = new Map<string, RawMaterial>();
    const newlyCreatedTargetSnaps: RawMaterial[] = [];
    const movements: StockMovement[] = [];
    let totalValue = 0;

    for (const inp of validInputs) {
      const src = sourceMap.get(inp.source_material_id);
      if (!src) continue;
      const qty = roundMoney(Math.max(0.001, Number(inp.qty) || 0), 3);
      const unitCost = roundMoney(Math.max(0, Number(src.unit_cost) || 0), 4);
      const lineValue = roundMoney(qty * unitCost, decimals);
      totalValue = roundMoney(totalValue + lineValue, decimals);

      // Deduct from source branch
      src.current_stock = roundMoney(Math.max(0, (Number(src.current_stock) || 0) - qty), 3);
      src.updated_at = nowIso;
      touchedMats.set(src.id, src);
      movements.push({
        id: generateUuidV4(),
        tenant_id: tenantId,
        branch_id: fromBranchId,
        material_id: src.id,
        material_name: src.name,
        unit: src.unit,
        delta_qty: -qty,
        balance_after: src.current_stock,
        reason_type: 'manual_adjust',
        ref_id: transferNumber,
        actor_name: actorName,
        note: `تحويل مخزني صادر إلى «${toBranchName}» (${transferNumber})`,
        created_at: nowIso,
      });

      // Find or auto-create matching material in target branch
      const normKey =
        normalizeArabicCoreTokens(src.name).join(' ') || normalizeArabicTextForMatch(src.name);
      let targetMatId = normKey ? targetNameMap.get(normKey) : undefined;
      let tgt = targetMatId ? targetMap.get(targetMatId) : undefined;

      if (!tgt) {
        targetMatId = generateUuidV4();
        tgt = {
          id: targetMatId,
          tenant_id: tenantId,
          branch_id: toBranchId,
          name: src.name,
          category: src.category,
          unit: src.unit,
          current_stock: 0,
          min_threshold: src.min_threshold,
          unit_cost: unitCost,
          updated_at: nowIso,
        };
        targetMap.set(targetMatId, tgt);
        if (normKey) targetNameMap.set(normKey, targetMatId);
        // Enqueue target raw_material at stock=0 first so FIFO delta RPC adds +qty without doubling!
        newlyCreatedTargetSnaps.push({ ...tgt });
      }

      const unitFactor = getPurchaseToMaterialUnitFactor(src.unit, tgt.unit);
      const addedQty = roundMoney(qty * unitFactor, 3);
      tgt.current_stock = roundMoney((Number(tgt.current_stock) || 0) + addedQty, 3);
      if (unitCost > 0) tgt.unit_cost = roundMoney(unitCost / unitFactor, 4);
      tgt.updated_at = nowIso;
      touchedMats.set(tgt.id, tgt);

      movements.push({
        id: generateUuidV4(),
        tenant_id: tenantId,
        branch_id: toBranchId,
        material_id: tgt.id,
        material_name: tgt.name,
        unit: tgt.unit,
        delta_qty: addedQty,
        balance_after: tgt.current_stock,
        reason_type: 'manual_adjust',
        ref_id: transferNumber,
        actor_name: actorName,
        note: `تحويل مخزني وارد من «${fromBranchName}» (${transferNumber})`,
        created_at: nowIso,
      });

      transferItems.push({
        source_material_id: src.id,
        target_material_id: tgt.id,
        material_name: src.name,
        category: src.category,
        unit: src.unit,
        qty,
        unit_cost: unitCost,
        line_value: lineValue,
      });
    }

    if (transferItems.length === 0) {
      throw new Error('⚠️ لم يتم العثور على المواد المختارة في الفرع المرسل.');
    }

    const record: StockTransfer = {
      id: generateUuidV4(),
      client_event_id: generateUuidV4(),
      tenant_id: tenantId,
      from_branch_id: fromBranchId,
      to_branch_id: toBranchId,
      from_branch_name: fromBranchName,
      to_branch_name: toBranchName,
      transfer_number: transferNumber,
      transfer_date: transferDate || toLocalDateIso(),
      status: 'completed',
      items: transferItems,
      total_value: totalValue,
      notes: notes.trim(),
      actor_name: actorName.trim() || 'الإدارة',
      created_at: nowIso,
    };

    await db.transaction(
      'rw',
      [db.stock_transfers, db.raw_materials, db.stock_movements, db.sync_outbox],
      async () => {
        await db.stock_transfers.put(record);
        await db.raw_materials.bulkPut(Array.from(touchedMats.values()));
        await db.stock_movements.bulkPut(movements);

        if (!shouldSkipOutboxForTenant(tenantId)) {
          // Strict FIFO: new target raw_materials (at stock=0) BEFORE transfer & stock deltas!
          for (const snap of newlyCreatedTargetSnaps) {
            await db.sync_outbox.put({
              client_event_id: generateUuidV4(),
              tenant_id: tenantId,
              entity_type: 'raw_material',
              operation: 'upsert',
              payload: snap as unknown as Record<string, unknown>,
              status: 'pending',
              retry_count: 0,
              last_error: null,
              next_retry_at: Date.now(),
              created_at: nowIso,
            });
          }

          await db.sync_outbox.put({
            client_event_id: record.client_event_id,
            tenant_id: tenantId,
            entity_type: 'stock_transfer',
            operation: 'upsert',
            payload: record as unknown as Record<string, unknown>,
            status: 'pending',
            retry_count: 0,
            last_error: null,
            next_retry_at: Date.now(),
            created_at: nowIso,
          });

          for (const mv of movements) {
            await db.sync_outbox.put({
              client_event_id: mv.id,
              tenant_id: tenantId,
              entity_type: 'stock_movement',
              operation: 'rpc',
              rpc_name: 'apply_raw_material_stock_delta',
              payload: {
                movement_id: mv.id,
                tenant_id: tenantId,
                branch_id: mv.branch_id,
                material_id: mv.material_id,
                material_name: mv.material_name,
                unit: mv.unit,
                delta_qty: mv.delta_qty,
                reason_type: mv.reason_type,
                ref_id: mv.ref_id,
                actor_name: mv.actor_name,
                note: mv.note,
                created_at: mv.created_at,
              },
              status: 'pending',
              retry_count: 0,
              last_error: null,
              next_retry_at: Date.now(),
              created_at: nowIso,
            });
          }
        }
      }
    );

    set((state) => ({
      stockTransfers: [record, ...state.stockTransfers],
    }));
    await useCatalogStore.getState().loadCatalog(tenantId, fromBranchId);
    void useSyncStore.getState().refreshStats();
    if (!shouldSkipOutboxForTenant(tenantId)) {
      useSyncStore.getState().scheduleAutoSync();
    }
    return record;
  },

  savePayrollEntry: async ({
    id,
    tenantId,
    branchId,
    staff_id = null,
    employee_name,
    employee_role = '',
    employee_phone = '',
    entry_type,
    payroll_month,
    entry_date,
    amount,
    payment_method = 'cash',
    notes = '',
    actor_name,
    postToExpenses = false,
    decimals = 2,
  }) => {
    const cleanName = employee_name.trim();
    if (!cleanName) throw new Error('⚠️ أدخل اسم الموظف أو المعلم.');
    const cleanAmount = roundMoney(Math.max(0, Number.isFinite(amount) ? amount : 0), decimals);
    if (entry_type !== 'base_salary' && cleanAmount <= 0) {
      throw new Error('⚠️ أدخل مبلغاً صحيحاً أكبر من صفر.');
    }

    const existing = id
      ? (await db.staff_payroll_entries.get(id)) || get().payrollEntries.find((p) => p.id === id)
      : undefined;

    let linkedExpenseId: string | null = existing?.linked_expense_id ?? null;
    if (postToExpenses && !linkedExpenseId && cleanAmount > 0) {
      const expTitle =
        entry_type === 'salary_payout'
          ? `صرف راتب شهر ${payroll_month} — ${cleanName}`
          : entry_type === 'advance'
            ? `سلفة موظف (${payroll_month}) — ${cleanName}`
            : `مكافأة موظف (${payroll_month}) — ${cleanName}`;
      const createdExp = await get().saveExpense({
        tenantId,
        branchId,
        title: expTitle,
        category: 'رواتب وأجور',
        cost_type: 'fixed',
        amount: cleanAmount,
        expense_date: entry_date || toLocalDateIso(),
        notes: notes.trim() || `مُرحّل تلقائياً من مسيّر الرواتب (${payroll_month})`,
        decimals,
      });
      linkedExpenseId = createdExp.id;
    }

    const nowIso = new Date().toISOString();
    const record: StaffPayrollEntry = {
      id: existing?.id || id || generateUuidV4(),
      // A caller-chosen id is reused here so two devices posting the same row merge instead of clashing
      client_event_id: existing?.client_event_id || id || generateUuidV4(),
      tenant_id: tenantId,
      branch_id: branchId,
      staff_id: staff_id || null,
      employee_name: cleanName,
      employee_role: employee_role.trim() || 'معلم حلويات / عامل',
      employee_phone: employee_phone.trim(),
      entry_type,
      payroll_month: payroll_month || (entry_date || toLocalDateIso()).slice(0, 7),
      entry_date: entry_date || toLocalDateIso(),
      amount: cleanAmount,
      payment_method,
      linked_expense_id: linkedExpenseId,
      notes: notes.trim(),
      actor_name: actor_name.trim() || 'الإدارة',
      created_at: existing?.created_at || nowIso,
    };

    await writeWithOutbox({
      table: db.staff_payroll_entries,
      record,
      tenantId,
      entityType: 'staff_payroll_entry',
    });

    set((state) => {
      const exists = state.payrollEntries.some((p) => p.id === record.id);
      const next = exists
        ? state.payrollEntries.map((p) => (p.id === record.id ? record : p))
        : [record, ...state.payrollEntries];
      next.sort(
        (a, b) =>
          b.entry_date.localeCompare(a.entry_date) || b.created_at.localeCompare(a.created_at)
      );
      return { payrollEntries: next };
    });
    void useSyncStore.getState().refreshStats();
    return record;
  },

  deletePayrollEntry: async (entryId, tenantId) => {
    await deleteWithOutbox({
      table: db.staff_payroll_entries,
      id: entryId,
      tenantId,
      entityType: 'staff_payroll_entry',
    });
    set((state) => ({
      payrollEntries: state.payrollEntries.filter((p) => p.id !== entryId),
    }));
    void useSyncStore.getState().refreshStats();
  },

  saveTrayCustody: async ({
    id,
    tenantId,
    branchId,
    customer_id = null,
    customer_name,
    customer_phone = '',
    tray_type,
    qty_out,
    deposit_amount = 0,
    issue_date,
    expected_return_date = null,
    notes = '',
    actor_name,
    decimals = 2,
  }) => {
    if (!customer_name.trim()) throw new Error('⚠️ أدخل اسم العميل أو المحل.');
    if (!tray_type.trim()) throw new Error('⚠️ حدّد نوع الصينية أو الحافظة.');
    const safeOut = Math.max(1, Math.floor(Number(qty_out) || 0));

    const existing = id
      ? (await db.tray_custodies.get(id)) || get().trayCustodies.find((t) => t.id === id)
      : undefined;

    let custodyNumber = existing?.custody_number;
    if (!custodyNumber) {
      const allExisting = await db.tray_custodies.where('tenant_id').equals(tenantId).toArray();
      custodyNumber = buildSequentialNumber(
        'TRY-',
        allExisting.map((t) => t.custody_number),
        1001
      );
    }

    const qtyReturned = existing ? Math.min(safeOut, existing.qty_returned) : 0;
    const status: TrayCustodyStatus =
      existing?.status === 'lost'
        ? 'lost'
        : qtyReturned >= safeOut
          ? 'returned'
          : qtyReturned > 0
            ? 'partial'
            : 'open';

    const nowIso = new Date().toISOString();
    const record: TrayCustody = {
      id: existing?.id || id || generateUuidV4(),
      client_event_id: existing?.client_event_id || generateUuidV4(),
      tenant_id: tenantId,
      branch_id: branchId,
      custody_number: custodyNumber,
      customer_id: customer_id || null,
      customer_name: customer_name.trim(),
      customer_phone: customer_phone.trim(),
      tray_type: tray_type.trim(),
      qty_out: safeOut,
      qty_returned: qtyReturned,
      deposit_amount: roundMoney(Math.max(0, Number(deposit_amount) || 0), decimals),
      deposit_refunded: existing?.deposit_refunded ?? false,
      issue_date: issue_date || toLocalDateIso(),
      expected_return_date: expected_return_date || null,
      returned_at: existing?.returned_at ?? null,
      status,
      notes: notes.trim(),
      actor_name: actor_name.trim() || 'الإدارة',
      created_at: existing?.created_at || nowIso,
      updated_at: nowIso,
    };

    await writeWithOutbox({
      table: db.tray_custodies,
      record,
      tenantId,
      entityType: 'tray_custody',
    });

    set((state) => {
      const exists = state.trayCustodies.some((t) => t.id === record.id);
      const next = exists
        ? state.trayCustodies.map((t) => (t.id === record.id ? record : t))
        : [record, ...state.trayCustodies];
      next.sort(
        (a, b) =>
          b.issue_date.localeCompare(a.issue_date) || b.created_at.localeCompare(a.created_at)
      );
      return { trayCustodies: next };
    });
    void useSyncStore.getState().refreshStats();
    return record;
  },

  recordTrayReturn: async ({
    custodyId,
    returnedQtyDelta,
    refundDeposit = false,
    markLost = false,
    note,
  }) => {
    const existing =
      (await db.tray_custodies.get(custodyId)) ||
      get().trayCustodies.find((t) => t.id === custodyId);
    if (!existing) return null;

    const nowIso = new Date().toISOString();
    const nextReturned = markLost
      ? existing.qty_returned
      : Math.min(existing.qty_out, existing.qty_returned + Math.max(0, Math.floor(returnedQtyDelta)));
    const nextStatus: TrayCustodyStatus = markLost
      ? 'lost'
      : nextReturned >= existing.qty_out
        ? 'returned'
        : nextReturned > 0
          ? 'partial'
          : 'open';

    const updated: TrayCustody = {
      ...existing,
      qty_returned: nextReturned,
      status: nextStatus,
      deposit_refunded: refundDeposit ? true : existing.deposit_refunded,
      returned_at: nextStatus === 'returned' ? nowIso : existing.returned_at,
      notes: note?.trim()
        ? existing.notes
          ? `${existing.notes} | ${note.trim()}`
          : note.trim()
        : existing.notes,
      updated_at: nowIso,
    };

    await writeWithOutbox({
      table: db.tray_custodies,
      record: updated,
      tenantId: updated.tenant_id,
      entityType: 'tray_custody',
    });

    set((state) => ({
      trayCustodies: state.trayCustodies.map((t) => (t.id === custodyId ? updated : t)),
    }));
    void useSyncStore.getState().refreshStats();
    return updated;
  },

  deleteTrayCustody: async (custodyId, tenantId) => {
    await deleteWithOutbox({
      table: db.tray_custodies,
      id: custodyId,
      tenantId,
      entityType: 'tray_custody',
    });
    set((state) => ({
      trayCustodies: state.trayCustodies.filter((t) => t.id !== custodyId),
    }));
    void useSyncStore.getState().refreshStats();
  },
}));
