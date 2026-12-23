import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, DEMO_IDS, seedInitialDemoDataIfEmpty } from '../db/dexie';
import {
  buildMonthlyPayrollSummary,
  buildTrayReminderWhatsAppText,
  computeStocktakeSummary,
  summarizeTrayCustodies,
} from '../services/workshopControl';
import { useCatalogStore } from '../stores/catalogStore';
import { useFinanceStore } from '../stores/financeStore';

describe('Batch 2 Workshop Control: Physical Stocktake, Branch Stock Transfers, Staff Payroll/Advances & Tray Custody', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
    await seedInitialDemoDataIfEmpty();
    await useCatalogStore.getState().loadCatalog(DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1);
    await useFinanceStore.getState().loadFinance(DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1);
  });

  it('commits a physical stocktake, updates raw material stock, computes SAR shortage/surplus, and optionally logs shortages into waste_logs', async () => {
    const mats = useCatalogStore.getState().rawMaterials;
    const targetMat = mats[0];
    const startStock = Number(targetMat.current_stock);
    const unitCost = Number(targetMat.unit_cost) || 10;

    // Simulate physical count showing 2 units missing on targetMat
    const actualCount = Math.max(0, startStock - 2);
    const computed = computeStocktakeSummary(mats, { [targetMat.id]: actualCount }, 2);
    expect(computed.adjustedCount).toBe(1);
    expect(computed.shortageItemsCount).toBe(1);
    expect(computed.shortageValue).toBeCloseTo((startStock - actualCount) * unitCost, 2);

    const { stocktake, wasteLoggedCount } = await useFinanceStore.getState().commitStocktake({
      tenantId: DEMO_IDS.TENANT_ALASALAH,
      branchId: DEMO_IDS.BRANCH_MAIN_1,
      stocktakeDate: '2026-12-23',
      items: computed.items,
      logShortageAsWaste: true,
      notes: 'جرد أسبوعي',
      actorName: 'المدير العام',
      decimals: 2,
    });

    expect(stocktake.stocktake_number).toMatch(/^STK-\d+$/);
    expect(stocktake.adjusted_count).toBe(1);
    expect(wasteLoggedCount).toBe(1);

    // Raw material stock is now updated to actual physical count
    const refreshedMat = await db.raw_materials.get(targetMat.id);
    expect(refreshedMat?.current_stock).toBe(actualCount);

    // Waste log was recorded without double-deducting stock
    const wastes = await db.waste_logs.where('tenant_id').equals(DEMO_IDS.TENANT_ALASALAH).toArray();
    expect(wastes.some((w) => w.notes.includes(stocktake.stocktake_number))).toBe(true);
  });

  it('transfers raw materials between workshop and another branch, auto-creating missing material at destination with strict FIFO outbox order', async () => {
    const tenantId = '11111111-2222-4333-8444-555555555555';
    const branchA = '22222222-3333-4444-8555-666666666666';
    const branchB = '33333333-4444-4555-8666-777777777777';

    const srcPistachio = await useCatalogStore.getState().saveRawMaterial({
      tenantId,
      branchId: branchA,
      name: 'فستق حلبي أخضر',
      category: 'مكسرات وفستق',
      unit: 'كجم',
      current_stock: 20,
      min_threshold: 5,
      unit_cost: 95,
    });

    await db.sync_outbox.clear();

    const transfer = await useFinanceStore.getState().commitStockTransfer({
      tenantId,
      fromBranchId: branchA,
      fromBranchName: 'المعمل المركزي',
      toBranchId: branchB,
      toBranchName: 'معرض الشمال',
      transferDate: '2026-12-23',
      items: [{ source_material_id: srcPistachio.id, qty: 6 }],
      notes: 'توريد أسبوعي لمعرض الشمال',
      actorName: 'المدير العام',
      decimals: 2,
    });

    expect(transfer.transfer_number).toMatch(/^TRF-\d+$/);
    expect(transfer.total_value).toBe(570); // 6 * 95

    const afterSrc = await db.raw_materials.get(srcPistachio.id);
    expect(afterSrc?.current_stock).toBe(14); // 20 - 6

    const targetMats = await db.raw_materials
      .where('[tenant_id+branch_id]')
      .equals([tenantId, branchB])
      .toArray();
    expect(targetMats).toHaveLength(1);
    expect(targetMats[0].name).toBe('فستق حلبي أخضر');
    expect(targetMats[0].current_stock).toBe(6);

    // Strict FIFO outbox: new target raw_material (stock=0) MUST precede stock_movement delta RPC!
    const outbox = await db.sync_outbox.orderBy('id').toArray();
    const newMatIdx = outbox.findIndex(
      (q) => q.entity_type === 'raw_material' && q.payload.id === targetMats[0].id
    );
    const targetDeltaIdx = outbox.findIndex(
      (q) => q.entity_type === 'stock_movement' && q.payload.material_id === targetMats[0].id
    );
    expect(newMatIdx).toBeGreaterThanOrEqual(0);
    expect(targetDeltaIdx).toBeGreaterThan(newMatIdx);
    expect(outbox[newMatIdx].payload.current_stock).toBe(0);
  });

  it('tracks staff monthly base salary, cash advances, bonuses, and posts net salary payout to fixed expenses', async () => {
    const tenantId = DEMO_IDS.TENANT_ALASALAH;
    const branchId = DEMO_IDS.BRANCH_MAIN_1;

    await useFinanceStore.getState().savePayrollEntry({
      tenantId,
      branchId,
      employee_name: 'الشيف أبو علي',
      employee_role: 'معلم كنافة وبقلاوة',
      entry_type: 'base_salary',
      payroll_month: '2026-12',
      entry_date: '2026-12-01',
      amount: 4500,
      actor_name: 'المدير العام',
    });
    await useFinanceStore.getState().savePayrollEntry({
      tenantId,
      branchId,
      employee_name: 'الشيف أبو علي',
      entry_type: 'advance',
      payroll_month: '2026-12',
      entry_date: '2026-12-12',
      amount: 800,
      notes: 'سلفة منتصف الشهر',
      actor_name: 'المدير العام',
    });
    await useFinanceStore.getState().savePayrollEntry({
      tenantId,
      branchId,
      employee_name: 'الشيف أبو علي',
      entry_type: 'bonus',
      payroll_month: '2026-12',
      entry_date: '2026-12-20',
      amount: 300,
      notes: 'عمل إضافي موسم',
      actor_name: 'المدير العام',
    });

    const beforePay = buildMonthlyPayrollSummary({
      entries: useFinanceStore.getState().payrollEntries,
      staffList: [],
      month: '2026-12',
      decimals: 2,
    });
    const chef = beforePay.employees.find((e) => e.employeeName === 'الشيف أبو علي')!;
    expect(chef.baseSalary).toBe(4500);
    expect(chef.totalAdvances).toBe(800);
    expect(chef.totalBonuses).toBe(300);
    expect(chef.netPayable).toBe(4000); // 4500 + 300 - 800

    // Pay net salary & auto-post as fixed expense!
    const payout = await useFinanceStore.getState().savePayrollEntry({
      tenantId,
      branchId,
      employee_name: 'الشيف أبو علي',
      entry_type: 'salary_payout',
      payroll_month: '2026-12',
      entry_date: '2026-12-28',
      amount: 4000,
      payment_method: 'transfer',
      postToExpenses: true,
      actor_name: 'المدير العام',
    });

    expect(payout.linked_expense_id).toBeTruthy();
    const linkedExp = await db.expenses.get(payout.linked_expense_id!);
    expect(linkedExp?.cost_type).toBe('fixed');
    expect(linkedExp?.category).toBe('رواتب وأجور');
    expect(linkedExp?.amount).toBe(4000);

    const afterPay = buildMonthlyPayrollSummary({
      entries: useFinanceStore.getState().payrollEntries,
      staffList: [],
      month: '2026-12',
      decimals: 2,
    });
    const chefSettled = afterPay.employees.find((e) => e.employeeName === 'الشيف أبو علي')!;
    expect(chefSettled.netPayable).toBe(0);
    expect(chefSettled.isSettled).toBe(true);
  });

  it('tracks returnable sweets trays custody, partial & full returns, deposits, overdue alerts, and WhatsApp reminder', async () => {
    const tenant = (await db.tenants.get(DEMO_IDS.TENANT_ALASALAH))!;
    const saved = await useFinanceStore.getState().saveTrayCustody({
      tenantId: tenant.id,
      branchId: DEMO_IDS.BRANCH_MAIN_1,
      customer_name: 'أم خالد للمناسبات',
      customer_phone: '0558887766',
      tray_type: 'صينية ستيل كبيرة',
      qty_out: 4,
      deposit_amount: 200,
      issue_date: '2026-12-18',
      expected_return_date: '2026-12-20',
      actor_name: 'المدير العام',
      decimals: 2,
    });

    expect(saved.custody_number).toMatch(/^TRY-\d+$/);
    expect(saved.status).toBe('open');

    const overdueSum = summarizeTrayCustodies([saved], '2026-12-23', 2);
    expect(overdueSum.totalTraysOut).toBe(4);
    expect(overdueSum.overdueRecordsCount).toBe(1);
    expect(overdueSum.heldDepositsTotal).toBe(200);

    const wa = buildTrayReminderWhatsAppText(saved, tenant);
    expect(wa).toContain('أم خالد للمناسبات');
    expect(wa).toContain('صينية ستيل كبيرة');

    // Partial return of 2 trays
    const partial = await useFinanceStore.getState().recordTrayReturn({
      custodyId: saved.id,
      returnedQtyDelta: 2,
      refundDeposit: false,
    });
    expect(partial?.status).toBe('partial');
    expect(partial?.qty_returned).toBe(2);

    // Final return of remaining 2 trays + refund deposit
    const closed = await useFinanceStore.getState().recordTrayReturn({
      custodyId: saved.id,
      returnedQtyDelta: 2,
      refundDeposit: true,
    });
    expect(closed?.status).toBe('returned');
    expect(closed?.deposit_refunded).toBe(true);
    expect(summarizeTrayCustodies([closed!], '2026-12-23', 2).totalTraysOut).toBe(0);
  });

  it('keeps unified SQL migration synced with stocktakes, stock_transfers, staff_payroll_entries, and tray_custodies + RLS', () => {
    const sqlPath = resolve(process.cwd(), 'supabase/migrations/001_schema_rls_rpc.sql');
    const sql = readFileSync(sqlPath, 'utf8');
    for (const tbl of ['stocktakes', 'stock_transfers', 'staff_payroll_entries', 'tray_custodies']) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS public.${tbl}`);
      expect(sql).toContain(`ALTER TABLE public.${tbl} ENABLE ROW LEVEL SECURITY`);
    }
  });
});
