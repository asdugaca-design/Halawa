import 'fake-indexeddb/auto';
import { beforeAll, describe, expect, it } from 'vitest';
import { db, DEMO_IDS, seedInitialDemoDataIfEmpty } from '../db/dexie';
import { computeShiftMetrics, verifyZatcaHashChain } from '../services/mathEngine';
import { useCatalogStore } from './catalogStore';
import { selectActiveOpenShift, useOpsStore } from './opsStore';
import { usePosStore } from './posStore';

describe('Phase 3 Offline POS, BOM, Shifts Z-Report & Credit Notes', () => {
  beforeAll(async () => {
    await db.open();
    await seedInitialDemoDataIfEmpty();
    await useCatalogStore.getState().loadCatalog(DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1);
    await useOpsStore.getState().loadOps(DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1);
  });

  it('splits 1 piece out of multi-qty cart item when customizing with split_one', () => {
    const pos = usePosStore.getState();
    pos.clearCart();
    const product = useCatalogStore.getState().products.find((p) => p.id === DEMO_IDS.PROD_1)!;
    expect(product).toBeDefined();

    pos.addProductToCart(product);
    pos.addProductToCart(product);
    expect(usePosStore.getState().cart).toHaveLength(1);
    expect(usePosStore.getState().cart[0].qty).toBe(2);

    const mod = product.modifiers[0];
    const rem = product.removals[0];
    usePosStore.getState().applyCustomizedItemEdit({
      editCartKey: usePosStore.getState().cart[0].cart_key,
      product,
      modifiers: mod ? [mod] : [],
      removals: rem ? [rem] : [],
      itemNote: 'صوص جانبي',
      qtyScope: 'split_one',
    });

    const updatedCart = usePosStore.getState().cart;
    expect(updatedCart).toHaveLength(2);
    expect(updatedCart[0].qty).toBe(1);
    expect(updatedCart[1].qty).toBe(1);
    expect(updatedCart[1].item_note).toBe('صوص جانبي');
    if (mod) {
      expect(updatedCart[1].unit_price).toBe(product.price + mod.price);
    }
    pos.clearCart();
  });

  it('commits offline POS sale atomically with KDS, BOM deduction, customer loyalty, and sync_outbox + prevents double-tap', async () => {
    const tenant = (await db.tenants.get(DEMO_IDS.TENANT_ALASALAH))!;
    const branch = (await db.branches.get(DEMO_IDS.BRANCH_MAIN_1))!;
    const staff = (await db.staff_members.get(DEMO_IDS.STAFF_CASHIER_1))!;
    const prod1 = useCatalogStore.getState().products.find((p) => p.id === DEMO_IDS.PROD_1)!;

    const matBefore = await db.raw_materials.get(DEMO_IDS.MAT_BEEF);
    const stockBefore = Number(matBefore?.current_stock || 0);

    const pos = usePosStore.getState();
    pos.clearCart();
    pos.addProductToCart(prod1);
    pos.addProductToCart(prod1);
    pos.setOrderType('takeaway');
    pos.setCustomerName('خالد العتيبي');
    pos.setCustomerPhone('0501112233');
    pos.setPaymentMethod('cash');
    pos.setCashReceived(100);

    // Simulate accidental rapid double-tap on Pay button
    const [res1, res2] = await Promise.all([
      usePosStore.getState().completeSale({ tenant, branch, staff }),
      usePosStore.getState().completeSale({ tenant, branch, staff }),
    ]);

    expect(res1.ok).toBe(true);
    expect(res2.ok).toBe(false);
    const createdOrder = res1.order!;
    expect(createdOrder.invoice_number).toMatch(/^INV-\d+/);
    expect(createdOrder.cash_change).toBeGreaterThan(0);

    // KDS ticket created
    const ticket = await db.kds_tickets.where('order_id').equals(createdOrder.id).first();
    expect(ticket).toBeDefined();
    expect(ticket?.status).toBe('pending');

    // BOM raw material deducted & movement recorded
    const matAfter = await db.raw_materials.get(DEMO_IDS.MAT_BEEF);
    expect(Number(matAfter?.current_stock || 0)).toBeLessThan(stockBefore);
    const mov = await db.stock_movements.where('material_id').equals(DEMO_IDS.MAT_BEEF).toArray();
    expect(mov.some((m) => m.ref_id === createdOrder.invoice_number && m.reason_type === 'sale')).toBe(true);

    // Outbox entry created for idempotent server RPC
    const outboxItem = await db.sync_outbox
      .where('client_event_id')
      .equals(createdOrder.client_event_id)
      .first();
    expect(outboxItem).toBeDefined();
    expect(outboxItem?.rpc_name).toBe('process_pos_sale');

    // Loyalty customer created (1 point per 10 currency spent)
    const customer = useCatalogStore.getState().findCustomerByPhone('0501112233');
    expect(customer).toBeDefined();
    expect(customer?.loyalty_points).toBe(Math.floor(createdOrder.total / 10));
  });

  it('caps credit note return quantities, restocks BOM when enabled, closes shift with Z-Report, and maintains ZATCA hash chain', async () => {
    const tenant = (await db.tenants.get(DEMO_IDS.TENANT_ALASALAH))!;
    const branch = (await db.branches.get(DEMO_IDS.BRANCH_MAIN_1))!;
    const staff = (await db.staff_members.get(DEMO_IDS.STAFF_OWNER_1))!;
    const orders = useOpsStore.getState().orders;
    const latestOrder = orders[0];
    expect(latestOrder).toBeDefined();

    const matBeforeReturn = await db.raw_materials.get(DEMO_IDS.MAT_BEEF);
    const stockBeforeReturn = Number(matBeforeReturn?.current_stock || 0);

    const cnRes = await useOpsStore.getState().submitCreditNote({
      tenant,
      branch,
      order: latestOrder,
      draftItems: latestOrder.items.map((i, idx) => ({
        item_key: i.cart_key || `${i.product_id}_${idx}`,
        product_id: i.product_id,
        name_ar: i.name_ar,
        name_en: i.name_en,
        emoji: i.emoji,
        unit_price: i.unit_price,
        unit_cost: i.unit_cost,
        max_qty: i.qty,
        return_qty: 99, // Over-return attempt should clamp cleanly to i.qty
      })),
      refundMethod: 'cash',
      reason: 'خطأ في إدخال الطلب',
      restockBom: true,
      actorStaffId: staff.id,
      actorName: staff.name,
    });

    expect(cnRes.ok).toBe(true);
    const cn = cnRes.creditNote!;
    expect(cn.items[0].qty).toBe(latestOrder.items[0].qty);

    const matAfterReturn = await db.raw_materials.get(DEMO_IDS.MAT_BEEF);
    expect(Number(matAfterReturn?.current_stock || 0)).toBeGreaterThan(stockBeforeReturn);

    // ZATCA chain across created order (ICV 1) + credit note (ICV 2)
    const docs = [
      {
        number: latestOrder.invoice_number,
        zatca_icv: latestOrder.zatca_icv,
        zatca_pih: latestOrder.zatca_pih,
        zatca_hash: latestOrder.zatca_hash,
      },
      {
        number: cn.credit_note_number,
        zatca_icv: cn.zatca_icv,
        zatca_pih: cn.zatca_pih,
        zatca_hash: cn.zatca_hash,
      },
    ];
    expect(verifyZatcaHashChain(docs)).toEqual({ valid: true, count: 2 });

    // Cash movement + close shift Z-Report variance math
    const activeShift = selectActiveOpenShift(useOpsStore.getState().shifts, branch.id)!;
    expect(activeShift).toBeDefined();

    await useOpsStore.getState().addCashMovement({
      shiftId: activeShift.id,
      type: 'in',
      amount: 50,
      reason: 'فكة إضافية',
      actorName: staff.name,
      currencyCode: tenant.currency_code,
    });

    const refreshedShift = selectActiveOpenShift(useOpsStore.getState().shifts, branch.id)!;
    const preMetrics = computeShiftMetrics(
      refreshedShift,
      useOpsStore.getState().orders,
      useOpsStore.getState().creditNotes
    );

    const closeRes = await useOpsStore.getState().closeShift({
      shiftId: refreshedShift.id,
      actualCash: preMetrics.expected_cash - 5,
      notes: 'عجز تجريبي 5 ريال',
      staffId: staff.id,
      staffName: staff.name,
      currencyCode: tenant.currency_code,
    });

    expect(closeRes.ok).toBe(true);
    expect(closeRes.shift?.status).toBe('closed');
    expect(closeRes.shift?.variance).toBe(-5);
    expect(closeRes.shift?.z_snapshot?.total_cash_in).toBe(50);
  });
});
