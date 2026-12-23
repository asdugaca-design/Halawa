import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, DEMO_IDS, seedInitialDemoDataIfEmpty } from '../db/dexie';
import type { Customer, CustomerPayment, Order, Product } from '../contracts/types';
import {
  buildCustomerCreditStatementDocument,
  computeCustomerBalanceSummary,
  getOrderCreditPortion,
} from '../services/creditLedger';
import { computeShiftMetrics } from '../services/mathEngine';
import { useCatalogStore } from '../stores/catalogStore';
import { useFinanceStore } from '../stores/financeStore';
import { selectActiveOpenShift, useOpsStore } from '../stores/opsStore';
import { usePosStore } from '../stores/posStore';

describe('Batch 2: Wholesale Pricing, Credit Sales (AR), Credit Limits & Shift Cash Collections', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
    await seedInitialDemoDataIfEmpty();
    await useCatalogStore.getState().loadCatalog(DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1);
    await useOpsStore.getState().loadOps(DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1);
    await useFinanceStore.getState().loadFinance(DEMO_IDS.TENANT_ALASALAH, DEMO_IDS.BRANCH_MAIN_1);
    usePosStore.getState().clearCart(true);
  });

  it('switches cart prices cleanly between retail and wholesale tiers while preserving modifier surcharges', () => {
    const prodWithWholesale: Product = {
      ...useCatalogStore.getState().products[0],
      id: 'prod_kunafa_wh',
      name_ar: 'صينية كنافة بالقشطة',
      price: 100,
      wholesale_price: 75,
      cost: 40,
      modifiers: [{ id: 'mod_pistachio', name_ar: 'فستق إضافي', name_en: 'Extra Pistachio', price: 10, cost: 4 }],
      removals: [],
    };
    const prodRetailOnly: Product = {
      ...useCatalogStore.getState().products[0],
      id: 'prod_cake_ret',
      name_ar: 'قطعة تشيز كيك',
      price: 25,
      wholesale_price: null,
      cost: 9,
      modifiers: [],
      removals: [],
    };

    const pos = usePosStore.getState();
    pos.addProductToCart(prodWithWholesale, [prodWithWholesale.modifiers[0]], [], '');
    pos.addProductToCart(prodWithWholesale, [prodWithWholesale.modifiers[0]], [], '');
    pos.addProductToCart(prodRetailOnly, [], [], '');

    // Default retail tier: 100 + 10 = 110 and 25
    expect(usePosStore.getState().cart[0].unit_price).toBe(110);
    expect(usePosStore.getState().cart[1].unit_price).toBe(25);

    // Switch to wholesale: 75 + 10 = 85; retail-only product stays 25
    usePosStore.getState().setPricingTier('wholesale', [prodWithWholesale, prodRetailOnly], 2);
    expect(usePosStore.getState().pricingTier).toBe('wholesale');
    expect(usePosStore.getState().cart[0].unit_price).toBe(85);
    expect(usePosStore.getState().cart[1].unit_price).toBe(25);

    // Switch back to retail: 100 + 10 = 110
    usePosStore.getState().setPricingTier('retail', [prodWithWholesale, prodRetailOnly], 2);
    expect(usePosStore.getState().cart[0].unit_price).toBe(110);
  });

  it('blocks credit sales for non-credit customers and enforces credit limits strictly', async () => {
    const tenant = (await db.tenants.get(DEMO_IDS.TENANT_ALASALAH))!;
    const branch = (await db.branches.get(DEMO_IDS.BRANCH_MAIN_1))!;
    const staff = (await db.staff_members.get(DEMO_IDS.STAFF_OWNER_1))!;
    const prod = useCatalogStore.getState().products[0];

    // 1. Retail customer with credit_enabled = false
    const retailCustRes = await useCatalogStore.getState().saveCustomer({
      tenantId: tenant.id,
      name: 'عميل نقدي فقط',
      phone: '0551110001',
      customer_type: 'retail',
      credit_enabled: false,
    });
    expect(retailCustRes.ok).toBe(true);

    const pos = usePosStore.getState();
    pos.addProductToCart(prod);
    pos.selectCustomerForOrder(retailCustRes.customer!, useCatalogStore.getState().products, 2);
    pos.setPaymentMethod('credit');

    const deniedNonCredit = await usePosStore.getState().completeSale({ tenant, branch, staff });
    expect(deniedNonCredit.ok).toBe(false);
    expect(deniedNonCredit.error).toContain('آجل');

    // 2. Wholesale customer with tight credit limit = 20 SAR
    const limitedCustRes = await useCatalogStore.getState().saveCustomer({
      tenantId: tenant.id,
      name: 'بقالة الأندلس',
      phone: '0551110002',
      customer_type: 'wholesale',
      credit_enabled: true,
      credit_limit: 20,
      payment_terms_days: 15,
    });
    expect(limitedCustRes.ok).toBe(true);

    usePosStore.getState().clearCart(true);
    usePosStore.getState().addProductToCart(prod);
    usePosStore.getState().addProductToCart(prod);
    usePosStore.getState().addProductToCart(prod); // well above 20 SAR
    usePosStore.getState().selectCustomerForOrder(
      limitedCustRes.customer!,
      useCatalogStore.getState().products,
      2
    );
    usePosStore.getState().setPaymentMethod('credit');

    const deniedOverLimit = await usePosStore.getState().completeSale({ tenant, branch, staff });
    expect(deniedOverLimit.ok).toBe(false);
    expect(deniedOverLimit.error).toContain('الحد الائتماني');
  });

  it('commits credit sale with partial cash down payment, keeps unpaid credit out of cash drawer, and adds cash collection to shift expected cash', async () => {
    const tenant = (await db.tenants.get(DEMO_IDS.TENANT_ALASALAH))!;
    const branch = (await db.branches.get(DEMO_IDS.BRANCH_MAIN_1))!;
    const staff = (await db.staff_members.get(DEMO_IDS.STAFF_OWNER_1))!;
    const prod = useCatalogStore.getState().products[0];

    const shopRes = await useCatalogStore.getState().saveCustomer({
      tenantId: tenant.id,
      name: 'محل حلويات القمة',
      phone: '0552223344',
      customer_type: 'wholesale',
      credit_enabled: true,
      credit_limit: 5000,
      payment_terms_days: 14,
      opening_balance: 100,
    });
    const shop = shopRes.customer!;

    // Capture baseline shift metrics
    const openShift = selectActiveOpenShift(useOpsStore.getState().shifts, branch.id)!;
    expect(openShift).toBeDefined();
    const beforeMetrics = computeShiftMetrics(
      openShift,
      useOpsStore.getState().orders,
      useOpsStore.getState().creditNotes,
      2,
      useFinanceStore.getState().customerPayments
    );

    // Create a credit sale with 20 SAR cash down payment
    const pos = usePosStore.getState();
    pos.addProductToCart(prod);
    pos.addProductToCart(prod);
    pos.selectCustomerForOrder(shop, useCatalogStore.getState().products, 2);
    pos.setPaymentMethod('credit');
    pos.setCreditDownMethod('cash');
    pos.setCreditDownPayment(20);
    pos.setCreditDueDate('2026-12-31');

    const saleRes = await usePosStore.getState().completeSale({ tenant, branch, staff });
    expect(saleRes.ok).toBe(true);
    const order = saleRes.order!;
    expect(order.payment_method).toBe('credit');
    expect(order.customer_id).toBe(shop.id);
    expect(order.cash_paid).toBe(20);
    expect(order.card_paid).toBe(0);
    expect(order.pricing_tier).toBe('wholesale');
    expect(order.due_date).toBe('2026-12-31');
    const expectedCreditPortion = Number((order.total - 20).toFixed(2));
    expect(getOrderCreditPortion(order, 2)).toBe(expectedCreditPortion);

    // Shift expected cash increases ONLY by the 20 SAR cash down payment, NOT the unpaid credit portion
    const afterSaleMetrics = computeShiftMetrics(
      openShift,
      useOpsStore.getState().orders,
      useOpsStore.getState().creditNotes,
      2,
      useFinanceStore.getState().customerPayments
    );
    expect(afterSaleMetrics.expected_cash).toBe(Number((beforeMetrics.expected_cash + 20).toFixed(2)));
    expect(Number(((afterSaleMetrics.credit_sales ?? 0) - (beforeMetrics.credit_sales ?? 0)).toFixed(2))).toBe(expectedCreditPortion);

    // Deleting a customer with outstanding balance must be blocked
    const delBlocked = await useCatalogStore.getState().deleteCustomer(shop.id, tenant.id);
    expect(delBlocked.ok).toBe(false);

    // Record a 50 SAR CASH collection + 30 SAR BANK TRANSFER collection
    const cashPayRes = await useFinanceStore.getState().saveCustomerPayment({
      tenantId: tenant.id,
      branchId: branch.id,
      customer: shop,
      amount: 50,
      method: 'cash',
      paymentDate: '2026-12-23',
      referenceNote: 'سند قبض نقدي #1',
      actorStaffId: staff.id,
      actorName: staff.name,
      decimals: 2,
    });
    expect(cashPayRes.ok).toBe(true);
    expect(cashPayRes.payment?.shift_id).toBe(openShift.id);

    const bankPayRes = await useFinanceStore.getState().saveCustomerPayment({
      tenantId: tenant.id,
      branchId: branch.id,
      customer: shop,
      amount: 30,
      method: 'transfer',
      paymentDate: '2026-12-23',
      referenceNote: 'حوالة بنكية #2',
      actorStaffId: staff.id,
      actorName: staff.name,
      decimals: 2,
    });
    expect(bankPayRes.ok).toBe(true);

    // Shift expected cash now adds +50 (cash collection) and ignores the 30 transfer collection
    const afterPaymentsMetrics = computeShiftMetrics(
      openShift,
      useOpsStore.getState().orders,
      useOpsStore.getState().creditNotes,
      2,
      useFinanceStore.getState().customerPayments
    );
    expect(afterPaymentsMetrics.credit_cash_collections).toBe(50);
    expect(afterPaymentsMetrics.credit_card_collections).toBe(30);
    expect(afterPaymentsMetrics.expected_cash).toBe(
      Number((beforeMetrics.expected_cash + 20 + 50).toFixed(2))
    );

    // Customer balance = opening (100) + creditPortion - collected (80)
    const summary = computeCustomerBalanceSummary({
      customer: shop,
      orders: useOpsStore.getState().orders,
      creditNotes: useOpsStore.getState().creditNotes,
      payments: useFinanceStore.getState().customerPayments,
      decimals: 2,
      todayIso: '2026-12-23',
    });
    expect(summary.openingBalance).toBe(100);
    expect(summary.totalCreditInvoiced).toBe(expectedCreditPortion);
    expect(summary.totalCollected).toBe(80);
    expect(summary.currentBalance).toBe(Number((100 + expectedCreditPortion - 80).toFixed(2)));
    expect(summary.overdueAmount).toBe(0);

    // Printable account statement builds chronological rows ending at currentBalance
    const stmt = buildCustomerCreditStatementDocument({
      tenant,
      branchName: branch.name,
      customer: shop,
      orders: useOpsStore.getState().orders,
      creditNotes: useOpsStore.getState().creditNotes,
      payments: useFinanceStore.getState().customerPayments,
    });
    expect(stmt.rows.length).toBeGreaterThanOrEqual(4); // opening + credit invoice + 2 payments
    expect(stmt.rows[stmt.rows.length - 1].balance).toBe(summary.currentBalance);

    // Settle remaining balance completely -> deletion is now allowed
    await useFinanceStore.getState().saveCustomerPayment({
      tenantId: tenant.id,
      branchId: branch.id,
      customer: shop,
      amount: summary.currentBalance,
      method: 'transfer',
      paymentDate: '2026-12-23',
      referenceNote: 'سداد نهائي',
      actorStaffId: staff.id,
      actorName: staff.name,
      decimals: 2,
    });
    const delAllowed = await useCatalogStore.getState().deleteCustomer(shop.id, tenant.id);
    expect(delAllowed.ok).toBe(true);
  });

  it('accurately detects FIFO overdue balances across opening balance and past-due invoices', () => {
    const cust: Customer = {
      id: 'cust_fifo_1',
      tenant_id: 't1',
      name: 'سوبرماركت النخيل',
      phone: '0509998877',
      loyalty_points: 0,
      redeemed_points: 0,
      total_spent: 500,
      visits_count: 2,
      last_order_at: '2026-12-10T10:00:00Z',
      created_at: '2026-11-01T10:00:00Z',
      customer_type: 'wholesale',
      credit_enabled: true,
      credit_limit: 1000,
      opening_balance: 200,
    };

    const baseOrd = (overrides: Partial<Order>): Order => ({
      id: 'o1',
      client_event_id: 'ce1',
      tenant_id: 't1',
      branch_id: 'b1',
      shift_id: null,
      invoice_number: 'INV-1001',
      pager_number: '',
      source: 'POS',
      order_type: 'takeaway',
      table_number: '',
      customer_id: cust.id,
      customer_name: cust.name,
      customer_phone: cust.phone,
      notes: '',
      items: [],
      subtotal: 300,
      discount_amount: 0,
      coupon_code: null,
      loyalty_points_redeemed: 0,
      vat_amount: 0,
      total: 300,
      total_cost: 150,
      payment_method: 'credit',
      cash_paid: 0,
      card_paid: 0,
      credit_amount: 300,
      due_date: '2026-12-05',
      cash_received: 0,
      cash_change: 0,
      cashier_staff_id: 'staff_1',
      cashier_name: 'Owner',
      zatca_icv: null,
      zatca_uuid: null,
      zatca_hash: null,
      zatca_pih: null,
      zatca_status: 'pending_report',
      zatca_xml: null,
      created_at: '2026-11-20T10:00:00Z',
      ...overrides,
    });

    const orders: Order[] = [
      baseOrd({ id: 'o1', invoice_number: 'INV-1', total: 300, credit_amount: 300, due_date: '2026-12-05', created_at: '2026-11-20T10:00:00Z' }),
      baseOrd({ id: 'o2', invoice_number: 'INV-2', total: 200, credit_amount: 200, due_date: '2026-12-30', created_at: '2026-12-10T10:00:00Z' }),
    ];

    // Paid 350 -> covers opening (200) + 150 of o1 -> 150 of o1 remains OVERDUE on 2026-12-23, while o2 (200) is not yet due!
    const payments: CustomerPayment[] = [
      {
        id: 'p1',
        client_event_id: 'cp1',
        tenant_id: 't1',
        branch_id: 'b1',
        shift_id: null,
        customer_id: cust.id,
        customer_name: cust.name,
        customer_phone: cust.phone,
        amount: 350,
        method: 'transfer',
        payment_date: '2026-12-12',
        reference_note: '',
        actor_staff_id: null,
        actor_name: 'Owner',
        created_at: '2026-12-12T10:00:00Z',
      },
    ];

    const summary = computeCustomerBalanceSummary({
      customer: cust,
      orders,
      creditNotes: [],
      payments,
      decimals: 2,
      todayIso: '2026-12-23',
    });

    expect(summary.currentBalance).toBe(350); // 200 + 300 + 200 - 350
    expect(summary.overdueAmount).toBe(150);
    expect(summary.overdueInvoicesCount).toBe(1);
    expect(summary.status).toBe('overdue');
    expect(summary.availableCredit).toBe(650);
  });
});
