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
  AttendanceRecord,
  AuditLog,
  Branch,
  Category,
  Coupon,
  CreditNote,
  Customer,
  CustomerPayment,
  DailyClosing,
  DeliveryRoute,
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
  Quotation,
  RawMaterial,
  Shift,
  StaffMember,
  StaffPayrollEntry,
  StockMovement,
  Stocktake,
  StockTransfer,
  Supplier,
  SyncEntityType,
  SyncOperation,
  SyncOutboxItem,
  TableTab,
  Tenant,
  TrayCustody,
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
  quotations!: Table<Quotation, string>;
  delivery_routes!: Table<DeliveryRoute, string>;
  stocktakes!: Table<Stocktake, string>;
  stock_transfers!: Table<StockTransfer, string>;
  staff_payroll_entries!: Table<StaffPayrollEntry, string>;
  tray_custodies!: Table<TrayCustody, string>;
  daily_closings!: Table<DailyClosing, string>;
  staff_attendance!: Table<AttendanceRecord, string>;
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

    // Version 8: add B2B Quotations & Delivery Routes (with driver settlement & shop delivery notes)
    this.version(8).stores({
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
      quotations: 'id, &client_event_id, tenant_id, branch_id, issue_date, status, customer_id, created_at, [tenant_id+branch_id]',
      delivery_routes: 'id, &client_event_id, tenant_id, branch_id, route_date, status, created_at, [tenant_id+branch_id]',
      feedbacks: 'id, tenant_id, created_at',
      audit_logs: 'id, tenant_id, event_type, created_at',
      held_orders: 'id, tenant_id, branch_id, held_at, [tenant_id+branch_id]',
      table_tabs: 'id, tenant_id, branch_id, status, table_number, updated_at, [tenant_id+branch_id], [tenant_id+branch_id+status]',
      sync_outbox: '++id, &client_event_id, tenant_id, status, entity_type, next_retry_at, created_at',
      app_meta: 'key',
    });

    // Version 9: add Physical Stocktakes, Branch Stock Transfers, Staff Payroll/Advances & Returnable Tray Custodies
    this.version(9).stores({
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
      quotations: 'id, &client_event_id, tenant_id, branch_id, issue_date, status, customer_id, created_at, [tenant_id+branch_id]',
      delivery_routes: 'id, &client_event_id, tenant_id, branch_id, route_date, status, created_at, [tenant_id+branch_id]',
      stocktakes: 'id, &client_event_id, tenant_id, branch_id, stocktake_date, created_at, [tenant_id+branch_id]',
      stock_transfers: 'id, &client_event_id, tenant_id, from_branch_id, to_branch_id, transfer_date, created_at',
      staff_payroll_entries: 'id, &client_event_id, tenant_id, branch_id, staff_id, payroll_month, entry_type, entry_date, created_at, [tenant_id+payroll_month]',
      tray_custodies: 'id, &client_event_id, tenant_id, branch_id, customer_id, status, issue_date, created_at, [tenant_id+branch_id]',
      feedbacks: 'id, tenant_id, created_at',
      audit_logs: 'id, tenant_id, event_type, created_at',
      held_orders: 'id, tenant_id, branch_id, held_at, [tenant_id+branch_id]',
      table_tabs: 'id, tenant_id, branch_id, status, table_number, updated_at, [tenant_id+branch_id], [tenant_id+branch_id+status]',
      sync_outbox: '++id, &client_event_id, tenant_id, status, entity_type, next_retry_at, created_at',
      app_meta: 'key',
    });

    // Version 10: add end-of-day closings (one row per branch and business day). Other stores carry over.
    this.version(10).stores({
      daily_closings: 'id, tenant_id, branch_id, business_date, [tenant_id+branch_id]',
    });

    // Version 11: staff attendance (one row per clock-in or approved day off)
    this.version(11).stores({
      staff_attendance: 'id, tenant_id, branch_id, work_date, [tenant_id+work_date]',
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
    const sweetsMigrated = await db.app_meta.get('demo_sweets_no_tables_v3');
    const b2bSeeded = await db.app_meta.get('demo_sweets_b2b_ledger_v4');
    const enterpriseUpgraded = await db.app_meta.get('demo_enterprise_plan_v5');
    const b2bDistSeeded = await db.app_meta.get('demo_b2b_distribution_v6');
    const needsLegacyDemoUpgrade =
      Boolean(existingDemoTenant) &&
      ((!sweetsMigrated &&
        (existingDemoTenant?.name_ar === 'مطعم ومقهى الأصالة' ||
          existingDemoTenant?.business_type === 'مطعم وكافيه' ||
          !existingDemoTenant?.menu_design?.disableTables)) ||
        (!enterpriseUpgraded && existingDemoTenant?.plan_id !== 'enterprise'));
    if (existingDemoTenant && !needsLegacyDemoUpgrade && b2bSeeded && b2bDistSeeded) return;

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
        name_ar: 'معمل وحلويات الأصالة',
        name_en: 'Al-Asalah Sweets Workshop',
        business_type: 'مخبز وحلويات',
        logo_url: '',
        logo_emoji: '🧁',
        primary_color: '#1E4D3B',
        accent_color: '#D97706',
        vat_number: '310123456700003',
        cr_number: '1010456789',
        address: 'القصيم - بريدة - طريق الملك عبدالعزيز',
        phone: '0500123456',
        footer_note: 'شكراً لزيارتكم — حلوياتنا تُخبز طازجة يومياً من المعمل!',
        currency_code: 'SAR',
        currency_symbol: 'ر.س',
        vat_mode: 'exclusive',
        vat_rate: 15,
        table_count: 1,
        plan_id: 'enterprise',
        subscription_status: 'active',
        expires_at: exp180,
        feature_overrides: null,
        menu_design: {
          ...getDefaultMenuDesignConfig('#1E4D3B', '#D97706'),
          disableTables: true,
          featuredTitle: '🌟 اختيارات الشيف للحلويات',
        },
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
        name_ar: 'حلويات رشفة وكنافة',
        name_en: 'Rashfah Kunafa & Sweets',
        business_type: 'مخبز وحلويات',
        logo_url: '',
        logo_emoji: '🍮',
        primary_color: '#7C2D12',
        accent_color: '#D97706',
        vat_number: '310987654300003',
        cr_number: '1010998877',
        address: 'الرياض - حي حطين - بوليفارد',
        phone: '0554321987',
        footer_note: 'كنافتنا وحلوياتنا ساخنة وطازجة يومياً • أهلاً بكم!',
        currency_code: 'SAR',
        currency_symbol: 'ر.س',
        vat_mode: 'exclusive',
        vat_rate: 15,
        table_count: 1,
        plan_id: 'basic',
        subscription_status: 'trial',
        expires_at: exp14,
        feature_overrides: null,
        menu_design: {
          ...getDefaultMenuDesignConfig('#7C2D12', '#D97706'),
          disableTables: true,
        },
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
        name: 'مدير حلويات رشفة',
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
        name: 'خالد - شيف وكاشير',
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
      { id: DEMO_IDS.CAT_BURGERS, tenant_id: DEMO_IDS.TENANT_ALASALAH, name_ar: 'حلويات شرقية', name_en: 'Oriental Sweets', emoji: '🥮', sort_order: 1, active: true, updated_at: nowIso },
      { id: DEMO_IDS.CAT_APPETIZERS, tenant_id: DEMO_IDS.TENANT_ALASALAH, name_ar: 'كنافة وبسبوسة', name_en: 'Kunafa & Basbousa', emoji: '🍮', sort_order: 2, active: true, updated_at: nowIso },
      { id: DEMO_IDS.CAT_DRINKS, tenant_id: DEMO_IDS.TENANT_ALASALAH, name_ar: 'معمول وبيتي فور', name_en: 'Maamoul & Petit Four', emoji: '🍪', sort_order: 3, active: true, updated_at: nowIso },
      { id: DEMO_IDS.CAT_DESSERTS, tenant_id: DEMO_IDS.TENANT_ALASALAH, name_ar: 'كيك وصواني مناسبات', name_en: 'Cakes & Trays', emoji: '🎂', sort_order: 4, active: true, updated_at: nowIso },
      { id: DEMO_IDS.CAT_RASHFA_HOT, tenant_id: DEMO_IDS.TENANT_RASHFA, name_ar: 'كنافة ساخنة', name_en: 'Hot Kunafa', emoji: '🔥', sort_order: 1, active: true, updated_at: nowIso },
      { id: DEMO_IDS.CAT_RASHFA_COLD, tenant_id: DEMO_IDS.TENANT_RASHFA, name_ar: 'بقلاوة وحلى بارد', name_en: 'Baklava & Cold Sweets', emoji: '🍰', sort_order: 2, active: true, updated_at: nowIso },
    ];

    const rawMaterials: RawMaterial[] = [
      { id: DEMO_IDS.MAT_BEEF, tenant_id: DEMO_IDS.TENANT_ALASALAH, branch_id: DEMO_IDS.BRANCH_MAIN_1, name: 'فستق حلبي أخضر فاخر', category: 'مكسرات وفستق', unit: 'جم', current_stock: 4500, min_threshold: 900, unit_cost: 0.095, updated_at: nowIso },
      { id: DEMO_IDS.MAT_CHICKEN, tenant_id: DEMO_IDS.TENANT_ALASALAH, branch_id: DEMO_IDS.BRANCH_MAIN_1, name: 'سمن بلدي طبيعي', category: 'سمن وزبدة وزيوت', unit: 'جم', current_stock: 3200, min_threshold: 800, unit_cost: 0.055, updated_at: nowIso },
      { id: DEMO_IDS.MAT_BUN, tenant_id: DEMO_IDS.TENANT_ALASALAH, branch_id: DEMO_IDS.BRANCH_MAIN_1, name: 'عجينة بقلاوة وكلاج', category: 'دقيق ومخبوزات', unit: 'حزمة', current_stock: 60, min_threshold: 15, unit_cost: 6.5, updated_at: nowIso },
      { id: DEMO_IDS.MAT_CHEESE, tenant_id: DEMO_IDS.TENANT_ALASALAH, branch_id: DEMO_IDS.BRANCH_MAIN_1, name: 'قشطة طازجة للمعمل', category: 'ألبان وقشطة', unit: 'عبوة', current_stock: 85, min_threshold: 20, unit_cost: 4.5, updated_at: nowIso },
      { id: DEMO_IDS.MAT_FRIES, tenant_id: DEMO_IDS.TENANT_ALASALAH, branch_id: DEMO_IDS.BRANCH_MAIN_1, name: 'عجينة كنافة خشنة وناعمة', category: 'دقيق ومخبوزات', unit: 'جم', current_stock: 5000, min_threshold: 1000, unit_cost: 0.018, updated_at: nowIso },
      { id: DEMO_IDS.MAT_COFFEE, tenant_id: DEMO_IDS.TENANT_ALASALAH, branch_id: DEMO_IDS.BRANCH_MAIN_1, name: 'دقيق فاخر وسميد حلويات', category: 'دقيق ومخبوزات', unit: 'جم', current_stock: 4000, min_threshold: 800, unit_cost: 0.012, updated_at: nowIso },
      { id: DEMO_IDS.MAT_MILK, tenant_id: DEMO_IDS.TENANT_ALASALAH, branch_id: DEMO_IDS.BRANCH_MAIN_1, name: 'قطر وشيرة جاهزة', category: 'سكر وقطر وعسل', unit: 'مل', current_stock: 12000, min_threshold: 2500, unit_cost: 0.008, updated_at: nowIso },
      { id: DEMO_IDS.MAT_CUP, tenant_id: DEMO_IDS.TENANT_ALASALAH, branch_id: DEMO_IDS.BRANCH_MAIN_1, name: 'علبة حلويات فاخرة (500 جم)', category: 'علب وتغليف', unit: 'حبة', current_stock: 140, min_threshold: 30, unit_cost: 1.25, updated_at: nowIso },
      { id: DEMO_IDS.MAT_BOX, tenant_id: DEMO_IDS.TENANT_ALASALAH, branch_id: DEMO_IDS.BRANCH_MAIN_1, name: 'صينية ضيافة ذهبية', category: 'علب وتغليف', unit: 'حبة', current_stock: 110, min_threshold: 25, unit_cost: 3.5, updated_at: nowIso },
    ];

    const products: Product[] = [
      {
        id: DEMO_IDS.PROD_1,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: DEMO_IDS.CAT_BURGERS,
        name_ar: 'بقلاوة فستق ملكي (500 جم)',
        name_en: 'Royal Pistachio Baklava (500g)',
        description: 'رقائق بقلاوة مقرمشة بالسمن البلدي محشوة بالفستق الحلبي الأخضر الفاخر',
        barcode: '1001',
        emoji: '🥮',
        image_url: '',
        price: 35,
        wholesale_price: 28,
        cost: 14.5,
        calories: 520,
        tags: { spicy: false, isNew: false, veg: true },
        allergens: ['gluten', 'dairy', 'nuts'],
        modifiers: [
          { id: 'm1', name_ar: 'فستق حلبي إضافي', name_en: 'Extra Pistachio', price: 6, cost: 3 },
          { id: 'm2', name_ar: 'تغليف هدايا فاخر', name_en: 'Luxury Gift Wrap', price: 8, cost: 2.5 },
          { id: 'm3', name_ar: 'قطر / شيرة جانبي', name_en: 'Extra Syrup Side', price: 3, cost: 0.8 },
        ],
        removals: [
          { id: 'r1', name_ar: 'بدون قطر (سكر خفيف)', name_en: 'Less / No Syrup' },
          { id: 'r2', name_ar: 'بدون رش فستق علوي', name_en: 'No Pistachio Garnish' },
        ],
        available: true,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.PROD_2,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: DEMO_IDS.CAT_BURGERS,
        name_ar: 'بقلاوة مشكلة بالمكسرات (1 كجم)',
        name_en: 'Assorted Nuts Baklava (1kg)',
        description: 'تشكيلة فاخرة من أصابع الفستق وعش البلبل والكاجو وبقلاوة اللوز',
        barcode: '1002',
        emoji: '🍯',
        image_url: '',
        price: 78,
        wholesale_price: 62,
        cost: 32,
        calories: 980,
        tags: { spicy: false, isNew: false, veg: true },
        allergens: ['gluten', 'dairy', 'nuts'],
        modifiers: [
          { id: 'm2_1', name_ar: 'علبة معدنية فاخرة', name_en: 'Metal Gift Box', price: 12, cost: 5 },
          { id: 'm2_2', name_ar: 'بطاقة إهداء', name_en: 'Greeting Card', price: 3, cost: 0.5 },
        ],
        removals: [{ id: 'r2_1', name_ar: 'سكر خفيف', name_en: 'Light Syrup' }],
        available: true,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.PROD_3,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: DEMO_IDS.CAT_BURGERS,
        name_ar: 'عش البلبل بالكاجو والفستق (500 جم)',
        name_en: 'Cashew & Pistachio Bird Nest (500g)',
        description: 'عش البلبل الهش المحمص بالسمن الطبيعي ومزين بالكاجو والفستق المحمص',
        barcode: '1003',
        emoji: '✨',
        image_url: '',
        price: 44,
        wholesale_price: 35,
        cost: 18,
        calories: 560,
        tags: { spicy: false, isNew: true, veg: true },
        allergens: ['gluten', 'dairy', 'nuts'],
        modifiers: [{ id: 'm3_1', name_ar: 'تغليف هدايا', name_en: 'Gift Wrapping', price: 8, cost: 2.5 }],
        removals: [{ id: 'r3_1', name_ar: 'بدون كاجو', name_en: 'No Cashew' }],
        available: true,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.PROD_4,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: DEMO_IDS.CAT_APPETIZERS,
        name_ar: 'كنافة نابلسية بالجبن (وسط)',
        name_en: 'Nabulsi Cheese Kunafa (Medium)',
        description: 'كنافة ساخنة ذهبية محشوة بالجبن العكاوي النابلسي مع القطر والفستق',
        barcode: '1004',
        emoji: '🍮',
        image_url: '',
        price: 36,
        wholesale_price: 28,
        cost: 13.5,
        calories: 610,
        tags: { spicy: false, isNew: false, veg: true },
        allergens: ['gluten', 'dairy', 'nuts'],
        modifiers: [
          { id: 'm4_1', name_ar: 'قطر إضافي', name_en: 'Extra Syrup', price: 3, cost: 0.8 },
          { id: 'm4_2', name_ar: 'رش فستق إضافي', name_en: 'Extra Pistachio', price: 5, cost: 2.5 },
        ],
        removals: [
          { id: 'r4_1', name_ar: 'القطر جانبي', name_en: 'Syrup on Side' },
          { id: 'r4_2', name_ar: 'بدون فستق', name_en: 'No Pistachio' },
        ],
        available: true,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.PROD_5,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: DEMO_IDS.CAT_APPETIZERS,
        name_ar: 'كنافة بالقشطة الطازجة',
        name_en: 'Fresh Cream Kunafa',
        description: 'كنافة محمصة مقرمشة محشوة بقشطة المعمل الطازجة المحضّرة يومياً',
        barcode: '1005',
        emoji: '🥧',
        image_url: '',
        price: 32,
        wholesale_price: 25,
        cost: 11.5,
        calories: 540,
        tags: { spicy: false, isNew: false, veg: true },
        allergens: ['gluten', 'dairy'],
        modifiers: [{ id: 'm5_1', name_ar: 'قشطة إضافية', name_en: 'Extra Cream', price: 5, cost: 2 }],
        removals: [{ id: 'r5_1', name_ar: 'بدون قطر', name_en: 'No Syrup' }],
        available: true,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.PROD_6,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: DEMO_IDS.CAT_APPETIZERS,
        name_ar: 'بسبوسة بالقشطة والمكسرات',
        name_en: 'Cream & Nuts Basbousa',
        description: 'بسبوسة سميد ناعمة محشوة بالقشطة الدافئة ومزينة باللوز والفستق',
        barcode: '1006',
        emoji: '🍰',
        image_url: '',
        price: 28,
        wholesale_price: 22,
        cost: 9.5,
        calories: 470,
        tags: { spicy: false, isNew: false, veg: true },
        allergens: ['gluten', 'dairy', 'nuts'],
        modifiers: [],
        removals: [{ id: 'r6_1', name_ar: 'بدون مكسرات', name_en: 'No Nuts' }],
        available: true,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.PROD_7,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: DEMO_IDS.CAT_DRINKS,
        name_ar: 'معمول تمر فاخر بالسمن البلدي (500 جم)',
        name_en: 'Date Maamoul with Ghee (500g)',
        description: 'معمول هش محشو بتمر خلاص فاخر منكّه بالهيل واليانسون والسمن البلدي',
        barcode: '1007',
        emoji: '🍪',
        image_url: '',
        price: 34,
        wholesale_price: 26,
        cost: 12,
        calories: 450,
        tags: { spicy: false, isNew: true, veg: true },
        allergens: ['gluten', 'dairy', 'sesame'],
        modifiers: [],
        removals: [{ id: 'r7_1', name_ar: 'بدون سمسم', name_en: 'No Sesame' }],
        available: true,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.PROD_8,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: DEMO_IDS.CAT_DRINKS,
        name_ar: 'بيتي فور مشكّل بالشوكولاتة والمربى (500 جم)',
        name_en: 'Assorted Chocolate & Jam Petit Four (500g)',
        description: 'تشكيلة بيتي فور بالزبدة الفاخرة مغموس بالشوكولاتة البلجيكية والمربى والفستق',
        barcode: '1008',
        emoji: '🍫',
        image_url: '',
        price: 38,
        wholesale_price: 30,
        cost: 13,
        calories: 510,
        tags: { spicy: false, isNew: false, veg: true },
        allergens: ['gluten', 'dairy', 'eggs', 'nuts'],
        modifiers: [
          { id: 'm4', name_ar: 'علبة هدايا بشريط', name_en: 'Ribbon Gift Box', price: 6, cost: 2 },
          { id: 'm5', name_ar: 'تشكيلة شوكولاتة فقط', name_en: 'All Chocolate Mix', price: 4, cost: 1.5 },
        ],
        removals: [{ id: 'r8_1', name_ar: 'بدون مربى', name_en: 'No Jam' }],
        available: true,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.PROD_9,
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        category_id: DEMO_IDS.CAT_DRINKS,
        name_ar: 'غريبة فستق ناعمة (500 جم)',
        name_en: 'Soft Pistachio Ghraybeh (500g)',
        description: 'غريبة شامية تذوب بالفم محضّرة بالسمن العربي وحبات الفستق الكاملة',
        barcode: '1009',
        emoji: '🍬',
        image_url: '',
        price: 32,
        wholesale_price: 24,
        cost: 10.5,
        calories: 430,
        tags: { spicy: false, isNew: false, veg: true },
        allergens: ['gluten', 'dairy', 'nuts'],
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
        price: 26,
        wholesale_price: 20,
        cost: 9,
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
        name_ar: 'صينية ضيافة مناسبات ملكية (2 كجم)',
        name_en: 'Royal Occasion Sweets Tray (2kg)',
        description: 'صينية فاخرة للمناسبات والأعراس تجمع أفخر أنواع البقلاوة والمعمول والبيتي فور',
        barcode: '1011',
        emoji: '🎂',
        image_url: '',
        price: 145,
        wholesale_price: 118,
        cost: 58,
        calories: 1850,
        tags: { spicy: false, isNew: true, veg: true },
        allergens: ['gluten', 'dairy', 'nuts'],
        modifiers: [{ id: 'm11_1', name_ar: 'بطاقة تهنئة مخصصة', name_en: 'Custom Greeting Card', price: 5, cost: 1 }],
        removals: [],
        available: true,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.PROD_R1,
        tenant_id: DEMO_IDS.TENANT_RASHFA,
        category_id: DEMO_IDS.CAT_RASHFA_HOT,
        name_ar: 'كنافة خشنة بالجبن العكاوي',
        name_en: 'Coarse Akkawi Cheese Kunafa',
        description: 'كنافة خشنة مقرمشة محضرة طازجاً على النار مع الجبن العكاوي والفستق',
        barcode: '2001',
        emoji: '🔥',
        image_url: '',
        price: 34,
        wholesale_price: 26,
        cost: 12,
        calories: 560,
        tags: { spicy: false, isNew: false, veg: true },
        allergens: ['gluten', 'dairy', 'nuts'],
        modifiers: [{ id: 'rm1', name_ar: 'قشطة إضافية', name_en: 'Extra Cream', price: 5, cost: 2 }],
        removals: [],
        available: true,
        updated_at: nowIso,
      },
      {
        id: DEMO_IDS.PROD_R2,
        tenant_id: DEMO_IDS.TENANT_RASHFA,
        category_id: DEMO_IDS.CAT_RASHFA_COLD,
        name_ar: 'ليالي لبنان بالقشطة والفستق',
        name_en: 'Layali Lubnan with Pistachio',
        description: 'حلى سميد بارد مع القشطة الطازجة وماء الزهر والفستق الحلبي',
        barcode: '2002',
        emoji: '🍮',
        image_url: '',
        price: 26,
        wholesale_price: 20,
        cost: 8.5,
        calories: 320,
        tags: { spicy: false, isNew: true, veg: true },
        allergens: ['gluten', 'dairy', 'nuts'],
        modifiers: [],
        removals: [],
        available: true,
        updated_at: nowIso,
      },
    ];

    const recipes: ProductRecipe[] = [
      { id: generateUuidV4(), tenant_id: DEMO_IDS.TENANT_ALASALAH, product_id: DEMO_IDS.PROD_1, material_id: DEMO_IDS.MAT_BEEF, qty_per_unit: 120 },
      { id: generateUuidV4(), tenant_id: DEMO_IDS.TENANT_ALASALAH, product_id: DEMO_IDS.PROD_1, material_id: DEMO_IDS.MAT_CHICKEN, qty_per_unit: 80 },
      { id: generateUuidV4(), tenant_id: DEMO_IDS.TENANT_ALASALAH, product_id: DEMO_IDS.PROD_1, material_id: DEMO_IDS.MAT_BUN, qty_per_unit: 1 },
      { id: generateUuidV4(), tenant_id: DEMO_IDS.TENANT_ALASALAH, product_id: DEMO_IDS.PROD_1, material_id: DEMO_IDS.MAT_CUP, qty_per_unit: 1 },
      { id: generateUuidV4(), tenant_id: DEMO_IDS.TENANT_ALASALAH, product_id: DEMO_IDS.PROD_2, material_id: DEMO_IDS.MAT_BEEF, qty_per_unit: 240 },
      { id: generateUuidV4(), tenant_id: DEMO_IDS.TENANT_ALASALAH, product_id: DEMO_IDS.PROD_2, material_id: DEMO_IDS.MAT_CHICKEN, qty_per_unit: 160 },
      { id: generateUuidV4(), tenant_id: DEMO_IDS.TENANT_ALASALAH, product_id: DEMO_IDS.PROD_4, material_id: DEMO_IDS.MAT_FRIES, qty_per_unit: 250 },
      { id: generateUuidV4(), tenant_id: DEMO_IDS.TENANT_ALASALAH, product_id: DEMO_IDS.PROD_4, material_id: DEMO_IDS.MAT_MILK, qty_per_unit: 120 },
      { id: generateUuidV4(), tenant_id: DEMO_IDS.TENANT_ALASALAH, product_id: DEMO_IDS.PROD_5, material_id: DEMO_IDS.MAT_CHEESE, qty_per_unit: 1 },
      { id: generateUuidV4(), tenant_id: DEMO_IDS.TENANT_ALASALAH, product_id: DEMO_IDS.PROD_8, material_id: DEMO_IDS.MAT_COFFEE, qty_per_unit: 220 },
      { id: generateUuidV4(), tenant_id: DEMO_IDS.TENANT_ALASALAH, product_id: DEMO_IDS.PROD_8, material_id: DEMO_IDS.MAT_CUP, qty_per_unit: 1 },
      { id: generateUuidV4(), tenant_id: DEMO_IDS.TENANT_ALASALAH, product_id: DEMO_IDS.PROD_11, material_id: DEMO_IDS.MAT_BOX, qty_per_unit: 1 },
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
        order_type: 'takeaway',
        table_number: '',
        customer_name: '',
        customer_phone: '',
        notes: '',
        items: [
          { cart_key: DEMO_IDS.PROD_1, product_id: DEMO_IDS.PROD_1, name_ar: 'بقلاوة فستق ملكي (500 جم)', name_en: 'Royal Pistachio Baklava (500g)', emoji: '🥮', qty: 2, unit_price: 35, unit_cost: 14.5, modifiers: [], removals: [], item_note: '' },
          { cart_key: DEMO_IDS.PROD_4, product_id: DEMO_IDS.PROD_4, name_ar: 'كنافة نابلسية بالجبن (وسط)', name_en: 'Nabulsi Cheese Kunafa (Medium)', emoji: '🍮', qty: 1, unit_price: 36, unit_cost: 13.5, modifiers: [], removals: [], item_note: '' },
        ],
        subtotal: 106,
        discount_amount: 0,
        coupon_code: null,
        vat_amount: 15.9,
        total: 121.9,
        total_cost: 42.5,
        payment_method: 'card',
        cash_paid: 0,
        card_paid: 121.9,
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
      { id: DEMO_IDS.SUP_1, tenant_id: DEMO_IDS.TENANT_ALASALAH, name: 'شركة الشام للمكسرات والفستق الحلبي', phone: '0501234567', vat_number: '300145678900003', opening_balance: 350, payment_terms_days: 14, credit_limit: 15000, notes: 'توريد مكسرات وسمن بلدي يومياً', created_at: nowIso },
      { id: DEMO_IDS.SUP_2, tenant_id: DEMO_IDS.TENANT_ALASALAH, name: 'مؤسسة الإتقان لعلب وصواني الحلويات', phone: '0559876543', vat_number: '310987654300003', opening_balance: 0, payment_terms_days: 21, credit_limit: 10000, notes: 'سداد خلال 21 يوماً', created_at: nowIso },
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
        supplier_name: 'شركة الشام للمكسرات والفستق الحلبي',
        category: 'مواد خام ومكونات',
        vat_mode: 'exclusive',
        vat_rate: 15,
        items: [{ name: 'فستق حلبي أخضر فاخر', unit: 'كجم', qty: 2, unit_cost: 92, line_total: 184, linked_material_id: DEMO_IDS.MAT_BEEF, linked_product_id: null, update_product_cost: false }],
        subtotal: 184,
        vat_amount: 27.6,
        total: 211.6,
        paid_amount: 211.6,
        remaining_amount: 0,
        payment_status: 'paid',
        payments: [{ id: 'pay_1', date: todayStr, amount: 211.6, method: 'transfer', note: 'سداد فوري' }],
        notes: 'توريد فستق صباحي معتمد للمعمل',
        created_at: nowIso,
      },
    ];

    const expenses: Expense[] = [
      {
        id: generateUuidV4(),
        client_event_id: generateUuidV4(),
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        title: 'فاتورة الغاز والكهرباء لأفران المعمل',
        category: 'كهرباء ومياه',
        cost_type: 'variable',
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

    const dueIn7 = toLocalDateIso(now + 86400000 * 7);
    const past20 = toLocalDateIso(now - 86400000 * 20);
    const past5 = toLocalDateIso(now - 86400000 * 5);

    const b2bCustomers = [
      {
        id: '99999999-9999-4999-8999-999999999101',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        name: 'محلات قصر الضيافة للحلويات',
        phone: '0504441122',
        customer_type: 'wholesale' as const,
        credit_enabled: true,
        credit_limit: 8000,
        payment_terms_days: 15,
        opening_balance: 400,
        vat_number: '310444112200003',
        notes: 'توريد صواني بقلاوة وكنافة كل سبت وثلاثاء',
        loyalty_points: 120,
        redeemed_points: 0,
        total_spent: 1850,
        visits_count: 6,
        last_order_at: new Date(now - 86400000 * 2).toISOString(),
        created_at: new Date(now - 86400000 * 40).toISOString(),
      },
      {
        id: '99999999-9999-4999-8999-999999999102',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        name: 'كافيه ومخبز روعة',
        phone: '0553338899',
        customer_type: 'wholesale' as const,
        credit_enabled: true,
        credit_limit: 5000,
        payment_terms_days: 14,
        opening_balance: 0,
        vat_number: '310333889900003',
        notes: 'توريد بسبوسة ومعمول يومي',
        loyalty_points: 80,
        redeemed_points: 0,
        total_spent: 920,
        visits_count: 4,
        last_order_at: nowIso,
        created_at: new Date(now - 86400000 * 25).toISOString(),
      },
    ];

    const b2bCreditOrders: Order[] = [
      {
        id: '99999999-9999-4999-8999-999999999201',
        client_event_id: '99999999-9999-4999-8999-999999999211',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        shift_id: DEMO_IDS.SHIFT_1,
        invoice_number: 'INV-1002',
        pager_number: '',
        source: 'POS',
        order_type: 'takeaway',
        table_number: '',
        customer_id: b2bCustomers[0].id,
        customer_name: b2bCustomers[0].name,
        customer_phone: b2bCustomers[0].phone,
        pricing_tier: 'wholesale',
        notes: 'توريد جملة أسبوعي — آجل',
        items: [
          {
            cart_key: `${DEMO_IDS.PROD_1}_ws`,
            product_id: DEMO_IDS.PROD_1,
            name_ar: 'بقلاوة فستق ملكي (500 جم)',
            name_en: 'Royal Pistachio Baklava (500g)',
            emoji: '🥮',
            qty: 20,
            unit_price: 28,
            unit_cost: 14.5,
            modifiers: [],
            removals: [],
            item_note: '',
          },
        ],
        subtotal: 560,
        discount_amount: 0,
        coupon_code: null,
        loyalty_points_redeemed: 0,
        vat_amount: 84,
        vat_mode: 'exclusive',
        total: 644,
        total_cost: 290,
        payment_method: 'credit',
        cash_paid: 0,
        card_paid: 0,
        credit_amount: 644,
        due_date: past5,
        cash_received: 0,
        cash_change: 0,
        cashier_staff_id: DEMO_IDS.STAFF_OWNER_1,
        cashier_name: 'المدير العام (المالك)',
        zatca_icv: null,
        zatca_uuid: null,
        zatca_hash: null,
        zatca_pih: null,
        zatca_status: 'pending_report',
        created_at: new Date(now - 86400000 * 20).toISOString(),
      },
      {
        id: '99999999-9999-4999-8999-999999999202',
        client_event_id: '99999999-9999-4999-8999-999999999212',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        shift_id: DEMO_IDS.SHIFT_1,
        invoice_number: 'INV-1003',
        pager_number: '',
        source: 'POS',
        order_type: 'takeaway',
        table_number: '',
        customer_id: b2bCustomers[1].id,
        customer_name: b2bCustomers[1].name,
        customer_phone: b2bCustomers[1].phone,
        pricing_tier: 'wholesale',
        notes: 'توريد كافيه ومخبز روعة',
        items: [
          {
            cart_key: `${DEMO_IDS.PROD_2}_ws`,
            product_id: DEMO_IDS.PROD_2,
            name_ar: 'كنافة نابلسية بالجبن',
            name_en: 'Nabulsi Cheese Kunafa',
            emoji: '🍮',
            qty: 15,
            unit_price: 22,
            unit_cost: 10.5,
            modifiers: [],
            removals: [],
            item_note: '',
          },
        ],
        subtotal: 330,
        discount_amount: 0,
        coupon_code: null,
        loyalty_points_redeemed: 0,
        vat_amount: 49.5,
        vat_mode: 'exclusive',
        total: 379.5,
        total_cost: 157.5,
        payment_method: 'credit',
        cash_paid: 100,
        card_paid: 0,
        credit_amount: 279.5,
        due_date: dueIn7,
        cash_received: 100,
        cash_change: 0,
        cashier_staff_id: DEMO_IDS.STAFF_OWNER_1,
        cashier_name: 'المدير العام (المالك)',
        zatca_icv: null,
        zatca_uuid: null,
        zatca_hash: null,
        zatca_pih: null,
        zatca_status: 'pending_report',
        created_at: new Date(now - 86400000 * 3).toISOString(),
      },
    ];

    const b2bCustomerPayments = [
      {
        id: '99999999-9999-4999-8999-999999999301',
        client_event_id: '99999999-9999-4999-8999-999999999311',
        tenant_id: DEMO_IDS.TENANT_ALASALAH,
        branch_id: DEMO_IDS.BRANCH_MAIN_1,
        shift_id: null,
        customer_id: b2bCustomers[0].id,
        customer_name: b2bCustomers[0].name,
        customer_phone: b2bCustomers[0].phone,
        amount: 300,
        method: 'transfer' as const,
        payment_date: toLocalDateIso(now - 86400000 * 2),
        reference_note: 'حوالة بنكية — دفعة على الحساب',
        actor_staff_id: DEMO_IDS.STAFF_OWNER_1,
        actor_name: 'المدير العام (المالك)',
        created_at: new Date(now - 86400000 * 2).toISOString(),
      },
    ];

    const b2bCreditPurchase: Purchase = {
      id: '99999999-9999-4999-8999-999999999401',
      client_event_id: '99999999-9999-4999-8999-999999999411',
      tenant_id: DEMO_IDS.TENANT_ALASALAH,
      branch_id: DEMO_IDS.BRANCH_MAIN_1,
      reference_number: 'PUR-1002',
      purchase_date: past20,
      due_date: past5,
      supplier_id: DEMO_IDS.SUP_2,
      supplier_name: 'مؤسسة الإتقان لعلب وصواني الحلويات',
      category: 'تغليف ومستهلكات',
      vat_mode: 'exclusive',
      vat_rate: 15,
      items: [
        {
          name: 'علبة حلويات فاخرة (500 جم)',
          unit: 'حبة',
          qty: 300,
          unit_cost: 1.2,
          line_total: 360,
          linked_material_id: DEMO_IDS.MAT_CUP,
          linked_product_id: null,
          update_product_cost: false,
        },
      ],
      subtotal: 360,
      vat_amount: 54,
      total: 414,
      paid_amount: 150,
      remaining_amount: 264,
      payment_status: 'partial',
      payments: [
        {
          id: 'pay_b2b_1',
          date: past20,
          amount: 150,
          method: 'transfer',
          note: 'دفعة مقدمة مع الطلب',
        },
      ],
      notes: 'توريد علب وتغليف شهري للمعمل (آجل)',
      created_at: new Date(now - 86400000 * 20).toISOString(),
    };

    const demoQuotation: Quotation = {
      id: '99999999-9999-4999-8999-999999999501',
      client_event_id: '99999999-9999-4999-8999-999999999511',
      tenant_id: DEMO_IDS.TENANT_ALASALAH,
      branch_id: DEMO_IDS.BRANCH_MAIN_1,
      quote_number: 'QTN-1001',
      customer_id: b2bCustomers[0].id,
      customer_name: b2bCustomers[0].name,
      customer_phone: b2bCustomers[0].phone,
      customer_vat_number: b2bCustomers[0].vat_number || '',
      title: 'عرض سعر توريد أسبوعي لحلويات الضيافة (أسعار خاصة)',
      issue_date: toLocalDateIso(now),
      valid_until: toLocalDateIso(now + 86400000 * 14),
      items: [
        {
          product_id: DEMO_IDS.PROD_1,
          name_ar: 'بقلاوة فستق ملكي (500 جم)',
          unit: 'علبة',
          qty: 30,
          unit_price: 26,
          line_total: 780,
          notes: 'سعر خاص متفق عليه',
        },
        {
          product_id: DEMO_IDS.PROD_2,
          name_ar: 'كنافة نابلسية بالجبن',
          unit: 'صينية',
          qty: 10,
          unit_price: 21,
          line_total: 210,
        },
      ],
      subtotal: 990,
      discount_amount: 0,
      vat_mode: 'exclusive',
      vat_rate: 15,
      vat_amount: 148.5,
      total: 1138.5,
      status: 'sent',
      converted_order_id: null,
      converted_pre_order_id: null,
      terms_note: '• الأسعار سارية لمدة 14 يوماً.\n• التوصيل الصباحي المجاني بسيارة المعمل المبردة.',
      actor_name: 'المدير العام (المالك)',
      created_at: nowIso,
      updated_at: nowIso,
    };

    const demoDeliveryRoute: DeliveryRoute = {
      id: '99999999-9999-4999-8999-999999999601',
      client_event_id: '99999999-9999-4999-8999-999999999611',
      tenant_id: DEMO_IDS.TENANT_ALASALAH,
      branch_id: DEMO_IDS.BRANCH_MAIN_1,
      route_number: 'RTE-1001',
      route_date: toLocalDateIso(now),
      driver_name: 'أبو محمد — خط شرق المدينة',
      driver_phone: '0552223344',
      vehicle_plate: 'ثلاجة 1 • أ ب ج 4050',
      status: 'out_for_delivery',
      stops: [
        {
          id: 'stop_demo_1',
          customer_id: b2bCustomers[0].id,
          customer_name: b2bCustomers[0].name,
          customer_phone: b2bCustomers[0].phone,
          address: 'طريق الملك فهد',
          status: 'delivered',
          items: [
            {
              product_id: DEMO_IDS.PROD_1,
              name_ar: 'بقلاوة فستق ملكي (500 جم)',
              unit: 'علبة',
              loaded_qty: 20,
              delivered_qty: 18,
              returned_qty: 2,
              unit_price: 26,
              unit_cost: 14.5,
            },
          ],
          net_delivered_total: 468,
          returned_value: 52,
          collected_amount: 0,
          collection_method: 'credit',
          receiver_name: 'أبو خالد (مسؤول الفرع)',
          delivered_at: nowIso,
          linked_order_id: null,
          waste_logged: false,
          notes: 'تم استلام 2 علبة مرتجع بايت من توريد الأمس',
        },
        {
          id: 'stop_demo_2',
          customer_id: b2bCustomers[1].id,
          customer_name: b2bCustomers[1].name,
          customer_phone: b2bCustomers[1].phone,
          address: 'حي النخيل',
          status: 'delivered',
          items: [
            {
              product_id: DEMO_IDS.PROD_2,
              name_ar: 'كنافة نابلسية بالجبن',
              unit: 'صينية',
              loaded_qty: 10,
              delivered_qty: 10,
              returned_qty: 0,
              unit_price: 22,
              unit_cost: 10.5,
            },
          ],
          net_delivered_total: 220,
          returned_value: 0,
          collected_amount: 220,
          collection_method: 'cash',
          receiver_name: 'مشرف الكافيه',
          delivered_at: nowIso,
          linked_order_id: null,
          waste_logged: false,
          notes: 'تحصيل نقدي كامل مع المندوب',
        },
      ],
      total_loaded_value: 740,
      total_delivered_value: 688,
      total_returned_value: 52,
      total_cash_collected: 220,
      total_transfer_collected: 0,
      total_credit_delivered: 468,
      driver_settled: false,
      driver_settled_at: null,
      notes: 'توريد صباحي يومي لمحلات الجملة',
      actor_name: 'المدير العام (المالك)',
      created_at: nowIso,
      updated_at: nowIso,
    };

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
        db.customers,
        db.customer_payments,
        db.suppliers,
        db.purchases,
        db.expenses,
        db.coupons,
        db.quotations,
        db.delivery_routes,
        db.app_meta,
      ],
      async () => {
        if (!existingDemoTenant || needsLegacyDemoUpgrade) {
          await db.tenants.bulkPut(tenants);
          await db.branches.bulkPut(branches);
          await db.staff_members.bulkPut(staff);
          await db.categories.bulkPut(categories);
          await db.raw_materials.bulkPut(rawMaterials);
          await db.products.bulkPut(products);
          if (needsLegacyDemoUpgrade) {
            await db.product_recipes.where('tenant_id').equals(DEMO_IDS.TENANT_ALASALAH).delete();
            const legacyOrders = await db.orders
              .where('tenant_id')
              .equals(DEMO_IDS.TENANT_ALASALAH)
              .toArray();
            const oldSeedOrder = legacyOrders.find(
              (o) =>
                o.invoice_number === 'INV-1001' &&
                o.items.some((i) => /برجر|بطاطس/.test(i.name_ar))
            );
            if (oldSeedOrder) {
              await db.orders.delete(oldSeedOrder.id);
              await db.orders.put({
                ...sampleOrders[0],
                shift_id: oldSeedOrder.shift_id || sampleOrders[0].shift_id,
              });
            }
            const legacyPurchases = await db.purchases
              .where('tenant_id')
              .equals(DEMO_IDS.TENANT_ALASALAH)
              .toArray();
            const oldSeedPurchase = legacyPurchases.find(
              (p) =>
                p.reference_number === 'PUR-1001' &&
                p.items.some((i) => /لحم أنجوس/.test(i.name))
            );
            if (oldSeedPurchase) {
              await db.purchases.delete(oldSeedPurchase.id);
              await db.purchases.put(purchases[0]);
            }
          }
          await db.product_recipes.bulkPut(recipes);
          if (!needsLegacyDemoUpgrade) {
            await db.shifts.put(shift1);
            await db.orders.bulkPut(sampleOrders);
            await db.purchases.bulkPut(purchases);
            await db.expenses.bulkPut(expenses);
          }
          await db.suppliers.bulkPut(suppliers);
          await db.coupons.bulkPut(coupons);
        }
        if (!b2bSeeded) {
          await db.customers.bulkPut(b2bCustomers);
          await db.orders.bulkPut(b2bCreditOrders);
          await db.customer_payments.bulkPut(b2bCustomerPayments);
          await db.suppliers.bulkPut(suppliers);
          await db.purchases.put(b2bCreditPurchase);
          await db.app_meta.put({ key: 'demo_sweets_b2b_ledger_v4', value: true });
        }
        if (!b2bDistSeeded) {
          const shop1 = await db.customers.get(b2bCustomers[0].id);
          if (shop1 && (!shop1.custom_prices || Object.keys(shop1.custom_prices).length === 0)) {
            await db.customers.put({
              ...shop1,
              custom_prices: {
                [DEMO_IDS.PROD_1]: 26,
                [DEMO_IDS.PROD_2]: 21,
              },
            });
          }
          await db.quotations.put(demoQuotation);
          await db.delivery_routes.put(demoDeliveryRoute);
          await db.app_meta.put({ key: 'demo_b2b_distribution_v6', value: true });
        }
        await db.app_meta.put({ key: 'demo_sweets_catalog_v2', value: true });
        await db.app_meta.put({ key: 'demo_sweets_no_tables_v3', value: true });
        await db.app_meta.put({ key: 'demo_enterprise_plan_v5', value: true });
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
