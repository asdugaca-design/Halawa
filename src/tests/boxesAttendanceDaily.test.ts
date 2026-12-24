import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AttendanceRecord, Order, Product, ProductRecipe, RawMaterial, Tenant } from '../contracts/types';
import { db } from '../db/dexie';
import {
  attendancePayrollId,
  computeAttendanceMonth,
  DEFAULT_ATTENDANCE,
  isStillOpen,
  scheduleFor,
  toTimestamps,
  workDateFor,
} from '../services/attendance';
import { punch } from '../services/attendanceRepo';
import {
  autoBackupName,
  backupsToRemove,
  buildDailySummaryText,
  dueSummaryDate,
  getAutoDailySettings,
  latestSummaryDate,
} from '../services/autoDaily';
import { computeDailyClose } from '../services/dailyClose';
import { explodeSoldLine, withBoxContentsNote } from '../services/productBoxes';
import { useCatalogStore } from '../stores/catalogStore';

const T = 'aaaaaaaa-0000-4000-8000-000000000001';
const BR = 'aaaaaaaa-0000-4000-8000-000000000002';
const BR2 = 'aaaaaaaa-0000-4000-8000-000000000003';
const id = (n: number) => `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NOW = '2026-12-01T00:00:00.000Z';

const product = (n: number, name: string, cost: number, extra: Partial<Product> = {}): Product =>
  ({
    id: id(n), tenant_id: T, category_id: id(900), name_ar: name, name_en: '', description: '', barcode: '',
    emoji: '🍰', image_url: '', price: 50, cost, calories: null, tags: {}, allergens: [], modifiers: [],
    removals: [], available: true, updated_at: NOW, ...extra,
  }) as unknown as Product;
const material = (n: number, branch: string, cost: number): RawMaterial => ({
  id: id(n), tenant_id: T, branch_id: branch, name: `م${n}`, category: '', unit: 'كجم',
  current_stock: 100, min_threshold: 0, unit_cost: cost, updated_at: NOW,
});
const recipe = (n: number, p: number, m: number, qty: number): ProductRecipe => ({
  id: id(n), tenant_id: T, product_id: id(p), material_id: id(m), qty_per_unit: qty,
});
const boxQty = async (box: number) =>
  Object.fromEntries(
    (await db.product_recipes.where('product_id').equals(id(box)).toArray()).map((r) => [r.material_id, r.qty_per_unit])
  );

describe('assorted boxes', () => {
  const box = product(3, 'علبة', 0, {
    box_config: {
      components: [{ product_id: id(1), qty: 2 }, { product_id: id(2), qty: 0.5 }],
      packaging: [{ material_id: id(12), qty: 1 }],
    },
  });

  beforeEach(async () => {
    await db.delete();
    await db.open();
    await db.products.bulkPut([product(1, 'كنافة', 10), product(2, 'بقلاوة', 20)]);
    await db.raw_materials.bulkPut([material(10, BR, 4), material(11, BR, 6), material(12, BR, 3), material(20, BR2, 4)]);
    // Knafeh also has a recipe for the second branch
    await db.product_recipes.bulkPut([recipe(101, 1, 10, 0.3), recipe(102, 2, 10, 0.2), recipe(103, 2, 11, 1), recipe(104, 1, 20, 0.3)]);
    await useCatalogStore.getState().loadCatalog(T, BR);
  });

  it('builds the box recipe from its contents and wrapping, for every branch', async () => {
    await useCatalogStore.getState().saveProduct({ product: box, recipes: [] });
    expect(await boxQty(3)).toEqual({ [id(10)]: 0.7, [id(11)]: 0.5, [id(12)]: 1, [id(20)]: 0.6 });
    expect((await db.products.get(id(3)))?.cost).toBe(33);
  });

  it('follows a changed recipe and a changed cost, without duplicate rows', async () => {
    const s = useCatalogStore.getState();
    await s.saveProduct({ product: box, recipes: [] });
    await s.saveProduct({ product: product(1, 'كنافة', 10), recipes: [{ material_id: id(10), qty_per_unit: 0.5 }] });
    expect((await boxQty(3))[id(10)]).toBe(1.1);
    expect(await db.product_recipes.where('product_id').equals(id(3)).count()).toBe(4);
    await s.updateProductPriceOrCost(id(1), 'cost', 15, 2);
    expect((await db.products.get(id(3)))?.cost).toBe(43);
  });

  it('returns to a normal product with its own recipe only', async () => {
    const s = useCatalogStore.getState();
    await s.saveProduct({ product: box, recipes: [] });
    await s.saveProduct({ product: { ...box, box_config: null }, recipes: [{ material_id: id(11), qty_per_unit: 1 }] });
    expect(await boxQty(3)).toEqual({ [id(11)]: 1 });
  });

  it('does not allow deleting an item, or making it a box, while a box uses it', async () => {
    const s = useCatalogStore.getState();
    await s.saveProduct({ product: box, recipes: [] });
    await expect(s.deleteProduct(id(1), T)).rejects.toThrow('علبة');
    await expect(
      s.saveProduct({ product: product(1, 'كنافة', 10, { box_config: { components: [{ product_id: id(2), qty: 1 }], packaging: [] } }), recipes: [] })
    ).rejects.toThrow();
    expect(await db.products.get(id(1))).toBeTruthy();
  });

  it('lists the contents on the ticket and counts them in production', () => {
    const all = [product(1, 'كنافة', 10), product(2, 'بقلاوة', 20), box];
    expect(withBoxContentsNote(box, all, 'هدية')).toBe('2× كنافة، 0.5× بقلاوة — هدية');
    expect(withBoxContentsNote(all[0], all, 'هدية')).toBe('هدية');
    const byId = new Map(all.map((p) => [p.id, p]));
    expect(explodeSoldLine({ product_id: id(3), name_ar: 'علبة', qty: 3 }, byId).map((l) => [l.name_ar, l.qty])).toEqual([
      ['كنافة', 6], ['بقلاوة', 1.5],
    ]);
  });
});

const rec = (date: string, inT: string, outT: string, extra: Partial<AttendanceRecord> = {}): AttendanceRecord => ({
  id: `${date}-${inT}`, tenant_id: T, branch_id: BR, staff_id: id(1), employee_name: 'سالم', work_date: date,
  kind: 'work', ...toTimestamps(date, inT, outT, scheduleFor(DEFAULT_ATTENDANCE, 'x')), note: '', recorded_by: '',
  created_at: NOW, updated_at: NOW, ...extra,
});
const month = (records: AttendanceRecord[], config = {}, now = new Date(2026, 11, 8, 12)) =>
  computeAttendanceMonth({
    month: '2026-12',
    now,
    employees: [{ key: `staff:${id(1)}`, staffId: id(1), name: 'سالم', role: '', baseSalary: 3000, since: records.map((r) => r.work_date).sort()[0] || '' }],
    records,
    config: { ...DEFAULT_ATTENDANCE, counted_from: '2026-12-01', ...config },
  })[0];

describe('attendance', () => {
  // 2026-12-04 is a Friday, the default day off. Daily wage 100, 9-hour day.
  it('counts absence only from the first recorded day, skipping days off, leave and today', () => {
    const r = month([rec('2026-12-02', '08:00', '17:00'), rec('2026-12-05', '08:00', '17:00', { kind: 'leave', check_in: null, check_out: null })]);
    expect(r.days.filter((d) => d.state === 'absent').map((d) => d.date)).toEqual(['2026-12-03', '2026-12-06', '2026-12-07']);
    expect(r.deduction).toBe(300);
    expect(month([]).deduction).toBe(0);
  });

  it('applies the grace period, late, early and overtime minutes', () => {
    const only = { deduct_absence: false };
    expect(month([rec('2026-12-07', '08:10', '17:05')], only)).toMatchObject({ lateMinutes: 0, overtimeMinutes: 0, deduction: 0 });
    const r = month([rec('2026-12-07', '08:54', '16:06')], only);
    expect(r).toMatchObject({ lateMinutes: 54, earlyMinutes: 54, deduction: 20 });
    const o = month([rec('2026-12-07', '08:00', '19:00')], only);
    expect(o.overtimeMinutes).toBe(120);
    expect(o.bonus).toBe(33.33);
  });

  it('treats split shifts as one day and work on a day off as overtime', () => {
    const only = { deduct_absence: false };
    expect(month([rec('2026-12-07', '08:00', '12:00'), rec('2026-12-07', '15:00', '17:00')], only).deduction).toBe(0);
    expect(month([rec('2026-12-04', '10:00', '13:00')], only)).toMatchObject({ overtimeMinutes: 180, lateMinutes: 0, deduction: 0 });
  });

  it('keeps a night shift on the day it started', () => {
    const night = { ...DEFAULT_ATTENDANCE, start: '17:00', end: '02:00' };
    const s = scheduleFor(night, 'x');
    expect(workDateFor(new Date(2026, 11, 8, 1, 30), s)).toBe('2026-12-07');
    expect(workDateFor(new Date(2026, 11, 8, 17, 0), s)).toBe('2026-12-08');
    const t = toTimestamps('2026-12-07', '17:00', '02:00', s);
    const r = month([rec('2026-12-07', '08:00', '', t)], { ...night, counted_from: '2026-12-01', deduct_absence: false });
    expect(r).toMatchObject({ presentDays: 1, lateMinutes: 0, earlyMinutes: 0, overtimeMinutes: 0 });
  });

  it('flags a forgotten clock-out instead of guessing hours', () => {
    const r = month([rec('2026-12-06', '08:00', '')]);
    expect(r.missingOutDays).toBe(1);
    expect(r.overtimeMinutes).toBe(0);
    expect(isStillOpen(rec('2026-12-08', '08:00', ''), new Date(2026, 11, 8, 12))).toBe(true);
  });

  it('gives one payroll row per person, month and type', () => {
    const a = attendancePayrollId(T, 'k', '2026-12', 'deduction');
    expect(a).toBe(attendancePayrollId(T, 'k', '2026-12', 'deduction'));
    expect(a).not.toBe(attendancePayrollId(T, 'k', '2026-12', 'bonus'));
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('clocks in, refuses a double tap, clocks out, and opens a new day after a forgotten one', async () => {
    await db.staff_attendance.clear();
    const base = { tenant: { id: T, zatca_config: {} } as unknown as Tenant, branchId: BR, staffId: null, name: 'عامل', recordedBy: 'المدير' };
    expect(await punch({ ...base, now: new Date(2026, 11, 7, 8, 0) })).toBe('in');
    await expect(punch({ ...base, now: new Date(2026, 11, 7, 8, 1) })).rejects.toThrow('دقيقتين');
    expect(await punch({ ...base, now: new Date(2026, 11, 7, 17, 0) })).toBe('out');
    expect(await punch({ ...base, now: new Date(2026, 11, 8, 8, 0) })).toBe('in');
    expect(await punch({ ...base, now: new Date(2026, 11, 9, 8, 0) })).toBe('in');
    expect((await db.staff_attendance.toArray()).map((r) => r.work_date).sort()).toEqual(['2026-12-07', '2026-12-08', '2026-12-09']);
  });
});

describe('daily summary and backup', () => {
  it('picks the right day, including shops that close after midnight', () => {
    expect(latestSummaryDate(new Date(2026, 11, 8, 23, 5), '23:00')).toBe('2026-12-08');
    expect(latestSummaryDate(new Date(2026, 11, 9, 9, 0), '23:00')).toBe('2026-12-08');
    expect(latestSummaryDate(new Date(2026, 11, 9, 1, 30), '01:00')).toBe('2026-12-08');
    const s = { ...getAutoDailySettings('none'), summary: true, summaryTime: '23:00', lastSummaryDate: '2026-12-08' };
    expect(dueSummaryDate(new Date(2026, 11, 9, 9, 0), s)).toBeNull();
    expect(dueSummaryDate(new Date(2026, 11, 9, 23, 0), s)).toBe('2026-12-09');
  });

  it('removes only its own oldest files', () => {
    const mine = ['01', '02', '03'].map((d) => autoBackupName('halawa', `2026-12-${d}`));
    const other = ['halawa-pos-backup-2026-01-01.json', 'halawa-auto-backup-old.json', 'x-auto-backup-2026-01-01.json', 'photo.jpg'];
    expect(backupsToRemove([...other, ...mine], 'halawa', 2)).toEqual([mine[0]]);
    expect(backupsToRemove(mine, 'halawa', 3)).toEqual([]);
  });

  it('writes the totals the daily close reports', () => {
    const order = {
      id: id(1), tenant_id: T, branch_id: BR, shift_id: null, invoice_number: 'INV-1001', total: 115, subtotal: 100,
      vat_amount: 15, vat_mode: 'exclusive', discount_amount: 0, payment_method: 'card', card_paid: 115, cash_paid: 0,
      created_at: new Date(2026, 11, 8, 12).toISOString(), items: [{ name_ar: 'كنافة', qty: 2, unit_price: 50, unit_cost: 10 }],
    } as unknown as Order;
    const data = { orders: [order], creditNotes: [], customerPayments: [], shifts: [], expenses: [], purchases: [], tableTabs: [], closings: [], unsyncedCount: 0 };
    const text = buildDailySummaryText({
      tenant: { name_ar: 'حلاوة', currency_code: 'SAR', currency_symbol: 'ر.س' } as Tenant,
      date: '2026-12-08',
      branches: [{ name: 'الرئيسي', close: computeDailyClose(data, BR, '2026-12-08', 2) }],
      orders: [order],
      materials: [{ name: 'سكر', current_stock: 1, min_threshold: 5 }],
    });
    expect(text).toContain('115');
    expect(text).toContain('(1 فاتورة)');
    expect(text).toContain('كنافة: 2');
    expect(text).toContain('سكر');
    expect(text).not.toContain('المرتجعات');
  });
});
