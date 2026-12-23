import Dexie, { type Table } from 'dexie';
import {
  DEFAULT_PLAN_MATRIX,
  DEFAULT_SUPPORT_WHATSAPP,
  ROLE_DEFAULT_PERMISSIONS,
  ZATCA_GENESIS_PIH,
  type PlanId,
  type PlanDefinition,
} from '../contracts/constants';
import {
  getDefaultMenuDesignConfig,
  getDefaultQRDesign,
} from '../contracts/types';
import type {
  AuditLog,
  Branch,
  Category,
  Coupon,
  CreditNote,
  Customer,
  CustomerPayment,
  Expense,
  Feedback,
  HeldOrder,
  InventoryBatch,
  KdsTicket,
  Order,
  PreOrder,
  Product,
  ProductRecipe,
  ProductionBatch,
  Purchase,
  QrPendingOrder,
  RawMaterial,
  Shift,
  StaffMember,
  StockMovement,
  Supplier,
  SyncEntityType,
  SyncOperation,
  SyncOutboxItem,
  TableTab,
  Tenant,
  WaiterCall,
  WasteLog,
} from '../contracts/types';
import { generateUuidV4, hashPin } from '../services/crypto';
import { toLocalDateIso } from '../services/formatters';
import { broadcastLocalChange } from '../services/multiTerminalSync';

export interface AppMetaRow {
  key: string;
  value: unknown;
}

export class NuzumPOSDatabase extends Dexie {
  tenants!: Table<Tenant, string>;
  branches!: Table<Branch, string>;
  staff_members!: Table<StaffMember, string>;
  plan_matrix!: Table<PlanDefinition, PlanId>;
  categories!: Table<Category, string>;
  products!: Table<Product, string>;
  raw_materials!: Table<RawMaterial, string>;
  inventory_batches!: Table<InventoryBatch, string>;
  product_recipes!: Table<ProductRecipe, string>;
  stock_movements!: Table<StockMovement, string>;
  shifts!: Table<Shift, string>;
  orders!: Table<Order, string>;
  credit_notes!: Table<CreditNote, string>;
  qr_pending_orders!: Table<QrPendingOrder, string>;
  kds_tickets!: Table<KdsTicket, string>;
  waiter_calls!: Table<WaiterCall, string>;
  coupons!: Table<Coupon, string>;
  customers!: Table<Customer, string>;
  customer_payments!: Table<CustomerPayment, string>;
  suppliers!: Table<Supplier, string>;
  purchases!: Table<Purchase, string>;
  expenses!: Table<Expense, string>;
  waste_logs!: Table<WasteLog, string>;
  production_batches!: Table<ProductionBatch, string>;
  pre_orders!: Table<PreOrder, string>;
  feedbacks!: Table<Feedback, string>;
  audit_logs!: Table<AuditLog, string>;
  held_orders!: Table<HeldOrder, string>;
  table_tabs!: Table<TableTab, string>;
  sync_outbox!: Table<SyncOutboxItem, number>;
  app_meta!: Table<AppMetaRow, string>;

