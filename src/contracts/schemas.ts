import { z } from 'zod';

export const CurrencyCodeSchema = z.enum([
  'SAR',
  'AED',
  'KWD',
  'QAR',
  'BHD',
  'OMR',
  'EGP',
  'JOD',
  'SYP',
  'IQD',
]);

export const VatModeSchema = z.enum(['exclusive', 'inclusive', 'none']);
export const PlanIdSchema = z.enum(['free', 'basic', 'pro', 'enterprise']);
export const StaffRoleSchema = z.enum(['owner', 'manager', 'cashier']);

export const ProductModifierSchema = z.object({
  id: z.string().min(1),
  name_ar: z.string().min(1).max(120),
  name_en: z.string().max(120).default(''),
  price: z.number().min(0),
  cost: z.number().min(0).default(0),
});

export const ProductRemovalSchema = z.object({
  id: z.string().min(1),
  name_ar: z.string().min(1).max(120),
  name_en: z.string().max(120).default(''),
});

export const OrderItemSchema = z.object({
  cart_key: z.string().min(1),
  product_id: z.string().min(1),
  name_ar: z.string().min(1).max(200),
  name_en: z.string().max(200).default(''),
  emoji: z.string().max(16).default('🍽️'),
  qty: z.number().int().positive(),
  unit_price: z.number().min(0),
  unit_cost: z.number().min(0),
  modifiers: z.array(ProductModifierSchema).default([]),
  removals: z.array(ProductRemovalSchema).default([]),
  item_note: z.string().max(240).default(''),
});

export const CreateOrderInputSchema = z.object({
  client_event_id: z.string().uuid(),
  tenant_id: z.string().uuid(),
  branch_id: z.string().uuid(),
  shift_id: z.string().uuid().nullable(),
  order_type: z.enum(['dine_in', 'takeaway']),
  table_number: z.string().max(24).default(''),
  customer_name: z.string().max(120).default(''),
  customer_phone: z.string().max(32).default(''),
  notes: z.string().max(500).default(''),
  items: z.array(OrderItemSchema).min(1),
  payment_method: z.enum(['cash', 'card', 'split']),
  cash_paid: z.number().min(0),
  card_paid: z.number().min(0),
  cash_received: z.number().min(0).default(0),
  cash_change: z.number().min(0).default(0),
});

export const CreateCreditNoteInputSchema = z.object({
  client_event_id: z.string().uuid(),
  tenant_id: z.string().uuid(),
  branch_id: z.string().uuid(),
  original_order_id: z.string().uuid(),
  reason: z.string().min(1).max(300),
  refund_method: z.enum(['cash', 'card']),
  restock_bom: z.boolean(),
  items: z
    .array(
      z.object({
        item_key: z.string().min(1),
        product_id: z.string().min(1),
        name_ar: z.string().min(1),
        name_en: z.string().default(''),
        emoji: z.string().default('🍽️'),
        qty: z.number().int().positive(),
        unit_price: z.number().min(0),
        unit_cost: z.number().min(0),
      })
    )
    .min(1),
});

export const PublicQrOrderSubmissionSchema = z.object({
  client_event_id: z.string().uuid(),
  tenant_slug: z.string().min(1).max(80),
  branch_id: z.string().uuid().optional(),
  table_number: z.string().min(1).max(24),
  customer_name: z.string().max(100).default(''),
  customer_phone: z.string().max(32).default(''),
  notes: z.string().max(400).default(''),
  coupon_code: z.string().max(40).nullable().default(null),
  items: z
    .array(
      z.object({
        product_id: z.string().uuid(),
        qty: z.number().int().min(1).max(50),
        modifier_ids: z.array(z.string()).default([]),
        removal_ids: z.array(z.string()).default([]),
        item_note: z.string().max(160).default(''),
      })
    )
    .min(1),
});

export const PublicWaiterCallSchema = z.object({
  tenant_slug: z.string().min(1).max(80),
  branch_id: z.string().uuid().optional(),
  table_number: z.string().min(1).max(24),
  call_type: z.enum(['waiter', 'bill', 'supplies']),
});

export const StaffPermissionsSchema = z.object({
  canSell: z.boolean(),
  canViewKds: z.boolean().optional(),
  canDiscount: z.boolean(),
  canRefund: z.boolean(),
  canManageShift: z.boolean(),
  canViewReports: z.boolean(),
  canManageCatalog: z.boolean(),
  canManagePurchases: z.boolean(),
  canManageExpenses: z.boolean(),
  canManageStaff: z.boolean(),
});

export function isValidUuid(value: string | null | undefined): boolean {
  if (!value) return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function sanitizeText(input: string, maxLen = 250): string {
  return String(input ?? '')
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, maxLen);
}
