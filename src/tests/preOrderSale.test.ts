import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { db, DEMO_IDS, seedInitialDemoDataIfEmpty, setOutboxRuntimeContext } from '../db/dexie';
import { useFinanceStore } from '../stores/financeStore';
import { useOpsStore } from '../stores/opsStore';
import { usePosStore } from '../stores/posStore';

describe('occasion bookings sold at the cashier', () => {
  it('quote the invoiced total and close themselves once invoiced', async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
    const tenant = (await db.tenants.get(DEMO_IDS.TENANT_ALASALAH))!;
    const branch = (await db.branches.get(DEMO_IDS.BRANCH_MAIN_1))!;
    const staff = (await db.staff_members.get(DEMO_IDS.STAFF_OWNER_1))!;
    setOutboxRuntimeContext({ tenantId: tenant.id, demoMode: true, isSuperAdmin: false });
    expect(tenant.vat_mode).toBe('exclusive');

    const booking = await useFinanceStore.getState().savePreOrder({
      tenantId: tenant.id,
      branchId: branch.id,
      customer_name: 'عميل',
      customer_phone: '0500000001',
      occasion_label: 'ضيافة',
      delivery_date: '2026-12-25',
      delivery_time: '17:00',
      fulfillment_type: 'pickup',
      items: [{ product_id: DEMO_IDS.PROD_1, name_ar: 'بسبوسة', unit: 'كجم', qty: 2.5, unit_price: 28, line_total: 70 }],
      deposit_amount: 0,
      deposit_method: 'cash',
      actor_name: staff.name,
    });
    expect(booking.total_amount).toBe(80.5);
    expect(booking.remaining_amount).toBe(80.5);

    await useOpsStore.getState().loadOps(tenant.id, branch.id);
    if (!useOpsStore.getState().shifts.some((s) => s.status === 'open' && s.branch_id === branch.id)) {
      await useOpsStore.getState().openShift({
        tenantId: tenant.id,
        branchId: branch.id,
        staffId: staff.id,
        staffName: staff.name,
        openingCash: 100,
        notes: '',
        currencyCode: tenant.currency_code,
      });
    }
    usePosStore.setState({
      cart: [
        {
          cart_key: `${DEMO_IDS.PROD_1}__preorder_${booking.id}_0`,
          product_id: DEMO_IDS.PROD_1,
          name_ar: 'بسبوسة',
          name_en: 'Basbousa',
          emoji: '🎂',
          qty: 2.5,
          unit_price: 28,
          unit_cost: 5,
          modifiers: [],
          removals: [],
          item_note: '',
        },
      ],
      paymentMethod: 'cash',
      cashReceived: 100,
    });
    const sale = await usePosStore.getState().completeSale({ tenant, branch, staff, allowTenantSync: true });
    expect(sale.order?.total).toBe(booking.total_amount);
    const after = await db.pre_orders.get(booking.id);
    expect(after?.status).toBe('delivered');
    expect(after?.settled_order_id).toBe(sale.order?.id);
  });
});