  constructor(name = 'nuzum_pos_saas_db_v1') {
    super(name);
    this.version(1).stores({
      tenants: 'id, &slug, subscription_status, plan_id',
      branches: 'id, tenant_id, active',
      staff_members: 'id, tenant_id, branch_id, auth_user_id, role, active, [tenant_id+username]',
      plan_matrix: 'plan_id',
      categories: 'id, tenant_id, sort_order, active',
      products: 'id, tenant_id, category_id, barcode, available, [tenant_id+available]',
      raw_materials: 'id, tenant_id, branch_id, [tenant_id+branch_id]',
      product_recipes: 'id, tenant_id, product_id, material_id, [product_id+material_id]',
      stock_movements: 'id, tenant_id, branch_id, material_id, created_at',
      shifts: 'id, tenant_id, branch_id, status, opened_at, [tenant_id+branch_id+status]',
      orders: 'id, &client_event_id, tenant_id, branch_id, shift_id, invoice_number, created_at, [tenant_id+created_at]',
      credit_notes: 'id, &client_event_id, tenant_id, branch_id, shift_id, original_order_id, created_at',
      qr_pending_orders: 'id, &client_event_id, tenant_id, branch_id, status, created_at',
      kds_tickets: 'id, tenant_id, branch_id, order_id, status, created_at, [tenant_id+branch_id+status]',
      waiter_calls: 'id, tenant_id, branch_id, status, created_at',
      coupons: 'id, tenant_id, active, [tenant_id+code]',
      customers: 'id, tenant_id, [tenant_id+phone]',
      suppliers: 'id, tenant_id',
      purchases: 'id, &client_event_id, tenant_id, branch_id, purchase_date, payment_status',
      expenses: 'id, &client_event_id, tenant_id, branch_id, expense_date',
      feedbacks: 'id, tenant_id, created_at',
      audit_logs: 'id, tenant_id, event_type, created_at',
      held_orders: 'id, tenant_id, branch_id, held_at',
      sync_outbox: '++id, &client_event_id, tenant_id, status, entity_type, next_retry_at, created_at',
      app_meta: 'key',
    });

    // Version 2: add missing [tenant_id+branch_id] compound indexes used by branch deletion & branch-scoped queries
    this.version(2).stores({
      tenants: 'id, &slug, subscription_status, plan_id',
      branches: 'id, tenant_id, active',
      staff_members: 'id, tenant_id, branch_id, auth_user_id, role, active, [tenant_id+username]',
      plan_matrix: 'plan_id',
      categories: 'id, tenant_id, sort_order, active',
      products: 'id, tenant_id, category_id, barcode, available, [tenant_id+available]',
      raw_materials: 'id, tenant_id, branch_id, [tenant_id+branch_id]',
      product_recipes: 'id, tenant_id, product_id, material_id, [product_id+material_id]',
      stock_movements: 'id, tenant_id, branch_id, material_id, created_at, [tenant_id+branch_id]',
      shifts: 'id, tenant_id, branch_id, status, opened_at, [tenant_id+branch_id], [tenant_id+branch_id+status]',
      orders: 'id, &client_event_id, tenant_id, branch_id, shift_id, invoice_number, created_at, [tenant_id+created_at], [tenant_id+branch_id]',
      credit_notes: 'id, &client_event_id, tenant_id, branch_id, shift_id, original_order_id, created_at, [tenant_id+branch_id]',
      qr_pending_orders: 'id, &client_event_id, tenant_id, branch_id, status, created_at, [tenant_id+branch_id]',
      kds_tickets: 'id, tenant_id, branch_id, order_id, status, created_at, [tenant_id+branch_id], [tenant_id+branch_id+status]',
      waiter_calls: 'id, tenant_id, branch_id, status, created_at, [tenant_id+branch_id]',
      coupons: 'id, tenant_id, active, [tenant_id+code]',
      customers: 'id, tenant_id, [tenant_id+phone]',
      suppliers: 'id, tenant_id',
      purchases: 'id, &client_event_id, tenant_id, branch_id, purchase_date, payment_status, [tenant_id+branch_id]',
      expenses: 'id, &client_event_id, tenant_id, branch_id, expense_date, [tenant_id+branch_id]',
      feedbacks: 'id, tenant_id, created_at',
      audit_logs: 'id, tenant_id, event_type, created_at',
      held_orders: 'id, tenant_id, branch_id, held_at, [tenant_id+branch_id]',
      sync_outbox: '++id, &client_event_id, tenant_id, status, entity_type, next_retry_at, created_at',
      app_meta: 'key',
    });

    // Version 3: add Open Table Tabs (Pay-After-Eating) store with branch/status compound indexes
    this.version(3).stores({
      tenants: 'id, &slug, subscription_status, plan_id',
      branches: 'id, tenant_id, active',
      staff_members: 'id, tenant_id, branch_id, auth_user_id, role, active, [tenant_id+username]',
      plan_matrix: 'plan_id',
      categories: 'id, tenant_id, sort_order, active',
      products: 'id, tenant_id, category_id, barcode, available, [tenant_id+available]',
      raw_materials: 'id, tenant_id, branch_id, [tenant_id+branch_id]',
      product_recipes: 'id, tenant_id, product_id, material_id, [product_id+material_id]',
      stock_movements: 'id, tenant_id, branch_id, material_id, created_at, [tenant_id+branch_id]',
      shifts: 'id, tenant_id, branch_id, status, opened_at, [tenant_id+branch_id], [tenant_id+branch_id+status]',
      orders: 'id, &client_event_id, tenant_id, branch_id, shift_id, invoice_number, created_at, [tenant_id+created_at], [tenant_id+branch_id]',
      credit_notes: 'id, &client_event_id, tenant_id, branch_id, shift_id, original_order_id, created_at, [tenant_id+branch_id]',
      qr_pending_orders: 'id, &client_event_id, tenant_id, branch_id, status, created_at, [tenant_id+branch_id]',
      kds_tickets: 'id, tenant_id, branch_id, order_id, status, created_at, [tenant_id+branch_id], [tenant_id+branch_id+status]',
      waiter_calls: 'id, tenant_id, branch_id, status, created_at, [tenant_id+branch_id]',
      coupons: 'id, tenant_id, active, [tenant_id+code]',
      customers: 'id, tenant_id, [tenant_id+phone]',
      suppliers: 'id, tenant_id',
      purchases: 'id, &client_event_id, tenant_id, branch_id, purchase_date, payment_status, [tenant_id+branch_id]',
      expenses: 'id, &client_event_id, tenant_id, branch_id, expense_date, [tenant_id+branch_id]',
      feedbacks: 'id, tenant_id, created_at',
      audit_logs: 'id, tenant_id, event_type, created_at',
      held_orders: 'id, tenant_id, branch_id, held_at, [tenant_id+branch_id]',
      table_tabs: 'id, tenant_id, branch_id, status, table_number, updated_at, [tenant_id+branch_id], [tenant_id+branch_id+status]',
      sync_outbox: '++id, &client_event_id, tenant_id, status, entity_type, next_retry_at, created_at',
      app_meta: 'key',
    });

    // Version 4: add Customer Credit Collection Payments ledger (wholesale & credit sales)
    this.version(4).stores({
      tenants: 'id, &slug, subscription_status, plan_id',
      branches: 'id, tenant_id, active',
      staff_members: 'id, tenant_id, branch_id, auth_user_id, role, active, [tenant_id+username]',
      plan_matrix: 'plan_id',
      categories: 'id, tenant_id, sort_order, active',
      products: 'id, tenant_id, category_id, barcode, available, [tenant_id+available]',
      raw_materials: 'id, tenant_id, branch_id, [tenant_id+branch_id]',
      product_recipes: 'id, tenant_id, product_id, material_id, [product_id+material_id]',
      stock_movements: 'id, tenant_id, branch_id, material_id, created_at, [tenant_id+branch_id]',
      shifts: 'id, tenant_id, branch_id, status, opened_at, [tenant_id+branch_id], [tenant_id+branch_id+status]',
      orders: 'id, &client_event_id, tenant_id, branch_id, shift_id, invoice_number, created_at, [tenant_id+created_at], [tenant_id+branch_id]',
      credit_notes: 'id, &client_event_id, tenant_id, branch_id, shift_id, original_order_id, created_at, [tenant_id+branch_id]',
      qr_pending_orders: 'id, &client_event_id, tenant_id, branch_id, status, created_at, [tenant_id+branch_id]',
      kds_tickets: 'id, tenant_id, branch_id, order_id, status, created_at, [tenant_id+branch_id], [tenant_id+branch_id+status]',
      waiter_calls: 'id, tenant_id, branch_id, status, created_at, [tenant_id+branch_id]',
      coupons: 'id, tenant_id, active, [tenant_id+code]',
      customers: 'id, tenant_id, [tenant_id+phone]',
      customer_payments: 'id, &client_event_id, tenant_id, branch_id, customer_id, shift_id, payment_date, created_at, [tenant_id+customer_id], [tenant_id+branch_id]',
      suppliers: 'id, tenant_id',
      purchases: 'id, &client_event_id, tenant_id, branch_id, purchase_date, payment_status, [tenant_id+branch_id]',
      expenses: 'id, &client_event_id, tenant_id, branch_id, expense_date, [tenant_id+branch_id]',
      feedbacks: 'id, tenant_id, created_at',
      audit_logs: 'id, tenant_id, event_type, created_at',
      held_orders: 'id, tenant_id, branch_id, held_at, [tenant_id+branch_id]',
      table_tabs: 'id, tenant_id, branch_id, status, table_number, updated_at, [tenant_id+branch_id], [tenant_id+branch_id+status]',
      sync_outbox: '++id, &client_event_id, tenant_id, status, entity_type, next_retry_at, created_at',
      app_meta: 'key',
    });

    // Version 5: add Inventory Batches (FEFO expiry tracking for sweets/bakery ingredients)
    this.version(5).stores({
      tenants: 'id, &slug, subscription_status, plan_id',
      branches: 'id, tenant_id, active',
      staff_members: 'id, tenant_id, branch_id, auth_user_id, role, active, [tenant_id+username]',
      plan_matrix: 'plan_id',
      categories: 'id, tenant_id, sort_order, active',
      products: 'id, tenant_id, category_id, barcode, available, [tenant_id+available]',
      raw_materials: 'id, tenant_id, branch_id, [tenant_id+branch_id]',
      inventory_batches: 'id, tenant_id, branch_id, material_id, expiry_date, status, [tenant_id+branch_id], [tenant_id+material_id]',
      product_recipes: 'id, tenant_id, product_id, material_id, [product_id+material_id]',
      stock_movements: 'id, tenant_id, branch_id, material_id, created_at, [tenant_id+branch_id]',
      shifts: 'id, tenant_id, branch_id, status, opened_at, [tenant_id+branch_id], [tenant_id+branch_id+status]',
      orders: 'id, &client_event_id, tenant_id, branch_id, shift_id, invoice_number, created_at, [tenant_id+created_at], [tenant_id+branch_id]',
      credit_notes: 'id, &client_event_id, tenant_id, branch_id, shift_id, original_order_id, created_at, [tenant_id+branch_id]',
      qr_pending_orders: 'id, &client_event_id, tenant_id, branch_id, status, created_at, [tenant_id+branch_id]',
      kds_tickets: 'id, tenant_id, branch_id, order_id, status, created_at, [tenant_id+branch_id], [tenant_id+branch_id+status]',
      waiter_calls: 'id, tenant_id, branch_id, status, created_at, [tenant_id+branch_id]',
      coupons: 'id, tenant_id, active, [tenant_id+code]',
      customers: 'id, tenant_id, [tenant_id+phone]',
      customer_payments: 'id, &client_event_id, tenant_id, branch_id, customer_id, shift_id, payment_date, created_at, [tenant_id+customer_id], [tenant_id+branch_id]',
      suppliers: 'id, tenant_id',
      purchases: 'id, &client_event_id, tenant_id, branch_id, purchase_date, payment_status, [tenant_id+branch_id]',
      expenses: 'id, &client_event_id, tenant_id, branch_id, expense_date, [tenant_id+branch_id]',
      feedbacks: 'id, tenant_id, created_at',
      audit_logs: 'id, tenant_id, event_type, created_at',
      held_orders: 'id, tenant_id, branch_id, held_at, [tenant_id+branch_id]',
      table_tabs: 'id, tenant_id, branch_id, status, table_number, updated_at, [tenant_id+branch_id], [tenant_id+branch_id+status]',
      sync_outbox: '++id, &client_event_id, tenant_id, status, entity_type, next_retry_at, created_at',
      app_meta: 'key',
    });

    // Version 6: add Waste & Sampling Cost Logs (feeds directly into Daily Pulse & Monthly P&L)
    this.version(6).stores({
      tenants: 'id, &slug, subscription_status, plan_id',
      branches: 'id, tenant_id, active',
      staff_members: 'id, tenant_id, branch_id, auth_user_id, role, active, [tenant_id+username]',
      plan_matrix: 'plan_id',
      categories: 'id, tenant_id, sort_order, active',
      products: 'id, tenant_id, category_id, barcode, available, [tenant_id+available]',
      raw_materials: 'id, tenant_id, branch_id, [tenant_id+branch_id]',
      inventory_batches: 'id, tenant_id, branch_id, material_id, expiry_date, status, [tenant_id+branch_id], [tenant_id+material_id]',
      product_recipes: 'id, tenant_id, product_id, material_id, [product_id+material_id]',
      stock_movements: 'id, tenant_id, branch_id, material_id, created_at, [tenant_id+branch_id]',
      shifts: 'id, tenant_id, branch_id, status, opened_at, [tenant_id+branch_id], [tenant_id+branch_id+status]',
      orders: 'id, &client_event_id, tenant_id, branch_id, shift_id, invoice_number, created_at, [tenant_id+created_at], [tenant_id+branch_id]',
      credit_notes: 'id, &client_event_id, tenant_id, branch_id, shift_id, original_order_id, created_at, [tenant_id+branch_id]',
      qr_pending_orders: 'id, &client_event_id, tenant_id, branch_id, status, created_at, [tenant_id+branch_id]',
      kds_tickets: 'id, tenant_id, branch_id, order_id, status, created_at, [tenant_id+branch_id], [tenant_id+branch_id+status]',
      waiter_calls: 'id, tenant_id, branch_id, status, created_at, [tenant_id+branch_id]',
      coupons: 'id, tenant_id, active, [tenant_id+code]',
      customers: 'id, tenant_id, [tenant_id+phone]',
      customer_payments: 'id, &client_event_id, tenant_id, branch_id, customer_id, shift_id, payment_date, created_at, [tenant_id+customer_id], [tenant_id+branch_id]',
      suppliers: 'id, tenant_id',
      purchases: 'id, &client_event_id, tenant_id, branch_id, purchase_date, payment_status, [tenant_id+branch_id]',
      expenses: 'id, &client_event_id, tenant_id, branch_id, expense_date, [tenant_id+branch_id]',
      waste_logs: 'id, &client_event_id, tenant_id, branch_id, waste_date, kind, created_at, [tenant_id+branch_id]',
      feedbacks: 'id, tenant_id, created_at',
      audit_logs: 'id, tenant_id, event_type, created_at',
      held_orders: 'id, tenant_id, branch_id, held_at, [tenant_id+branch_id]',
      table_tabs: 'id, tenant_id, branch_id, status, table_number, updated_at, [tenant_id+branch_id], [tenant_id+branch_id+status]',
      sync_outbox: '++id, &client_event_id, tenant_id, status, entity_type, next_retry_at, created_at',
      app_meta: 'key',
    });

    // Version 7: add Sweets Workshop Daily Production Batches & Events Pre-Orders with Deposits
    this.version(7).stores({
      tenants: 'id, &slug, subscription_status, plan_id',
      branches: 'id, tenant_id, active',
      staff_members: 'id, tenant_id, branch_id, auth_user_id, role, active, [tenant_id+username]',
      plan_matrix: 'plan_id',
      categories: 'id, tenant_id, sort_order, active',
      products: 'id, tenant_id, category_id, barcode, available, [tenant_id+available]',
      raw_materials: 'id, tenant_id, branch_id, [tenant_id+branch_id]',
      inventory_batches: 'id, tenant_id, branch_id, material_id, expiry_date, status, [tenant_id+branch_id], [tenant_id+material_id]',
      product_recipes: 'id, tenant_id, product_id, material_id, [product_id+material_id]',
      stock_movements: 'id, tenant_id, branch_id, material_id, created_at, [tenant_id+branch_id]',
      shifts: 'id, tenant_id, branch_id, status, opened_at, [tenant_id+branch_id], [tenant_id+branch_id+status]',
      orders: 'id, &client_event_id, tenant_id, branch_id, shift_id, invoice_number, created_at, [tenant_id+created_at], [tenant_id+branch_id]',
      credit_notes: 'id, &client_event_id, tenant_id, branch_id, shift_id, original_order_id, created_at, [tenant_id+branch_id]',
      qr_pending_orders: 'id, &client_event_id, tenant_id, branch_id, status, created_at, [tenant_id+branch_id]',
      kds_tickets: 'id, tenant_id, branch_id, order_id, status, created_at, [tenant_id+branch_id], [tenant_id+branch_id+status]',
      waiter_calls: 'id, tenant_id, branch_id, status, created_at, [tenant_id+branch_id]',
      coupons: 'id, tenant_id, active, [tenant_id+code]',
      customers: 'id, tenant_id, [tenant_id+phone]',
      customer_payments: 'id, &client_event_id, tenant_id, branch_id, customer_id, shift_id, payment_date, created_at, [tenant_id+customer_id], [tenant_id+branch_id]',
      suppliers: 'id, tenant_id',
      purchases: 'id, &client_event_id, tenant_id, branch_id, purchase_date, payment_status, [tenant_id+branch_id]',
      expenses: 'id, &client_event_id, tenant_id, branch_id, expense_date, [tenant_id+branch_id]',
      waste_logs: 'id, &client_event_id, tenant_id, branch_id, waste_date, kind, created_at, [tenant_id+branch_id]',
      production_batches: 'id, &client_event_id, tenant_id, branch_id, product_id, production_date, created_at, [tenant_id+branch_id]',
      pre_orders: 'id, &client_event_id, tenant_id, branch_id, delivery_date, status, created_at, [tenant_id+branch_id]',
      feedbacks: 'id, tenant_id, created_at',
      audit_logs: 'id, tenant_id, event_type, created_at',
      held_orders: 'id, tenant_id, branch_id, held_at, [tenant_id+branch_id]',
      table_tabs: 'id, tenant_id, branch_id, status, table_number, updated_at, [tenant_id+branch_id], [tenant_id+branch_id+status]',
      sync_outbox: '++id, &client_event_id, tenant_id, status, entity_type, next_retry_at, created_at',
      app_meta: 'key',
    });
  }
}

