import 'fake-indexeddb/auto';
import { beforeAll, describe, expect, it } from 'vitest';
import { db, DEMO_IDS, seedInitialDemoDataIfEmpty } from '../../db/dexie';
import { useCatalogStore } from '../../stores/catalogStore';
import { useOpsStore } from '../../stores/opsStore';
import { usePosStore } from '../../stores/posStore';
import { submitPublicQrOrderRest, submitPublicWaiterCallRest } from './publicMenuHelpers';

describe('Phase 4 End-to-End QR Menu -> POS -> KDS -> Pager -> BOM', () => {
  beforeAll(async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
    await useCatalogStore.getState().loadCatalog(DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1);
    await useOpsStore.getState().loadOps(DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1);
  });

  it('routes customer QR order -> POS approval -> KDS preparing/ready -> waiter call resolution', async () => {
    const tenant = (await db.tenants.get(DEMO_IDS.TENANT_ALASALAH))!;
    const branch = (await db.branches.get(DEMO_IDS.BRANCH_MAIN_1))!;
    const staff = (await db.staff_members.get(DEMO_IDS.STAFF_CASHIER_1))!;
    const prod = useCatalogStore.getState().products.find((p) => p.id === DEMO_IDS.PROD_1)!;

    // 1. Customer submits waiter call & QR order offline
    await submitPublicWaiterCallRest({
      tenantId: tenant.id,
      tenantSlug: tenant.slug,
      branchId: branch.id,
      tableNumber: '5',
      callType: 'waiter',
    });

    const qrRes = await submitPublicQrOrderRest({
      tenantId: tenant.id,
      tenantSlug: tenant.slug,
      branchId: branch.id,
      tableNumber: '5',
      customerName: 'سارة',
      customerPhone: '0552223344',
      notes: 'بدون بصل',
      couponCode: null,
      subtotal: prod.price,
      discountAmount: 0,
      vatAmount: Number((prod.price * 0.15).toFixed(2)),
      total: Number((prod.price * 1.15).toFixed(2)),
      items: [
        {
          cart_key: prod.id,
          product_id: prod.id,
          name_ar: prod.name_ar,
          name_en: prod.name_en,
          emoji: prod.emoji,
          qty: 1,
          unit_price: prod.price,
          modifiers: [],
          removals: [],
          item_note: '',
        },
      ],
    });

    await useOpsStore.getState().loadOps(tenant.id, branch.id);
    const pendingList = useOpsStore.getState().qrPendingOrders;
    const matchedQr = pendingList.find((q) => q.id === qrRes.qr_order_id);
    expect(matchedQr).toBeDefined();
    expect(useOpsStore.getState().waiterCalls.some((w) => w.table_number === '5')).toBe(true);

    // 2. Cashier opens shift if closed, loads QR order, approves as card sale
    let openShift = useOpsStore.getState().shifts.find((s) => s.status === 'open');
    if (!openShift) {
      const opened = await useOpsStore.getState().openShift({
        tenantId: tenant.id,
        branchId: branch.id,
        staffId: staff.id,
        staffName: staff.name,
        openingCash: 100,
        notes: 'اختبار',
      });
      openShift = opened.shift;
    }

    usePosStore.getState().loadQrPendingOrder(matchedQr!);
    usePosStore.getState().setPaymentMethod('card');
    const saleRes = await usePosStore.getState().completeSale({ tenant, branch, staff });
    expect(saleRes.ok).toBe(true);
    expect(saleRes.order?.source).toBe('QR');

    // QR order should disappear from pending queue
    expect(
      useOpsStore.getState().qrPendingOrders.some((q) => q.id === matchedQr!.id)
    ).toBe(false);

    // 3. Kitchen KDS advances ticket: pending -> preparing -> ready -> completed
    const ticket = useOpsStore
      .getState()
      .kdsTickets.find((k) => k.order_id === saleRes.order!.id)!;
    expect(ticket.status).toBe('pending');

    const prep = await useOpsStore.getState().advanceKdsTicketStatus(ticket.id, 'preparing');
    expect(prep?.status).toBe('preparing');

    const ready = await useOpsStore.getState().advanceKdsTicketStatus(ticket.id, 'ready');
    expect(ready?.status).toBe('ready');
    expect(ready?.ready_at).not.toBeNull();

    const done = await useOpsStore.getState().advanceKdsTicketStatus(ticket.id, 'completed');
    expect(done?.status).toBe('completed');

    // 4. Resolve waiter call
    const wc = useOpsStore.getState().waiterCalls.find((w) => w.table_number === '5')!;
    await useOpsStore.getState().resolveWaiterCall(wc.id);
    expect(useOpsStore.getState().waiterCalls.some((w) => w.id === wc.id)).toBe(false);
  });
});
