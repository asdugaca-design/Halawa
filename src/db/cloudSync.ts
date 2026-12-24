import type { SupabaseClient } from '@supabase/supabase-js';
import type { Table } from 'dexie';
import type { PlanDefinition } from '../contracts/constants';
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
  SyncOutboxItem,
  TableTab,
  Tenant,
  TrayCustody,
  WaiterCall,
  WasteLog,
} from '../contracts/types';
import { db, DEMO_IDS } from './dexie';

const POSTGREST_PAGE_SIZE = 1000;
const MAX_PULL_PAGES = 20;

interface PaginatedResult<T> {
  data: T[] | null;
  error: { message: string } | null;
  complete: boolean;
}

async function fetchPaginated<T>(
  fetchPage: (
    from: number,
    to: number
  ) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>,
  maxPages = MAX_PULL_PAGES
): Promise<PaginatedResult<T>> {
  const all: T[] = [];
  for (let page = 0; page < maxPages; page++) {
    const from = page * POSTGREST_PAGE_SIZE;
    const to = from + POSTGREST_PAGE_SIZE - 1;
    const res = await fetchPage(from, to);
    if (res.error) {
      return { data: null, error: res.error, complete: false };
    }
    const batch = (res.data || []) as T[];
    all.push(...batch);
    if (batch.length < POSTGREST_PAGE_SIZE) {
      return { data: all, error: null, complete: true };
    }
  }
  return { data: all, error: null, complete: false };
}

function isTerminalQuarantinedOutboxItem(row: SyncOutboxItem, nowMs: number): boolean {
  if (row.status !== 'failed') return false;
  // Items in 1-hour permanent quarantine (retry_count >= 8 or backoff > 10 minutes) must NOT freeze cloud pulls forever
  return row.retry_count >= 8 || row.next_retry_at > nowMs + 10 * 60 * 1000;
}

function collectPendingOutboxInfo(pendingOutbox: SyncOutboxItem[]): {
  pendingEntityIds: Set<string>;
  pendingDeleteIds: Set<string>;
  hasPendingSaleOrReturnRpc: boolean;
} {
  const pendingEntityIds = new Set<string>();
  const pendingDeleteIds = new Set<string>();
  let hasPendingSaleOrReturnRpc = false;
  const nowMs = Date.now();

  for (const row of pendingOutbox) {
    if (isTerminalQuarantinedOutboxItem(row, nowMs)) {
      continue;
    }
    if (
      row.operation === 'rpc' &&
      (row.rpc_name === 'process_pos_sale' || row.rpc_name === 'process_credit_note')
    ) {
      hasPendingSaleOrReturnRpc = true;
    }
    const payload = row.payload;
    if (!payload) continue;
    const rid = typeof payload.id === 'string' ? payload.id : '';
    if (rid) {
      pendingEntityIds.add(rid);
      if (row.operation === 'delete') {
        pendingDeleteIds.add(rid);
      }
    }
    const qrOrderId = typeof payload.qr_order_id === 'string' ? payload.qr_order_id : '';
    if (qrOrderId) {
      pendingEntityIds.add(qrOrderId);
    }
    const kdsTicketId = typeof payload.kds_ticket_id === 'string' ? payload.kds_ticket_id : '';
    if (kdsTicketId) {
      pendingEntityIds.add(kdsTicketId);
    }
    const materialId = typeof payload.material_id === 'string' ? payload.material_id : '';
    if (materialId) {
      pendingEntityIds.add(materialId);
    }
    const movementId = typeof payload.movement_id === 'string' ? payload.movement_id : '';
    if (movementId) {
      pendingEntityIds.add(movementId);
    }
    const tableTabId = typeof payload.table_tab_id === 'string' ? payload.table_tab_id : '';
    if (tableTabId) {
      pendingEntityIds.add(tableTabId);
    }
  }

  return { pendingEntityIds, pendingDeleteIds, hasPendingSaleOrReturnRpc };
}