export const db = new NuzumPOSDatabase();

export interface OutboxRuntimeContext {
  tenantId: string | null;
  demoMode: boolean;
  isSuperAdmin: boolean;
}

let outboxRuntimeContext: OutboxRuntimeContext = {
  tenantId: null,
  demoMode: false,
  isSuperAdmin: false,
};

let autoSyncTrigger: (() => void) | null = null;

export function setOutboxRuntimeContext(ctx: OutboxRuntimeContext): void {
  outboxRuntimeContext = { ...ctx };
}

export function getOutboxRuntimeContext(): OutboxRuntimeContext {
  return outboxRuntimeContext;
}

export function setOutboxAutoSyncCallback(cb: (() => void) | null): void {
  autoSyncTrigger = cb;
}

export function isDemoTenantId(tenantId: string | null | undefined): boolean {
  return tenantId === DEMO_IDS.TENANT_ALASALAH || tenantId === DEMO_IDS.TENANT_RASHFA;
}

export function shouldSkipOutboxForTenant(tenantId?: string | null): boolean {
  if (outboxRuntimeContext.demoMode) return true;
  // Never enqueue demo tenant records in live runtime, while keeping unit tests using DEMO_IDS with demoMode=false working
  if (import.meta.env.MODE !== 'test' && isDemoTenantId(tenantId)) return true;
  return false;
}

