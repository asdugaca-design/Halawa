import { ZATCA_GENESIS_PIH } from '../contracts/constants';
import { dailyClosingId } from './dailyClose';
import type {
  AttendanceRecord,
  Category,
  Coupon,
  CreditNote,
  Customer,
  CustomerPayment,
  DailyClosing,
  DeliveryRoute,
  Expense,
  Feedback,
  InventoryBatch,
  KdsTicket,
  Order,
  PreOrder,
  Product,
  ProductRecipe,
  ProductionBatch,
  Purchase,
  Quotation,
  RawMaterial,
  Shift,
  StaffPayrollEntry,
  StockMovement,
  Stocktake,
  StockTransfer,
  Supplier,
  Tenant,
  TrayCustody,
  WasteLog,
} from '../contracts/types';
import { db } from '../db/dexie';
import { generateUuidV4 } from './crypto';
import { toLocalDateIso } from './formatters';
import { resetDeviceChain } from './invoiceSeries';
import { calculateTaxBreakdown, getCurrencyInfo, roundMoney } from './mathEngine';

export interface TenantBackupBundle {
  type: 'nuzum_single_tenant_backup_v2';
  exportedAt: string;
  tenant: Tenant;
  categories: Category[];
  products: Product[];
  raw_materials: RawMaterial[];
  inventory_batches?: InventoryBatch[];
  product_recipes: ProductRecipe[];
  stock_movements: StockMovement[];
  shifts: Shift[];
  orders: Order[];
  credit_notes: CreditNote[];
  coupons: Coupon[];
  customers: Customer[];
  customer_payments?: CustomerPayment[];
  suppliers: Supplier[];
  purchases: Purchase[];
  expenses: Expense[];
  waste_logs?: WasteLog[];
  production_batches?: ProductionBatch[];
  pre_orders?: PreOrder[];
  quotations?: Quotation[];
  delivery_routes?: DeliveryRoute[];
  stocktakes?: Stocktake[];
  stock_transfers?: StockTransfer[];
  staff_payroll_entries?: StaffPayrollEntry[];
  tray_custodies?: TrayCustody[];
  daily_closings?: DailyClosing[];
  staff_attendance?: AttendanceRecord[];
  feedbacks: Feedback[];
}

const BACKUP_TS_PREFIX = 'nuzum_last_backup_at_';
const BACKUP_DISMISS_PREFIX = 'nuzum_backup_dismiss_';

export function shouldShowBackupReminder(tenantId: string, ordersCount: number): boolean {
  if (!tenantId || ordersCount < 5) return false;
  try {
    const todayKey = toLocalDateIso();
    if (localStorage.getItem(`${BACKUP_DISMISS_PREFIX}${tenantId}`) === todayKey) {
      return false;
    }
    const lastRaw = localStorage.getItem(`${BACKUP_TS_PREFIX}${tenantId}`);
    if (!lastRaw) return true;
    const lastTs = Number(lastRaw);
    if (Number.isNaN(lastTs)) return true;
    return Date.now() - lastTs > 7 * 86400 * 1000;
  } catch {
    return false;
  }
}

export function dismissBackupReminderToday(tenantId: string): void {
  try {
    const todayKey = toLocalDateIso();
    localStorage.setItem(`${BACKUP_DISMISS_PREFIX}${tenantId}`, todayKey);
  } catch {
    // Ignore
  }
}

export function markBackupSaved(tenantId: string): void {
  try {
    localStorage.setItem(`${BACKUP_TS_PREFIX}${tenantId}`, String(Date.now()));
  } catch {
    // Ignore
  }
}

