import type { SupabaseClient } from '@supabase/supabase-js';
import type { SyncEntityType, SyncOutboxItem } from '../contracts/types';
import { uploadDataUrlToSupabaseStorage } from '../services/imageCompressor';
import { getSupabaseClient } from '../services/supabaseClient';
import { db, getOutboxRuntimeContext, isDemoTenantId } from './dexie';

const ENTITY_TABLE_MAP: Record<SyncEntityType, string> = {
  tenant: 'tenants',
  branch: 'branches',
  staff_member: 'staff_members',
  category: 'categories',
  product: 'products',
  raw_material: 'raw_materials',
  inventory_batch: 'inventory_batches',
  product_recipe: 'product_recipes',
  stock_movement: 'stock_movements',
  shift: 'shifts',
  order: 'orders',
  credit_note: 'credit_notes',
  qr_pending_order: 'qr_pending_orders',
  kds_ticket: 'kds_tickets',
  waiter_call: 'waiter_calls',
  coupon: 'coupons',
  customer: 'customers',
  customer_payment: 'customer_payments',
  supplier: 'suppliers',
  purchase: 'purchases',
  expense: 'expenses',
  waste_log: 'waste_logs',
  production_batch: 'production_batches',
  pre_order: 'pre_orders',
  quotation: 'quotations',
  delivery_route: 'delivery_routes',
  stocktake: 'stocktakes',
  stock_transfer: 'stock_transfers',
  staff_payroll_entry: 'staff_payroll_entries',
  tray_custody: 'tray_custodies',
  daily_closing: 'daily_closings',
  staff_attendance: 'staff_attendance',
  feedback: 'feedbacks',
  audit_log: 'audit_logs',
  table_tab: 'table_tabs',
};

const PROTECTED_TENANT_SUBSCRIPTION_COLUMNS = [
  'plan_id',
  'subscription_status',
  'expires_at',
  'feature_overrides',
  'max_branches_override',
  'max_products_override',
  'max_staff_override',
  'monthly_price_override',
] as const;

export interface SyncRunSummary {
  processed: number;
  succeeded: number;
  failed: number;
  remaining: number;
  lastError: string | null;
}

const BACKOFF_BASE_MS = 1500;
const BACKOFF_MAX_MS = 60_000;
const MAX_TRANSIENT_RETRIES = 8;

export function computeNextRetryDelayMs(retryCount: number): number {
  return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * Math.pow(2, Math.max(0, retryCount)));
}

function isPermanentPgError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('violates check constraint') ||
    lower.includes('violates foreign key constraint') ||
    lower.includes('violates not-null constraint') ||
    lower.includes('violates unique constraint') ||
    lower.includes('invalid input syntax') ||
    lower.includes('pgrst204') ||
    lower.includes('permission denied') ||
    lower.includes('row-level security policy') ||
    lower.includes('unauthorized_tenant') ||
    lower.includes('subscription_columns_protected') ||
    lower.includes('fiscal_record_immutable') ||
    lower.includes('refund_exceeds_order_total') ||
    lower.includes('branch_has_fiscal_records') ||
    lower.includes('cannot_delete_main_branch') ||
    lower.includes('cannot_delete_last_branch') ||
    lower.includes('unauthorized_branch_delete') ||
    lower.includes('auth_user_link_protected') ||
    lower.includes('invalid_branch_for_tenant') ||
    lower.includes('super_admin_only') ||
    lower.includes('original_order_not_found') ||
    lower.includes('cross_branch_return_not_allowed') ||
    lower.includes('tenant_subscription_inactive') ||
    lower.includes('plan_quota_exceeded') ||
    lower.includes('cross_tenant_reference_blocked') ||
    lower.includes('invalid_or_reserved_slug') ||
    lower.includes('cannot_remove_last_owner') ||
    lower.includes('unauthorized_sale') ||
    lower.includes('unauthorized_refund') ||
    lower.includes('unauthorized_stock_update') ||
    lower.includes('client_event_id_conflict') ||
    lower.includes('invalid_refund_amount') ||
    lower.includes('numeric field overflow')
  );
}

