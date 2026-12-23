/**
 * Inventory Batch & Expiry Tracking Engine — FEFO (First Expired, First Out)
 * Inspired by POS-Awesome / ERPNext batch management, critical for sweets shops,
 * bakeries, dairy, nuts, cream, and short-shelf-life ingredients.
 */
import type { InventoryBatch } from '../contracts/types';
import { toLocalDateIso } from './formatters';

export type BatchExpiryHealth = 'expired' | 'critical' | 'warning' | 'healthy' | 'depleted';

export interface BatchExpiryStatus {
  batch: InventoryBatch;
  health: BatchExpiryHealth;
  daysRemaining: number | null;
  label: string;
}

export interface BatchExpiryAlertSummary {
  expiredCount: number;
  criticalCount: number; // <= 3 days
  warningCount: number; // 4..7 days
  healthyCount: number;
  totalActiveQty: number;
  totalAtRiskValue: number;
  sortedFefo: BatchExpiryStatus[];
}

function diffDaysIso(todayIso: string, targetIso: string): number | null {
  if (!targetIso || !/^\d{4}-\d{2}-\d{2}$/.test(targetIso)) return null;
  const t0 = Date.parse(`${todayIso}T00:00:00Z`);
  const t1 = Date.parse(`${targetIso}T00:00:00Z`);
  if (Number.isNaN(t0) || Number.isNaN(t1)) return null;
  return Math.round((t1 - t0) / 86_400_000);
}

export function classifyBatchExpiry(
  batch: InventoryBatch,
  todayIso: string = toLocalDateIso()
): BatchExpiryStatus {
  if (batch.status !== 'active' || Number(batch.qty_remaining) <= 0) {
    return {
      batch,
      health: 'depleted',
      daysRemaining: diffDaysIso(todayIso, batch.expiry_date || ''),
      label: batch.status === 'disposed' ? 'تم الإتلاف (هالك)' : 'مستهلكة بالكامل',
    };
  }

  const days = diffDaysIso(todayIso, batch.expiry_date || '');
  if (days === null) {
    return { batch, health: 'healthy', daysRemaining: null, label: 'بدون تاريخ صلاحية' };
  }
  if (days < 0) {
    return {
      batch,
      health: 'expired',
      daysRemaining: days,
      label: `منتهية منذ ${Math.abs(days)} يوم`,
    };
  }
  if (days === 0) {
    return { batch, health: 'critical', daysRemaining: 0, label: 'تنتهي اليوم!' };
  }
  if (days <= 3) {
    return { batch, health: 'critical', daysRemaining: days, label: `متبقي ${days} أيام` };
  }
  if (days <= 7) {
    return { batch, health: 'warning', daysRemaining: days, label: `متبقي ${days} أيام` };
  }
  return { batch, health: 'healthy', daysRemaining: days, label: `صالح (${days} يوم)` };
}

/**
 * Sorts active inventory batches by FEFO (First Expired, First Out):
 * expired first, then soonest expiry_date, then batches without expiry_date, then depleted last.
 */
export function sortBatchesFefo(
  batches: InventoryBatch[],
  todayIso: string = toLocalDateIso()
): BatchExpiryStatus[] {
  const rank: Record<BatchExpiryHealth, number> = {
    expired: 0,
    critical: 1,
    warning: 2,
    healthy: 3,
    depleted: 4,
  };
  return batches
    .map((b) => classifyBatchExpiry(b, todayIso))
    .sort((a, b) => {
      if (rank[a.health] !== rank[b.health]) return rank[a.health] - rank[b.health];
      const da = a.daysRemaining ?? Number.POSITIVE_INFINITY;
      const db = b.daysRemaining ?? Number.POSITIVE_INFINITY;
      if (da !== db) return da - db;
      return (a.batch.created_at || '').localeCompare(b.batch.created_at || '');
    });
}

export function summarizeBatchExpiryAlerts(
  batches: InventoryBatch[],
  todayIso: string = toLocalDateIso()
): BatchExpiryAlertSummary {
  const sortedFefo = sortBatchesFefo(batches, todayIso);
  let expiredCount = 0;
  let criticalCount = 0;
  let warningCount = 0;
  let healthyCount = 0;
  let totalActiveQty = 0;
  let totalAtRiskValue = 0;

  for (const item of sortedFefo) {
    if (item.health === 'depleted') continue;
    const qty = Math.max(0, Number(item.batch.qty_remaining) || 0);
    const val = qty * Math.max(0, Number(item.batch.unit_cost) || 0);
    totalActiveQty += qty;

    if (item.health === 'expired') {
      expiredCount++;
      totalAtRiskValue += val;
    } else if (item.health === 'critical') {
      criticalCount++;
      totalAtRiskValue += val;
    } else if (item.health === 'warning') {
      warningCount++;
      totalAtRiskValue += val;
    } else {
      healthyCount++;
    }
  }

  return {
    expiredCount,
    criticalCount,
    warningCount,
    healthyCount,
    totalActiveQty: Number(totalActiveQty.toFixed(3)),
    totalAtRiskValue: Number(totalAtRiskValue.toFixed(3)),
    sortedFefo,
  };
}

/**
 * Plans FEFO deduction across active non-expired batches of a material.
 */
export function planFefoDeduction(
  batches: InventoryBatch[],
  materialId: string,
  qtyNeeded: number,
  todayIso: string = toLocalDateIso()
): Array<{ batchId: string; deductQty: number; remainingAfter: number }> {
  let remaining = Math.max(0, qtyNeeded);
  if (remaining <= 0) return [];
  const candidates = sortBatchesFefo(
    batches.filter((b) => b.material_id === materialId && b.status === 'active' && b.qty_remaining > 0),
    todayIso
  ).filter((item) => item.health !== 'expired');

  const plan: Array<{ batchId: string; deductQty: number; remainingAfter: number }> = [];
  for (const item of candidates) {
    if (remaining <= 0) break;
    const avail = Number(item.batch.qty_remaining) || 0;
    const take = Math.min(avail, remaining);
    if (take > 0) {
      plan.push({
        batchId: item.batch.id,
        deductQty: Number(take.toFixed(3)),
        remainingAfter: Number(Math.max(0, avail - take).toFixed(3)),
      });
      remaining = Number((remaining - take).toFixed(3));
    }
  }
  return plan;
}

export function generateBatchCode(prefix = 'LOT'): string {
  const d = toLocalDateIso().replace(/-/g, '').slice(2);
  const rand = Math.floor(100 + Math.random() * 900);
  return `${prefix}-${d}-${rand}`;
}