async function putTenantResolvingSlugConflict(tenant: Tenant): Promise<void> {
  if (tenant.slug) {
    const conflicting = await db.tenants.where('slug').equals(tenant.slug).first();
    if (conflicting && conflicting.id !== tenant.id) {
      await db.tenants.delete(conflicting.id);
    }
  }
  await db.tenants.put(tenant);
}

async function reconcileTenantTable<
  T extends { id: string; tenant_id: string; created_at?: string },
>(params: {
  table: Table<T, string>;
  tenantId: string;
  cloudRows: T[];
  pendingIds: Set<string>;
  pendingDeleteIds?: Set<string>;
  /** When false (truncated/windowed fetch), only delete local rows within `windowCutoffIso` or skip deletions. */
  allowFullDelete?: boolean;
  windowCutoffIso?: string | null;
}): Promise<void> {
  // Never overwrite locally modified or locally deleted rows that are still queued in sync_outbox
  const rowsToPut = params.cloudRows.filter(
    (r) => !params.pendingDeleteIds?.has(r.id) && !params.pendingIds.has(r.id)
  );
  const cloudIds = new Set(params.cloudRows.map((r) => r.id));
  const allowFullDelete = params.allowFullDelete !== false;
  const cutoff = params.windowCutoffIso || null;

  if (allowFullDelete || cutoff) {
    const cutoffMs = cutoff ? Date.parse(cutoff) : Number.NaN;
    const localRows = await params.table.where('tenant_id').equals(params.tenantId).toArray();
    const staleIds = localRows
      .filter((row) => {
        if (cloudIds.has(row.id) || params.pendingIds.has(row.id)) return false;
        if (allowFullDelete) return true;
        // Windowed delete: compare parsed epoch timestamps so Postgres `+00:00` vs JS `Z` strings align accurately
        if (cutoff && typeof row.created_at === 'string' && row.created_at) {
          const rowMs = Date.parse(row.created_at);
          if (!Number.isNaN(rowMs) && !Number.isNaN(cutoffMs)) {
            return rowMs >= cutoffMs;
          }
          return row.created_at >= cutoff;
        }
        return false;
      })
      .map((row) => row.id);
    if (staleIds.length > 0) {
      await params.table.bulkDelete(staleIds);
    }
  }

  if (rowsToPut.length > 0) {
    await params.table.bulkPut(rowsToPut);
  }
}

function getWindowCutoffIso<T extends { created_at?: string }>(
  rows: T[],
  limit: number
): { allowFullDelete: boolean; windowCutoffIso: string | null } {
  if (rows.length < limit) {
    return { allowFullDelete: true, windowCutoffIso: null };
  }
  let oldestIso: string | null = null;
  let oldestMs = Number.POSITIVE_INFINITY;
  for (const r of rows) {
    if (typeof r.created_at === 'string' && r.created_at) {
      const ms = Date.parse(r.created_at);
      if (!Number.isNaN(ms)) {
        if (ms < oldestMs) {
          oldestMs = ms;
          oldestIso = r.created_at;
        }
      } else if (!oldestIso || r.created_at < oldestIso) {
        oldestIso = r.created_at;
      }
    }
  }
  return { allowFullDelete: false, windowCutoffIso: oldestIso };
}

/**
 * Pulls a tenant's complete operational dataset from Supabase into IndexedDB (Offline-First)
 * so logging in on any new device immediately hydrates products, orders, shifts, inventory, and finance.
 * Reconciles cloud deletions & resolved QR/waiter items while preserving unsynced local outbox rows,
 * pending RPC side-effects (ZATCA ICV/PIH, BOM stock, loyalty), and local hashed `pin_hash` values.
 */