const NULLABLE_UUID_COLUMNS = new Set([
  'order_id',
  'shift_id',
  'cashier_staff_id',
  'actor_staff_id',
  'supplier_id',
  'customer_id',
  'qr_order_id',
  'auth_user_id',
  'active_branch_id',
  'closed_by_staff_id',
  'opened_by_staff_id',
  'category_id',
  'material_id',
  'product_id',
  'branch_id',
  'original_order_id',
  'zatca_uuid',
  'settled_order_id',
  'converted_order_id',
  'converted_pre_order_id',
  'staff_id',
  'linked_expense_id',
  'from_branch_id',
  'to_branch_id',
  'table_tab_id',
  'item_id',
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STAFF_UUID_COLUMNS = new Set([
  'actor_staff_id',
  'cashier_staff_id',
  'opened_by_staff_id',
  'closed_by_staff_id',
  'auth_user_id',
]);

export function sanitizeOutboxPayloadForPostgres(
  entityType: SyncEntityType,
  payload: Record<string, unknown>,
  options?: { isSuperAdmin?: boolean }
): Record<string, unknown> {
  const cleaned: Record<string, unknown> = { ...payload };
  for (const key of Object.keys(cleaned)) {
    if (NULLABLE_UUID_COLUMNS.has(key) && typeof cleaned[key] === 'string') {
      const trimmed = cleaned[key].trim();
      if (!trimmed || (STAFF_UUID_COLUMNS.has(key) && !UUID_RE.test(trimmed))) {
        cleaned[key] = null;
      }
    }
  }
  if (entityType === 'staff_member' && (!cleaned.pin_hash || String(cleaned.pin_hash).trim() === '')) {
    delete cleaned.pin_hash;
  }
  if (entityType === 'tenant' && !options?.isSuperAdmin) {
    for (const col of PROTECTED_TENANT_SUBSCRIPTION_COLUMNS) {
      delete cleaned[col];
    }
  }
  return cleaned;
}

async function dispatchOutboxItem(
  client: SupabaseClient,
  item: SyncOutboxItem,
  isSuperAdminJwt: boolean
): Promise<void> {
  if (item.operation === 'rpc') {
    const rpcName = item.rpc_name;
    if (!rpcName) throw new Error('Missing rpc_name in outbox item');
    const { error } = await client.rpc(rpcName, { p_payload: item.payload });
    if (error) throw new Error(error.message);
    return;
  }

  const tableName = ENTITY_TABLE_MAP[item.entity_type];
  if (!tableName) {
    throw new Error(`Unsupported entity_type: ${item.entity_type}`);
  }

  if (item.operation === 'delete') {
    const targetId = String(item.payload.id || '');
    if (!targetId) return;
    if (item.entity_type === 'tenant' && isSuperAdminJwt) {
      const { error } = await client.rpc('admin_delete_tenant', { p_tenant_id: targetId });
      if (error) throw new Error(error.message);
      return;
    }
    if (item.entity_type === 'branch') {
      const { error } = await client.rpc('admin_delete_branch', { p_branch_id: targetId });
      if (error) throw new Error(error.message);
      return;
    }
    const deleteQuery = client.from(tableName).delete().eq('id', targetId);
    const { error } =
      tableName === 'tenants'
        ? await deleteQuery
        : await deleteQuery.eq('tenant_id', item.tenant_id);
    if (error) throw new Error(error.message);
    return;
  }

  const sanitized = sanitizeOutboxPayloadForPostgres(item.entity_type, item.payload, {
    isSuperAdmin: isSuperAdminJwt,
  });

  // Never use .upsert() on tenants for owners: INSERT WITH CHECK requires super_admin.
  // Always try .update() first; fall back to .insert() only when Super Admin creates a brand-new tenant.
  if (item.entity_type === 'tenant' && sanitized.id) {
    const tenantId = String(sanitized.id);
    // Migrate offline Base64 logo/cover Data URLs to Supabase Storage before writing to Postgres (M-10)
    let migratedLogoUrl: string | null = null;
    let migratedCoverUrl: string | null = null;
    if (typeof sanitized.logo_url === 'string' && sanitized.logo_url.startsWith('data:image/')) {
      migratedLogoUrl = await uploadDataUrlToSupabaseStorage(sanitized.logo_url, tenantId, 'logo');
      if (migratedLogoUrl) sanitized.logo_url = migratedLogoUrl;
    }
    if (
      sanitized.menu_design &&
      typeof sanitized.menu_design === 'object' &&
      typeof (sanitized.menu_design as Record<string, unknown>).coverImage === 'string' &&
      String((sanitized.menu_design as Record<string, unknown>).coverImage).startsWith('data:image/')
    ) {
      migratedCoverUrl = await uploadDataUrlToSupabaseStorage(
        String((sanitized.menu_design as Record<string, unknown>).coverImage),
        tenantId,
        'cover'
      );
      if (migratedCoverUrl) {
        sanitized.menu_design = {
          ...(sanitized.menu_design as Record<string, unknown>),
          coverImage: migratedCoverUrl,
        };
      }
    }
    if (migratedLogoUrl || migratedCoverUrl) {
      const localTenant = await db.tenants.get(tenantId);
      if (localTenant) {
        await db.tenants.put({
          ...localTenant,
          ...(migratedLogoUrl ? { logo_url: migratedLogoUrl } : {}),
          ...(migratedCoverUrl
            ? { menu_design: { ...localTenant.menu_design, coverImage: migratedCoverUrl } }
            : {}),
        });
      }
    }

    const { data: updatedRows, error: updateErr } = await client
      .from('tenants')
      .update(sanitized)
      .eq('id', tenantId)
      .select('id');
    if (updateErr) throw new Error(updateErr.message);
    if (updatedRows && updatedRows.length > 0) return;

    if (isSuperAdminJwt) {
      const { error: insertErr } = await client.from('tenants').insert(sanitized);
      if (insertErr) throw new Error(insertErr.message);
    }
    return;
  }

  // Migrate offline Base64 product image Data URLs to Supabase Storage before pushing to Postgres (M-10)
  if (
    item.entity_type === 'product' &&
    sanitized.id &&
    typeof sanitized.image_url === 'string' &&
    sanitized.image_url.startsWith('data:image/')
  ) {
    const cloudImgUrl = await uploadDataUrlToSupabaseStorage(
      sanitized.image_url,
      item.tenant_id,
      'product'
    );
    if (cloudImgUrl) {
      sanitized.image_url = cloudImgUrl;
      await db.products.update(String(sanitized.id), { image_url: cloudImgUrl });
    }
  }

  // Never use .upsert() on staff_members: column-level SELECT omits `pin_hash`, so PostgREST's
  // `ON CONFLICT DO UPDATE SET pin_hash = EXCLUDED.pin_hash` fails with 42501 permission denied.
  // Use update-first-then-insert so `pin_hash` stays unreadable while creates, PIN updates, and retries succeed.
  if (item.entity_type === 'staff_member' && sanitized.id) {
    const updatePayload = { ...sanitized };
    // Non-Super-Admins cannot mutate auth_user_id; omit on UPDATE so stale local rows never trigger AUTH_USER_LINK_PROTECTED
    if (!isSuperAdminJwt) {
      delete updatePayload.auth_user_id;
    }
    const { data: updatedRows, error: updateErr } = await client
      .from(tableName)
      .update(updatePayload)
      .eq('id', String(sanitized.id))
      .select('id');
    if (updateErr) throw new Error(updateErr.message);
    if (updatedRows && updatedRows.length > 0) return;

    if ('pin_hash' in sanitized) {
      const insertPayload = isSuperAdminJwt ? sanitized : { ...sanitized, auth_user_id: null };
      const { error: insertErr } = await client.from(tableName).insert(insertPayload);
      if (insertErr) throw new Error(insertErr.message);
    }
    return;
  }

  // Orders & credit notes are created via process_pos_sale / process_credit_note RPCs.
  // Any subsequent upsert is strictly ZATCA Phase 2 metadata (backfill or reporting status),
  // so narrow it to an explicit UPDATE of ZATCA columns and verify the parent row exists before deleting from outbox.
  if ((item.entity_type === 'order' || item.entity_type === 'credit_note') && sanitized.id) {
    const zatcaPatch: Record<string, unknown> = {};
    for (const key of ['zatca_icv', 'zatca_uuid', 'zatca_pih', 'zatca_hash', 'zatca_xml', 'zatca_status']) {
      if (key in sanitized) zatcaPatch[key] = sanitized[key];
    }
    if (Object.keys(zatcaPatch).length > 0) {
      const { data: updatedRows, error } = await client
        .from(tableName)
        .update(zatcaPatch)
        .eq('id', String(sanitized.id))
        .select('id');
      if (error) throw new Error(error.message);
      if (!updatedRows || updatedRows.length === 0) {
        throw new Error('ZATCA_PARENT_NOT_SYNCED_YET');
      }
      return;
    }
  }

  // Append-only audit_logs has INSERT/SELECT RLS only (no UPDATE policy); ignore duplicate retries cleanly
  if (item.entity_type === 'audit_log') {
    const { error } = await client
      .from(tableName)
      .upsert(sanitized, { onConflict: 'id', ignoreDuplicates: true });
    if (error) throw new Error(error.message);
    return;
  }

  // Natural-key tables: avoid 23505 duplicate unique key errors across multi-device offline creations
  if (item.entity_type === 'product_recipe') {
    const { error } = await client
      .from(tableName)
      .upsert(sanitized, { onConflict: 'product_id,material_id' });
    if (error) throw new Error(error.message);
    return;
  }

  if (item.entity_type === 'customer') {
    const { error } = await client
      .from(tableName)
      .upsert(sanitized, { onConflict: 'tenant_id,phone' });
    if (error) throw new Error(error.message);
    return;
  }

  // Narrow coupon status toggle patch (avoids clobbering concurrent remote uses_count increments)
  if (item.entity_type === 'coupon' && sanitized.id && !('code' in sanitized)) {
    const { error } = await client
      .from(tableName)
      .update(sanitized)
      .eq('id', String(sanitized.id))
      .eq('tenant_id', item.tenant_id);
    if (error) throw new Error(error.message);
    return;
  }

  // Narrow raw_material metadata patch (avoids overwriting concurrent POS BOM stock deductions — M-15)
  if (item.entity_type === 'raw_material' && sanitized.id && !('current_stock' in sanitized)) {
    const { error } = await client
      .from(tableName)
      .update(sanitized)
      .eq('id', String(sanitized.id))
      .eq('tenant_id', item.tenant_id);
    if (error) throw new Error(error.message);
    return;
  }

  // Upsert with client_event_id or id conflict key
  const onConflict =
    item.entity_type === 'order' ||
    item.entity_type === 'credit_note' ||
    item.entity_type === 'purchase' ||
    item.entity_type === 'expense' ||
    item.entity_type === 'qr_pending_order' ||
    item.entity_type === 'quotation' ||
    item.entity_type === 'delivery_route' ||
    item.entity_type === 'stocktake' ||
    item.entity_type === 'stock_transfer' ||
    item.entity_type === 'staff_payroll_entry' ||
    item.entity_type === 'tray_custody'
      ? 'client_event_id'
      : 'id';

  const { error } = await client.from(tableName).upsert(sanitized, { onConflict });
  if (error) throw new Error(error.message);
}

let activeFlushPromise: Promise<SyncRunSummary> | null = null;
let pendingResyncRequested = false;
let pendingForceIgnoreBackoff = false;
let pendingScopeTenantId: string | null | undefined = undefined;

/**
 * Processes pending items in `sync_outbox` in strict FIFO order with exponential backoff,
 * tenant isolation, demo-data exclusion, and in-flight re-check so concurrent writes are never stranded.
 */
export async function flushSyncOutbox(
  forceIgnoreBackoff = false,
  scopeTenantId?: string | null
): Promise<SyncRunSummary> {
  if (activeFlushPromise) {
    pendingResyncRequested = true;
    pendingForceIgnoreBackoff = pendingForceIgnoreBackoff || forceIgnoreBackoff;
    if (scopeTenantId !== undefined) {
      pendingScopeTenantId = scopeTenantId;
    }
    return activeFlushPromise;
  }

  activeFlushPromise = (async () => {
    const ctx = getOutboxRuntimeContext();
    let currentForceIgnoreBackoff = forceIgnoreBackoff;
    let currentScopeOverride = scopeTenantId;

    const resolveEffectiveScope = (): string | null => {
      const liveCtx = getOutboxRuntimeContext();
      return currentScopeOverride !== undefined
        ? currentScopeOverride
        : liveCtx.isSuperAdmin
        ? null
        : liveCtx.tenantId;
    };

    const countScopedRemaining = async (): Promise<number> => {
      const liveCtx = getOutboxRuntimeContext();
      const scope = resolveEffectiveScope();
      if (!liveCtx.isSuperAdmin && !scope) return 0;
      const rows = await db.sync_outbox.toArray();
      return rows.filter(
        (r) => !isDemoTenantId(r.tenant_id) && (!scope || r.tenant_id === scope)
      ).length;
    };

    if (ctx.demoMode) {
      return {
        processed: 0,
        succeeded: 0,
        failed: 0,
        remaining: 0,
        lastError: null,
      };
    }

    const client = getSupabaseClient();
    const initialRemaining = await countScopedRemaining();

    if (!client || (typeof navigator !== 'undefined' && !navigator.onLine)) {
      return {
        processed: 0,
        succeeded: 0,
        failed: 0,
        remaining: initialRemaining,
        lastError: client ? 'الجهاز غير متصل بالإنترنت' : 'الوضع المحلي مفعل (بدون Supabase)',
      };
    }

    // Ensure authenticated session exists before pushing protected tenant rows
    const { data: sessionData } = await client.auth.getSession();
    if (!sessionData.session) {
      return {
        processed: 0,
        succeeded: 0,
        failed: 0,
        remaining: initialRemaining,
        lastError: 'جلسة Supabase غير مفعلة — محفوظ محلياً بأمان',
      };
    }

    const isSuperAdminJwt = sessionData.session.user?.app_metadata?.role === 'super_admin';

    let processed = 0;
    let succeeded = 0;
    let failed = 0;
    let lastError: string | null = null;

    // Loop once more if new items were enqueued while this flush pass was in flight
    let passCount = 0;
    do {
      if (getOutboxRuntimeContext().demoMode) {
        break;
      }
      if (passCount > 0) {
        currentForceIgnoreBackoff = currentForceIgnoreBackoff || pendingForceIgnoreBackoff;
        if (pendingScopeTenantId !== undefined) {
          currentScopeOverride = pendingScopeTenantId;
        }
      }
      pendingResyncRequested = false;
      pendingForceIgnoreBackoff = false;
      pendingScopeTenantId = undefined;
      passCount += 1;

      const effectiveTenantScope = resolveEffectiveScope();
      if (!isSuperAdminJwt && !effectiveTenantScope) {
        break;
      }

      const now = Date.now();
      const queue = await db.sync_outbox.orderBy('id').toArray();

      // Purge any stray local demo rows so they NEVER push into Production Postgres (even under Super Admin)
      const demoRowIds = queue
        .filter((q) => isDemoTenantId(q.tenant_id) && q.id !== undefined)
        .map((q) => q.id as number);
      if (demoRowIds.length > 0) {
        await db.sync_outbox.bulkDelete(demoRowIds);
      }

      // Filter ONLY by demo exclusion and tenant scope — NEVER pre-filter by next_retry_at
      // so a transiently backed-off parent still blocks dependent child rows in FIFO order!
      const scopedQueue = queue.filter((q) => {
        if (isDemoTenantId(q.tenant_id)) return false;
        if (effectiveTenantScope && q.tenant_id !== effectiveTenantScope) return false;
        return true;
      });

      const blockedTenants = new Set<string>();

      for (const item of scopedQueue) {
        if (item.id === undefined) continue;
        // Abort cleanly if user logged out or entered demo mode while queue was flushing
        const liveCtx = getOutboxRuntimeContext();
        if (liveCtx.demoMode || (!liveCtx.isSuperAdmin && !liveCtx.tenantId)) {
          break;
        }
        // Preserve FIFO per tenant: if an earlier parent failed transiently or is in transient backoff, skip children
        if (blockedTenants.has(item.tenant_id)) continue;

        if (!currentForceIgnoreBackoff && item.next_retry_at > now) {
          const isPermanent =
            item.retry_count >= MAX_TRANSIENT_RETRIES ||
            isPermanentPgError(item.last_error || '');
          if (!isPermanent) {
            blockedTenants.add(item.tenant_id);
          }
          continue;
        }

        processed += 1;
        await db.sync_outbox.update(item.id, { status: 'syncing' });
        try {
          await dispatchOutboxItem(client, item, isSuperAdminJwt);
          await db.transaction('rw', db.sync_outbox, async () => {
            const latest = await db.sync_outbox.get(item.id!);
            if (latest && latest.status === 'syncing' && latest.created_at === item.created_at) {
              await db.sync_outbox.delete(item.id!);
            } else if (latest) {
              // Coalesced in-place edit arrived while this dispatch was in flight; re-sync it on next pass
              pendingResyncRequested = true;
            }
          });
          succeeded += 1;
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Sync failed';
          lastError = msg;

          // If logout happened mid-flight, do NOT mark row permanently failed with 1h quarantine
          const ctxAfterErr = getOutboxRuntimeContext();
          if (ctxAfterErr.demoMode || (!ctxAfterErr.isSuperAdmin && !ctxAfterErr.tenantId)) {
            await db.sync_outbox.update(item.id, { status: 'pending' });
            break;
          }

          failed += 1;
          const nextRetryCount = item.retry_count + 1;
          const permanent = isPermanentPgError(msg) || nextRetryCount >= MAX_TRANSIENT_RETRIES;
          const delay = permanent ? 60 * 60 * 1000 : computeNextRetryDelayMs(nextRetryCount);

          let coalescedWhileInFlight = false;
          await db.transaction('rw', db.sync_outbox, async () => {
            const latest = await db.sync_outbox.get(item.id!);
            if (!latest) return;
            if (latest.created_at !== item.created_at) {
              // A newer user edit arrived while the failed request was in flight — preserve it as pending
              coalescedWhileInFlight = true;
              pendingResyncRequested = true;
              return;
            }
            await db.sync_outbox.update(item.id!, {
              status: 'failed',
              retry_count: nextRetryCount,
              last_error: msg,
              next_retry_at: Date.now() + delay,
            });
          });

          // Block remaining items for this tenant only on transient errors to preserve FIFO parent->child ordering
          // without head-of-line blocking valid queued rows behind a permanently failed item
          if (!permanent && !coalescedWhileInFlight) {
            blockedTenants.add(item.tenant_id);
          }
          if (typeof navigator !== 'undefined' && !navigator.onLine) {
            break;
          }
        }
      }
    } while (pendingResyncRequested && passCount < 3);

    const remaining = await countScopedRemaining();
    return { processed, succeeded, failed, remaining, lastError };
  })();

  let followUpForce = false;
  let followUpScope: string | null | undefined = undefined;
  let needsFollowUp = false;

  try {
    return await activeFlushPromise;
  } finally {
    if (pendingResyncRequested) {
      needsFollowUp = true;
      followUpForce = pendingForceIgnoreBackoff;
      followUpScope = pendingScopeTenantId;
      pendingResyncRequested = false;
      pendingForceIgnoreBackoff = false;
      pendingScopeTenantId = undefined;
    }
    activeFlushPromise = null;
    if (needsFollowUp) {
      void flushSyncOutbox(followUpForce, followUpScope).then((followUpSummary) => {
        onFlushCompleteCallback?.(followUpSummary);
      });
    }
  }
}

let onFlushCompleteCallback: ((summary: SyncRunSummary) => void) | null = null;
export function setOutboxFlushCompleteCallback(cb: ((summary: SyncRunSummary) => void) | null): void {
  onFlushCompleteCallback = cb;
}

export async function getOutboxStats(scopeTenantId?: string | null): Promise<{
  total: number;
  pending: number;
  failed: number;
  items: SyncOutboxItem[];
}> {
  const ctx = getOutboxRuntimeContext();
  if (ctx.demoMode) {
    return { total: 0, pending: 0, failed: 0, items: [] };
  }
  const effectiveTenantScope =
    scopeTenantId !== undefined ? scopeTenantId : ctx.isSuperAdmin ? null : ctx.tenantId;
  if (!ctx.isSuperAdmin && !effectiveTenantScope) {
    return { total: 0, pending: 0, failed: 0, items: [] };
  }

  const all = await db.sync_outbox.orderBy('id').reverse().toArray();
  const scoped = all.filter(
    (item) =>
      !isDemoTenantId(item.tenant_id) &&
      (!effectiveTenantScope || item.tenant_id === effectiveTenantScope)
  );
  const total = scoped.length;
  const failed = scoped.filter((item) => item.status === 'failed').length;
  const pending = Math.max(0, total - failed);
  return { total, pending, failed, items: scoped.slice(0, 50) };
}