export async function buildTenantBackupBundle(tenant: Tenant): Promise<TenantBackupBundle> {
  const tid = tenant.id;
  const {
    freshTenant,
    categories,
    products,
    raw_materials,
    inventory_batches,
    product_recipes,
    stock_movements,
    shifts,
    orders,
    credit_notes,
    coupons,
    customers,
    customer_payments,
    suppliers,
    purchases,
    expenses,
    waste_logs,
    production_batches,
    pre_orders,
    quotations,
    delivery_routes,
    stocktakes,
    stock_transfers,
    staff_payroll_entries,
    tray_custodies,
    daily_closings,
    staff_attendance,
    feedbacks,
  } = await db.transaction(
    'r',
    [
      db.tenants,
      db.categories,
      db.products,
      db.raw_materials,
      db.inventory_batches,
      db.product_recipes,
      db.stock_movements,
      db.shifts,
      db.orders,
      db.credit_notes,
      db.coupons,
      db.customers,
      db.customer_payments,
      db.suppliers,
      db.purchases,
      db.expenses,
      db.waste_logs,
      db.production_batches,
      db.pre_orders,
      db.quotations,
      db.delivery_routes,
      db.stocktakes,
      db.stock_transfers,
      db.staff_payroll_entries,
      db.tray_custodies,
      db.daily_closings,
      db.staff_attendance,
      db.feedbacks,
    ],
    async () => {
      const [
        tRow,
        cats,
        prods,
        mats,
        batches,
        recs,
        movs,
        shfs,
        ords,
        cns,
        cps,
        custs,
        custPays,
        sups,
        purs,
        exps,
        wastes,
        prodBatches,
        preOrds,
        quotes,
        routes,
        stkTakes,
        stkTransfers,
        payrollEntries,
        trays,
        closings,
        attendance,
        fbs,
      ] = await Promise.all([
        db.tenants.get(tid),
        db.categories.where('tenant_id').equals(tid).toArray(),
        db.products.where('tenant_id').equals(tid).toArray(),
        db.raw_materials.where('tenant_id').equals(tid).toArray(),
        db.inventory_batches.where('tenant_id').equals(tid).toArray(),
        db.product_recipes.where('tenant_id').equals(tid).toArray(),
        db.stock_movements.where('tenant_id').equals(tid).toArray(),
        db.shifts.where('tenant_id').equals(tid).toArray(),
        db.orders.where('tenant_id').equals(tid).toArray(),
        db.credit_notes.where('tenant_id').equals(tid).toArray(),
        db.coupons.where('tenant_id').equals(tid).toArray(),
        db.customers.where('tenant_id').equals(tid).toArray(),
        db.customer_payments.where('tenant_id').equals(tid).toArray(),
        db.suppliers.where('tenant_id').equals(tid).toArray(),
        db.purchases.where('tenant_id').equals(tid).toArray(),
        db.expenses.where('tenant_id').equals(tid).toArray(),
        db.waste_logs.where('tenant_id').equals(tid).toArray(),
        db.production_batches.where('tenant_id').equals(tid).toArray(),
        db.pre_orders.where('tenant_id').equals(tid).toArray(),
        db.quotations.where('tenant_id').equals(tid).toArray(),
        db.delivery_routes.where('tenant_id').equals(tid).toArray(),
        db.stocktakes.where('tenant_id').equals(tid).toArray(),
        db.stock_transfers.where('tenant_id').equals(tid).toArray(),
        db.staff_payroll_entries.where('tenant_id').equals(tid).toArray(),
        db.tray_custodies.where('tenant_id').equals(tid).toArray(),
        db.daily_closings.where('tenant_id').equals(tid).toArray(),
        db.staff_attendance.where('tenant_id').equals(tid).toArray(),
        db.feedbacks.where('tenant_id').equals(tid).toArray(),
      ]);
      return {
        freshTenant: tRow || tenant,
        categories: cats,
        products: prods,
        raw_materials: mats,
        inventory_batches: batches,
        product_recipes: recs,
        stock_movements: movs,
        shifts: shfs,
        orders: ords,
        credit_notes: cns,
        coupons: cps,
        customers: custs,
        customer_payments: custPays,
        suppliers: sups,
        purchases: purs,
        expenses: exps,
        waste_logs: wastes,
        production_batches: prodBatches,
        pre_orders: preOrds,
        quotations: quotes,
        delivery_routes: routes,
        stocktakes: stkTakes,
        stock_transfers: stkTransfers,
        staff_payroll_entries: payrollEntries,
        tray_custodies: trays,
        daily_closings: closings,
        staff_attendance: attendance,
        feedbacks: fbs,
      };
    }
  );

  return {
    type: 'nuzum_single_tenant_backup_v2',
    exportedAt: new Date().toISOString(),
    tenant: freshTenant,
    categories,
    products,
    raw_materials,
    inventory_batches,
    product_recipes,
    stock_movements,
    shifts,
    orders,
    credit_notes,
    coupons,
    customers,
    customer_payments,
    suppliers,
    purchases,
    expenses,
    waste_logs,
    production_batches,
    pre_orders,
    quotations,
    delivery_routes,
    stocktakes,
    stock_transfers,
    staff_payroll_entries,
    tray_custodies,
    daily_closings,
    staff_attendance,
    feedbacks,
  };
}