export async function pullTenantCloudData(
  client: SupabaseClient,
  tenantId: string
): Promise<void> {
  const MOVEMENTS_LIMIT = 400;
  const FEEDBACKS_LIMIT = 200;

  // Snapshot outbox BEFORE network fetches to close the TOCTOU window where an in-flight flush
  // deletes an outbox row after a stale pre-flush cloud table response already arrived.
  const preFetchOutbox = await db.sync_outbox.where('tenant_id').equals(tenantId).toArray();

  const [
    planRes,
    tenantRes,
    branchesRes,
    staffRes,
    catsRes,
    prodsRes,
    matsRes,
    batchesRes,
    recipesRes,
    movementsRes,
    shiftsRes,
    ordersRes,
    cnRes,
    qrRes,
    kdsRes,
    waiterRes,
    couponsRes,
    custRes,
    custPayRes,
    supRes,
    purRes,
    expRes,
    wasteRes,
    prodBatchRes,
    preOrdersRes,
    quotationsRes,
    deliveryRoutesRes,
    stocktakesRes,
    stockTransfersRes,
    payrollRes,
    trayCustodiesRes,
    dailyClosingsRes,
    attendanceRes,
    fbRes,
    auditRes,
    tableTabsRes,
  ] = await Promise.all([
    client.from('plan_matrix').select('*'),
    client.from('tenants').select('*').eq('id', tenantId).single(),
    fetchPaginated<Branch>((from, to) =>
      client.from('branches').select('*').eq('tenant_id', tenantId).order('id').range(from, to)
    ),
    fetchPaginated<StaffMember>((from, to) =>
      client
        .from('staff_members_safe')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('id')
        .range(from, to)
    ),
    fetchPaginated<Category>((from, to) =>
      client.from('categories').select('*').eq('tenant_id', tenantId).order('id').range(from, to)
    ),
    fetchPaginated<Product>((from, to) =>
      client.from('products').select('*').eq('tenant_id', tenantId).order('id').range(from, to)
    ),
    fetchPaginated<RawMaterial>((from, to) =>
      client
        .from('raw_materials')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('id')
        .range(from, to)
    ),
    fetchPaginated<InventoryBatch>((from, to) =>
      client
        .from('inventory_batches')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('expiry_date', { ascending: true, nullsFirst: false })
        .order('id')
        .range(from, to)
    ),
    fetchPaginated<ProductRecipe>((from, to) =>
      client
        .from('product_recipes')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('id')
        .range(from, to)
    ),
    client
      .from('stock_movements')
      .select('*')
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: false })
      .limit(MOVEMENTS_LIMIT),
    fetchPaginated<Shift>(
      (from, to) =>
        client
          .from('shifts')
          .select('*')
          .eq('tenant_id', tenantId)
          .order('opened_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      5
    ),
    fetchPaginated<Order>(
      (from, to) =>
        client
          .from('orders')
          .select('*')
          .eq('tenant_id', tenantId)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      10
    ),
    fetchPaginated<CreditNote>(
      (from, to) =>
        client
          .from('credit_notes')
          .select('*')
          .eq('tenant_id', tenantId)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      5
    ),
    fetchPaginated<QrPendingOrder>(
      (from, to) =>
        client
          .from('qr_pending_orders')
          .select('*')
          .eq('tenant_id', tenantId)
          .eq('status', 'pending')
          .order('id')
          .range(from, to),
      5
    ),
    client
      .from('kds_tickets')
      .select('*')
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: false })
      .limit(200),
    fetchPaginated<WaiterCall>(
      (from, to) =>
        client
          .from('waiter_calls')
          .select('*')
          .eq('tenant_id', tenantId)
          .eq('status', 'open')
          .order('id')
          .range(from, to),
      5
    ),
    fetchPaginated<Coupon>((from, to) =>
      client.from('coupons').select('*').eq('tenant_id', tenantId).order('id').range(from, to)
    ),
    fetchPaginated<Customer>((from, to) =>
      client.from('customers').select('*').eq('tenant_id', tenantId).order('id').range(from, to)
    ),
    fetchPaginated<CustomerPayment>((from, to) =>
      client
        .from('customer_payments')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(from, to)
    ),
    fetchPaginated<Supplier>((from, to) =>
      client.from('suppliers').select('*').eq('tenant_id', tenantId).order('id').range(from, to)
    ),
    fetchPaginated<Purchase>((from, to) =>
      client
        .from('purchases')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(from, to)
    ),
    fetchPaginated<Expense>((from, to) =>
      client
        .from('expenses')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(from, to)
    ),
    fetchPaginated<WasteLog>((from, to) =>
      client
        .from('waste_logs')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(from, to)
    ),
    fetchPaginated<ProductionBatch>((from, to) =>
      client
        .from('production_batches')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('production_date', { ascending: false })
        .order('id', { ascending: false })
        .range(from, to)
    ),
    fetchPaginated<PreOrder>((from, to) =>
      client
        .from('pre_orders')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('delivery_date', { ascending: true })
        .order('id', { ascending: false })
        .range(from, to)
    ),
    fetchPaginated<Quotation>((from, to) =>
      client
        .from('quotations')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('issue_date', { ascending: false })
        .order('id', { ascending: false })
        .range(from, to)
    ),
    fetchPaginated<DeliveryRoute>((from, to) =>
      client
        .from('delivery_routes')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('route_date', { ascending: false })
        .order('id', { ascending: false })
        .range(from, to)
    ),
    fetchPaginated<Stocktake>((from, to) =>
      client
        .from('stocktakes')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('stocktake_date', { ascending: false })
        .order('id', { ascending: false })
        .range(from, to)
    ),
    fetchPaginated<StockTransfer>((from, to) =>
      client
        .from('stock_transfers')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('transfer_date', { ascending: false })
        .order('id', { ascending: false })
        .range(from, to)
    ),
    fetchPaginated<StaffPayrollEntry>((from, to) =>
      client
        .from('staff_payroll_entries')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('entry_date', { ascending: false })
        .order('id', { ascending: false })
        .range(from, to)
    ),
    fetchPaginated<TrayCustody>((from, to) =>
      client
        .from('tray_custodies')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('issue_date', { ascending: false })
        .order('id', { ascending: false })
        .range(from, to)
    ),
    fetchPaginated<DailyClosing>((from, to) =>
      client
        .from('daily_closings')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('business_date', { ascending: false })
        .order('id', { ascending: false })
        .range(from, to)
    ),
    fetchPaginated<AttendanceRecord>((from, to) =>
      client
        .from('staff_attendance')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('work_date', { ascending: false })
        .order('id', { ascending: false })
        .range(from, to)
    ),
    client
      .from('feedbacks')
      .select('*')
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: false })
      .limit(FEEDBACKS_LIMIT),
    client
      .from('audit_logs')
      .select('*')
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: false })
      .limit(150),
    fetchPaginated<TableTab>(
      (from, to) =>
        client
          .from('table_tabs')
          .select('*')
          .eq('tenant_id', tenantId)
          .eq('status', 'open')
          .order('id')
          .range(from, to),
      5
    ),
  ]);

  if (tenantRes.error && !tenantRes.data) {
    throw new Error(tenantRes.error.message || 'تعذر مزامنة بيانات المنشأة من السحابة');
  }

  await db.transaction(
    'rw',
    [
      db.sync_outbox,
      db.plan_matrix,
      db.tenants,
      db.branches,
      db.staff_members,
      db.categories,
      db.products,
      db.raw_materials,
      db.inventory_batches,
      db.product_recipes,
      db.stock_movements,
      db.shifts,
      db.orders,
      db.credit_notes,
      db.qr_pending_orders,
      db.kds_tickets,
      db.waiter_calls,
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
      db.audit_logs,
      db.table_tabs,
    ],
    async () => {
      const [localStaff, postFetchOutbox] = await Promise.all([
        db.staff_members.where('tenant_id').equals(tenantId).toArray(),
        db.sync_outbox.where('tenant_id').equals(tenantId).toArray(),
      ]);
      const localStaffById = new Map(localStaff.map((s) => [s.id, s]));
      const { pendingEntityIds, pendingDeleteIds, hasPendingSaleOrReturnRpc } =
        collectPendingOutboxInfo([...preFetchOutbox, ...postFetchOutbox]);

      if (!planRes.error && planRes.data?.length) {
        await db.plan_matrix.bulkPut(planRes.data as PlanDefinition[]);
      }

      if (!tenantRes.error && tenantRes.data) {
        const cloudTenant = tenantRes.data as Tenant;
        const localTenant = await db.tenants.get(tenantId);
        if (pendingEntityIds.has(tenantId) && localTenant) {
          // Even when local tenant settings are pending upload, ALWAYS apply server-authoritative subscription fields
          await db.tenants.put({
            ...localTenant,
            plan_id: cloudTenant.plan_id,
            subscription_status: cloudTenant.subscription_status,
            expires_at: cloudTenant.expires_at,
            feature_overrides: cloudTenant.feature_overrides,
            max_branches_override: cloudTenant.max_branches_override,
            max_products_override: cloudTenant.max_products_override,
            max_staff_override: cloudTenant.max_staff_override,
            monthly_price_override: cloudTenant.monthly_price_override,
          });
        } else {
          // Never allow cloud pull to roll back a locally advanced ZATCA ICV/PIH chain while a sale/CN RPC is pending
          const localIcv = Number(localTenant?.zatca_config?.icv ?? 0);
          const cloudIcv = Number(cloudTenant.zatca_config?.icv ?? 0);
          const mergedTenant: Tenant =
            localTenant?.zatca_config && (hasPendingSaleOrReturnRpc || localIcv > cloudIcv) && localIcv > cloudIcv
              ? {
                  ...cloudTenant,
                  zatca_config: {
                    ...cloudTenant.zatca_config,
                    icv: localTenant.zatca_config.icv,
                    last_pih: localTenant.zatca_config.last_pih,
                  },
                }
              : cloudTenant;
          await putTenantResolvingSlugConflict(mergedTenant);
        }
      }

      if (!branchesRes.error && branchesRes.data) {
        await reconcileTenantTable({
          table: db.branches,
          tenantId,
          cloudRows: branchesRes.data,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: branchesRes.complete,
        });
      }

      if (!staffRes.error && staffRes.data) {
        const mergedStaff = staffRes.data.map((s) => {
          const prev = localStaffById.get(s.id);
          // Invalidate cached local pin_hash whenever cloud updated_at changed (e.g. PIN rotated/revoked remotely)
          const sameVersion =
            Boolean(prev?.pin_hash) &&
            Boolean(prev?.updated_at && s.updated_at) &&
            Date.parse(prev!.updated_at) === Date.parse(s.updated_at);
          return {
            ...s,
            pin_hash: s.pin_hash || (sameVersion ? prev!.pin_hash : ''),
          };
        });
        await reconcileTenantTable({
          table: db.staff_members,
          tenantId,
          cloudRows: mergedStaff,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: staffRes.complete,
        });
      }

      if (!catsRes.error && catsRes.data) {
        await reconcileTenantTable({
          table: db.categories,
          tenantId,
          cloudRows: catsRes.data,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: catsRes.complete,
        });
      }

      if (!prodsRes.error && prodsRes.data) {
        await reconcileTenantTable({
          table: db.products,
          tenantId,
          cloudRows: prodsRes.data,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: prodsRes.complete,
        });
      }

      if (!matsRes.error && matsRes.data && !hasPendingSaleOrReturnRpc) {
        await reconcileTenantTable({
          table: db.raw_materials,
          tenantId,
          cloudRows: matsRes.data,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: matsRes.complete,
        });
      }

      if (!batchesRes.error && batchesRes.data) {
        await reconcileTenantTable({
          table: db.inventory_batches,
          tenantId,
          cloudRows: batchesRes.data,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: batchesRes.complete,
        });
      }

      if (!recipesRes.error && recipesRes.data) {
        await reconcileTenantTable({
          table: db.product_recipes,
          tenantId,
          cloudRows: recipesRes.data,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: recipesRes.complete,
        });
      }

      if (!movementsRes.error && movementsRes.data && !hasPendingSaleOrReturnRpc) {
        const movRows = movementsRes.data as StockMovement[];
        const { allowFullDelete, windowCutoffIso } = getWindowCutoffIso(movRows, MOVEMENTS_LIMIT);
        await reconcileTenantTable({
          table: db.stock_movements,
          tenantId,
          cloudRows: movRows,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete,
          windowCutoffIso,
        });
      }

      if (!shiftsRes.error && shiftsRes.data?.length) {
        const safeShifts = shiftsRes.data.filter(
          (s) => !pendingDeleteIds.has(s.id) && !pendingEntityIds.has(s.id)
        );
        if (safeShifts.length > 0) {
          await db.shifts.bulkPut(safeShifts);
        }
      }

      if (!ordersRes.error && ordersRes.data?.length) {
        const safeOrders = ordersRes.data.filter(
          (o) => !pendingDeleteIds.has(o.id) && !pendingEntityIds.has(o.id)
        );
        if (safeOrders.length > 0) {
          await db.orders.bulkPut(safeOrders);
        }
      }

      if (!cnRes.error && cnRes.data?.length) {
        const safeCns = cnRes.data.filter(
          (cn) => !pendingDeleteIds.has(cn.id) && !pendingEntityIds.has(cn.id)
        );
        if (safeCns.length > 0) {
          await db.credit_notes.bulkPut(safeCns);
        }
      }

      if (!qrRes.error && qrRes.data) {
        // Always reconcile qr_pending_orders (including empty []) so accepted/rejected orders vanish,
        // while keeping locally-accepted QR orders referenced by pending pos_sale_rpc from resurrecting!
        await reconcileTenantTable({
          table: db.qr_pending_orders,
          tenantId,
          cloudRows: qrRes.data,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: qrRes.complete,
        });
      }

      if (!kdsRes.error && kdsRes.data) {
        const kdsRows = (kdsRes.data as KdsTicket[]).map((k) => ({
          ...k,
          order_id: k.order_id || '',
        }));
        const { allowFullDelete, windowCutoffIso } = getWindowCutoffIso(kdsRows, 200);
        await reconcileTenantTable({
          table: db.kds_tickets,
          tenantId,
          cloudRows: kdsRows,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete,
          windowCutoffIso,
        });
      }

      if (!waiterRes.error && waiterRes.data) {
        await reconcileTenantTable({
          table: db.waiter_calls,
          tenantId,
          cloudRows: waiterRes.data,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: waiterRes.complete,
        });
      }

      if (!couponsRes.error && couponsRes.data && !hasPendingSaleOrReturnRpc) {
        await reconcileTenantTable({
          table: db.coupons,
          tenantId,
          cloudRows: couponsRes.data,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: couponsRes.complete,
        });
      }

      if (!custRes.error && custRes.data && !hasPendingSaleOrReturnRpc) {
        await reconcileTenantTable({
          table: db.customers,
          tenantId,
          cloudRows: custRes.data,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: custRes.complete,
        });
      }

      if (!custPayRes.error && custPayRes.data) {
        await reconcileTenantTable({
          table: db.customer_payments,
          tenantId,
          cloudRows: custPayRes.data,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: custPayRes.complete,
        });
      }

      if (!supRes.error && supRes.data) {
        await reconcileTenantTable({
          table: db.suppliers,
          tenantId,
          cloudRows: supRes.data,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: supRes.complete,
        });
      }

      if (!purRes.error && purRes.data) {
        await reconcileTenantTable({
          table: db.purchases,
          tenantId,
          cloudRows: purRes.data,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: purRes.complete,
        });
      }

      if (!expRes.error && expRes.data) {
        await reconcileTenantTable({
          table: db.expenses,
          tenantId,
          cloudRows: expRes.data,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: expRes.complete,
        });
      }

      if (!wasteRes.error && wasteRes.data) {
        await reconcileTenantTable({
          table: db.waste_logs,
          tenantId,
          cloudRows: wasteRes.data,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: wasteRes.complete,
        });
      }

      if (!prodBatchRes.error && prodBatchRes.data) {
        await reconcileTenantTable({
          table: db.production_batches,
          tenantId,
          cloudRows: prodBatchRes.data,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: prodBatchRes.complete,
        });
      }

      if (!preOrdersRes.error && preOrdersRes.data) {
        await reconcileTenantTable({
          table: db.pre_orders,
          tenantId,
          cloudRows: preOrdersRes.data,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: preOrdersRes.complete,
        });
      }

      if (!quotationsRes.error && quotationsRes.data) {
        await reconcileTenantTable({
          table: db.quotations,
          tenantId,
          cloudRows: quotationsRes.data,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: quotationsRes.complete,
        });
      }

      if (!deliveryRoutesRes.error && deliveryRoutesRes.data) {
        await reconcileTenantTable({
          table: db.delivery_routes,
          tenantId,
          cloudRows: deliveryRoutesRes.data,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: deliveryRoutesRes.complete,
        });
      }

      if (!stocktakesRes.error && stocktakesRes.data) {
        await reconcileTenantTable({
          table: db.stocktakes,
          tenantId,
          cloudRows: stocktakesRes.data,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: stocktakesRes.complete,
        });
      }

      if (!stockTransfersRes.error && stockTransfersRes.data) {
        await reconcileTenantTable({
          table: db.stock_transfers,
          tenantId,
          cloudRows: stockTransfersRes.data,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: stockTransfersRes.complete,
        });
      }

      if (!payrollRes.error && payrollRes.data) {
        await reconcileTenantTable({
          table: db.staff_payroll_entries,
          tenantId,
          cloudRows: payrollRes.data,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: payrollRes.complete,
        });
      }

      if (!trayCustodiesRes.error && trayCustodiesRes.data) {
        await reconcileTenantTable({
          table: db.tray_custodies,
          tenantId,
          cloudRows: trayCustodiesRes.data,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: trayCustodiesRes.complete,
        });
      }

      if (!dailyClosingsRes.error && dailyClosingsRes.data) {
        await reconcileTenantTable({
          table: db.daily_closings,
          tenantId,
          cloudRows: dailyClosingsRes.data,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: dailyClosingsRes.complete,
        });
      }

      if (!attendanceRes.error && attendanceRes.data) {
        await reconcileTenantTable({
          table: db.staff_attendance,
          tenantId,
          cloudRows: attendanceRes.data,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete: attendanceRes.complete,
        });
      }

      if (!fbRes.error && fbRes.data) {
        const fbRows = fbRes.data as Feedback[];
        const { allowFullDelete, windowCutoffIso } = getWindowCutoffIso(fbRows, FEEDBACKS_LIMIT);
        await reconcileTenantTable({
          table: db.feedbacks,
          tenantId,
          cloudRows: fbRows,
          pendingIds: pendingEntityIds,
          pendingDeleteIds,
          allowFullDelete,
          windowCutoffIso,
        });
      }

      if (!auditRes.error && auditRes.data?.length) {
        await db.audit_logs.bulkPut(auditRes.data as AuditLog[]);
      }

      if (!tableTabsRes.error && tableTabsRes.data) {
        const cloudOpenTabs = tableTabsRes.data;
        const cloudIds = new Set(cloudOpenTabs.map((t) => t.id));
        if (tableTabsRes.complete) {
          const localTabs = await db.table_tabs.where('tenant_id').equals(tenantId).toArray();
          const staleIds = localTabs
            .filter((l) => l.status === 'open' && !cloudIds.has(l.id) && !pendingEntityIds.has(l.id))
            .map((l) => l.id);
          if (staleIds.length > 0) {
            await db.table_tabs.bulkDelete(staleIds);
          }
        }
        const safeTabs = cloudOpenTabs.filter(
          (t) => !pendingDeleteIds.has(t.id) && !pendingEntityIds.has(t.id)
        );
        if (safeTabs.length > 0) {
          await db.table_tabs.bulkPut(safeTabs);
        }
      }
    }
  );
}