/**
 * Atomic Dexie transaction writing a domain record AND enqueueing its sync_outbox event together.
 * Ensures zero data loss on browser crash or sudden offline drop.
 * Coalesces duplicate `client_event_id` entries in place to avoid IndexedDB ConstraintError on edits.
 */
export async function writeWithOutbox<T extends object>(params: {
  table: Table<T, string>;
  record: T;
  tenantId: string;
  entityType: SyncEntityType;
  operation?: SyncOperation;
  rpcName?: string;
  clientEventId?: string;
  outboxPayload?: Record<string, unknown>;
}): Promise<string> {
  const clientEventId = params.clientEventId || generateUuidV4();
  const skipOutbox = shouldSkipOutboxForTenant(params.tenantId);
  const outboxEntry: SyncOutboxItem = {
    client_event_id: clientEventId,
    tenant_id: params.tenantId,
    entity_type: params.entityType,
    operation: params.operation ?? 'upsert',
    rpc_name: params.rpcName,
    payload: params.outboxPayload ?? (params.record as Record<string, unknown>),
    status: 'pending',
    retry_count: 0,
    last_error: null,
    next_retry_at: Date.now(),
    created_at: new Date().toISOString(),
  };

  await db.transaction('rw', params.table, db.sync_outbox, async () => {
    await params.table.put(params.record);
    if (!skipOutbox) {
      const existing = await db.sync_outbox.where('client_event_id').equals(clientEventId).first();
      if (existing?.id !== undefined) {
        await db.sync_outbox.put({ ...outboxEntry, id: existing.id });
      } else {
        await db.sync_outbox.put(outboxEntry);
      }
    }
  });

  if (!skipOutbox && autoSyncTrigger) {
    autoSyncTrigger();
  }

  const recId =
    typeof (params.record as { id?: unknown })?.id === 'string'
      ? (params.record as { id: string }).id
      : null;
  broadcastLocalChange(params.tenantId, params.entityType, recId);

  return clientEventId;
}

export async function deleteWithOutbox(params: {
  table: Table<unknown, string>;
  id: string;
  tenantId: string;
  entityType: SyncEntityType;
}): Promise<string> {
  const clientEventId = generateUuidV4();
  const skipOutbox = outboxRuntimeContext.demoMode;
  const outboxEntry: SyncOutboxItem = {
    client_event_id: clientEventId,
    tenant_id: params.tenantId,
    entity_type: params.entityType,
    operation: 'delete',
    payload: { id: params.id, tenant_id: params.tenantId },
    status: 'pending',
    retry_count: 0,
    last_error: null,
    next_retry_at: Date.now(),
    created_at: new Date().toISOString(),
  };

  await db.transaction('rw', params.table, db.sync_outbox, async () => {
    await params.table.delete(params.id);
    if (!skipOutbox) {
      await db.sync_outbox.put(outboxEntry);
    }
  });

  if (!skipOutbox && autoSyncTrigger) {
    autoSyncTrigger();
  }

  broadcastLocalChange(params.tenantId, params.entityType, params.id);

  return clientEventId;
}

// Deterministic UUIDs for initial offline demo tenants so Postgres & Dexie match 1:1
export const DEMO_IDS = {
  TENANT_ALASALAH: '11111111-1111-4111-8111-111111111101',
  TENANT_RASHFA: '11111111-1111-4111-8111-111111111102',
  BRANCH_MAIN_1: '22222222-2222-4222-8222-222222222101',
  BRANCH_NORTH_1: '22222222-2222-4222-8222-222222222102',
  BRANCH_MAIN_2: '22222222-2222-4222-8222-222222222201',
  STAFF_OWNER_1: '33333333-3333-4333-8333-333333333101',
  STAFF_MGR_1: '33333333-3333-4333-8333-333333333102',
  STAFF_CASHIER_1: '33333333-3333-4333-8333-333333333103',
  STAFF_OWNER_2: '33333333-3333-4333-8333-333333333201',
  STAFF_CASHIER_2: '33333333-3333-4333-8333-333333333202',
  CAT_BURGERS: '44444444-4444-4444-8444-444444444101',
  CAT_APPETIZERS: '44444444-4444-4444-8444-444444444102',
  CAT_DRINKS: '44444444-4444-4444-8444-444444444103',
  CAT_DESSERTS: '44444444-4444-4444-8444-444444444104',
  CAT_RASHFA_HOT: '44444444-4444-4444-8444-444444444201',
  CAT_RASHFA_COLD: '44444444-4444-4444-8444-444444444202',
  MAT_BEEF: '55555555-5555-4555-8555-555555555101',
  MAT_CHICKEN: '55555555-5555-4555-8555-555555555102',
  MAT_BUN: '55555555-5555-4555-8555-555555555103',
  MAT_CHEESE: '55555555-5555-4555-8555-555555555104',
  MAT_FRIES: '55555555-5555-4555-8555-555555555105',
  MAT_COFFEE: '55555555-5555-4555-8555-555555555106',
  MAT_MILK: '55555555-5555-4555-8555-555555555107',
  MAT_CUP: '55555555-5555-4555-8555-555555555108',
  MAT_BOX: '55555555-5555-4555-8555-555555555109',
  PROD_1: '66666666-6666-4666-8666-666666666101',
  PROD_2: '66666666-6666-4666-8666-666666666102',
  PROD_3: '66666666-6666-4666-8666-666666666103',
  PROD_4: '66666666-6666-4666-8666-666666666104',
  PROD_5: '66666666-6666-4666-8666-666666666105',
  PROD_6: '66666666-6666-4666-8666-666666666106',
  PROD_7: '66666666-6666-4666-8666-666666666107',
  PROD_8: '66666666-6666-4666-8666-666666666108',
  PROD_9: '66666666-6666-4666-8666-666666666109',
  PROD_10: '66666666-6666-4666-8666-666666666110',
  PROD_11: '66666666-6666-4666-8666-666666666111',
  PROD_R1: '66666666-6666-4666-8666-666666666201',
  PROD_R2: '66666666-6666-4666-8666-666666666202',
  SHIFT_1: '77777777-7777-4777-8777-777777777101',
  SUP_1: '88888888-8888-4888-8888-888888888101',
  SUP_2: '88888888-8888-4888-8888-888888888102',
} as const;

let seedPromise: Promise<void> | null = null;