export async function exportTenantBackupJson(tenant: Tenant, fileName?: string): Promise<void> {
  const bundle = await buildTenantBackupBundle(tenant);
  const blob = new Blob([JSON.stringify(bundle, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName || `${tenant.slug}-pos-backup-${toLocalDateIso()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  markBackupSaved(tenant.id);
}

export function parseTenantBackupJson(rawText: string): {
  ok: boolean;
  bundle?: TenantBackupBundle;
  summary?: { products: number; orders: number; purchases: number; suppliers: number };
  error?: string;
} {
  try {
    const parsed = JSON.parse(rawText) as Partial<TenantBackupBundle> & {
      schemaVersion?: number;
      data?: Record<string, unknown>;
    };
    const isPlainObjArray = (val: unknown): boolean =>
      Array.isArray(val) && val.every((x) => x !== null && typeof x === 'object' && !Array.isArray(x));
    const optionalCollectionKeys = [
      'categories',
      'raw_materials',
      'product_recipes',
      'stock_movements',
      'shifts',
      'credit_notes',
      'coupons',
      'customers',
      'suppliers',
      'purchases',
      'expenses',
      'feedbacks',
    ] as const;

    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.type === 'nuzum_single_tenant_backup_v2' &&
      isPlainObjArray(parsed.products) &&
      isPlainObjArray(parsed.orders)
    ) {
      for (const k of optionalCollectionKeys) {
        const val = (parsed as Record<string, unknown>)[k];
        if (val !== undefined && !isPlainObjArray(val)) {
          return { ok: false, error: `⚠️ بنية الحقل (${k}) في ملف النسخة الاحتياطية غير صالحة.` };
        }
      }
      // Validate essential IDs, array items, and finite numeric fields to prevent corrupted restores
      const allRowChecks: Array<{ key: string; rows: Array<Record<string, unknown>> }> = [
        { key: 'products', rows: parsed.products as unknown as Array<Record<string, unknown>> },
        { key: 'orders', rows: parsed.orders as unknown as Array<Record<string, unknown>> },
        ...optionalCollectionKeys.map((k) => ({
          key: k,
          rows: ((parsed as Record<string, unknown>)[k] as Array<Record<string, unknown>> | undefined) || [],
        })),
      ];
      for (const { key, rows } of allRowChecks) {
        for (const row of rows) {
          if (typeof row.id !== 'string' || !row.id.trim()) {
            return { ok: false, error: `⚠️ يوجد سجل بدون معرّف صالح داخل (${key}).` };
          }
          if ((key === 'orders' || key === 'credit_notes' || key === 'purchases') && !Array.isArray(row.items)) {
            return { ok: false, error: `⚠️ حقل العناصر (items) تالف داخل (${key}).` };
          }
          for (const numField of ['price', 'cost', 'total', 'subtotal', 'vat_amount', 'amount']) {
            if (row[numField] !== undefined && row[numField] !== null && !Number.isFinite(Number(row[numField]))) {
              return { ok: false, error: `⚠️ قيمة رقمية غير صالحة (${numField}) داخل (${key}).` };
            }
          }
        }
      }
      return {
        ok: true,
        bundle: {
          ...(parsed as TenantBackupBundle),
          categories: parsed.categories || [],
          raw_materials: parsed.raw_materials || [],
          product_recipes: parsed.product_recipes || [],
          stock_movements: parsed.stock_movements || [],
          shifts: parsed.shifts || [],
          credit_notes: parsed.credit_notes || [],
          coupons: parsed.coupons || [],
          customers: parsed.customers || [],
          suppliers: parsed.suppliers || [],
          purchases: parsed.purchases || [],
          expenses: parsed.expenses || [],
          feedbacks: parsed.feedbacks || [],
        },
        summary: {
          products: parsed.products!.length,
          orders: parsed.orders!.length,
          purchases: Array.isArray(parsed.purchases) ? parsed.purchases.length : 0,
          suppliers: Array.isArray(parsed.suppliers) ? parsed.suppliers.length : 0,
        },
      };
    }
    return { ok: false, error: '⚠️ ملف النسخة الاحتياطية غير صالح أو لا يطابق صيغة المنشأة.' };
  } catch {
    return { ok: false, error: '⚠️ تعذر قراءة الملف: تأكد من اختيار ملف JSON سليم.' };
  }
}

export async function restoreTenantBackupBundle(
  targetTenant: Tenant,
  bundle: TenantBackupBundle
): Promise<void> {
  const tid = targetTenant.id;
  // Inspect ALL 14 collections so a mixed-tenant backup can never hijack another tenant's rows
  const allBundleRows: Array<{ tenant_id?: string | null }> = [
    ...(bundle.categories || []),
    ...(bundle.products || []),
    ...(bundle.raw_materials || []),
    ...(bundle.product_recipes || []),
    ...(bundle.stock_movements || []),
    ...(bundle.shifts || []),
    ...(bundle.orders || []),
    ...(bundle.credit_notes || []),
    ...(bundle.coupons || []),
    ...(bundle.customers || []),
    ...(bundle.suppliers || []),
    ...(bundle.purchases || []),
    ...(bundle.expenses || []),
    ...(bundle.feedbacks || []),
  ];
  const anyRowTenantMismatch = allBundleRows.some((r) => Boolean(r && r.tenant_id && r.tenant_id !== tid));

  // Also check if any ID / client_event_id already belongs to ANOTHER tenant across ALL 14 tables in shared IndexedDB
  const [
    otherOrders,
    otherCreditNotes,
    otherPurchases,
    otherExpenses,
    otherProducts,
    otherCategories,
    otherRawMaterials,
    otherRecipes,
    otherStockMovements,
    otherShifts,
    otherCoupons,
    otherCustomers,
    otherSuppliers,
    otherFeedbacks,
  ] = await Promise.all([
    db.orders.where('tenant_id').notEqual(tid).toArray(),
    db.credit_notes.where('tenant_id').notEqual(tid).toArray(),
    db.purchases.where('tenant_id').notEqual(tid).toArray(),
    db.expenses.where('tenant_id').notEqual(tid).toArray(),
    db.products.where('tenant_id').notEqual(tid).toArray(),
    db.categories.where('tenant_id').notEqual(tid).toArray(),
    db.raw_materials.where('tenant_id').notEqual(tid).toArray(),
    db.product_recipes.where('tenant_id').notEqual(tid).toArray(),
    db.stock_movements.where('tenant_id').notEqual(tid).toArray(),
    db.shifts.where('tenant_id').notEqual(tid).toArray(),
    db.coupons.where('tenant_id').notEqual(tid).toArray(),
    db.customers.where('tenant_id').notEqual(tid).toArray(),
    db.suppliers.where('tenant_id').notEqual(tid).toArray(),
    db.feedbacks.where('tenant_id').notEqual(tid).toArray(),
  ]);
  const foreignPks = new Set<string>([
    ...otherOrders.map((r) => r.id),
    ...otherCreditNotes.map((r) => r.id),
    ...otherPurchases.map((r) => r.id),
    ...otherExpenses.map((r) => r.id),
    ...otherProducts.map((r) => r.id),
    ...otherCategories.map((r) => r.id),
    ...otherRawMaterials.map((r) => r.id),
    ...otherRecipes.map((r) => r.id),
    ...otherStockMovements.map((r) => r.id),
    ...otherShifts.map((r) => r.id),
    ...otherCoupons.map((r) => r.id),
    ...otherCustomers.map((r) => r.id),
    ...otherSuppliers.map((r) => r.id),
    ...otherFeedbacks.map((r) => r.id),
  ]);
  const foreignEventIds = new Set<string>([
    ...otherOrders.map((r) => r.client_event_id),
    ...otherCreditNotes.map((r) => r.client_event_id),
    ...otherPurchases.map((r) => r.client_event_id),
    ...otherExpenses.map((r) => r.client_event_id),
  ]);

  const anyForeignCollision =
    allBundleRows.some((r) => {
      const rec = r as { id?: string; client_event_id?: string };
      return Boolean(
        (rec.id && foreignPks.has(rec.id)) ||
          (rec.client_event_id && foreignEventIds.has(rec.client_event_id))
      );
    });
  const crossTenant = !bundle.tenant?.id || bundle.tenant.id !== tid || anyRowTenantMismatch || anyForeignCollision;

  const targetBranches = await db.branches.where('tenant_id').equals(tid).toArray();
  const validBranchIds = new Set(targetBranches.map((b) => b.id));
  const fallbackBranchId =
    (targetTenant.active_branch_id && validBranchIds.has(targetTenant.active_branch_id)
      ? targetTenant.active_branch_id
      : targetBranches.find((b) => b.is_main)?.id || targetBranches[0]?.id) ||
    targetTenant.active_branch_id ||
    '';

  const idMap = new Map<string, string>();
  const usedEventIds = new Set<string>(foreignEventIds);
  const mapId = (oldId: string | null | undefined): string => {
    if (!oldId) return generateUuidV4();
    if (!crossTenant && !foreignPks.has(oldId)) return oldId;
    const existing = idMap.get(oldId);
    if (existing) return existing;
    const next = generateUuidV4();
    idMap.set(oldId, next);
    return next;
  };
  const mapExistingOptionalId = (oldId: string | null | undefined, knownIds: Set<string>): string | null => {
    if (!oldId) return null;
    if (!crossTenant) return knownIds.has(oldId) ? oldId : null;
    return idMap.get(oldId) ?? null;
  };
  const mapBranch = (oldBranchId: string | null | undefined): string => {
    if (!crossTenant && oldBranchId && validBranchIds.has(oldBranchId)) return oldBranchId;
    return fallbackBranchId;
  };
  const mapClientEvent = (oldEvt: string | undefined): string => {
    if (!crossTenant && oldEvt && !usedEventIds.has(oldEvt)) {
      usedEventIds.add(oldEvt);
      return oldEvt;
    }
    const fresh = generateUuidV4();
    usedEventIds.add(fresh);
    return fresh;
  };

  const categories: Category[] = (bundle.categories || []).map((c) => ({
    ...c,
    id: mapId(c.id),
    tenant_id: tid,
  }));
  const products: Product[] = (bundle.products || []).map((p) => ({
    ...p,
    id: mapId(p.id),
    tenant_id: tid,
    category_id: mapId(p.category_id),
    ...(p.box_config
      ? {
          box_config: {
            components: (p.box_config.components || []).map((c) => ({ ...c, product_id: mapId(c.product_id) })),
            packaging: (p.box_config.packaging || []).map((k) => ({ ...k, material_id: mapId(k.material_id) })),
          },
        }
      : {}),
  }));
  const rawMaterials: RawMaterial[] = (bundle.raw_materials || []).map((m) => ({
    ...m,
    id: mapId(m.id),
    tenant_id: tid,
    branch_id: mapBranch(m.branch_id),
  }));
  const inventoryBatches: InventoryBatch[] = (bundle.inventory_batches || []).map((b) => ({
    ...b,
    id: mapId(b.id),
    tenant_id: tid,
    branch_id: mapBranch(b.branch_id),
    material_id: mapId(b.material_id),
  }));
  const productRecipes: ProductRecipe[] = (bundle.product_recipes || []).map((r) => ({
    ...r,
    id: mapId(r.id),
    tenant_id: tid,
    product_id: mapId(r.product_id),
    material_id: mapId(r.material_id),
  }));
  const stockMovements: StockMovement[] = (bundle.stock_movements || []).map((sm) => ({
    ...sm,
    id: mapId(sm.id),
    tenant_id: tid,
    branch_id: mapBranch(sm.branch_id),
    material_id: mapId(sm.material_id),
  }));
  const shifts: Shift[] = (bundle.shifts || []).map((s) => ({
    ...s,
    id: mapId(s.id),
    tenant_id: tid,
    branch_id: mapBranch(s.branch_id),
    opened_by_staff_id: crossTenant ? '' : s.opened_by_staff_id,
    closed_by_staff_id: crossTenant ? null : s.closed_by_staff_id,
  }));
  const knownShiftIds = new Set(shifts.map((s) => s.id));
  const orders: Order[] = (bundle.orders || []).map((o) => ({
    ...o,
    id: mapId(o.id),
    client_event_id: mapClientEvent(o.client_event_id),
    tenant_id: tid,
    branch_id: mapBranch(o.branch_id),
    shift_id: mapExistingOptionalId(o.shift_id, knownShiftIds),
    cashier_staff_id: crossTenant ? '' : o.cashier_staff_id,
    ...(crossTenant
      ? {
          zatca_icv: null,
          zatca_uuid: null,
          zatca_pih: null,
          zatca_hash: null,
          zatca_xml: null,
          zatca_status: 'pending_report' as const,
        }
      : {}),
    items: (o.items || []).map((it) => {
      const nextProdId = mapId(it.product_id);
      const nextCartKey =
        it.cart_key && it.product_id && nextProdId !== it.product_id && it.cart_key.startsWith(it.product_id)
          ? `${nextProdId}${it.cart_key.slice(it.product_id.length)}`
          : it.cart_key;
      return {
        ...it,
        product_id: nextProdId,
        cart_key: nextCartKey,
      };
    }),
  }));
  const creditNotes: CreditNote[] = (bundle.credit_notes || []).map((cn) => ({
    ...cn,
    id: mapId(cn.id),
    client_event_id: mapClientEvent(cn.client_event_id),
    tenant_id: tid,
    branch_id: mapBranch(cn.branch_id),
    shift_id: mapExistingOptionalId(cn.shift_id, knownShiftIds),
    original_order_id: mapId(cn.original_order_id),
    actor_staff_id: crossTenant ? '' : cn.actor_staff_id,
    ...(crossTenant
      ? {
          zatca_icv: null,
          zatca_uuid: null,
          zatca_pih: null,
          zatca_hash: null,
          zatca_xml: null,
          zatca_status: 'pending_report' as const,
        }
      : {}),
    items: (cn.items || []).map((it) => {
      const nextProdId = mapId(it.product_id);
      const nextItemKey =
        it.item_key && it.product_id && nextProdId !== it.product_id && it.item_key.startsWith(it.product_id)
          ? `${nextProdId}${it.item_key.slice(it.product_id.length)}`
          : it.item_key;
      return {
        ...it,
        product_id: nextProdId,
        item_key: nextItemKey,
      };
    }),
  }));
  const coupons: Coupon[] = (bundle.coupons || []).map((cp) => ({
    ...cp,
    id: mapId(cp.id),
    tenant_id: tid,
  }));
  const customers: Customer[] = (bundle.customers || []).map((cu) => ({
    ...cu,
    id: mapId(cu.id),
    tenant_id: tid,
  }));
  const knownCustomerIds = new Set(customers.map((c) => c.id));
  const customerPayments: CustomerPayment[] = (bundle.customer_payments || []).map((cp) => ({
    ...cp,
    id: mapId(cp.id),
    client_event_id: mapClientEvent(cp.client_event_id),
    tenant_id: tid,
    branch_id: mapBranch(cp.branch_id),
    shift_id: mapExistingOptionalId(cp.shift_id, knownShiftIds),
    customer_id: mapExistingOptionalId(cp.customer_id, knownCustomerIds) || mapId(cp.customer_id),
  }));
  const suppliers: Supplier[] = (bundle.suppliers || []).map((sup) => ({
    ...sup,
    id: mapId(sup.id),
    tenant_id: tid,
  }));
  const knownSupplierIds = new Set(suppliers.map((s) => s.id));
  const knownMaterialIds = new Set(rawMaterials.map((m) => m.id));
  const knownProductIds = new Set(products.map((p) => p.id));
  const purchases: Purchase[] = (bundle.purchases || []).map((pu) => ({
    ...pu,
    id: mapId(pu.id),
    client_event_id: mapClientEvent(pu.client_event_id),
    tenant_id: tid,
    branch_id: mapBranch(pu.branch_id),
    supplier_id: mapExistingOptionalId(pu.supplier_id, knownSupplierIds),
    items: (pu.items || []).map((it) => ({
      ...it,
      linked_material_id: mapExistingOptionalId(it.linked_material_id, knownMaterialIds),
      linked_product_id: mapExistingOptionalId(it.linked_product_id, knownProductIds),
    })),
  }));
  const expenses: Expense[] = (bundle.expenses || []).map((ex) => ({
    ...ex,
    id: mapId(ex.id),
    client_event_id: mapClientEvent(ex.client_event_id),
    tenant_id: tid,
    branch_id: mapBranch(ex.branch_id),
  }));
  const wasteLogs: WasteLog[] = (bundle.waste_logs || []).map((w) => ({
    ...w,
    id: mapId(w.id),
    client_event_id: mapClientEvent(w.client_event_id),
    tenant_id: tid,
    branch_id: mapBranch(w.branch_id),
    item_id: w.item_id ? mapId(w.item_id) : null,
  }));
  const productionBatches: ProductionBatch[] = (bundle.production_batches || []).map((pb) => ({
    ...pb,
    id: mapId(pb.id),
    client_event_id: mapClientEvent(pb.client_event_id),
    tenant_id: tid,
    branch_id: mapBranch(pb.branch_id),
    product_id: pb.product_id ? mapId(pb.product_id) : null,
  }));
  const preOrders: PreOrder[] = (bundle.pre_orders || []).map((po) => ({
    ...po,
    id: mapId(po.id),
    client_event_id: mapClientEvent(po.client_event_id),
    tenant_id: tid,
    branch_id: mapBranch(po.branch_id),
    customer_id: po.customer_id ? mapId(po.customer_id) : null,
    settled_order_id: po.settled_order_id ? mapId(po.settled_order_id) : null,
  }));
  const quotations: Quotation[] = (bundle.quotations || []).map((q) => ({
    ...q,
    id: mapId(q.id),
    client_event_id: mapClientEvent(q.client_event_id),
    tenant_id: tid,
    branch_id: mapBranch(q.branch_id),
    customer_id: q.customer_id ? mapId(q.customer_id) : null,
    converted_order_id: q.converted_order_id ? mapId(q.converted_order_id) : null,
    converted_pre_order_id: q.converted_pre_order_id ? mapId(q.converted_pre_order_id) : null,
  }));
  const deliveryRoutes: DeliveryRoute[] = (bundle.delivery_routes || []).map((r) => ({
    ...r,
    id: mapId(r.id),
    client_event_id: mapClientEvent(r.client_event_id),
    tenant_id: tid,
    branch_id: mapBranch(r.branch_id),
  }));
  const stocktakes: Stocktake[] = (bundle.stocktakes || []).map((st) => ({
    ...st,
    id: mapId(st.id),
    client_event_id: mapClientEvent(st.client_event_id),
    tenant_id: tid,
    branch_id: mapBranch(st.branch_id),
  }));
  const stockTransfers: StockTransfer[] = (bundle.stock_transfers || []).map((tr) => ({
    ...tr,
    id: mapId(tr.id),
    client_event_id: mapClientEvent(tr.client_event_id),
    tenant_id: tid,
    from_branch_id: mapBranch(tr.from_branch_id),
    to_branch_id: mapBranch(tr.to_branch_id),
  }));
  const staffPayrollEntries: StaffPayrollEntry[] = (bundle.staff_payroll_entries || []).map((pe) => ({
    ...pe,
    id: mapId(pe.id),
    client_event_id: mapClientEvent(pe.client_event_id),
    tenant_id: tid,
    branch_id: mapBranch(pe.branch_id),
    staff_id: pe.staff_id ? mapId(pe.staff_id) : null,
    linked_expense_id: pe.linked_expense_id ? mapId(pe.linked_expense_id) : null,
  }));
  const trayCustodies: TrayCustody[] = (bundle.tray_custodies || []).map((tc) => ({
    ...tc,
    id: mapId(tc.id),
    client_event_id: mapClientEvent(tc.client_event_id),
    tenant_id: tid,
    branch_id: mapBranch(tc.branch_id),
    customer_id: tc.customer_id ? mapId(tc.customer_id) : null,
  }));
  const dailyClosings: DailyClosing[] = (bundle.daily_closings || []).map((dc) => {
    const branchId = mapBranch(dc.branch_id);
    return { ...dc, id: dailyClosingId(branchId, dc.business_date), tenant_id: tid, branch_id: branchId };
  });
  const attendance: AttendanceRecord[] = (bundle.staff_attendance || []).map((ar) => ({
    ...ar,
    id: mapId(ar.id),
    tenant_id: tid,
    branch_id: mapBranch(ar.branch_id),
    staff_id: ar.staff_id ? mapId(ar.staff_id) : null,
  }));
  const feedbacks: Feedback[] = (bundle.feedbacks || []).map((fb) => ({
    ...fb,
    id: mapId(fb.id),
    tenant_id: tid,
    qr_order_id: null,
  }));

  // Compute exact ZATCA ICV/PIH from restored same-tenant fiscal documents (always reset on crossTenant)
  const zatcaDocs = crossTenant
    ? []
    : [
        ...orders.filter(
          (o) => Number.isInteger(o.zatca_icv) && (o.zatca_icv as number) > 0 && Boolean(o.zatca_hash)
        ),
        ...creditNotes.filter(
          (cn) => Number.isInteger(cn.zatca_icv) && (cn.zatca_icv as number) > 0 && Boolean(cn.zatca_hash)
        ),
      ].sort((a, b) => (a.zatca_icv ?? 0) - (b.zatca_icv ?? 0));
  const lastZatcaDoc = zatcaDocs[zatcaDocs.length - 1];

  await db.transaction(
    'rw',
    [
      db.tenants,
      db.categories,
      db.products,
      db.raw_materials,
      db.inventory_batches,
      db.product_recipes,
      db.stock_movements,
      db.shifts,
      db.orders,
      db.credit_notes,
      db.kds_tickets,
      db.qr_pending_orders,
      db.waiter_calls,
      db.held_orders,
      db.table_tabs,
      db.coupons,
      db.customers,
      db.customer_payments,
      db.suppliers,
      db.purchases,
      db.expenses,
      db.waste_logs,
      db.production_batches,
      db.pre_orders,
      db.quotations,
      db.delivery_routes,
      db.stocktakes,
      db.stock_transfers,
      db.staff_payroll_entries,
      db.tray_custodies,
      db.daily_closings,
      db.staff_attendance,
      db.feedbacks,
      db.sync_outbox,
    ],
    async () => {
      await db.categories.where('tenant_id').equals(tid).delete();
      await db.products.where('tenant_id').equals(tid).delete();
      await db.raw_materials.where('tenant_id').equals(tid).delete();
      await db.inventory_batches.where('tenant_id').equals(tid).delete();
      await db.product_recipes.where('tenant_id').equals(tid).delete();
      await db.stock_movements.where('tenant_id').equals(tid).delete();
      await db.shifts.where('tenant_id').equals(tid).delete();
      await db.orders.where('tenant_id').equals(tid).delete();
      await db.credit_notes.where('tenant_id').equals(tid).delete();
      await db.kds_tickets.where('tenant_id').equals(tid).delete();
      await db.qr_pending_orders.where('tenant_id').equals(tid).delete();
      await db.waiter_calls.where('tenant_id').equals(tid).delete();
      await db.held_orders.where('tenant_id').equals(tid).delete();
      await db.table_tabs.where('tenant_id').equals(tid).delete();
      await db.coupons.where('tenant_id').equals(tid).delete();
      await db.customers.where('tenant_id').equals(tid).delete();
      await db.customer_payments.where('tenant_id').equals(tid).delete();
      await db.suppliers.where('tenant_id').equals(tid).delete();
      await db.purchases.where('tenant_id').equals(tid).delete();
      await db.expenses.where('tenant_id').equals(tid).delete();
      await db.waste_logs.where('tenant_id').equals(tid).delete();
      await db.production_batches.where('tenant_id').equals(tid).delete();
      await db.pre_orders.where('tenant_id').equals(tid).delete();
      await db.quotations.where('tenant_id').equals(tid).delete();
      await db.delivery_routes.where('tenant_id').equals(tid).delete();
      await db.stocktakes.where('tenant_id').equals(tid).delete();
      await db.stock_transfers.where('tenant_id').equals(tid).delete();
      await db.staff_payroll_entries.where('tenant_id').equals(tid).delete();
      await db.tray_custodies.where('tenant_id').equals(tid).delete();
      await db.daily_closings.where('tenant_id').equals(tid).delete();
      await db.staff_attendance.where('tenant_id').equals(tid).delete();
      await db.feedbacks.where('tenant_id').equals(tid).delete();
      await db.sync_outbox.where('tenant_id').equals(tid).delete();

      if (categories.length) await db.categories.bulkPut(categories);
      if (products.length) await db.products.bulkPut(products);
      if (rawMaterials.length) await db.raw_materials.bulkPut(rawMaterials);
      if (inventoryBatches.length) await db.inventory_batches.bulkPut(inventoryBatches);
      if (productRecipes.length) await db.product_recipes.bulkPut(productRecipes);
      if (stockMovements.length) await db.stock_movements.bulkPut(stockMovements);
      if (shifts.length) await db.shifts.bulkPut(shifts);
      if (orders.length) await db.orders.bulkPut(orders);
      if (creditNotes.length) await db.credit_notes.bulkPut(creditNotes);
      if (coupons.length) await db.coupons.bulkPut(coupons);
      if (customers.length) await db.customers.bulkPut(customers);
      if (customerPayments.length) await db.customer_payments.bulkPut(customerPayments);
      if (suppliers.length) await db.suppliers.bulkPut(suppliers);
      if (purchases.length) await db.purchases.bulkPut(purchases);
      if (expenses.length) await db.expenses.bulkPut(expenses);
      if (wasteLogs.length) await db.waste_logs.bulkPut(wasteLogs);
      if (productionBatches.length) await db.production_batches.bulkPut(productionBatches);
      if (preOrders.length) await db.pre_orders.bulkPut(preOrders);
      if (quotations.length) await db.quotations.bulkPut(quotations);
      if (deliveryRoutes.length) await db.delivery_routes.bulkPut(deliveryRoutes);
      if (stocktakes.length) await db.stocktakes.bulkPut(stocktakes);
      if (stockTransfers.length) await db.stock_transfers.bulkPut(stockTransfers);
      if (staffPayrollEntries.length) await db.staff_payroll_entries.bulkPut(staffPayrollEntries);
      if (trayCustodies.length) await db.tray_custodies.bulkPut(trayCustodies);
      if (dailyClosings.length) await db.daily_closings.bulkPut(dailyClosings);
      if (attendance.length) await db.staff_attendance.bulkPut(attendance);
      if (feedbacks.length) await db.feedbacks.bulkPut(feedbacks);

      const freshTenant = await db.tenants.get(tid);
      if (freshTenant) {
        await db.tenants.put({
          ...freshTenant,
          zatca_config: {
            ...freshTenant.zatca_config,
            icv: crossTenant ? 0 : (lastZatcaDoc?.zatca_icv ?? 0),
            last_pih: crossTenant ? ZATCA_GENESIS_PIH : (lastZatcaDoc?.zatca_hash ?? ZATCA_GENESIS_PIH),
          },
          updated_at: new Date().toISOString(),
        });
      }
    }
  );

  try {
    localStorage.setItem(`${BACKUP_TS_PREFIX}${tid}`, String(Date.now()));
  } catch {
    // Ignore
  }
}

export async function clearTenantTransactions(tenantId: string): Promise<void> {
  await db.transaction(
    'rw',
    [
      db.tenants,
      db.orders,
      db.credit_notes,
      db.shifts,
      db.kds_tickets,
      db.qr_pending_orders,
      db.waiter_calls,
      db.held_orders,
      db.table_tabs,
      db.purchases,
      db.expenses,
      db.stock_movements,
      db.sync_outbox,
    ],
    async () => {
      await db.orders.where('tenant_id').equals(tenantId).delete();
      await db.credit_notes.where('tenant_id').equals(tenantId).delete();
      await db.shifts.where('tenant_id').equals(tenantId).delete();
      await db.kds_tickets.where('tenant_id').equals(tenantId).delete();
      await db.qr_pending_orders.where('tenant_id').equals(tenantId).delete();
      await db.waiter_calls.where('tenant_id').equals(tenantId).delete();
      await db.held_orders.where('tenant_id').equals(tenantId).delete();
      await db.table_tabs.where('tenant_id').equals(tenantId).delete();
      await db.purchases.where('tenant_id').equals(tenantId).delete();
      await db.expenses.where('tenant_id').equals(tenantId).delete();
      await db.stock_movements.where('tenant_id').equals(tenantId).delete();
      await db.sync_outbox.where('tenant_id').equals(tenantId).delete();
      const freshTenant = await db.tenants.get(tenantId);
      if (freshTenant) {
        await db.tenants.put({
          ...freshTenant,
          zatca_config: {
            ...freshTenant.zatca_config,
            icv: 0,
            last_pih: ZATCA_GENESIS_PIH,
          },
          updated_at: new Date().toISOString(),
        });
      }
    }
  );
  resetDeviceChain(tenantId);
}

export async function resetTenantDemoDataset(params: {
  tenant: Tenant;
  branchId: string;
  staffId: string;
  staffName: string;
}): Promise<void> {
  const { tenant, branchId, staffId, staffName } = params;
  const tid = tenant.id;
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const todayIso = toLocalDateIso(now);

  const catMainId = generateUuidV4();
  const catKunafaId = generateUuidV4();
  const catMaamoulId = generateUuidV4();

  const categories: Category[] = [
    { id: catMainId, tenant_id: tid, name_ar: 'حلويات شرقية', name_en: 'Oriental Sweets', emoji: '🥮', sort_order: 1, active: true, updated_at: nowIso },
    { id: catKunafaId, tenant_id: tid, name_ar: 'كنافة وبسبوسة', name_en: 'Kunafa & Basbousa', emoji: '🍮', sort_order: 2, active: true, updated_at: nowIso },
    { id: catMaamoulId, tenant_id: tid, name_ar: 'معمول وصواني مناسبات', name_en: 'Maamoul & Trays', emoji: '🍪', sort_order: 3, active: true, updated_at: nowIso },
  ];

  const matPistachioId = generateUuidV4();
  const matGheeId = generateUuidV4();
  const materials: RawMaterial[] = [
    { id: matPistachioId, tenant_id: tid, branch_id: branchId, name: 'فستق حلبي أخضر فاخر', category: 'مكسرات وفستق', unit: 'كجم', current_stock: 12, min_threshold: 3, unit_cost: 95, updated_at: nowIso },
    { id: matGheeId, tenant_id: tid, branch_id: branchId, name: 'سمن بلدي طبيعي', category: 'سمن وزبدة وزيوت', unit: 'كجم', current_stock: 8, min_threshold: 2, unit_cost: 55, updated_at: nowIso },
  ];

  const prod1Id = generateUuidV4();
  const prod2Id = generateUuidV4();
  const prod3Id = generateUuidV4();
  const products: Product[] = [
    {
      id: prod1Id,
      tenant_id: tid,
      category_id: catMainId,
      name_ar: 'بقلاوة فستق ملكي (500 جم)',
      name_en: 'Royal Pistachio Baklava (500g)',
      description: 'رقائق بقلاوة مقرمشة بالسمن البلدي محشوة بالفستق الحلبي الفاخر',
      barcode: '1001',
      emoji: '🥮',
      image_url: '',
      price: 35,
      wholesale_price: 28,
      cost: 14.5,
      calories: 520,
      tags: { spicy: false, isNew: true, veg: true },
      allergens: ['gluten', 'dairy', 'nuts'],
      modifiers: [{ id: generateUuidV4(), name_ar: 'فستق حلبي إضافي', name_en: 'Extra Pistachio', price: 6, cost: 3 }],
      removals: [{ id: generateUuidV4(), name_ar: 'قطر خفيف', name_en: 'Light Syrup' }],
      available: true,
      updated_at: nowIso,
    },
    {
      id: prod2Id,
      tenant_id: tid,
      category_id: catKunafaId,
      name_ar: 'كنافة نابلسية بالجبن',
      name_en: 'Nabulsi Cheese Kunafa',
      description: 'كنافة ناعمة بالجبن العكاوي الساخن والقطر الفاخر والفستق',
      barcode: '1002',
      emoji: '🍮',
      image_url: '',
      price: 28,
      wholesale_price: 22,
      cost: 10.5,
      calories: 480,
      tags: { spicy: false, isNew: false, veg: true },
      allergens: ['gluten', 'dairy', 'nuts'],
      modifiers: [],
      removals: [{ id: generateUuidV4(), name_ar: 'بدون مكسرات', name_en: 'No Nuts' }],
      available: true,
      updated_at: nowIso,
    },
    {
      id: prod3Id,
      tenant_id: tid,
      category_id: catMaamoulId,
      name_ar: 'معمول تمر بالسمن البلدي (500 جم)',
      name_en: 'Date Maamoul with Ghee (500g)',
      description: 'معمول هش بحشوة التمر الخلاص الفاخر والسمن البلدي',
      barcode: '1003',
      emoji: '🍪',
      image_url: '',
      price: 30,
      wholesale_price: 24,
      cost: 11,
      calories: 440,
      tags: { spicy: false, isNew: false, veg: true },
      allergens: ['gluten', 'dairy'],
      modifiers: [],
      removals: [],
      available: true,
      updated_at: nowIso,
    },
  ];

  const recipes: ProductRecipe[] = [
    { id: generateUuidV4(), tenant_id: tid, product_id: prod1Id, material_id: matPistachioId, qty_per_unit: 0.12 },
    { id: generateUuidV4(), tenant_id: tid, product_id: prod1Id, material_id: matGheeId, qty_per_unit: 0.06 },
    { id: generateUuidV4(), tenant_id: tid, product_id: prod2Id, material_id: matGheeId, qty_per_unit: 0.05 },
  ];

  const supId = generateUuidV4();
  const suppliers: Supplier[] = [
    { id: supId, tenant_id: tid, name: 'شركة الشام للمكسرات والفستق الحلبي', phone: '0501112233', vat_number: '310111222300003', notes: 'توريد مكسرات وسمن أسبوعي', created_at: nowIso },
  ];

  const dec = getCurrencyInfo(tenant.currency_code).decimals;
  const demoTax = calculateTaxBreakdown(63, tenant.vat_mode, tenant.vat_rate, dec);
  const demoTotal = demoTax.grandTotal;
  const demoCashReceived = Math.ceil(demoTotal / 10) * 10;
  const demoCashChange = roundMoney(Math.max(0, demoCashReceived - demoTotal), dec);

  const shiftId = generateUuidV4();
  const shifts: Shift[] = [
    {
      id: shiftId,
      tenant_id: tid,
      branch_id: branchId,
      shift_number: 'SHF-1001',
      status: 'open',
      opened_by_staff_id: staffId,
      opened_by_name: staffName,
      closed_by_staff_id: null,
      closed_by_name: '',
      opening_cash: 500,
      cash_movements: [],
      expected_cash: roundMoney(500 + demoTotal, dec),
      actual_cash: null,
      variance: null,
      z_snapshot: null,
      notes: 'وردية تجريبية نشطة',
      opened_at: nowIso,
      closed_at: null,
    },
  ];

  const orderId = generateUuidV4();
  const orders: Order[] = [
    {
      id: orderId,
      client_event_id: generateUuidV4(),
      tenant_id: tid,
      branch_id: branchId,
      shift_id: shiftId,
      invoice_number: 'INV-1001',
      pager_number: '#01',
      source: 'POS',
      order_type: 'takeaway',
      table_number: '',
      customer_name: 'أحمد العتيبي',
      customer_phone: '0551234567',
      notes: '',
      items: [
        {
          cart_key: prod1Id,
          product_id: prod1Id,
          name_ar: 'بقلاوة فستق ملكي (500 جم)',
          name_en: 'Royal Pistachio Baklava (500g)',
          emoji: '🥮',
          qty: 1,
          unit_price: 35,
          unit_cost: 14.5,
          modifiers: [],
          removals: [],
          item_note: '',
        },
        {
          cart_key: prod2Id,
          product_id: prod2Id,
          name_ar: 'كنافة نابلسية بالجبن',
          name_en: 'Nabulsi Cheese Kunafa',
          emoji: '🍮',
          qty: 1,
          unit_price: 28,
          unit_cost: 10.5,
          modifiers: [],
          removals: [],
          item_note: '',
        },
      ],
      subtotal: 63,
      discount_amount: 0,
      coupon_code: null,
      loyalty_points_redeemed: 0,
      vat_amount: demoTax.vatAmount,
      vat_mode: tenant.vat_mode,
      total: demoTotal,
      total_cost: 25,
      payment_method: 'cash',
      cash_paid: demoTotal,
      card_paid: 0,
      cash_received: demoCashReceived,
      cash_change: demoCashChange,
      cashier_staff_id: staffId,
      cashier_name: staffName,
      zatca_icv: null,
      zatca_uuid: generateUuidV4(),
      zatca_hash: null,
      zatca_pih: null,
      zatca_status: 'pending_report',
      zatca_xml: null,
      created_at: nowIso,
    },
  ];

  const kdsTickets: KdsTicket[] = [
    {
      id: generateUuidV4(),
      tenant_id: tid,
      branch_id: branchId,
      order_id: orderId,
      invoice_number: 'INV-1001',
      pager_number: '#01',
      order_type: 'takeaway',
      table_number: '',
      notes: '',
      items: orders[0].items,
      status: 'preparing',
      last_ring_at: null,
      created_at: nowIso,
      ready_at: null,
      completed_at: null,
    },
  ];

  const expenses: Expense[] = [
    {
      id: generateUuidV4(),
      client_event_id: generateUuidV4(),
      tenant_id: tid,
      branch_id: branchId,
      title: 'فاتورة الغاز والكهرباء لأفران المعمل',
      category: 'كهرباء ومياه',
      amount: 120,
      expense_date: todayIso,
      notes: 'بيانات تجريبية',
      created_at: nowIso,
    },
  ];

  await db.transaction(
    'rw',
    [
      db.tenants,
      db.categories,
      db.products,
      db.raw_materials,
      db.inventory_batches,
      db.product_recipes,
      db.stock_movements,
      db.shifts,
      db.orders,
      db.credit_notes,
      db.kds_tickets,
      db.qr_pending_orders,
      db.waiter_calls,
      db.held_orders,
      db.table_tabs,
      db.coupons,
      db.customers,
      db.customer_payments,
      db.suppliers,
      db.purchases,
      db.expenses,
      db.waste_logs,
      db.production_batches,
      db.pre_orders,
      db.feedbacks,
      db.sync_outbox,
    ],
    async () => {
      await clearTenantTransactions(tid);
      await db.categories.where('tenant_id').equals(tid).delete();
      await db.products.where('tenant_id').equals(tid).delete();
      await db.raw_materials.where('tenant_id').equals(tid).delete();
      await db.inventory_batches.where('tenant_id').equals(tid).delete();
      await db.product_recipes.where('tenant_id').equals(tid).delete();
      await db.coupons.where('tenant_id').equals(tid).delete();
      await db.customers.where('tenant_id').equals(tid).delete();
      await db.customer_payments.where('tenant_id').equals(tid).delete();
      await db.suppliers.where('tenant_id').equals(tid).delete();
      await db.feedbacks.where('tenant_id').equals(tid).delete();

      await db.categories.bulkPut(categories);
      await db.raw_materials.bulkPut(materials);
      await db.products.bulkPut(products);
      await db.product_recipes.bulkPut(recipes);
      await db.suppliers.bulkPut(suppliers);
      await db.shifts.bulkPut(shifts);
      await db.orders.bulkPut(orders);
      await db.kds_tickets.bulkPut(kdsTickets);
      await db.expenses.bulkPut(expenses);
    }
  );
}