/**
 * Pulls platform-wide tenants, branches, staff_members_safe, plan_matrix, and recent audit logs
 * for the authenticated Super Admin portal, pruning local demo tenants and cloud-deleted tenants
 * while protecting any unsynced outbox mutations and handling >1,000 rows via pagination.
 */
export async function pullPlatformAdminCloudData(client: SupabaseClient): Promise<void> {
  const preFetchOutbox = await db.sync_outbox.toArray();

  const [pmRes, tenRes, brRes, stRes, auditRes] = await Promise.all([
    client.from('plan_matrix').select('*'),
    fetchPaginated<Tenant>((from, to) =>
      client
        .from('tenants')
        .select('*')
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(from, to)
    ),
    fetchPaginated<Branch>((from, to) =>
      client.from('branches').select('*').order('id').range(from, to)
    ),
    fetchPaginated<StaffMember>((from, to) =>
      client.from('staff_members_safe').select('*').order('id').range(from, to)
    ),
    client.from('audit_logs').select('*').order('created_at', { ascending: false }).limit(200),
  ]);

  if (tenRes.error) {
    throw new Error(tenRes.error.message || 'تعذر مزامنة قائمة المنشآت السحابية');
  }

  await db.transaction(
    'rw',
    [db.sync_outbox, db.plan_matrix, db.tenants, db.branches, db.staff_members, db.audit_logs],
    async () => {
      const [localStaff, postFetchOutbox] = await Promise.all([
        db.staff_members.toArray(),
        db.sync_outbox.toArray(),
      ]);
      const localStaffById = new Map(localStaff.map((s) => [s.id, s]));
      const { pendingEntityIds, pendingDeleteIds } = collectPendingOutboxInfo([
        ...preFetchOutbox,
        ...postFetchOutbox,
      ]);

      if (!pmRes.error && pmRes.data?.length) {
        await db.plan_matrix.bulkPut(pmRes.data as PlanDefinition[]);
      }

      if (tenRes.data) {
        const cloudTenants = tenRes.data;
        const cloudTenantIds = new Set(cloudTenants.map((t) => t.id));
        const localTenants = await db.tenants.toArray();
        const staleTenantIds = localTenants
          .filter(
            (lt) =>
              lt.id === DEMO_IDS.TENANT_ALASALAH ||
              lt.id === DEMO_IDS.TENANT_RASHFA ||
              (tenRes.complete && !cloudTenantIds.has(lt.id) && !pendingEntityIds.has(lt.id))
          )
          .map((lt) => lt.id);
        if (staleTenantIds.length > 0) {
          await db.tenants.bulkDelete(staleTenantIds);
        }
        for (const t of cloudTenants) {
          if (pendingDeleteIds.has(t.id) || pendingEntityIds.has(t.id)) continue;
          await putTenantResolvingSlugConflict(t);
        }
      }

      if (!brRes.error && brRes.data) {
        const cloudBranches = brRes.data.filter(
          (b) => !pendingDeleteIds.has(b.id) && !pendingEntityIds.has(b.id)
        );
        if (brRes.complete) {
          const cloudIds = new Set(brRes.data.map((b) => b.id));
          const localBranches = await db.branches.toArray();
          const staleBranchIds = localBranches
            .filter((b) => !cloudIds.has(b.id) && !pendingEntityIds.has(b.id))
            .map((b) => b.id);
          if (staleBranchIds.length > 0) await db.branches.bulkDelete(staleBranchIds);
        }
        if (cloudBranches.length > 0) await db.branches.bulkPut(cloudBranches);
      }

      if (!stRes.error && stRes.data) {
        const merged = stRes.data
          .filter((s) => !pendingDeleteIds.has(s.id) && !pendingEntityIds.has(s.id))
          .map((s) => {
            const prev = localStaffById.get(s.id);
            const sameVersion =
              Boolean(prev?.pin_hash) &&
              Boolean(prev?.updated_at && s.updated_at) &&
              Date.parse(prev!.updated_at) === Date.parse(s.updated_at);
            return {
              ...s,
              pin_hash: s.pin_hash || (sameVersion ? prev!.pin_hash : ''),
            };
          });
        if (stRes.complete) {
          const cloudIds = new Set(stRes.data.map((s) => s.id));
          const staleStaffIds = localStaff
            .filter((s) => !cloudIds.has(s.id) && !pendingEntityIds.has(s.id))
            .map((s) => s.id);
          if (staleStaffIds.length > 0) await db.staff_members.bulkDelete(staleStaffIds);
        }
        if (merged.length > 0) await db.staff_members.bulkPut(merged);
      }

      if (!auditRes.error && auditRes.data?.length) {
        await db.audit_logs.bulkPut(auditRes.data as AuditLog[]);
      }
    }
  );
}