export async function seedInitialDemoDataIfEmpty(): Promise<void> {
  if (seedPromise) return seedPromise;
  seedPromise = (async () => {
    const existingPlans = await db.plan_matrix.count();
    if (existingPlans === 0) {
      await db.plan_matrix.bulkPut(Object.values(DEFAULT_PLAN_MATRIX));
    }

    const existingDemoTenant = await db.tenants.get(DEMO_IDS.TENANT_ALASALAH);
    if (existingDemoTenant) return;

    // Avoid Dexie `&slug` ConstraintError if a real production tenant already owns 'alasalah' or 'rashfa'
    const conflictAlasalah = await db.tenants.where('slug').equals('alasalah').first();
    const conflictRashfa = await db.tenants.where('slug').equals('rashfa').first();
    const alasalahSlug =
      conflictAlasalah && conflictAlasalah.id !== DEMO_IDS.TENANT_ALASALAH
        ? 'demo-alasalah'
        : 'alasalah';
    const rashfaSlug =
      conflictRashfa && conflictRashfa.id !== DEMO_IDS.TENANT_RASHFA ? 'demo-rashfa' : 'rashfa';

    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const exp180 = toLocalDateIso(now + 86400000 * 180);
    const exp14 = toLocalDateIso(now + 86400000 * 14);

    const tenants: Tenant[] = [
      {
        id: DEMO_IDS.TENANT_ALASALAH,
        slug: alasalahSlug,
        name_ar: 'مطعم ومقهى الأصالة',
        name_en: 'Al-Asalah Restaurant & Cafe',
        business_type: 'مطعم وكافيه',
        logo_url: '',
        logo_emoji: '🌿',
        primary_color: '#1E4D3B',
        accent_color: '#D97706',
        vat_number: '310123456700003',
        cr_number: '1010456789',
        address: 'القصيم - بريدة - طريق الملك عبدالعزيز',
        phone: '0500123456',
        footer_note: 'شكراً لزيارتكم ونتمنى لكم وجبة شهية!',
        currency_code: 'SAR',
        currency_symbol: 'ر.س',
        vat_mode: 'exclusive',
        vat_rate: 15,
        table_count: 12,
        plan_id: 'pro',
        subscription_status: 'active',
        expires_at: exp180,
        feature_overrides: null,
        menu_design: getDefaultMenuDesignConfig('#1E4D3B', '#D97706'),
        qr_design: getDefaultQRDesign(),
        zatca_config: {
          env: 'sandbox',
          icv: 0,
          last_pih: ZATCA_GENESIS_PIH,
          street: 'طريق الملك عبدالعزيز',
          building: '1234',
          district: 'الريان',
          city: 'بريدة',
          postal_code: '52379',
          proxy_url: '',
        },
        active_branch_id: DEMO_IDS.BRANCH_MAIN_1,
        sound_enabled: true,
        pos_lang_mode: 'both',
        kds_lang_mode: 'both',
        menu_lang_mode: 'both',
        created_at: new Date(now - 86400000 * 30).toISOString(),
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.TENANT_RASHFA,
        slug: rashfaSlug,
        name_ar: 'مقهى رشفة المختص',
        name_en: 'Rashfah Specialty Coffee',
        business_type: 'مقهى مختص',
        logo_url: '',
        logo_emoji: '☕',
        primary_color: '#7C2D12',
        accent_color: '#D97706',
        vat_number: '310987654300003',
        cr_number: '1010998877',
        address: 'الرياض - حي حطين - بوليفارد',
        phone: '0554321987',
        footer_note: 'قهوتك محمصة طازجة يومياً • أهلاً بك!',
        currency_code: 'SAR',
        currency_symbol: 'ر.س',
        vat_mode: 'exclusive',
        vat_rate: 15,
        table_count: 8,
        plan_id: 'basic',
        subscription_status: 'trial',
        expires_at: exp14,
        feature_overrides: null,
        menu_design: getDefaultMenuDesignConfig('#7C2D12', '#D97706'),
        qr_design: getDefaultQRDesign(),
        zatca_config: {
          env: 'sandbox',
          icv: 0,
          last_pih: ZATCA_GENESIS_PIH,
          street: 'بوليفارد حطين',
          building: '402',
          district: 'حطين',
          city: 'الرياض',
          postal_code: '13513',
          proxy_url: '',
        },
        active_branch_id: DEMO_IDS.BRANCH_MAIN_2,
        sound_enabled: true,
        pos_lang_mode: 'both',
        kds_lang_mode: 'both',
        menu_lang_mode: 'both',
        created_at: new Date(now - 86400000 * 5).toISOString(),
        updated_at: nowIso,
      },
    ];

    const branches: Branch[] = [
      { id: DEMO_IDS.BRANCH_MAIN_1, tenant_id: DEMO_IDS.TENANT_ALASALAH, name: 'الفرع الرئيسي - بريدة', address: 'بريدة', phone: '0500123456', is_main: true, active: true },
      { id: DEMO_IDS.BRANCH_NORTH_1, tenant_id: DEMO_IDS.TENANT_ALASALAH, name: 'فرع الأسياح', address: 'الأسياح', phone: '0500123457', is_main: false, active: true },
      { id: DEMO_IDS.BRANCH_MAIN_2, tenant_id: DEMO_IDS.TENANT_RASHFA, name: 'فرع حطين - الرياض', address: 'الرياض', phone: '0554321987', is_main: true, active: true },
    ];

    const [ownerPin1, mgrPin1, cashPin1, ownerPin2, cashPin2, superAdminPassHash, superAdminPinHash] = await Promise.all([
      hashPin('1234', DEMO_IDS.TENANT_ALASALAH),
      hashPin('2222', DEMO_IDS.TENANT_ALASALAH),
      hashPin('1111', DEMO_IDS.TENANT_ALASALAH),
      hashPin('1234', DEMO_IDS.TENANT_RASHFA),
      hashPin('1111', DEMO_IDS.TENANT_RASHFA),
      hashPin('admin123', 'super_admin'),
      hashPin('999999', 'super_admin'),
    ]);

    const staff: StaffMember[] = [
      {
        id: DEMO_IDS.STAFF_OWNER_1,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        auth_user_id: null,
        name: 'المدير العام (المالك)',
        username: 'owner@alasalah',
        role: 'owner',
        pin_hash: ownerPin1,
        active: true,
        permissions: ROLE_DEFAULT_PERMISSIONS.owner,
        created_at: nowIso,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.STAFF_MGR_1,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        auth_user_id: null,
        name: 'سارة - مشرفة الفرع',
        username: 'sara@alasalah',
        role: 'manager',
        pin_hash: mgrPin1,
        active: true,
        permissions: ROLE_DEFAULT_PERMISSIONS.manager,
        created_at: nowIso,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.STAFF_CASHIER_1,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        auth_user_id: null,
        name: 'أحمد - كاشير الصباح',
        username: 'cashier@alasalah',
        role: 'cashier',
        pin_hash: cashPin1,
        active: true,
        permissions: ROLE_DEFAULT_PERMISSIONS.cashier,
        created_at: nowIso,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.STAFF_OWNER_2,
        tenant_id: DEMO_IDS.TENANT_RASHFA,
        branch_id: DEMO_IDS.BRANCH_MAIN_2,
        auth_user_id: null,
        name: 'مدير مقهى رشفة',
        username: 'owner@rashfa',
        role: 'owner',
        pin_hash: ownerPin2,
        active: true,
        permissions: ROLE_DEFAULT_PERMISSIONS.owner,
        created_at: nowIso,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.STAFF_CASHIER_2,
        tenant_id: DEMO_IDS.TENANT_RASHFA,
        branch_id: DEMO_IDS.BRANCH_MAIN_2,
        auth_user_id: null,
        name: 'خالد - باريستا كاشير',
        username: 'cashier@rashfa',
        role: 'cashier',
        pin_hash: cashPin2,
        active: true,
        permissions: ROLE_DEFAULT_PERMISSIONS.cashier,
        created_at: nowIso,
        updated_at: nowIso,
      },
    ];

    const categories: Category[] = [
      { id: DEMO_IDS.CAT_BURGERS, tenant_id: DEMO_IDS.TENANT_ALASALAH, name_ar: 'برجر', name_en: 'Burgers', emoji: '🍔', sort_order: 1, active: true, updated_at: nowIso },
      { id: DEMO_IDS.CAT_APPETIZERS, tenant_id: DEMO_IDS.TENANT_ALASALAH, name_ar: 'مقبلات', name_en: 'Appetizers', emoji: '🍟', sort_order: 2, active: true, updated_at: nowIso },
      { id: DEMO_IDS.CAT_DRINKS, tenant_id: DEMO_IDS.TENANT_ALASALAH, name_ar: 'مشروبات', name_en: 'Drinks', emoji: '🧋', sort_order: 3, active: true, updated_at: nowIso },
      { id: DEMO_IDS.CAT_DESSERTS, tenant_id: DEMO_IDS.TENANT_ALASALAH, name_ar: 'حلويات', name_en: 'Desserts', emoji: '🍰', sort_order: 4, active: true, updated_at: nowIso },
      { id: DEMO_IDS.CAT_RASHFA_HOT, tenant_id: DEMO_IDS.TENANT_RASHFA, name_ar: 'قهوة ساخنة', name_en: 'Hot Coffee', emoji: '☕', sort_order: 1, active: true, updated_at: nowIso },
      { id: DEMO_IDS.CAT_RASHFA_COLD, tenant_id: DEMO_IDS.TENANT_RASHFA, name_ar: 'قهوة باردة', name_en: 'Iced Coffee', emoji: '🧊', sort_order: 2, active: true, updated_at: nowIso },
    ];

    const rawMaterials: RawMaterial[] = [
      { id: DEMO_IDS.MAT_BEEF, tenant_id: DEMO_IDS.TENANT_ALASALAH, branch_id: DEMO_IDS.BRANCH_MAIN_1, name: 'لحم أنجوس مفروم', category: 'لحوم', unit: 'جم', current_stock: 4500, min_threshold: 900, unit_cost: 0.055, updated_at: nowIso },
      { id: DEMO_IDS.MAT_CHICKEN, tenant_id: DEMO_IDS.TENANT_ALASALAH, branch_id: DEMO_IDS.BRANCH_MAIN_1, name: 'صدر دجاج طازج', category: 'دواجن', unit: 'جم', current_stock: 3200, min_threshold: 800, unit_cost: 0.035, updated_at: nowIso },
      { id: DEMO_IDS.MAT_BUN, tenant_id: DEMO_IDS.TENANT_ALASALAH, branch_id: DEMO_IDS.BRANCH_MAIN_1, name: 'خبز بريوش للبرجر', category: 'مخبوزات', unit: 'حبة', current_stock: 60, min_threshold: 15, unit_cost: 1.5, updated_at: nowIso },
      { id: DEMO_IDS.MAT_CHEESE, tenant_id: DEMO_IDS.TENANT_ALASALAH, branch_id: DEMO_IDS.BRANCH_MAIN_1, name: 'شرائح جبن شيدر', category: 'ألبان', unit: 'شريحة', current_stock: 85, min_threshold: 20, unit_cost: 0.9, updated_at: nowIso },
      { id: DEMO_IDS.MAT_FRIES, tenant_id: DEMO_IDS.TENANT_ALASALAH, branch_id: DEMO_IDS.BRANCH_MAIN_1, name: 'بطاطس مجمدة', category: 'مفرزنات', unit: 'جم', current_stock: 5000, min_threshold: 1000, unit_cost: 0.015, updated_at: nowIso },
      { id: DEMO_IDS.MAT_COFFEE, tenant_id: DEMO_IDS.TENANT_ALASALAH, branch_id: DEMO_IDS.BRANCH_MAIN_1, name: 'بن إسبريسو مختص', category: 'قهوة', unit: 'جم', current_stock: 1500, min_threshold: 300, unit_cost: 0.12, updated_at: nowIso },
      { id: DEMO_IDS.MAT_MILK, tenant_id: DEMO_IDS.TENANT_ALASALAH, branch_id: DEMO_IDS.BRANCH_MAIN_1, name: 'حليب طازج', category: 'ألبان', unit: 'مل', current_stock: 12000, min_threshold: 2500, unit_cost: 0.008, updated_at: nowIso },
      { id: DEMO_IDS.MAT_CUP, tenant_id: DEMO_IDS.TENANT_ALASALAH, branch_id: DEMO_IDS.BRANCH_MAIN_1, name: 'كوب مشروب بارد بغطاء', category: 'تغليف', unit: 'حبة', current_stock: 140, min_threshold: 30, unit_cost: 0.45, updated_at: nowIso },
      { id: DEMO_IDS.MAT_BOX, tenant_id: DEMO_IDS.TENANT_ALASALAH, branch_id: DEMO_IDS.BRANCH_MAIN_1, name: 'علبة برجر كرافت', category: 'تغليف', unit: 'حبة', current_stock: 110, min_threshold: 25, unit_cost: 0.65, updated_at: nowIso },
    ];

    const products: Product[] = [
      {
        id: DEMO_IDS.PROD_1,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: DEMO_IDS.CAT_BURGERS,
        name_ar: 'برجر الأصالة كلاسيك',
        name_en: 'Classic Al-Asalah Burger',
        description: 'شريحة لحم أنجوس طازجة، جبنة شيدر، خس، طماطم وصوص الأصالة الخاص',
        barcode: '1001',
        emoji: '🍔',
        image_url: '',
        price: 32,
        cost: 12.5,
        calories: 640,
        tags: { spicy: false, isNew: false, veg: false },
        allergens: ['gluten', 'dairy', 'sesame'],
        modifiers: [
          { id: 'm1', name_ar: 'جبنة شيدر إضافية', name_en: 'Extra Cheddar Cheese', price: 4, cost: 1.5 },
          { id: 'm2', name_ar: 'شريحة لحم دبل', name_en: 'Double Beef Patty', price: 12, cost: 5.5 },
          { id: 'm3', name_ar: 'صوص ترافل جانبي', name_en: 'Side Truffle Sauce', price: 5, cost: 1.5 },
        ],
        removals: [
          { id: 'r1', name_ar: 'بدون بصل', name_en: 'No Onions' },
          { id: 'r2', name_ar: 'بدون مخلل', name_en: 'No Pickles' },
          { id: 'r3', name_ar: 'بدون كاتشب', name_en: 'No Ketchup' },
        ],
        available: true,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.PROD_2,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: DEMO_IDS.CAT_BURGERS,
        name_ar: 'برجر دجاج مقرمش',
        name_en: 'Crispy Chicken Burger',
        description: 'صدر دجاج مقرمش متبل، كول سلو، جبنة وصوص الثوم المدخن',
        barcode: '1002',
        emoji: '🍗',
        image_url: '',
        price: 28,
        cost: 10,
        calories: 580,
        tags: { spicy: false, isNew: false, veg: false },
        allergens: ['gluten', 'dairy', 'eggs'],
        modifiers: [
          { id: 'm2_1', name_ar: 'جبنة شيدر إضافية', name_en: 'Extra Cheddar Cheese', price: 4, cost: 1.5 },
          { id: 'm2_2', name_ar: 'هالبينو إضافي', name_en: 'Extra Jalapeno', price: 3, cost: 0.8 },
        ],
        removals: [
          { id: 'r2_1', name_ar: 'بدون مايونيز', name_en: 'No Mayo' },
          { id: 'r2_2', name_ar: 'بدون كول سلو', name_en: 'No Coleslaw' },
        ],
        available: true,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.PROD_3,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: DEMO_IDS.CAT_BURGERS,
        name_ar: 'دبل تشيز برجر ترافل',
        name_en: 'Double Truffle Cheeseburger',
        description: 'شريحتان من اللحم المشوي مع صلصة الترافل الفاخرة وجبنة سويسرية',
        barcode: '1003',
        emoji: '🥩',
        image_url: '',
        price: 42,
        cost: 16.5,
        calories: 820,
        tags: { spicy: false, isNew: true, veg: false },
        allergens: ['gluten', 'dairy'],
        modifiers: [{ id: 'm3_1', name_ar: 'جبنة سويسرية إضافية', name_en: 'Extra Swiss Cheese', price: 5, cost: 2 }],
        removals: [{ id: 'r3_1', name_ar: 'بدون بصل', name_en: 'No Onions' }],
        available: true,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.PROD_4,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: DEMO_IDS.CAT_APPETIZERS,
        name_ar: 'بطاطس بالجبن والهالبينو',
        name_en: 'Cheese & Jalapeno Fries',
        description: 'بطاطس ذهبية مقرمشة مغطاة بصوص الجبن الدافئ وشرائح الهالبينو',
        barcode: '1004',
        emoji: '🍟',
        image_url: '',
        price: 18,
        cost: 5.5,
        calories: 460,
        tags: { spicy: true, isNew: false, veg: true },
        allergens: ['dairy'],
        modifiers: [],
        removals: [
          { id: 'r4_1', name_ar: 'بدون هالبينو', name_en: 'No Jalapeno' },
          { id: 'r4_2', name_ar: 'بدون جبن', name_en: 'No Cheese' },
        ],
        available: true,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.PROD_5,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: DEMO_IDS.CAT_APPETIZERS,
        name_ar: 'أصابع موزاريلا مقرمشة',
        name_en: 'Crispy Mozzarella Sticks',
        description: '6 قطع من جبنة الموزاريلا الذائبة تقدم مع صلصة المارينارا',
        barcode: '1005',
        emoji: '🧀',
        image_url: '',
        price: 22,
        cost: 7.5,
        calories: 410,
        tags: { spicy: false, isNew: false, veg: true },
        allergens: ['gluten', 'dairy'],
        modifiers: [],
        removals: [],
        available: true,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.PROD_6,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: DEMO_IDS.CAT_APPETIZERS,
        name_ar: 'ديناميت شرمب',
        name_en: 'Dynamite Shrimp',
        description: 'روبيان مقرمش مغموس بصلصة الديناميت الحارة الحلوة',
        barcode: '1006',
        emoji: '🍤',
        image_url: '',
        price: 34,
        cost: 13,
        calories: 520,
        tags: { spicy: true, isNew: false, veg: false },
        allergens: ['seafood', 'gluten', 'eggs'],
        modifiers: [],
        removals: [],
        available: true,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.PROD_7,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: DEMO_IDS.CAT_DRINKS,
        name_ar: 'موهيتو فراولة ونعناع',
        name_en: 'Strawberry Mint Mojito',
        description: 'انتعاش الفراولة الطازجة مع أوراق النعناع والليمون والصودا',
        barcode: '1007',
        emoji: '🍹',
        image_url: '',
        price: 18,
        cost: 4.5,
        calories: 140,
        tags: { spicy: false, isNew: true, veg: true },
        allergens: [],
        modifiers: [],
        removals: [{ id: 'r7_1', name_ar: 'بدون ثلج', name_en: 'No Ice' }],
        available: true,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.PROD_8,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: DEMO_IDS.CAT_DRINKS,
        name_ar: 'آيس سبانش لاتيه',
        name_en: 'Iced Spanish Latte',
        description: 'إسبريسو فاخر مع الحليب البارد والحليب المكثف المحلى',
        barcode: '1008',
        emoji: '🧋',
        image_url: '',
        price: 19,
        cost: 5,
        calories: 230,
        tags: { spicy: false, isNew: false, veg: true },
        allergens: ['dairy'],
        modifiers: [
          { id: 'm4', name_ar: 'إكسترا شوت إسبريسو', name_en: 'Extra Espresso Shot', price: 4, cost: 1.2 },
          { id: 'm5', name_ar: 'حليب شوفان', name_en: 'Oat Milk', price: 5, cost: 2 },
        ],
        removals: [
          { id: 'r8_1', name_ar: 'بدون ثلج', name_en: 'No Ice' },
          { id: 'r8_2', name_ar: 'سكر خفيف', name_en: 'Less Sugar' },
        ],
        available: true,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.PROD_9,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: DEMO_IDS.CAT_DRINKS,
        name_ar: 'عصير برتقال طازج',
        name_en: 'Fresh Orange Juice',
        description: 'عصير برتقال طبيعي 100% معصور طازجاً عند الطلب',
        barcode: '1009',
        emoji: '🍊',
        image_url: '',
        price: 15,
        cost: 4,
        calories: 110,
        tags: { spicy: false, isNew: false, veg: true },
        allergens: [],
        modifiers: [],
        removals: [],
        available: true,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.PROD_10,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: DEMO_IDS.CAT_DESSERTS,
        name_ar: 'كيكة العسل الروسية',
        name_en: 'Russian Honey Cake',
        description: 'طبقات هشة من بسكويت العسل المحمص وكريمة الفانيليا الغنية',
        barcode: '1010',
        emoji: '🍰',
        image_url: '',
        price: 24,
        cost: 8,
        calories: 390,
        tags: { spicy: false, isNew: false, veg: true },
        allergens: ['gluten', 'dairy', 'eggs', 'nuts'],
        modifiers: [],
        removals: [],
        available: true,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.PROD_11,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: DEMO_IDS.CAT_DESSERTS,
        name_ar: 'وافل بلجيكي بالشوكولاتة',
        name_en: 'Belgian Chocolate Waffle',
        description: 'وافل ساخن مغطى بالشوكولاتة البلجيكية الفاخرة وقطع الفراولة',
        barcode: '1011',
        emoji: '🧇',
        image_url: '',
        price: 26,
        cost: 8.5,
        calories: 480,
        tags: { spicy: false, isNew: false, veg: true },
        allergens: ['gluten', 'dairy', 'eggs'],
        modifiers: [],
        removals: [],
        available: true,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.PROD_R1,
        tenant_id: DEMO_IDS.TENANT_RASHFA,
        category_id: DEMO_IDS.CAT_RASHFA_HOT,
        name_ar: 'فلات وايت مختص',
        name_en: 'Specialty Flat White',
        description: 'إسبريسو مزدوج من محاصيل إثيوبية مع حليب مبخر مخملي',
        barcode: '2001',
        emoji: '☕',
        image_url: '',
        price: 18,
        cost: 4.5,
        calories: 130,
        tags: { spicy: false, isNew: false, veg: true },
        allergens: ['dairy'],
        modifiers: [{ id: 'rm1', name_ar: 'حليب شوفان', name_en: 'Oat Milk', price: 5, cost: 2 }],
        removals: [],
        available: true,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.PROD_R2,
        tenant_id: DEMO_IDS.TENANT_RASHFA,
        category_id: DEMO_IDS.CAT_RASHFA_COLD,
        name_ar: 'V60 مقطرة باردة',
        name_en: 'Iced V60 Pour Over',
        description: 'قهوة مقطرة بإيحاءات الفواكه والياسمين',
        barcode: '2002',
        emoji: '🧊',
        image_url: '',
        price: 22,
        cost: 6,
        calories: 5,
        tags: { spicy: false, isNew: true, veg: true },
        allergens: [],
        modifiers: [],
        removals: [],
        available: true,
        updated_at: nowIso,
      },
    ];

    const recipes: ProductRecipe[] = [
      { id: generateUuidV4(), tenant_id: DEMO_IDS.TENANT_ALASALAH, product_id: DEMO_IDS.PROD_1, material_id: DEMO_IDS.MAT_BEEF, qty_per_unit: 150 },
      { id: generateUuidV4(), tenant_id: DEMO_IDS.TENANT_ALASALAH, product_id: DEMO_IDS.PROD_1, material_id: DEMO_IDS.MAT_BUN, qty_per_unit: 1 },
      { id: generateUuidV4(), tenant_id: DEMO_IDS.TENANT_ALASALAH, product_id: DEMO_IDS.PROD_1, material_id: DEMO_IDS.MAT_CHEESE, qty_per_unit: 1 },
      { id: generateUuidV4(), tenant_id: DEMO_IDS.TENANT_ALASALAH, product_id: DEMO_IDS.PROD_1, material_id: DEMO_IDS.MAT_BOX, qty_per_unit: 1 },
      { id: generateUuidV4(), tenant_id: DEMO_IDS.TENANT_ALASALAH, product_id: DEMO_IDS.PROD_2, material_id: DEMO_IDS.MAT_CHICKEN, qty_per_unit: 140 },
      { id: generateUuidV4(), tenant_id: DEMO_IDS.TENANT_ALASALAH, product_id: DEMO_IDS.PROD_2, material_id: DEMO_IDS.MAT_BUN, qty_per_unit: 1 },
      { id: generateUuidV4(), tenant_id: DEMO_IDS.TENANT_ALASALAH, product_id: DEMO_IDS.PROD_4, material_id: DEMO_IDS.MAT_FRIES, qty_per_unit: 180 },
      { id: generateUuidV4(), tenant_id: DEMO_IDS.TENANT_ALASALAH, product_id: DEMO_IDS.PROD_8, material_id: DEMO_IDS.MAT_COFFEE, qty_per_unit: 18 },
      { id: generateUuidV4(), tenant_id: DEMO_IDS.TENANT_ALASALAH, product_id: DEMO_IDS.PROD_8, material_id: DEMO_IDS.MAT_MILK, qty_per_unit: 200 },
      { id: generateUuidV4(), tenant_id: DEMO_IDS.TENANT_ALASALAH, product_id: DEMO_IDS.PROD_8, material_id: DEMO_IDS.MAT_CUP, qty_per_unit: 1 },
    ];

    const shift1: Shift = {
      id: DEMO_IDS.SHIFT_1,
      tenant_id: DEMO_IDS.TENANT_ALASALAH,
      branch_id: DEMO_IDS.BRANCH_MAIN_1,
      shift_number: 'SHF-1001',
      status: 'open',
      opened_by_staff_id: DEMO_IDS.STAFF_OWNER_1,
      opened_by_name: 'المدير العام (المالك)',
      closed_by_staff_id: null,
      closed_by_name: '',
      opening_cash: 250,
      cash_movements: [],
      expected_cash: 250,
      actual_cash: null,
      variance: null,
      z_snapshot: null,
      notes: 'عهدة وردية الصباح الافتراضية',
      opened_at: new Date(now - 1000 * 60 * 90).toISOString(),
      closed_at: null,
    };

    const sampleOrders: Order[] = [
      {
        id: generateUuidV4(),
        client_event_id: generateUuidV4(),
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        shift_id: DEMO_IDS.SHIFT_1,
        invoice_number: 'INV-1001',
        pager_number: '101',
        source: 'POS',
        order_type: 'dine_in',
        table_number: '2',
        customer_name: '',
        customer_phone: '',
        notes: '',
        items: [
          { cart_key: DEMO_IDS.PROD_1, product_id: DEMO_IDS.PROD_1, name_ar: 'برجر الأصالة كلاسيك', name_en: 'Classic Al-Asalah Burger', emoji: '🍔', qty: 2, unit_price: 32, unit_cost: 12.5, modifiers: [], removals: [], item_note: '' },
          { cart_key: DEMO_IDS.PROD_4, product_id: DEMO_IDS.PROD_4, name_ar: 'بطاطس بالجبن والهالبينو', name_en: 'Cheese & Jalapeno Fries', emoji: '🍟', qty: 1, unit_price: 18, unit_cost: 5.5, modifiers: [], removals: [], item_note: '' },
        ],
        subtotal: 82,
        discount_amount: 0,
        coupon_code: null,
        vat_amount: 12.3,
        total: 94.3,
        total_cost: 30.5,
        payment_method: 'card',
        cash_paid: 0,
        card_paid: 94.3,
        cash_received: 0,
        cash_change: 0,
        cashier_staff_id: DEMO_IDS.STAFF_CASHIER_1,
        cashier_name: 'أحمد - كاشير الصباح',
        zatca_icv: null,
        zatca_uuid: null,
        zatca_hash: null,
        zatca_pih: null,
        zatca_status: 'pending_report',
        created_at: new Date(now - 1000 * 60 * 45).toISOString(),
      },
    ];

    const suppliers: Supplier[] = [
      { id: DEMO_IDS.SUP_1, tenant_id: DEMO_IDS.TENANT_ALASALAH, name: 'شركة المراعي واللحوم الطازجة للتوريد', phone: '0501234567', vat_number: '300145678900003', notes: 'توريد يومي صباحاً', created_at: nowIso },
      { id: DEMO_IDS.SUP_2, tenant_id: DEMO_IDS.TENANT_ALASALAH, name: 'مؤسسة الإتقان للتغليف والمستهلكات', phone: '0559876543', vat_number: '310987654300003', notes: 'سداد خلال 14 يوماً', created_at: nowIso },
    ];

    const todayStr = toLocalDateIso(now);
    const purchases: Purchase[] = [
      {
        id: generateUuidV4(),
        client_event_id: generateUuidV4(),
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        reference_number: 'PUR-1001',
        purchase_date: todayStr,
        supplier_id: DEMO_IDS.SUP_1,
        supplier_name: 'شركة المراعي واللحوم الطازجة للتوريد',
        category: 'مواد خام ومكونات',
        vat_mode: 'exclusive',
        vat_rate: 15,
        items: [{ name: 'لحم أنجوس طازج مفروم', unit: 'كجم', qty: 4, unit_cost: 38, line_total: 152, linked_material_id: DEMO_IDS.MAT_BEEF, linked_product_id: null, update_product_cost: false }],
        subtotal: 152,
        vat_amount: 22.8,
        total: 174.8,
        paid_amount: 174.8,
        remaining_amount: 0,
        payment_status: 'paid',
        payments: [{ id: 'pay_1', date: todayStr, amount: 174.8, method: 'transfer', note: 'سداد فوري' }],
        notes: 'توريد صباحي معتمد',
        created_at: nowIso,
      },
    ];

    const expenses: Expense[] = [
      {
        id: generateUuidV4(),
        client_event_id: generateUuidV4(),
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        title: 'فاتورة الكهرباء والمياه الشهرية',
        category: 'كهرباء ومياه',
        amount: 120,
        expense_date: todayStr,
        notes: 'سداد إلكتروني',
        created_at: nowIso,
      },
    ];

    const coupons: Coupon[] = [
      {
        id: generateUuidV4(),
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        code: 'WELCOME10',
        type: 'percent',
        value: 10,
        min_order: 0,
        expires_at: '',
        active: true,
        uses_count: 0,
        created_at: nowIso,
      },
    ];

    await db.transaction(
      'rw',
      [
        db.tenants,
        db.branches,
        db.staff_members,
        db.categories,
        db.raw_materials,
        db.products,
        db.product_recipes,
        db.shifts,
        db.orders,
        db.suppliers,
        db.purchases,
        db.expenses,
        db.coupons,
        db.app_meta,
      ],
      async () => {
        await db.tenants.bulkPut(tenants);
        await db.branches.bulkPut(branches);
        await db.staff_members.bulkPut(staff);
        await db.categories.bulkPut(categories);
        await db.raw_materials.bulkPut(rawMaterials);
        await db.products.bulkPut(products);
        await db.product_recipes.bulkPut(recipes);
        await db.shifts.put(shift1);
        await db.orders.bulkPut(sampleOrders);
        await db.suppliers.bulkPut(suppliers);
        await db.purchases.bulkPut(purchases);
        await db.expenses.bulkPut(expenses);
        await db.coupons.bulkPut(coupons);
        // Never overwrite customized Super Admin local config when re-seeding demo tenants
        const existingAdminCfg = await db.app_meta.get('super_admin_config');
        if (!existingAdminCfg) {
          await db.app_meta.put({
            key: 'super_admin_config',
            value: {
              name: 'مالك النظام (Super Admin)',
              username: 'admin',
              password_hash: superAdminPassHash,
              pin_hash: superAdminPinHash,
              support_whatsapp: DEFAULT_SUPPORT_WHATSAPP,
              show_demo_accounts: true,
            },
          });
        } else {
          const val = existingAdminCfg.value as { support_whatsapp?: string } | undefined;
          if (val && (!val.support_whatsapp || val.support_whatsapp === '966500000000')) {
            await db.app_meta.put({
              key: 'super_admin_config',
              value: { ...val, support_whatsapp: DEFAULT_SUPPORT_WHATSAPP },
            });
          }
        }
      }
    );
  })().finally(() => {
    seedPromise = null;
  });
  return seedPromise;
}
