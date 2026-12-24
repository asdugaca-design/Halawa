import type { CreditNote, Order, OrderItem, Product, Shift, StaffMember, Tenant } from '../contracts/types';
import { computeOrderTotals, computeReturnTotalsForOrder, type DraftReturnRow } from './mathEngine';

/**
 * Practice records. They live in the open page only and share the real calculations,
 * so a trainee sees true totals. Nothing here may import the database or the sync queue.
 */
export interface TrainingState {
  shift: Shift | null;
  orders: Order[];
  returns: CreditNote[];
  closed: boolean;
}

export const EMPTY_TRAINING: TrainingState = { shift: null, orders: [], returns: [], closed: false };

let counter = 0;
const practiceId = (kind: string) => `practice-${kind}-${++counter}`;

export function startPracticeShift(tenant: Tenant, staff: StaffMember, openingCash: number): Shift {
  return {
    id: practiceId('shift'),
    tenant_id: tenant.id,
    branch_id: '',
    shift_number: 'تدريب',
    status: 'open',
    opened_by_staff_id: staff.id,
    opened_by_name: staff.name,
    closed_by_staff_id: null,
    closed_by_name: '',
    opening_cash: openingCash,
    cash_movements: [],
    expected_cash: openingCash,
    actual_cash: null,
    variance: null,
    z_snapshot: null,
    notes: '',
    opened_at: new Date().toISOString(),
    closed_at: null,
  };
}

export function addToPracticeCart(cart: OrderItem[], product: Product): OrderItem[] {
  if (cart.some((i) => i.product_id === product.id)) {
    return cart.map((i) => (i.product_id === product.id ? { ...i, qty: i.qty + 1 } : i));
  }
  return [
    ...cart,
    {
      cart_key: product.id,
      product_id: product.id,
      name_ar: product.name_ar,
      name_en: product.name_en,
      emoji: product.emoji,
      qty: 1,
      unit_price: product.price,
      unit_cost: product.cost,
      modifiers: [],
      removals: [],
      item_note: '',
    },
  ];
}

export const practiceTotals = (tenant: Tenant, cart: OrderItem[], decimals: number) =>
  computeOrderTotals({ items: cart, vatMode: tenant.vat_mode, vatRate: tenant.vat_rate, decimals });

export function makePracticeSale(params: {
  tenant: Tenant;
  staff: StaffMember;
  shift: Shift;
  cart: OrderItem[];
  method: 'cash' | 'card';
  number: number;
  decimals: number;
}): Order {
  const { tenant, staff, shift, cart, method, number, decimals } = params;
  const t = practiceTotals(tenant, cart, decimals);
  const id = practiceId('sale');
  return {
    id,
    client_event_id: id,
    tenant_id: tenant.id,
    branch_id: '',
    shift_id: shift.id,
    invoice_number: `تدريب-${number}`,
    pager_number: '',
    source: 'POS',
    order_type: 'takeaway',
    table_number: '',
    customer_name: '',
    customer_phone: '',
    notes: '',
    items: cart,
    subtotal: t.rawSubtotal,
    discount_amount: 0,
    coupon_code: null,
    vat_amount: t.vatAmount,
    total: t.grandTotal,
    total_cost: t.totalCost,
    payment_method: method,
    cash_paid: method === 'cash' ? t.grandTotal : 0,
    card_paid: method === 'card' ? t.grandTotal : 0,
    cash_received: 0,
    cash_change: 0,
    cashier_staff_id: staff.id,
    cashier_name: staff.name,
    zatca_icv: null,
    zatca_uuid: null,
    zatca_hash: null,
    zatca_pih: null,
    zatca_status: 'pending_report',
    vat_mode: tenant.vat_mode,
    created_at: new Date().toISOString(),
  };
}

export function makePracticeReturn(params: {
  order: Order;
  draftItems: DraftReturnRow[];
  refundMethod: 'cash' | 'card';
  reason: string;
  previous: CreditNote[];
  decimals: number;
}): CreditNote {
  const { order, draftItems, refundMethod, reason, previous, decimals } = params;
  const own = previous.filter((c) => c.original_order_id === order.id);
  const t = computeReturnTotalsForOrder(order, draftItems, decimals, own);
  const id = practiceId('return');
  return {
    id,
    client_event_id: id,
    tenant_id: order.tenant_id,
    branch_id: order.branch_id,
    shift_id: order.shift_id,
    original_order_id: order.id,
    original_invoice_number: order.invoice_number,
    credit_note_number: id,
    reason,
    refund_method: refundMethod,
    restock_bom: false,
    items: draftItems
      .filter((r) => r.return_qty > 0)
      .map((r) => ({
        item_key: r.item_key,
        product_id: r.product_id,
        name_ar: r.name_ar,
        name_en: r.name_en,
        emoji: r.emoji,
        qty: r.return_qty,
        unit_price: r.unit_price,
        unit_cost: r.unit_cost,
      })),
    subtotal: t.returnedSubtotal,
    discount_share: t.discountShare,
    vat_amount: t.vatAmount,
    total: t.totalRefund,
    total_cost: t.totalCost,
    actor_staff_id: order.cashier_staff_id,
    actor_name: order.cashier_name,
    zatca_icv: null,
    zatca_uuid: null,
    zatca_hash: null,
    zatca_pih: null,
    zatca_status: 'pending_report',
    created_at: new Date().toISOString(),
  };
}

export const PRACTICE_STEPS: ReadonlyArray<{ title: string; hint: string; done: (s: TrainingState) => boolean }> = [
  { title: 'ابدأ الوردية', hint: 'اضغط «ابدأ الوردية» واكتب كم في الدرج.', done: (s) => Boolean(s.shift) },
  {
    title: 'بِع نقدًا',
    hint: 'اضغط على صنف، ثم «نقدي»، ثم «إتمام البيع».',
    done: (s) => s.orders.some((o) => o.payment_method === 'cash'),
  },
  {
    title: 'بِع بالشبكة',
    hint: 'نفس الخطوات، لكن اختر «شبكة».',
    done: (s) => s.orders.some((o) => o.payment_method === 'card'),
  },
  { title: 'رجّع صنفًا', hint: 'اضغط «رجّع» بجانب أي فاتورة تدريب.', done: (s) => s.returns.length > 0 },
  { title: 'اقفل الوردية', hint: 'اضغط «اقفل الوردية» وعدّ الدرج.', done: (s) => s.closed },
];
