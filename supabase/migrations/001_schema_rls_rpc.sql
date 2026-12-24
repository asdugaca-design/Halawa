-- ============================================================================
-- حلويات POS SaaS — SINGLE UNIFIED Multi-Tenant Schema, RLS & Atomic RPC Script
-- ============================================================================
-- How to run in Supabase SQL Editor:
--   Copy & run THIS SINGLE FILE ONLY — 100% idempotent & safe to re-run on
--   both brand-new and existing Supabase databases after every update.
--
-- Includes:
--   • Core POS, Inventory/BOM, Shifts, ZATCA, QR Menu, KDS, Table Tabs, Storage
--   • Wholesale pricing, Credit sales, Limits & Customer Payments (AR ledger)
--   • Fixed vs Variable Expenses (Break-Even & Monthly P&L classification)
--   • Subscription Plan Matrix with Enterprise AI Assistant & Vision OCR gate
--   • WhatsApp Automation config (Evolution API / WAHA / wa.me)
--   • Inventory Batches & FEFO Expiry Tracking (`inventory_batches` + `'waste'`)
--   • Waste & Sampling Cost Ledger (`waste_logs` feeding Daily Pulse & P&L)
--   • Daily Workshop Production & Oven Shrinkage (`production_batches`)
--   • Events & Catering Pre-Orders with Deposits (`pre_orders`)
--   • Commission-free Self-Delivery Zones & Recurring Fixed Expense templates
--
-- Security & Performance Principles:
-- 1. Zero USING (true) on internal/operational tables.
-- 2. Private schema SECURITY DEFINER helpers prevent RLS infinite recursion.
-- 3. All FK columns & tenant/branch filters indexed.
-- 4. Public QR Menu uses constrained SECURITY DEFINER RPCs (server-computed prices).
-- 5. Anti-Privilege Escalation: Managers can manage 'cashier' rows only.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Private helper schema (never exposed via PostgREST Data API)
CREATE SCHEMA IF NOT EXISTS private;

-- ============================================================================
-- 2. CORE PLATFORM & TENANT TABLES
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.plan_matrix (
  plan_id text PRIMARY KEY CHECK (plan_id IN ('free', 'basic', 'pro', 'enterprise')),
  monthly_price numeric(12, 3) NOT NULL DEFAULT 0 CHECK (monthly_price >= 0),
  max_staff integer NOT NULL DEFAULT 2 CHECK (max_staff >= 1),
  max_branches integer NOT NULL DEFAULT 1 CHECK (max_branches >= 1),
  max_products integer NOT NULL DEFAULT 15 CHECK (max_products >= 1),
  features jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name_ar text NOT NULL,
  name_en text NOT NULL DEFAULT '',
  business_type text NOT NULL DEFAULT 'مطعم وكافيه',
  logo_url text NOT NULL DEFAULT '',
  logo_emoji text NOT NULL DEFAULT '🌿',
  primary_color text NOT NULL DEFAULT '#1E4D3B',
  accent_color text NOT NULL DEFAULT '#D97706',
  vat_number text NOT NULL DEFAULT '',
  cr_number text NOT NULL DEFAULT '',
  address text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  footer_note text NOT NULL DEFAULT 'شكراً لزيارتكم ونتمنى لكم وجبة شهية!',
  currency_code text NOT NULL DEFAULT 'SAR',
  currency_symbol text NOT NULL DEFAULT 'ر.س',
  vat_mode text NOT NULL DEFAULT 'exclusive' CHECK (vat_mode IN ('exclusive', 'inclusive', 'none')),
  vat_rate numeric(5, 2) NOT NULL DEFAULT 15.00 CHECK (vat_rate >= 0 AND vat_rate <= 100),
  table_count integer NOT NULL DEFAULT 12 CHECK (table_count >= 1 AND table_count <= 200),
  plan_id text NOT NULL DEFAULT 'pro' REFERENCES public.plan_matrix(plan_id),
  subscription_status text NOT NULL DEFAULT 'active' CHECK (subscription_status IN ('active', 'trial', 'suspended', 'expired')),
  expires_at date NOT NULL DEFAULT (current_date + interval '180 days')::date,
  feature_overrides jsonb,
  max_branches_override integer CHECK (max_branches_override IS NULL OR max_branches_override >= 1),
  max_products_override integer CHECK (max_products_override IS NULL OR max_products_override >= 1),
  max_staff_override integer CHECK (max_staff_override IS NULL OR max_staff_override >= 1),
  monthly_price_override numeric(12, 3) CHECK (monthly_price_override IS NULL OR monthly_price_override >= 0),
  menu_design jsonb NOT NULL DEFAULT '{}'::jsonb,
  qr_design jsonb NOT NULL DEFAULT '{}'::jsonb,
  wallet_pass jsonb NOT NULL DEFAULT '{}'::jsonb,
  zatca_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  whatsapp_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  active_branch_id uuid,
  sound_enabled boolean NOT NULL DEFAULT true,
  pos_lang_mode text NOT NULL DEFAULT 'both' CHECK (pos_lang_mode IN ('ar', 'en', 'both')),
  kds_lang_mode text NOT NULL DEFAULT 'both' CHECK (kds_lang_mode IN ('ar', 'en', 'both')),
  menu_lang_mode text NOT NULL DEFAULT 'both' CHECK (menu_lang_mode IN ('ar', 'en', 'both')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Idempotent column upgrade for pre-existing databases (WhatsApp automation gateway settings)
ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS whatsapp_config jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS public.branches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name text NOT NULL,
  address text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  is_main boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS branches_tenant_id_idx ON public.branches (tenant_id);

CREATE TABLE IF NOT EXISTS public.staff_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  auth_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  name text NOT NULL,
  username text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner', 'manager', 'cashier')),
  pin_hash text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  permissions jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, username)
);
CREATE INDEX IF NOT EXISTS staff_members_tenant_id_idx ON public.staff_members (tenant_id);
CREATE INDEX IF NOT EXISTS staff_members_branch_id_idx ON public.staff_members (branch_id);
CREATE INDEX IF NOT EXISTS staff_members_auth_user_id_idx ON public.staff_members (auth_user_id);
CREATE UNIQUE INDEX IF NOT EXISTS staff_members_tenant_auth_user_uidx
  ON public.staff_members (tenant_id, auth_user_id)
  WHERE auth_user_id IS NOT NULL;

-- Safe view omitting pin_hash (security_invoker preserves caller RLS)
CREATE OR REPLACE VIEW public.staff_members_safe
WITH (security_invoker = true) AS
SELECT
  id, tenant_id, branch_id, auth_user_id, name, username, role, active, permissions, created_at, updated_at
FROM public.staff_members;

-- Never expose pin_hash via PostgREST SELECT on base staff_members table
REVOKE SELECT ON public.staff_members FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, tenant_id, branch_id, auth_user_id, name, username, role, active, permissions, created_at, updated_at)
  ON public.staff_members TO authenticated;
GRANT INSERT, UPDATE, DELETE ON public.staff_members TO authenticated;
GRANT SELECT ON public.staff_members_safe TO authenticated;

-- ============================================================================
-- 3. MENU, INVENTORY & BOM TABLES
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name_ar text NOT NULL,
  name_en text NOT NULL DEFAULT '',
  emoji text NOT NULL DEFAULT '🍽️',
  sort_order integer NOT NULL DEFAULT 1,
  active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS categories_tenant_sort_idx ON public.categories (tenant_id, sort_order);

CREATE TABLE IF NOT EXISTS public.products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  category_id uuid NOT NULL REFERENCES public.categories(id) ON DELETE CASCADE,
  name_ar text NOT NULL,
  name_en text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  barcode text NOT NULL DEFAULT '',
  emoji text NOT NULL DEFAULT '🍽️',
  image_url text NOT NULL DEFAULT '',
  price numeric(12, 3) NOT NULL DEFAULT 0 CHECK (price >= 0),
  wholesale_price numeric(12, 3) CHECK (wholesale_price IS NULL OR wholesale_price >= 0),
  cost numeric(12, 3) NOT NULL DEFAULT 0 CHECK (cost >= 0),
  calories integer,
  tags jsonb NOT NULL DEFAULT '{"spicy":false,"isNew":false,"veg":false}'::jsonb,
  allergens text[] NOT NULL DEFAULT ARRAY[]::text[],
  modifiers jsonb NOT NULL DEFAULT '[]'::jsonb,
  removals jsonb NOT NULL DEFAULT '[]'::jsonb,
  available boolean NOT NULL DEFAULT true,
  box_config jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Idempotent column upgrade for pre-existing databases (wholesale pricing)
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS wholesale_price numeric(12, 3) CHECK (wholesale_price IS NULL OR wholesale_price >= 0);
-- Assorted boxes: {components:[{product_id,qty}], packaging:[{material_id,qty}]}
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS box_config jsonb;
CREATE INDEX IF NOT EXISTS products_tenant_id_idx ON public.products (tenant_id);
CREATE INDEX IF NOT EXISTS products_category_id_idx ON public.products (category_id);
CREATE INDEX IF NOT EXISTS products_tenant_barcode_idx ON public.products (tenant_id, barcode) WHERE barcode <> '';

CREATE TABLE IF NOT EXISTS public.raw_materials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  name text NOT NULL,
  category text NOT NULL DEFAULT 'مواد خام',
  unit text NOT NULL DEFAULT 'حبة',
  current_stock numeric(14, 3) NOT NULL DEFAULT 0 CHECK (current_stock >= 0),
  min_threshold numeric(14, 3) NOT NULL DEFAULT 0 CHECK (min_threshold >= 0),
  unit_cost numeric(12, 3) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS raw_materials_tenant_branch_idx ON public.raw_materials (tenant_id, branch_id);

CREATE TABLE IF NOT EXISTS public.inventory_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  material_id uuid NOT NULL REFERENCES public.raw_materials(id) ON DELETE CASCADE,
  material_name text NOT NULL DEFAULT '',
  unit text NOT NULL DEFAULT '',
  batch_code text NOT NULL,
  qty_initial numeric(14, 3) NOT NULL CHECK (qty_initial > 0),
  qty_remaining numeric(14, 3) NOT NULL DEFAULT 0 CHECK (qty_remaining >= 0),
  unit_cost numeric(12, 3) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  manufactured_date date,
  expiry_date date,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'depleted', 'disposed')),
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inventory_batches_tenant_branch_expiry_idx
  ON public.inventory_batches (tenant_id, branch_id, expiry_date ASC NULLS LAST);
CREATE INDEX IF NOT EXISTS inventory_batches_material_id_idx
  ON public.inventory_batches (material_id);
CREATE INDEX IF NOT EXISTS inventory_batches_tenant_status_expiry_idx
  ON public.inventory_batches (tenant_id, status, expiry_date ASC NULLS LAST)
  WHERE status = 'active';

CREATE TABLE IF NOT EXISTS public.product_recipes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  material_id uuid NOT NULL REFERENCES public.raw_materials(id) ON DELETE CASCADE,
  qty_per_unit numeric(12, 3) NOT NULL CHECK (qty_per_unit > 0),
  UNIQUE (product_id, material_id)
);
CREATE INDEX IF NOT EXISTS product_recipes_tenant_id_idx ON public.product_recipes (tenant_id);
CREATE INDEX IF NOT EXISTS product_recipes_material_id_idx ON public.product_recipes (material_id);

CREATE TABLE IF NOT EXISTS public.stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  material_id uuid NOT NULL REFERENCES public.raw_materials(id) ON DELETE CASCADE,
  material_name text NOT NULL DEFAULT '',
  unit text NOT NULL DEFAULT '',
  delta_qty numeric(14, 3) NOT NULL,
  balance_after numeric(14, 3),
  reason_type text NOT NULL CHECK (reason_type IN ('sale', 'purchase', 'return_restock', 'manual_adjust', 'waste')),
  ref_id text NOT NULL DEFAULT '',
  actor_name text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Idempotently widen stock_movements.reason_type CHECK constraint on pre-existing databases to permit 'waste'
DO $$
DECLARE
  v_conname text;
BEGIN
  FOR v_conname IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'public.stock_movements'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%reason_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.stock_movements DROP CONSTRAINT IF EXISTS %I', v_conname);
  END LOOP;

  ALTER TABLE public.stock_movements
    ADD CONSTRAINT stock_movements_reason_type_check
    CHECK (reason_type IN ('sale', 'purchase', 'return_restock', 'manual_adjust', 'waste'));
END $$;
CREATE INDEX IF NOT EXISTS stock_movements_tenant_created_idx ON public.stock_movements (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS stock_movements_material_id_idx ON public.stock_movements (material_id);

-- ============================================================================
-- 4. SHIFTS, SALES, CREDIT NOTES, QR, KDS & CUSTOMER TABLES
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  shift_number text NOT NULL,
  status text NOT NULL CHECK (status IN ('open', 'closed')),
  opened_by_staff_id uuid REFERENCES public.staff_members(id) ON DELETE SET NULL,
  opened_by_name text NOT NULL,
  closed_by_staff_id uuid REFERENCES public.staff_members(id) ON DELETE SET NULL,
  closed_by_name text NOT NULL DEFAULT '',
  opening_cash numeric(12, 3) NOT NULL DEFAULT 0 CHECK (opening_cash >= 0),
  cash_movements jsonb NOT NULL DEFAULT '[]'::jsonb,
  expected_cash numeric(12, 3) NOT NULL DEFAULT 0,
  actual_cash numeric(12, 3),
  variance numeric(12, 3),
  z_snapshot jsonb,
  notes text NOT NULL DEFAULT '',
  opened_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);
CREATE INDEX IF NOT EXISTS shifts_tenant_branch_idx ON public.shifts (tenant_id, branch_id, opened_at DESC);

CREATE TABLE IF NOT EXISTS public.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_event_id uuid NOT NULL UNIQUE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  shift_id uuid REFERENCES public.shifts(id) ON DELETE SET NULL,
  invoice_number text NOT NULL,
  pager_number text NOT NULL DEFAULT '',
  source text NOT NULL DEFAULT 'POS' CHECK (source IN ('POS', 'QR')),
  order_type text NOT NULL DEFAULT 'dine_in' CHECK (order_type IN ('dine_in', 'takeaway')),
  table_number text NOT NULL DEFAULT '',
  customer_id uuid,
  customer_name text NOT NULL DEFAULT '',
  customer_phone text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  subtotal numeric(12, 3) NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
  discount_amount numeric(12, 3) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  coupon_code text,
  loyalty_points_redeemed bigint NOT NULL DEFAULT 0 CHECK (loyalty_points_redeemed >= 0),
  vat_amount numeric(12, 3) NOT NULL DEFAULT 0 CHECK (vat_amount >= 0),
  total numeric(12, 3) NOT NULL DEFAULT 0 CHECK (total >= 0),
  total_cost numeric(12, 3) NOT NULL DEFAULT 0 CHECK (total_cost >= 0),
  payment_method text NOT NULL CHECK (payment_method IN ('cash', 'card', 'split', 'credit')),
  cash_paid numeric(12, 3) NOT NULL DEFAULT 0 CHECK (cash_paid >= 0),
  card_paid numeric(12, 3) NOT NULL DEFAULT 0 CHECK (card_paid >= 0),
  credit_amount numeric(12, 3) NOT NULL DEFAULT 0 CHECK (credit_amount >= 0),
  due_date date,
  pricing_tier text NOT NULL DEFAULT 'retail' CHECK (pricing_tier IN ('retail', 'wholesale')),
  cash_received numeric(12, 3) NOT NULL DEFAULT 0 CHECK (cash_received >= 0),
  cash_change numeric(12, 3) NOT NULL DEFAULT 0 CHECK (cash_change >= 0),
  cashier_staff_id uuid REFERENCES public.staff_members(id) ON DELETE SET NULL,
  cashier_name text NOT NULL DEFAULT '',
  zatca_icv integer,
  zatca_uuid uuid,
  zatca_hash text,
  zatca_pih text,
  zatca_status text NOT NULL DEFAULT 'pending_report' CHECK (zatca_status IN ('pending_report', 'reported', 'cleared', 'failed')),
  zatca_xml text,
  vat_mode text CHECK (vat_mode IS NULL OR vat_mode IN ('exclusive', 'inclusive', 'none')),
  sale_info jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS vat_mode text CHECK (vat_mode IS NULL OR vat_mode IN ('exclusive', 'inclusive', 'none')),
  ADD COLUMN IF NOT EXISTS customer_id uuid,
  ADD COLUMN IF NOT EXISTS credit_amount numeric(12, 3) NOT NULL DEFAULT 0 CHECK (credit_amount >= 0),
  ADD COLUMN IF NOT EXISTS due_date date,
  ADD COLUMN IF NOT EXISTS pricing_tier text NOT NULL DEFAULT 'retail' CHECK (pricing_tier IN ('retail', 'wholesale'));

-- Idempotently widen orders.payment_method CHECK constraint on pre-existing databases to permit 'credit'
DO $$
DECLARE
  v_conname text;
BEGIN
  FOR v_conname IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'public.orders'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%payment_method%'
  LOOP
    EXECUTE format('ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS %I', v_conname);
  END LOOP;

  ALTER TABLE public.orders
    ADD CONSTRAINT orders_payment_method_check
    CHECK (payment_method IN ('cash', 'card', 'split', 'credit'));
END $$;

-- How the order arrived (dine-in, delivery, car, delivery app), the app's commission, and stamp card movement
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS sale_info jsonb NOT NULL DEFAULT '{}'::jsonb;
CREATE INDEX IF NOT EXISTS orders_tenant_created_idx ON public.orders (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS orders_shift_id_idx ON public.orders (shift_id);
CREATE INDEX IF NOT EXISTS orders_branch_id_idx ON public.orders (branch_id);
CREATE INDEX IF NOT EXISTS orders_tenant_due_date_idx ON public.orders (tenant_id, due_date) WHERE payment_method = 'credit' AND credit_amount > 0;

CREATE TABLE IF NOT EXISTS public.credit_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_event_id uuid NOT NULL UNIQUE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  shift_id uuid REFERENCES public.shifts(id) ON DELETE SET NULL,
  original_order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  original_invoice_number text NOT NULL DEFAULT '',
  credit_note_number text NOT NULL,
  reason text NOT NULL,
  refund_method text NOT NULL CHECK (refund_method IN ('cash', 'card')),
  restock_bom boolean NOT NULL DEFAULT false,
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  subtotal numeric(12, 3) NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
  discount_share numeric(12, 3) NOT NULL DEFAULT 0 CHECK (discount_share >= 0),
  vat_amount numeric(12, 3) NOT NULL DEFAULT 0 CHECK (vat_amount >= 0),
  total numeric(12, 3) NOT NULL DEFAULT 0 CHECK (total >= 0),
  total_cost numeric(12, 3) NOT NULL DEFAULT 0 CHECK (total_cost >= 0),
  actor_staff_id uuid REFERENCES public.staff_members(id) ON DELETE SET NULL,
  actor_name text NOT NULL DEFAULT '',
  zatca_icv integer,
  zatca_uuid uuid,
  zatca_hash text,
  zatca_pih text,
  zatca_status text NOT NULL DEFAULT 'pending_report' CHECK (zatca_status IN ('pending_report', 'reported', 'cleared', 'failed')),
  zatca_xml text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS credit_notes_tenant_created_idx ON public.credit_notes (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS credit_notes_original_order_idx ON public.credit_notes (original_order_id);

CREATE TABLE IF NOT EXISTS public.qr_pending_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_event_id uuid NOT NULL UNIQUE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  table_number text NOT NULL DEFAULT '1',
  customer_name text NOT NULL DEFAULT '',
  customer_phone text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  coupon_code text,
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  subtotal numeric(12, 3) NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
  discount_amount numeric(12, 3) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  vat_amount numeric(12, 3) NOT NULL DEFAULT 0 CHECK (vat_amount >= 0),
  total numeric(12, 3) NOT NULL DEFAULT 0 CHECK (total >= 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
  pager_number text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS qr_pending_orders_tenant_status_idx ON public.qr_pending_orders (tenant_id, branch_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.kds_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  order_id uuid REFERENCES public.orders(id) ON DELETE CASCADE,
  invoice_number text NOT NULL,
  pager_number text NOT NULL DEFAULT '',
  order_type text NOT NULL DEFAULT 'dine_in' CHECK (order_type IN ('dine_in', 'takeaway')),
  table_number text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'preparing', 'ready', 'completed')),
  last_ring_at timestamptz,
  channel text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  ready_at timestamptz,
  completed_at timestamptz
);
-- Idempotent column adjustment for existing databases (manual pager tickets have NULL order_id)
ALTER TABLE public.kds_tickets ALTER COLUMN order_id DROP NOT NULL;
-- Order channel shown to the kitchen
ALTER TABLE public.kds_tickets ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS kds_tickets_tenant_branch_status_idx ON public.kds_tickets (tenant_id, branch_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS kds_tickets_order_id_idx ON public.kds_tickets (order_id);

-- Zero-PII public pager status tracker (used ONLY for /m/:slug customer live pager Realtime)
CREATE TABLE IF NOT EXISTS public.public_order_status (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  qr_order_id uuid REFERENCES public.qr_pending_orders(id) ON DELETE CASCADE,
  kds_ticket_id uuid REFERENCES public.kds_tickets(id) ON DELETE SET NULL,
  pager_number text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected', 'preparing', 'ready', 'completed')),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS public_order_status_qr_idx ON public.public_order_status (qr_order_id);
CREATE INDEX IF NOT EXISTS public_order_status_kds_idx ON public.public_order_status (kds_ticket_id);

CREATE TABLE IF NOT EXISTS public.waiter_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  table_number text NOT NULL,
  call_type text NOT NULL CHECK (call_type IN ('waiter', 'bill', 'supplies')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS waiter_calls_tenant_status_idx ON public.waiter_calls (tenant_id, branch_id, status, created_at DESC);

-- Open Table Tabs (Pay-After-Eating running checks synced live across Cashier & Waiter devices)
CREATE TABLE IF NOT EXISTS public.table_tabs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  table_number text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'void')),
  guests_count integer NOT NULL DEFAULT 1 CHECK (guests_count >= 1 AND guests_count <= 99),
  customer_name text NOT NULL DEFAULT '',
  customer_phone text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  sent_quantities jsonb NOT NULL DEFAULT '{}'::jsonb,
  rounds_count integer NOT NULL DEFAULT 0 CHECK (rounds_count >= 0),
  coupon_code text,
  discount_mode text NOT NULL DEFAULT 'fixed' CHECK (discount_mode IN ('fixed', 'percent')),
  discount_input numeric(12, 3) NOT NULL DEFAULT 0 CHECK (discount_input >= 0),
  opened_by_staff_id uuid REFERENCES public.staff_members(id) ON DELETE SET NULL,
  opened_by_name text NOT NULL DEFAULT '',
  opened_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  settled_order_id uuid REFERENCES public.orders(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS table_tabs_one_open_per_table_idx
  ON public.table_tabs (tenant_id, branch_id, table_number)
  WHERE status = 'open';
CREATE INDEX IF NOT EXISTS table_tabs_tenant_branch_status_idx
  ON public.table_tabs (tenant_id, branch_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.coupons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  code text NOT NULL,
  type text NOT NULL CHECK (type IN ('percent', 'fixed')),
  value numeric(12, 3) NOT NULL CHECK (value > 0),
  min_order numeric(12, 3) NOT NULL DEFAULT 0 CHECK (min_order >= 0),
  expires_at text NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  uses_count integer NOT NULL DEFAULT 0 CHECK (uses_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT coupons_percent_max_chk CHECK (type <> 'percent' OR value <= 100),
  UNIQUE (tenant_id, code)
);
CREATE INDEX IF NOT EXISTS coupons_tenant_id_idx ON public.coupons (tenant_id);

CREATE TABLE IF NOT EXISTS public.customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name text NOT NULL DEFAULT '',
  phone text NOT NULL,
  loyalty_points bigint NOT NULL DEFAULT 0 CHECK (loyalty_points >= 0),
  redeemed_points bigint NOT NULL DEFAULT 0 CHECK (redeemed_points >= 0),
  total_spent numeric(16, 3) NOT NULL DEFAULT 0 CHECK (total_spent >= 0),
  visits_count integer NOT NULL DEFAULT 0 CHECK (visits_count >= 0),
  last_order_at timestamptz,
  stamps integer NOT NULL DEFAULT 0 CHECK (stamps >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  customer_type text NOT NULL DEFAULT 'retail' CHECK (customer_type IN ('retail', 'wholesale')),
  credit_enabled boolean NOT NULL DEFAULT false,
  credit_limit numeric(12, 3) NOT NULL DEFAULT 0 CHECK (credit_limit >= 0),
  payment_terms_days integer NOT NULL DEFAULT 0 CHECK (payment_terms_days >= 0 AND payment_terms_days <= 365),
  opening_balance numeric(12, 3) NOT NULL DEFAULT 0 CHECK (opening_balance >= 0),
  vat_number text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  custom_prices jsonb NOT NULL DEFAULT '{}'::jsonb,
  portal_pin text NOT NULL DEFAULT '',
  UNIQUE (tenant_id, phone)
);
-- Idempotent column upgrades for pre-existing databases (wholesale & credit accounts + custom B2B prices + portal PIN)
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS customer_type text NOT NULL DEFAULT 'retail' CHECK (customer_type IN ('retail', 'wholesale')),
  ADD COLUMN IF NOT EXISTS credit_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS credit_limit numeric(12, 3) NOT NULL DEFAULT 0 CHECK (credit_limit >= 0),
  ADD COLUMN IF NOT EXISTS payment_terms_days integer NOT NULL DEFAULT 0 CHECK (payment_terms_days >= 0 AND payment_terms_days <= 365),
  ADD COLUMN IF NOT EXISTS opening_balance numeric(12, 3) NOT NULL DEFAULT 0 CHECK (opening_balance >= 0),
  ADD COLUMN IF NOT EXISTS vat_number text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS notes text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS custom_prices jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS portal_pin text NOT NULL DEFAULT '';
-- Stamp card: buy N, get the next one free
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS stamps integer NOT NULL DEFAULT 0 CHECK (stamps >= 0);
CREATE INDEX IF NOT EXISTS customers_tenant_id_idx ON public.customers (tenant_id);
CREATE INDEX IF NOT EXISTS customers_tenant_credit_idx ON public.customers (tenant_id, customer_type) WHERE credit_enabled = true;

-- Idempotent FK link from orders.customer_id -> customers.id (after customers table exists)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.orders'::regclass AND conname = 'orders_customer_id_fkey'
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_customer_id_fkey
      FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE SET NULL;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS orders_customer_id_idx ON public.orders (tenant_id, customer_id) WHERE customer_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.customer_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_event_id uuid NOT NULL UNIQUE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  shift_id uuid REFERENCES public.shifts(id) ON DELETE SET NULL,
  customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
  customer_name text NOT NULL DEFAULT '',
  customer_phone text NOT NULL DEFAULT '',
  amount numeric(12, 3) NOT NULL CHECK (amount > 0),
  method text NOT NULL CHECK (method IN ('cash', 'card', 'transfer')),
  payment_date date NOT NULL DEFAULT current_date,
  reference_note text NOT NULL DEFAULT '',
  actor_staff_id uuid REFERENCES public.staff_members(id) ON DELETE SET NULL,
  actor_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS customer_payments_tenant_customer_idx ON public.customer_payments (tenant_id, customer_id, payment_date DESC);
CREATE INDEX IF NOT EXISTS customer_payments_tenant_branch_idx ON public.customer_payments (tenant_id, branch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS customer_payments_shift_id_idx ON public.customer_payments (shift_id) WHERE shift_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS customer_payments_actor_staff_id_idx ON public.customer_payments (actor_staff_id) WHERE actor_staff_id IS NOT NULL;

-- Idempotent case-insensitive uniqueness & zero-decimal currency headroom (SYP/IQD)
CREATE UNIQUE INDEX IF NOT EXISTS tenants_lower_slug_uidx ON public.tenants (lower(slug));
CREATE UNIQUE INDEX IF NOT EXISTS coupons_tenant_upper_code_uidx ON public.coupons (tenant_id, upper(code));
CREATE UNIQUE INDEX IF NOT EXISTS staff_tenant_lower_username_uidx ON public.staff_members (tenant_id, lower(username));

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'customers' AND column_name = 'total_spent'
      AND numeric_precision < 16
  ) THEN
    ALTER TABLE public.customers ALTER COLUMN total_spent TYPE numeric(16, 3);
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'customers' AND column_name = 'loyalty_points'
      AND data_type = 'integer'
  ) THEN
    ALTER TABLE public.customers ALTER COLUMN loyalty_points TYPE bigint;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'customers' AND column_name = 'redeemed_points'
      AND data_type = 'integer'
  ) THEN
    ALTER TABLE public.customers ALTER COLUMN redeemed_points TYPE bigint;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orders' AND column_name = 'loyalty_points_redeemed'
      AND data_type = 'integer'
  ) THEN
    ALTER TABLE public.orders ALTER COLUMN loyalty_points_redeemed TYPE bigint;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name text NOT NULL,
  phone text NOT NULL DEFAULT '',
  vat_number text NOT NULL DEFAULT '',
  opening_balance numeric(14, 4) NOT NULL DEFAULT 0,
  payment_terms_days integer NOT NULL DEFAULT 0 CHECK (payment_terms_days >= 0 AND payment_terms_days <= 365),
  credit_limit numeric(14, 4) NOT NULL DEFAULT 0 CHECK (credit_limit >= 0),
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS suppliers_tenant_id_idx ON public.suppliers (tenant_id);

-- Idempotent B2B supplier accounting column upgrades for pre-existing databases
ALTER TABLE public.suppliers
  ADD COLUMN IF NOT EXISTS opening_balance numeric(14, 4) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payment_terms_days integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS credit_limit numeric(14, 4) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_event_id uuid NOT NULL UNIQUE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  reference_number text NOT NULL,
  purchase_date date NOT NULL DEFAULT current_date,
  due_date date,
  supplier_id uuid REFERENCES public.suppliers(id) ON DELETE SET NULL,
  supplier_name text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT 'مواد خام ومكونات',
  vat_mode text NOT NULL DEFAULT 'exclusive' CHECK (vat_mode IN ('exclusive', 'inclusive', 'none')),
  vat_rate numeric(5, 2) NOT NULL DEFAULT 15.00 CHECK (vat_rate >= 0 AND vat_rate <= 100),
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  subtotal numeric(12, 3) NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
  vat_amount numeric(12, 3) NOT NULL DEFAULT 0 CHECK (vat_amount >= 0),
  total numeric(12, 3) NOT NULL DEFAULT 0 CHECK (total >= 0),
  paid_amount numeric(12, 3) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  remaining_amount numeric(12, 3) NOT NULL DEFAULT 0 CHECK (remaining_amount >= 0),
  payment_status text NOT NULL DEFAULT 'paid' CHECK (payment_status IN ('paid', 'partial', 'unpaid')),
  payments jsonb NOT NULL DEFAULT '[]'::jsonb,
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS purchases_tenant_date_idx ON public.purchases (tenant_id, purchase_date DESC);

ALTER TABLE public.purchases
  ADD COLUMN IF NOT EXISTS due_date date;

-- Idempotent domain-bound CHECK upgrades for pre-existing databases
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'tenants_vat_rate_max_chk' AND conrelid = 'public.tenants'::regclass
  ) THEN
    ALTER TABLE public.tenants
      ADD CONSTRAINT tenants_vat_rate_max_chk CHECK (vat_rate >= 0 AND vat_rate <= 100);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'purchases_vat_rate_range_chk' AND conrelid = 'public.purchases'::regclass
  ) THEN
    ALTER TABLE public.purchases
      ADD CONSTRAINT purchases_vat_rate_range_chk CHECK (vat_rate >= 0 AND vat_rate <= 100);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'coupons_percent_max_chk' AND conrelid = 'public.coupons'::regclass
  ) THEN
    ALTER TABLE public.coupons
      ADD CONSTRAINT coupons_percent_max_chk CHECK (type <> 'percent' OR value <= 100);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'coupons_uses_count_chk' AND conrelid = 'public.coupons'::regclass
  ) THEN
    ALTER TABLE public.coupons
      ADD CONSTRAINT coupons_uses_count_chk CHECK (uses_count >= 0);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_loyalty_points_redeemed_chk' AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_loyalty_points_redeemed_chk CHECK (loyalty_points_redeemed >= 0);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_event_id uuid NOT NULL UNIQUE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  title text NOT NULL,
  category text NOT NULL DEFAULT 'تشغيلية',
  cost_type text NOT NULL DEFAULT 'variable' CHECK (cost_type IN ('fixed', 'variable')),
  amount numeric(12, 3) NOT NULL CHECK (amount > 0),
  expense_date date NOT NULL DEFAULT current_date,
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Idempotent column upgrade & backfill for pre-existing databases (fixed vs variable expenses)
ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS cost_type text NOT NULL DEFAULT 'variable' CHECK (cost_type IN ('fixed', 'variable'));
UPDATE public.expenses
SET cost_type = 'fixed'
WHERE cost_type = 'variable'
  AND (
    category ILIKE '%إيجار%'
    OR category ILIKE '%رواتب%'
    OR category ILIKE '%أجور%'
    OR category ILIKE '%تأمين%'
    OR category ILIKE '%تراخيص%'
    OR category ILIKE '%إنترنت%'
    OR category ILIKE '%اشتراك%'
    OR category ILIKE '%rent%'
    OR category ILIKE '%salar%'
  );
CREATE INDEX IF NOT EXISTS expenses_tenant_date_idx ON public.expenses (tenant_id, expense_date DESC);
CREATE INDEX IF NOT EXISTS expenses_tenant_cost_type_date_idx ON public.expenses (tenant_id, cost_type, expense_date DESC);

CREATE TABLE IF NOT EXISTS public.waste_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_event_id uuid NOT NULL UNIQUE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'product' CHECK (kind IN ('product', 'material')),
  item_id uuid,
  item_name text NOT NULL,
  unit text NOT NULL DEFAULT 'كجم',
  qty numeric(14, 3) NOT NULL CHECK (qty > 0),
  unit_cost numeric(12, 3) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  total_cost numeric(12, 3) NOT NULL DEFAULT 0 CHECK (total_cost >= 0),
  reason text NOT NULL DEFAULT 'overproduction' CHECK (reason IN ('expired', 'damaged', 'sampling', 'overproduction', 'other')),
  waste_date date NOT NULL DEFAULT current_date,
  actor_name text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS waste_logs_tenant_date_idx
  ON public.waste_logs (tenant_id, waste_date DESC);
CREATE INDEX IF NOT EXISTS waste_logs_tenant_branch_date_idx
  ON public.waste_logs (tenant_id, branch_id, waste_date DESC);
CREATE INDEX IF NOT EXISTS waste_logs_branch_id_idx
  ON public.waste_logs (branch_id);

CREATE TABLE IF NOT EXISTS public.production_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_event_id uuid NOT NULL UNIQUE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  product_id uuid REFERENCES public.products(id) ON DELETE SET NULL,
  product_name text NOT NULL,
  unit text NOT NULL DEFAULT 'كجم',
  planned_qty numeric(14, 3) NOT NULL CHECK (planned_qty > 0),
  actual_qty numeric(14, 3) NOT NULL DEFAULT 0 CHECK (actual_qty >= 0),
  shrinkage_pct numeric(7, 2) NOT NULL DEFAULT 0,
  bom_cost_total numeric(12, 3) NOT NULL DEFAULT 0 CHECK (bom_cost_total >= 0),
  unit_cost_actual numeric(12, 3) NOT NULL DEFAULT 0 CHECK (unit_cost_actual >= 0),
  deducted_bom boolean NOT NULL DEFAULT false,
  production_date date NOT NULL DEFAULT current_date,
  actor_name text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS production_batches_tenant_branch_date_idx
  ON public.production_batches (tenant_id, branch_id, production_date DESC);
CREATE INDEX IF NOT EXISTS production_batches_branch_id_idx
  ON public.production_batches (branch_id);
CREATE INDEX IF NOT EXISTS production_batches_product_id_idx
  ON public.production_batches (product_id);

CREATE TABLE IF NOT EXISTS public.pre_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_event_id uuid NOT NULL UNIQUE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  order_number text NOT NULL,
  customer_id uuid REFERENCES public.customers(id) ON DELETE SET NULL,
  customer_name text NOT NULL DEFAULT '',
  customer_phone text NOT NULL DEFAULT '',
  occasion_label text NOT NULL DEFAULT '',
  delivery_date date NOT NULL DEFAULT current_date,
  delivery_time text NOT NULL DEFAULT '17:00',
  fulfillment_type text NOT NULL DEFAULT 'pickup' CHECK (fulfillment_type IN ('pickup', 'delivery')),
  delivery_address text NOT NULL DEFAULT '',
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  total_amount numeric(12, 3) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  deposit_amount numeric(12, 3) NOT NULL DEFAULT 0 CHECK (deposit_amount >= 0),
  deposit_method text NOT NULL DEFAULT 'cash' CHECK (deposit_method IN ('cash', 'card', 'transfer')),
  remaining_amount numeric(12, 3) NOT NULL DEFAULT 0 CHECK (remaining_amount >= 0),
  status text NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'preparing', 'ready', 'delivered', 'cancelled')),
  settled_order_id uuid REFERENCES public.orders(id) ON DELETE SET NULL,
  actor_name text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pre_orders_tenant_branch_date_idx
  ON public.pre_orders (tenant_id, branch_id, delivery_date ASC);
CREATE INDEX IF NOT EXISTS pre_orders_tenant_status_date_idx
  ON public.pre_orders (tenant_id, status, delivery_date ASC);
CREATE INDEX IF NOT EXISTS pre_orders_branch_id_idx
  ON public.pre_orders (branch_id);
CREATE INDEX IF NOT EXISTS pre_orders_customer_id_idx
  ON public.pre_orders (customer_id);
CREATE INDEX IF NOT EXISTS pre_orders_settled_order_id_idx
  ON public.pre_orders (settled_order_id);

CREATE TABLE IF NOT EXISTS public.quotations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_event_id uuid NOT NULL UNIQUE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  quote_number text NOT NULL,
  customer_id uuid REFERENCES public.customers(id) ON DELETE SET NULL,
  customer_name text NOT NULL DEFAULT '',
  customer_phone text NOT NULL DEFAULT '',
  customer_vat_number text NOT NULL DEFAULT '',
  title text NOT NULL DEFAULT '',
  issue_date date NOT NULL DEFAULT current_date,
  valid_until date NOT NULL DEFAULT (current_date + 14),
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  subtotal numeric(12, 3) NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
  discount_amount numeric(12, 3) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  vat_mode text NOT NULL DEFAULT 'exclusive' CHECK (vat_mode IN ('exclusive', 'inclusive', 'none')),
  vat_rate numeric(5, 2) NOT NULL DEFAULT 15 CHECK (vat_rate >= 0 AND vat_rate <= 100),
  vat_amount numeric(12, 3) NOT NULL DEFAULT 0 CHECK (vat_amount >= 0),
  total numeric(12, 3) NOT NULL DEFAULT 0 CHECK (total >= 0),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'accepted', 'converted', 'rejected', 'expired')),
  converted_order_id uuid REFERENCES public.orders(id) ON DELETE SET NULL,
  converted_pre_order_id uuid REFERENCES public.pre_orders(id) ON DELETE SET NULL,
  terms_note text NOT NULL DEFAULT '',
  actor_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS quotations_tenant_branch_date_idx
  ON public.quotations (tenant_id, branch_id, issue_date DESC);
CREATE INDEX IF NOT EXISTS quotations_tenant_status_valid_idx
  ON public.quotations (tenant_id, status, valid_until ASC);
CREATE INDEX IF NOT EXISTS quotations_branch_id_idx
  ON public.quotations (branch_id);
CREATE INDEX IF NOT EXISTS quotations_customer_id_idx
  ON public.quotations (customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS quotations_converted_order_id_idx
  ON public.quotations (converted_order_id) WHERE converted_order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS quotations_converted_pre_order_id_idx
  ON public.quotations (converted_pre_order_id) WHERE converted_pre_order_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.delivery_routes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_event_id uuid NOT NULL UNIQUE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  route_number text NOT NULL,
  route_date date NOT NULL DEFAULT current_date,
  driver_name text NOT NULL DEFAULT '',
  driver_phone text NOT NULL DEFAULT '',
  vehicle_plate text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'out_for_delivery', 'completed', 'cancelled')),
  stops jsonb NOT NULL DEFAULT '[]'::jsonb,
  total_loaded_value numeric(12, 3) NOT NULL DEFAULT 0 CHECK (total_loaded_value >= 0),
  total_delivered_value numeric(12, 3) NOT NULL DEFAULT 0 CHECK (total_delivered_value >= 0),
  total_returned_value numeric(12, 3) NOT NULL DEFAULT 0 CHECK (total_returned_value >= 0),
  total_cash_collected numeric(12, 3) NOT NULL DEFAULT 0 CHECK (total_cash_collected >= 0),
  total_transfer_collected numeric(12, 3) NOT NULL DEFAULT 0 CHECK (total_transfer_collected >= 0),
  total_credit_delivered numeric(12, 3) NOT NULL DEFAULT 0 CHECK (total_credit_delivered >= 0),
  driver_settled boolean NOT NULL DEFAULT false,
  driver_settled_at timestamptz,
  notes text NOT NULL DEFAULT '',
  actor_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS delivery_routes_tenant_branch_date_idx
  ON public.delivery_routes (tenant_id, branch_id, route_date DESC);
CREATE INDEX IF NOT EXISTS delivery_routes_tenant_status_date_idx
  ON public.delivery_routes (tenant_id, status, route_date DESC);
CREATE INDEX IF NOT EXISTS delivery_routes_branch_id_idx
  ON public.delivery_routes (branch_id);

CREATE TABLE IF NOT EXISTS public.stocktakes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_event_id uuid NOT NULL UNIQUE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  stocktake_number text NOT NULL,
  stocktake_date date NOT NULL DEFAULT current_date,
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  shortage_value numeric(12, 3) NOT NULL DEFAULT 0 CHECK (shortage_value >= 0),
  surplus_value numeric(12, 3) NOT NULL DEFAULT 0 CHECK (surplus_value >= 0),
  net_variance_value numeric(12, 3) NOT NULL DEFAULT 0,
  adjusted_count integer NOT NULL DEFAULT 0 CHECK (adjusted_count >= 0),
  waste_logged boolean NOT NULL DEFAULT false,
  notes text NOT NULL DEFAULT '',
  actor_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS stocktakes_tenant_branch_date_idx
  ON public.stocktakes (tenant_id, branch_id, stocktake_date DESC);
CREATE INDEX IF NOT EXISTS stocktakes_branch_id_idx
  ON public.stocktakes (branch_id);

CREATE TABLE IF NOT EXISTS public.stock_transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_event_id uuid NOT NULL UNIQUE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  from_branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  to_branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  from_branch_name text NOT NULL DEFAULT '',
  to_branch_name text NOT NULL DEFAULT '',
  transfer_number text NOT NULL,
  transfer_date date NOT NULL DEFAULT current_date,
  status text NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'cancelled')),
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  total_value numeric(12, 3) NOT NULL DEFAULT 0 CHECK (total_value >= 0),
  notes text NOT NULL DEFAULT '',
  actor_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (from_branch_id <> to_branch_id)
);
CREATE INDEX IF NOT EXISTS stock_transfers_tenant_date_idx
  ON public.stock_transfers (tenant_id, transfer_date DESC);
CREATE INDEX IF NOT EXISTS stock_transfers_from_branch_idx
  ON public.stock_transfers (from_branch_id);
CREATE INDEX IF NOT EXISTS stock_transfers_to_branch_idx
  ON public.stock_transfers (to_branch_id);

CREATE TABLE IF NOT EXISTS public.staff_payroll_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_event_id uuid NOT NULL UNIQUE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  staff_id uuid REFERENCES public.staff_members(id) ON DELETE SET NULL,
  employee_name text NOT NULL,
  employee_role text NOT NULL DEFAULT '',
  employee_phone text NOT NULL DEFAULT '',
  entry_type text NOT NULL CHECK (entry_type IN ('base_salary', 'advance', 'deduction', 'bonus', 'salary_payout')),
  payroll_month text NOT NULL DEFAULT to_char(current_date, 'YYYY-MM'),
  entry_date date NOT NULL DEFAULT current_date,
  amount numeric(12, 3) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  payment_method text NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash', 'transfer', 'card')),
  linked_expense_id uuid REFERENCES public.expenses(id) ON DELETE SET NULL,
  notes text NOT NULL DEFAULT '',
  actor_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS staff_payroll_entries_tenant_month_idx
  ON public.staff_payroll_entries (tenant_id, payroll_month DESC, entry_date DESC);
CREATE INDEX IF NOT EXISTS staff_payroll_entries_branch_id_idx
  ON public.staff_payroll_entries (branch_id);
CREATE INDEX IF NOT EXISTS staff_payroll_entries_staff_id_idx
  ON public.staff_payroll_entries (staff_id) WHERE staff_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS staff_payroll_entries_linked_expense_id_idx
  ON public.staff_payroll_entries (linked_expense_id) WHERE linked_expense_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.tray_custodies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_event_id uuid NOT NULL UNIQUE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  custody_number text NOT NULL,
  customer_id uuid REFERENCES public.customers(id) ON DELETE SET NULL,
  customer_name text NOT NULL,
  customer_phone text NOT NULL DEFAULT '',
  tray_type text NOT NULL,
  qty_out integer NOT NULL CHECK (qty_out > 0),
  qty_returned integer NOT NULL DEFAULT 0 CHECK (qty_returned >= 0 AND qty_returned <= qty_out),
  deposit_amount numeric(12, 3) NOT NULL DEFAULT 0 CHECK (deposit_amount >= 0),
  deposit_refunded boolean NOT NULL DEFAULT false,
  issue_date date NOT NULL DEFAULT current_date,
  expected_return_date date,
  returned_at timestamptz,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'partial', 'returned', 'lost')),
  notes text NOT NULL DEFAULT '',
  actor_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tray_custodies_tenant_status_idx
  ON public.tray_custodies (tenant_id, status, issue_date DESC);
CREATE INDEX IF NOT EXISTS tray_custodies_branch_id_idx
  ON public.tray_custodies (branch_id);
CREATE INDEX IF NOT EXISTS tray_custodies_customer_id_idx
  ON public.tray_custodies (customer_id) WHERE customer_id IS NOT NULL;

-- End-of-day closings: one row per branch and business day. id is derived from both by the app,
-- so two devices closing the same day upsert the same row.
CREATE TABLE IF NOT EXISTS public.daily_closings (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  business_date date NOT NULL,
  status text NOT NULL DEFAULT 'closed' CHECK (status IN ('closed', 'reopened')),
  matched boolean NOT NULL DEFAULT false,
  cash_difference numeric(12, 3) NOT NULL DEFAULT 0,
  terminal_card_total numeric(12, 3) NOT NULL DEFAULT 0,
  card_difference numeric(12, 3) NOT NULL DEFAULT 0,
  handed_over numeric(12, 3) NOT NULL DEFAULT 0 CHECK (handed_over >= 0),
  left_in_drawer numeric(12, 3) NOT NULL DEFAULT 0 CHECK (left_in_drawer >= 0),
  note text NOT NULL DEFAULT '',
  snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  history jsonb NOT NULL DEFAULT '[]'::jsonb,
  closed_by_name text NOT NULL DEFAULT '',
  closed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (branch_id, business_date)
);
CREATE INDEX IF NOT EXISTS daily_closings_tenant_date_idx
  ON public.daily_closings (tenant_id, business_date DESC);

CREATE TABLE IF NOT EXISTS public.staff_attendance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  staff_id uuid REFERENCES public.staff_members(id) ON DELETE SET NULL,
  employee_name text NOT NULL,
  work_date date NOT NULL,
  kind text NOT NULL DEFAULT 'work' CHECK (kind IN ('work', 'leave')),
  check_in timestamptz,
  check_out timestamptz,
  note text NOT NULL DEFAULT '',
  recorded_by text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (kind = 'leave' OR check_in IS NOT NULL),
  CHECK (check_out IS NULL OR check_out >= check_in)
);
CREATE INDEX IF NOT EXISTS staff_attendance_tenant_date_idx
  ON public.staff_attendance (tenant_id, work_date DESC);
CREATE INDEX IF NOT EXISTS staff_attendance_branch_id_idx ON public.staff_attendance (branch_id);
CREATE INDEX IF NOT EXISTS staff_attendance_staff_id_idx
  ON public.staff_attendance (staff_id) WHERE staff_id IS NOT NULL;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.staff_attendance TO authenticated;

CREATE TABLE IF NOT EXISTS public.feedbacks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  qr_order_id uuid REFERENCES public.qr_pending_orders(id) ON DELETE SET NULL,
  pager_number text NOT NULL DEFAULT '',
  rating integer NOT NULL CHECK (rating >= 1 AND rating <= 5),
  comment text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS feedbacks_tenant_created_idx ON public.feedbacks (tenant_id, created_at DESC);

-- Missing FK & operational query indexes + single open shift per branch guard
CREATE UNIQUE INDEX IF NOT EXISTS shifts_one_open_per_branch_idx
  ON public.shifts (tenant_id, branch_id)
  WHERE status = 'open';
CREATE INDEX IF NOT EXISTS credit_notes_shift_branch_idx
  ON public.credit_notes (tenant_id, branch_id, shift_id);
CREATE INDEX IF NOT EXISTS orders_cashier_staff_idx
  ON public.orders (tenant_id, cashier_staff_id);
CREATE INDEX IF NOT EXISTS public_order_status_tenant_updated_idx
  ON public.public_order_status (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS purchases_supplier_branch_idx
  ON public.purchases (tenant_id, branch_id, supplier_id);
CREATE INDEX IF NOT EXISTS expenses_branch_idx
  ON public.expenses (tenant_id, branch_id);
CREATE INDEX IF NOT EXISTS feedbacks_qr_order_idx
  ON public.feedbacks (qr_order_id)
  WHERE qr_order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS shifts_staff_idx
  ON public.shifts (tenant_id, opened_by_staff_id, closed_by_staff_id);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid REFERENCES public.tenants(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  actor_label text NOT NULL,
  details text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_logs_tenant_created_idx ON public.audit_logs (tenant_id, created_at DESC);

-- Foreign-key covering indexes (Supabase Advisor 0001_unindexed_foreign_keys)
CREATE INDEX IF NOT EXISTS credit_notes_actor_staff_id_idx ON public.credit_notes (actor_staff_id);
CREATE INDEX IF NOT EXISTS credit_notes_branch_id_idx ON public.credit_notes (branch_id);
CREATE INDEX IF NOT EXISTS credit_notes_shift_id_idx ON public.credit_notes (shift_id);
CREATE INDEX IF NOT EXISTS expenses_branch_id_idx ON public.expenses (branch_id);
CREATE INDEX IF NOT EXISTS kds_tickets_branch_id_idx ON public.kds_tickets (branch_id);
CREATE INDEX IF NOT EXISTS orders_cashier_staff_id_idx ON public.orders (cashier_staff_id);
CREATE INDEX IF NOT EXISTS purchases_branch_id_idx ON public.purchases (branch_id);
CREATE INDEX IF NOT EXISTS purchases_supplier_id_idx ON public.purchases (supplier_id);
CREATE INDEX IF NOT EXISTS qr_pending_orders_branch_id_idx ON public.qr_pending_orders (branch_id);
CREATE INDEX IF NOT EXISTS raw_materials_branch_id_idx ON public.raw_materials (branch_id);
CREATE INDEX IF NOT EXISTS shifts_branch_id_idx ON public.shifts (branch_id);
CREATE INDEX IF NOT EXISTS shifts_closed_by_staff_id_idx ON public.shifts (closed_by_staff_id);
CREATE INDEX IF NOT EXISTS shifts_opened_by_staff_id_idx ON public.shifts (opened_by_staff_id);
CREATE INDEX IF NOT EXISTS stock_movements_branch_id_idx ON public.stock_movements (branch_id);
CREATE INDEX IF NOT EXISTS table_tabs_branch_id_idx ON public.table_tabs (branch_id);
CREATE INDEX IF NOT EXISTS table_tabs_opened_by_staff_id_idx ON public.table_tabs (opened_by_staff_id);
CREATE INDEX IF NOT EXISTS table_tabs_settled_order_id_idx ON public.table_tabs (settled_order_id);
CREATE INDEX IF NOT EXISTS tenants_plan_id_idx ON public.tenants (plan_id);
CREATE INDEX IF NOT EXISTS waiter_calls_branch_id_idx ON public.waiter_calls (branch_id);

-- ============================================================================
-- 5. PRIVATE SECURITY DEFINER HELPERS (ANTI-RECURSION & ANTI-ESCALATION)
-- ============================================================================

CREATE OR REPLACE FUNCTION private.is_super_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(
    (((SELECT auth.jwt()) -> 'app_metadata' ->> 'role') = 'super_admin'),
    false
  );
$$;

CREATE OR REPLACE FUNCTION private.get_user_tenant_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT sm.tenant_id
  FROM public.staff_members sm
  WHERE sm.auth_user_id = (SELECT auth.uid())
    AND sm.active = true;
$$;

CREATE OR REPLACE FUNCTION private.get_user_role_for_tenant(p_tenant_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT sm.role
  FROM public.staff_members sm
  WHERE sm.tenant_id = p_tenant_id
    AND sm.auth_user_id = (SELECT auth.uid())
    AND sm.active = true
  ORDER BY CASE sm.role WHEN 'owner' THEN 1 WHEN 'manager' THEN 2 ELSE 3 END
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION private.get_user_can_manage_staff(p_tenant_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.staff_members sm
    WHERE sm.tenant_id = p_tenant_id
      AND sm.auth_user_id = (SELECT auth.uid())
      AND sm.active = true
      AND (
        sm.role = 'owner'
        OR (
          sm.role = 'manager'
          AND coalesce((sm.permissions ->> 'canManageStaff')::boolean, true) = true
        )
      )
  );
$$;

-- Internal atomic ZATCA ICV/PIH state advancer so cashiers/managers never fork the hash chain
CREATE OR REPLACE FUNCTION private.advance_tenant_zatca_state(
  p_tenant_id uuid,
  p_icv integer,
  p_hash text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_curr_icv integer;
BEGIN
  IF p_icv IS NULL OR p_icv <= 0 OR p_icv >= 2000000000 OR coalesce(p_hash, '') = '' THEN
    RETURN;
  END IF;

  IF NOT (p_tenant_id IN (SELECT private.get_user_tenant_ids()) OR (SELECT private.is_super_admin())) THEN
    RETURN;
  END IF;

  SELECT CASE
    WHEN coalesce(zatca_config ->> 'icv', '') ~ '^[0-9]{1,9}$' THEN (zatca_config ->> 'icv')::integer
    ELSE 0
  END
  INTO v_curr_icv
  FROM public.tenants
  WHERE id = p_tenant_id
  FOR UPDATE;

  IF FOUND AND p_icv > coalesce(v_curr_icv, 0) AND p_icv <= coalesce(v_curr_icv, 0) + 100000 THEN
    UPDATE public.tenants
    SET zatca_config = coalesce(zatca_config, '{}'::jsonb) || jsonb_build_object('icv', p_icv, 'last_pih', p_hash),
        updated_at = now()
    WHERE id = p_tenant_id;
  END IF;
END;
$$;

-- What a sale or return takes from stock: each line's own list when it has one (sizes, choices, halves),
-- otherwise the product's plain recipe
CREATE OR REPLACE FUNCTION private.item_material_needs(p_tenant_id uuid, p_items jsonb)
RETURNS TABLE (material_id uuid, need numeric, item_name text)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH lines AS (
    SELECT
      it,
      CASE
        WHEN coalesce(it ->> 'qty', '') ~ '^[0-9]+(\.[0-9]+)?$' THEN (it ->> 'qty')::numeric
        ELSE 0
      END AS qty,
      nullif(trim(coalesce(it ->> 'name_ar', '')), '') AS item_name,
      jsonb_typeof(it -> 'uses') IS NOT DISTINCT FROM 'array' AS has_uses
    FROM jsonb_array_elements(p_items) it
  )
  SELECT
    CASE
      WHEN coalesce(u ->> 'material_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN (u ->> 'material_id')::uuid
    END,
    l.qty * CASE
      WHEN coalesce(u ->> 'qty', '') ~ '^[0-9]+(\.[0-9]+)?$' THEN (u ->> 'qty')::numeric
      ELSE 0
    END,
    l.item_name
  FROM lines l
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN l.has_uses THEN l.it -> 'uses' ELSE '[]'::jsonb END) u
  UNION ALL
  SELECT pr.material_id, l.qty * pr.qty_per_unit, l.item_name
  FROM lines l
  JOIN public.product_recipes pr
    ON pr.tenant_id = p_tenant_id
   AND pr.product_id = CASE
     WHEN coalesce(l.it ->> 'product_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     THEN (l.it ->> 'product_id')::uuid
   END
  WHERE NOT l.has_uses;
$$;

-- Unified idempotent customer phone normalization matching client formatters.ts:normalizePhoneKey
CREATE OR REPLACE FUNCTION private.normalize_customer_phone(p_raw text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_digits text;
  v_nat text;
BEGIN
  v_digits := regexp_replace(
    translate(trim(coalesce(p_raw, '')), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'),
    '[^0-9]',
    '',
    'g'
  );
  IF v_digits = '' THEN
    RETURN '';
  END IF;
  IF v_digits LIKE '00%' AND length(v_digits) > 9 THEN
    v_digits := substr(v_digits, 3);
  END IF;
  IF (v_digits LIKE '966%' OR v_digits LIKE '971%' OR v_digits LIKE '962%') AND length(v_digits) >= 12 THEN
    v_nat := ltrim(substr(v_digits, 4), '0');
    IF v_nat <> '' THEN
      RETURN '0' || v_nat;
    END IF;
  END IF;
  IF v_digits LIKE '20%' AND length(v_digits) IN (12, 13) THEN
    v_nat := ltrim(substr(v_digits, 3), '0');
    IF v_nat <> '' THEN
      RETURN '0' || v_nat;
    END IF;
  END IF;
  RETURN v_digits;
END;
$$;

CREATE OR REPLACE FUNCTION private.trg_normalize_customer_phone()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_norm text;
BEGIN
  v_norm := private.normalize_customer_phone(NEW.phone);
  IF v_norm <> '' THEN
    NEW.phone := v_norm;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS customers_normalize_phone_trg ON public.customers;
CREATE TRIGGER customers_normalize_phone_trg
  BEFORE INSERT OR UPDATE OF phone ON public.customers
  FOR EACH ROW
  EXECUTE FUNCTION private.trg_normalize_customer_phone();

-- Functional index so normalized phone lookups use index scans
CREATE INDEX IF NOT EXISTS customers_tenant_norm_phone_idx
  ON public.customers (tenant_id, (private.normalize_customer_phone(phone)));

-- Backfill canSellCredit on pre-existing staff rows without overwriting manual edits
UPDATE public.staff_members
SET permissions = coalesce(permissions, '{}'::jsonb) || jsonb_build_object(
  'canSellCredit',
  CASE WHEN role IN ('owner', 'manager') THEN true ELSE false END
)
WHERE NOT (coalesce(permissions, '{}'::jsonb) ? 'canSellCredit');

-- Granular staff permission & subscription enforcement helpers
CREATE OR REPLACE FUNCTION private.has_user_permission(p_tenant_id uuid, p_perm text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT (SELECT private.is_super_admin())
    OR EXISTS (
      SELECT 1
      FROM public.staff_members sm
      WHERE sm.tenant_id = p_tenant_id
        AND sm.auth_user_id = (SELECT auth.uid())
        AND sm.active = true
        AND (
          sm.role = 'owner'
          OR coalesce(
            (sm.permissions ->> p_perm)::boolean,
            CASE WHEN p_perm = 'canSellCredit' AND sm.role = 'manager' THEN true ELSE false END
          ) = true
        )
    );
$$;

CREATE OR REPLACE FUNCTION private.is_tenant_subscription_active(p_tenant_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT (SELECT private.is_super_admin())
    OR EXISTS (
      SELECT 1
      FROM public.tenants t
      WHERE t.id = p_tenant_id
        AND t.subscription_status IN ('active', 'trial')
        AND (t.expires_at IS NULL OR t.expires_at >= current_date)
    );
$$;

GRANT USAGE ON SCHEMA private TO authenticated;
REVOKE ALL ON FUNCTION private.is_super_admin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.get_user_tenant_ids() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.get_user_role_for_tenant(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.get_user_can_manage_staff(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.has_user_permission(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.is_tenant_subscription_active(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.advance_tenant_zatca_state(uuid, integer, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.normalize_customer_phone(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.item_material_needs(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.is_super_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION private.get_user_tenant_ids() TO authenticated;
GRANT EXECUTE ON FUNCTION private.get_user_role_for_tenant(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION private.get_user_can_manage_staff(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION private.has_user_permission(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION private.is_tenant_subscription_active(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION private.advance_tenant_zatca_state(uuid, integer, text) TO authenticated;
GRANT EXECUTE ON FUNCTION private.normalize_customer_phone(text) TO authenticated;
GRANT EXECUTE ON FUNCTION private.item_material_needs(uuid, jsonb) TO authenticated;

-- ============================================================================
-- 6. ROW LEVEL SECURITY (STRICT MULTI-TENANT ISOLATION)
-- ============================================================================

ALTER TABLE public.plan_matrix ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.raw_materials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_recipes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.qr_pending_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kds_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.public_order_status ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.waiter_calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.table_tabs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coupons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.waste_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.production_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pre_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quotations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_routes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stocktakes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_payroll_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tray_custodies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_closings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_attendance ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.feedbacks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- plan_matrix: authenticated read, super_admin write (split write commands to avoid duplicate SELECT policies)
DROP POLICY IF EXISTS plan_matrix_select_auth ON public.plan_matrix;
CREATE POLICY plan_matrix_select_auth ON public.plan_matrix
  FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS plan_matrix_admin_all ON public.plan_matrix;
DROP POLICY IF EXISTS plan_matrix_insert_admin ON public.plan_matrix;
CREATE POLICY plan_matrix_insert_admin ON public.plan_matrix
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT private.is_super_admin()));
DROP POLICY IF EXISTS plan_matrix_update_admin ON public.plan_matrix;
CREATE POLICY plan_matrix_update_admin ON public.plan_matrix
  FOR UPDATE TO authenticated
  USING ((SELECT private.is_super_admin()))
  WITH CHECK ((SELECT private.is_super_admin()));
DROP POLICY IF EXISTS plan_matrix_delete_admin ON public.plan_matrix;
CREATE POLICY plan_matrix_delete_admin ON public.plan_matrix
  FOR DELETE TO authenticated
  USING ((SELECT private.is_super_admin()));

-- tenants: members read/update own tenant (cannot change plan/status unless super_admin)
DROP POLICY IF EXISTS tenants_select_member ON public.tenants;
CREATE POLICY tenants_select_member ON public.tenants
  FOR SELECT TO authenticated
  USING (id IN (SELECT private.get_user_tenant_ids()) OR (SELECT private.is_super_admin()));

DROP POLICY IF EXISTS tenants_insert_admin ON public.tenants;
CREATE POLICY tenants_insert_admin ON public.tenants
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT private.is_super_admin()));

DROP POLICY IF EXISTS tenants_update_owner_or_admin ON public.tenants;
CREATE POLICY tenants_update_owner_or_admin ON public.tenants
  FOR UPDATE TO authenticated
  USING (
    (SELECT private.is_super_admin())
    OR (id IN (SELECT private.get_user_tenant_ids()) AND (SELECT private.get_user_role_for_tenant(id)) = 'owner')
  )
  WITH CHECK (
    (SELECT private.is_super_admin())
    OR (id IN (SELECT private.get_user_tenant_ids()) AND (SELECT private.get_user_role_for_tenant(id)) = 'owner')
  );

DROP POLICY IF EXISTS tenants_delete_admin ON public.tenants;
CREATE POLICY tenants_delete_admin ON public.tenants
  FOR DELETE TO authenticated
  USING ((SELECT private.is_super_admin()));

-- Enforce server-side protection on subscription/plan/quota columns, slug validity & monotonic ZATCA ICV/PIH
CREATE OR REPLACE FUNCTION public.protect_tenant_subscription_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_old_icv integer;
  v_new_icv integer;
  v_clean_slug text;
  v_reserved text[] := ARRAY[
    'admin', 'login', 'signup', 'register', 'pos', 'kds', 'api', 'app', 'www',
    'demo', 'support', 'billing', 'settings', 'pricing', 'auth', 'dashboard',
    'admin-portal', 'invoices', 'shifts', 'management', 'purchases', 'expenses',
    'saas-hub', 'qr-studio', 'cloud-zatca', 'm', 'tv-menu', 'kds-screen', 'tv-pager',
    'privacy', 'terms', 'reset-password'
  ];
BEGIN
  -- Always prevent stale terminals AND stale admin portals from rolling back ZATCA Phase 2 ICV/last_pih
  v_old_icv := CASE
    WHEN coalesce(OLD.zatca_config ->> 'icv', '') ~ '^[0-9]{1,9}$' THEN (OLD.zatca_config ->> 'icv')::integer
    ELSE 0
  END;
  v_new_icv := CASE
    WHEN coalesce(NEW.zatca_config ->> 'icv', '') ~ '^[0-9]{1,9}$' THEN (NEW.zatca_config ->> 'icv')::integer
    ELSE 0
  END;
  IF v_old_icv > v_new_icv AND OLD.zatca_config IS NOT NULL THEN
    NEW.zatca_config := coalesce(NEW.zatca_config, '{}'::jsonb) || jsonb_build_object(
      'icv', v_old_icv,
      'last_pih', coalesce(OLD.zatca_config ->> 'last_pih', '')
    );
  END IF;

  -- Validate slug format & reserved routes whenever slug changes
  IF NEW.slug IS DISTINCT FROM OLD.slug THEN
    v_clean_slug := lower(trim(coalesce(NEW.slug, '')));
    IF v_clean_slug !~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$' OR v_clean_slug = ANY(v_reserved) THEN
      RAISE EXCEPTION 'INVALID_OR_RESERVED_SLUG';
    END IF;
    NEW.slug := v_clean_slug;
  END IF;

  IF coalesce(auth.role(), '') = 'service_role'
     OR (current_user IN ('postgres', 'supabase_admin') AND coalesce(auth.role(), '') = '')
     OR (SELECT private.is_super_admin()) THEN
    RETURN NEW;
  END IF;

  IF NEW.plan_id IS DISTINCT FROM OLD.plan_id
    OR NEW.subscription_status IS DISTINCT FROM OLD.subscription_status
    OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
    OR NEW.feature_overrides IS DISTINCT FROM OLD.feature_overrides
    OR NEW.max_branches_override IS DISTINCT FROM OLD.max_branches_override
    OR NEW.max_products_override IS DISTINCT FROM OLD.max_products_override
    OR NEW.max_staff_override IS DISTINCT FROM OLD.max_staff_override
    OR NEW.monthly_price_override IS DISTINCT FROM OLD.monthly_price_override
  THEN
    RAISE EXCEPTION 'SUBSCRIPTION_COLUMNS_PROTECTED';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_tenant_subscription ON public.tenants;
CREATE TRIGGER trg_protect_tenant_subscription
  BEFORE UPDATE ON public.tenants
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_tenant_subscription_columns();

-- Prevent tenant owners/managers from assigning or hijacking arbitrary auth_user_id UUIDs
CREATE OR REPLACE FUNCTION public.protect_staff_auth_user_column()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF coalesce(auth.role(), '') = 'service_role'
     OR (
       current_user IN ('postgres', 'supabase_admin')
       AND (
         coalesce(auth.role(), '') = ''
         OR (
           TG_OP = 'INSERT'
           AND NEW.auth_user_id IS NOT NULL
           AND pg_catalog.current_setting('nuzum.allow_staff_auth_link', true) = NEW.auth_user_id::text
         )
       )
     )
     OR (SELECT private.is_super_admin()) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.auth_user_id IS NOT NULL THEN
      RAISE EXCEPTION 'AUTH_USER_LINK_PROTECTED';
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id THEN
      RAISE EXCEPTION 'AUTH_USER_LINK_PROTECTED';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_staff_auth_user ON public.staff_members;
CREATE TRIGGER trg_protect_staff_auth_user
  BEFORE INSERT OR UPDATE ON public.staff_members
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_staff_auth_user_column();

-- Protect last active owner from deletion/deactivation & clamp manager-assigned cashier permissions
CREATE OR REPLACE FUNCTION public.protect_staff_invariants()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_other_owners integer;
  v_actor_role text;
  v_actor_perms jsonb;
BEGIN
  IF coalesce(auth.role(), '') = 'service_role'
     OR (current_user IN ('postgres', 'supabase_admin') AND coalesce(auth.role(), '') = '')
     OR (SELECT private.is_super_admin()) THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.role = 'owner' AND OLD.active THEN
      SELECT count(*) INTO v_other_owners
      FROM public.staff_members
      WHERE tenant_id = OLD.tenant_id AND role = 'owner' AND active = true AND id <> OLD.id;
      IF v_other_owners = 0 THEN
        RAISE EXCEPTION 'CANNOT_REMOVE_LAST_OWNER';
      END IF;
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.role = 'owner' AND OLD.active AND (NEW.role <> 'owner' OR NOT NEW.active) THEN
    SELECT count(*) INTO v_other_owners
    FROM public.staff_members
    WHERE tenant_id = OLD.tenant_id AND role = 'owner' AND active = true AND id <> OLD.id;
    IF v_other_owners = 0 THEN
      RAISE EXCEPTION 'CANNOT_REMOVE_LAST_OWNER';
    END IF;
  END IF;

  -- Clamp cashier permissions granted by managers so managers can never escalate privileges
  SELECT sm.role, sm.permissions INTO v_actor_role, v_actor_perms
  FROM public.staff_members sm
  WHERE sm.tenant_id = NEW.tenant_id AND sm.auth_user_id = (SELECT auth.uid()) AND sm.active = true
  LIMIT 1;

  IF v_actor_role = 'manager' THEN
    NEW.permissions := jsonb_build_object(
      'canSell', coalesce((NEW.permissions ->> 'canSell')::boolean, false) AND coalesce((v_actor_perms ->> 'canSell')::boolean, false),
      'canViewKds', coalesce((NEW.permissions ->> 'canViewKds')::boolean, false) AND coalesce((v_actor_perms ->> 'canViewKds')::boolean, true),
      'canDiscount', coalesce((NEW.permissions ->> 'canDiscount')::boolean, false) AND coalesce((v_actor_perms ->> 'canDiscount')::boolean, false),
      'canRefund', coalesce((NEW.permissions ->> 'canRefund')::boolean, false) AND coalesce((v_actor_perms ->> 'canRefund')::boolean, false),
      'canManageShift', coalesce((NEW.permissions ->> 'canManageShift')::boolean, false) AND coalesce((v_actor_perms ->> 'canManageShift')::boolean, false),
      'canViewReports', coalesce((NEW.permissions ->> 'canViewReports')::boolean, false) AND coalesce((v_actor_perms ->> 'canViewReports')::boolean, false),
      'canManageCatalog', coalesce((NEW.permissions ->> 'canManageCatalog')::boolean, false) AND coalesce((v_actor_perms ->> 'canManageCatalog')::boolean, false),
      'canManagePurchases', coalesce((NEW.permissions ->> 'canManagePurchases')::boolean, false) AND coalesce((v_actor_perms ->> 'canManagePurchases')::boolean, false),
      'canManageExpenses', coalesce((NEW.permissions ->> 'canManageExpenses')::boolean, false) AND coalesce((v_actor_perms ->> 'canManageExpenses')::boolean, false),
      'canSellCredit', coalesce((NEW.permissions ->> 'canSellCredit')::boolean, false) AND coalesce((v_actor_perms ->> 'canSellCredit')::boolean, true),
      'canManageStaff', false
    );
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_staff_invariants ON public.staff_members;
CREATE TRIGGER trg_protect_staff_invariants
  BEFORE INSERT OR UPDATE OR DELETE ON public.staff_members
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_staff_invariants();

-- Enforce server-side plan quotas (max_branches, max_products, max_staff) on INSERT
CREATE OR REPLACE FUNCTION public.enforce_tenant_plan_quotas()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant public.tenants%ROWTYPE;
  v_plan public.plan_matrix%ROWTYPE;
  v_limit integer;
  v_current integer;
BEGIN
  IF coalesce(auth.role(), '') = 'service_role'
     OR (current_user IN ('postgres', 'supabase_admin') AND coalesce(auth.role(), '') = '')
     OR (SELECT private.is_super_admin()) THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_tenant FROM public.tenants WHERE id = NEW.tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'UNAUTHORIZED_TENANT';
  END IF;
  SELECT * INTO v_plan FROM public.plan_matrix WHERE plan_id = v_tenant.plan_id LIMIT 1;

  IF TG_TABLE_NAME = 'branches' THEN
    v_limit := coalesce(v_tenant.max_branches_override, v_plan.max_branches, 1);
    SELECT count(*) INTO v_current FROM public.branches WHERE tenant_id = NEW.tenant_id;
  ELSIF TG_TABLE_NAME = 'products' THEN
    v_limit := coalesce(v_tenant.max_products_override, v_plan.max_products, 15);
    SELECT count(*) INTO v_current FROM public.products WHERE tenant_id = NEW.tenant_id;
  ELSIF TG_TABLE_NAME = 'staff_members' THEN
    v_limit := coalesce(v_tenant.max_staff_override, v_plan.max_staff, 2);
    SELECT count(*) INTO v_current FROM public.staff_members WHERE tenant_id = NEW.tenant_id;
  ELSE
    RETURN NEW;
  END IF;

  IF v_current >= v_limit THEN
    RAISE EXCEPTION 'PLAN_QUOTA_EXCEEDED';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_quota_branches ON public.branches;
CREATE TRIGGER trg_quota_branches BEFORE INSERT ON public.branches FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_plan_quotas();
DROP TRIGGER IF EXISTS trg_quota_products ON public.products;
CREATE TRIGGER trg_quota_products BEFORE INSERT ON public.products FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_plan_quotas();
DROP TRIGGER IF EXISTS trg_quota_staff ON public.staff_members;
CREATE TRIGGER trg_quota_staff BEFORE INSERT ON public.staff_members FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_plan_quotas();

-- Protect closed shifts and historical stock_movements from non-admin modification
CREATE OR REPLACE FUNCTION public.protect_closed_shift_rows()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF coalesce(auth.role(), '') = 'service_role'
     OR (current_user IN ('postgres', 'supabase_admin') AND coalesce(auth.role(), '') = '')
     OR (SELECT private.is_super_admin()) THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'closed' THEN
    RAISE EXCEPTION 'FISCAL_RECORD_IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_closed_shifts ON public.shifts;
CREATE TRIGGER trg_protect_closed_shifts
  BEFORE UPDATE ON public.shifts
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_closed_shift_rows();

CREATE OR REPLACE FUNCTION public.protect_stock_movement_rows()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF coalesce(auth.role(), '') = 'service_role'
     OR (current_user IN ('postgres', 'supabase_admin') AND coalesce(auth.role(), '') = '')
     OR (SELECT private.is_super_admin()) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'FISCAL_RECORD_IMMUTABLE';
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_stock_movements ON public.stock_movements;
CREATE TRIGGER trg_protect_stock_movements
  BEFORE UPDATE ON public.stock_movements
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_stock_movement_rows();

-- Cross-tenant foreign key isolation guard (blocks Tenant A referencing Tenant B's UUIDs)
CREATE OR REPLACE FUNCTION public.enforce_same_tenant_fk()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row jsonb := to_jsonb(NEW);
  v_tid uuid := (v_row ->> 'tenant_id')::uuid;
  v_fk uuid;
BEGIN
  IF v_tid IS NULL THEN
    RETURN NEW;
  END IF;

  IF v_row ? 'branch_id' AND nullif(v_row ->> 'branch_id', '') IS NOT NULL THEN
    v_fk := (v_row ->> 'branch_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.branches WHERE id = v_fk AND tenant_id = v_tid) THEN
      RAISE EXCEPTION 'INVALID_BRANCH_FOR_TENANT';
    END IF;
  END IF;

  IF v_row ? 'category_id' AND nullif(v_row ->> 'category_id', '') IS NOT NULL THEN
    v_fk := (v_row ->> 'category_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.categories WHERE id = v_fk AND tenant_id = v_tid) THEN
      RAISE EXCEPTION 'CROSS_TENANT_REFERENCE_BLOCKED';
    END IF;
  END IF;

  IF v_row ? 'product_id' AND nullif(v_row ->> 'product_id', '') IS NOT NULL THEN
    v_fk := (v_row ->> 'product_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_fk AND tenant_id = v_tid) THEN
      RAISE EXCEPTION 'CROSS_TENANT_REFERENCE_BLOCKED';
    END IF;
  END IF;

  IF v_row ? 'material_id' AND nullif(v_row ->> 'material_id', '') IS NOT NULL THEN
    v_fk := (v_row ->> 'material_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.raw_materials WHERE id = v_fk AND tenant_id = v_tid) THEN
      RAISE EXCEPTION 'CROSS_TENANT_REFERENCE_BLOCKED';
    END IF;
  END IF;

  IF v_row ? 'supplier_id' AND nullif(v_row ->> 'supplier_id', '') IS NOT NULL THEN
    v_fk := (v_row ->> 'supplier_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.suppliers WHERE id = v_fk AND tenant_id = v_tid) THEN
      RAISE EXCEPTION 'CROSS_TENANT_REFERENCE_BLOCKED';
    END IF;
  END IF;

  IF v_row ? 'order_id' AND nullif(v_row ->> 'order_id', '') IS NOT NULL THEN
    v_fk := (v_row ->> 'order_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.orders WHERE id = v_fk AND tenant_id = v_tid) THEN
      RAISE EXCEPTION 'CROSS_TENANT_REFERENCE_BLOCKED';
    END IF;
  END IF;

  IF v_row ? 'original_order_id' AND nullif(v_row ->> 'original_order_id', '') IS NOT NULL THEN
    v_fk := (v_row ->> 'original_order_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.orders WHERE id = v_fk AND tenant_id = v_tid) THEN
      RAISE EXCEPTION 'CROSS_TENANT_REFERENCE_BLOCKED';
    END IF;
  END IF;

  IF v_row ? 'qr_order_id' AND nullif(v_row ->> 'qr_order_id', '') IS NOT NULL THEN
    v_fk := (v_row ->> 'qr_order_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.qr_pending_orders WHERE id = v_fk AND tenant_id = v_tid) THEN
      RAISE EXCEPTION 'CROSS_TENANT_REFERENCE_BLOCKED';
    END IF;
  END IF;

  IF v_row ? 'settled_order_id' AND nullif(v_row ->> 'settled_order_id', '') IS NOT NULL THEN
    v_fk := (v_row ->> 'settled_order_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.orders WHERE id = v_fk AND tenant_id = v_tid) THEN
      RAISE EXCEPTION 'CROSS_TENANT_REFERENCE_BLOCKED';
    END IF;
  END IF;

  IF v_row ? 'customer_id' AND nullif(v_row ->> 'customer_id', '') IS NOT NULL THEN
    v_fk := (v_row ->> 'customer_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.customers WHERE id = v_fk AND tenant_id = v_tid) THEN
      RAISE EXCEPTION 'CROSS_TENANT_REFERENCE_BLOCKED';
    END IF;
  END IF;

  IF v_row ? 'converted_order_id' AND nullif(v_row ->> 'converted_order_id', '') IS NOT NULL THEN
    v_fk := (v_row ->> 'converted_order_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.orders WHERE id = v_fk AND tenant_id = v_tid) THEN
      RAISE EXCEPTION 'CROSS_TENANT_REFERENCE_BLOCKED';
    END IF;
  END IF;

  IF v_row ? 'converted_pre_order_id' AND nullif(v_row ->> 'converted_pre_order_id', '') IS NOT NULL THEN
    v_fk := (v_row ->> 'converted_pre_order_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.pre_orders WHERE id = v_fk AND tenant_id = v_tid) THEN
      RAISE EXCEPTION 'CROSS_TENANT_REFERENCE_BLOCKED';
    END IF;
  END IF;

  IF v_row ? 'from_branch_id' AND nullif(v_row ->> 'from_branch_id', '') IS NOT NULL THEN
    v_fk := (v_row ->> 'from_branch_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.branches WHERE id = v_fk AND tenant_id = v_tid) THEN
      RAISE EXCEPTION 'INVALID_BRANCH_FOR_TENANT';
    END IF;
  END IF;

  IF v_row ? 'to_branch_id' AND nullif(v_row ->> 'to_branch_id', '') IS NOT NULL THEN
    v_fk := (v_row ->> 'to_branch_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.branches WHERE id = v_fk AND tenant_id = v_tid) THEN
      RAISE EXCEPTION 'INVALID_BRANCH_FOR_TENANT';
    END IF;
  END IF;

  IF v_row ? 'staff_id' AND nullif(v_row ->> 'staff_id', '') IS NOT NULL THEN
    v_fk := (v_row ->> 'staff_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.staff_members WHERE id = v_fk AND tenant_id = v_tid) THEN
      RAISE EXCEPTION 'CROSS_TENANT_REFERENCE_BLOCKED';
    END IF;
  END IF;

  IF v_row ? 'linked_expense_id' AND nullif(v_row ->> 'linked_expense_id', '') IS NOT NULL THEN
    v_fk := (v_row ->> 'linked_expense_id')::uuid;
    IF NOT EXISTS (SELECT 1 FROM public.expenses WHERE id = v_fk AND tenant_id = v_tid) THEN
      RAISE EXCEPTION 'CROSS_TENANT_REFERENCE_BLOCKED';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DO $$
DECLARE
  fk_tbl text;
  fk_tables text[] := ARRAY[
    'products', 'raw_materials', 'product_recipes', 'stock_movements',
    'shifts', 'orders', 'credit_notes', 'kds_tickets', 'table_tabs', 'purchases', 'expenses',
    'production_batches', 'pre_orders', 'quotations', 'delivery_routes',
    'stocktakes', 'stock_transfers', 'staff_payroll_entries', 'tray_custodies', 'daily_closings', 'staff_attendance', 'feedbacks'
  ];
BEGIN
  FOREACH fk_tbl IN ARRAY fk_tables LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_same_tenant_fk ON public.%I', fk_tbl);
    EXECUTE format(
      'CREATE TRIGGER trg_same_tenant_fk BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_fk()',
      fk_tbl
    );
  END LOOP;
END $$;

-- staff_members: tenant isolated + strict anti-privilege escalation for managers
DROP POLICY IF EXISTS staff_select_tenant ON public.staff_members;
CREATE POLICY staff_select_tenant ON public.staff_members
  FOR SELECT TO authenticated
  USING (tenant_id IN (SELECT private.get_user_tenant_ids()) OR (SELECT private.is_super_admin()));

DROP POLICY IF EXISTS staff_insert_rbac ON public.staff_members;
CREATE POLICY staff_insert_rbac ON public.staff_members
  FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT private.is_super_admin())
    OR (
      tenant_id IN (SELECT private.get_user_tenant_ids())
      AND (
        (SELECT private.get_user_role_for_tenant(tenant_id)) = 'owner'
        OR (
          (SELECT private.get_user_role_for_tenant(tenant_id)) = 'manager' AND role = 'cashier' AND auth_user_id IS NULL
          AND (SELECT private.get_user_can_manage_staff(tenant_id))
        )
      )
    )
  );

DROP POLICY IF EXISTS staff_update_rbac ON public.staff_members;
CREATE POLICY staff_update_rbac ON public.staff_members
  FOR UPDATE TO authenticated
  USING (
    (SELECT private.is_super_admin())
    OR (
      tenant_id IN (SELECT private.get_user_tenant_ids())
      AND (
        (SELECT private.get_user_role_for_tenant(tenant_id)) = 'owner'
        OR (
          (SELECT private.get_user_role_for_tenant(tenant_id)) = 'manager' AND role = 'cashier' AND auth_user_id IS NULL
          AND (SELECT private.get_user_can_manage_staff(tenant_id))
        )
      )
    )
  )
  WITH CHECK (
    (SELECT private.is_super_admin())
    OR (
      tenant_id IN (SELECT private.get_user_tenant_ids())
      AND (
        (SELECT private.get_user_role_for_tenant(tenant_id)) = 'owner'
        OR (
          (SELECT private.get_user_role_for_tenant(tenant_id)) = 'manager' AND role = 'cashier' AND auth_user_id IS NULL
          AND (SELECT private.get_user_can_manage_staff(tenant_id))
        )
      )
    )
  );

DROP POLICY IF EXISTS staff_delete_rbac ON public.staff_members;
CREATE POLICY staff_delete_rbac ON public.staff_members
  FOR DELETE TO authenticated
  USING (
    (SELECT private.is_super_admin())
    OR (
      tenant_id IN (SELECT private.get_user_tenant_ids())
      AND (
        (SELECT private.get_user_role_for_tenant(tenant_id)) = 'owner'
        OR (
          (SELECT private.get_user_role_for_tenant(tenant_id)) = 'manager' AND role = 'cashier' AND auth_user_id IS NULL
          AND (SELECT private.get_user_can_manage_staff(tenant_id))
        )
      )
    )
  );

-- Helper macro via explicit policies for all tenant-scoped tables (with RBAC & active subscription checks)
DO $$
DECLARE
  tbl text;
  perm_expr text;
  del_perm_expr text;
  tenant_tables text[] := ARRAY[
    'branches', 'categories', 'products', 'raw_materials', 'inventory_batches', 'product_recipes',
    'stock_movements', 'shifts', 'orders', 'credit_notes', 'qr_pending_orders',
    'kds_tickets', 'waiter_calls', 'table_tabs', 'coupons', 'customers', 'customer_payments', 'suppliers',
    'purchases', 'expenses', 'waste_logs', 'production_batches', 'pre_orders', 'quotations', 'delivery_routes',
    'stocktakes', 'stock_transfers', 'staff_payroll_entries', 'tray_custodies', 'daily_closings', 'staff_attendance', 'feedbacks'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', tbl || '_select_tenant', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (tenant_id IN (SELECT private.get_user_tenant_ids()) OR (SELECT private.is_super_admin()))',
      tbl || '_select_tenant', tbl
    );

    -- Determine granular RBAC write expression per table
    perm_expr := CASE
      WHEN tbl = 'branches' THEN '(SELECT private.get_user_role_for_tenant(tenant_id)) = ''owner'''
      WHEN tbl IN ('categories', 'products', 'raw_materials', 'product_recipes', 'coupons') THEN
        '(SELECT private.has_user_permission(tenant_id, ''canManageCatalog'')) OR (SELECT private.has_user_permission(tenant_id, ''canManagePurchases'')) OR (SELECT private.has_user_permission(tenant_id, ''canSell''))'
      WHEN tbl = 'inventory_batches' THEN
        '(SELECT private.has_user_permission(tenant_id, ''canManageCatalog'')) OR (SELECT private.has_user_permission(tenant_id, ''canManagePurchases''))'
      WHEN tbl IN ('purchases', 'suppliers') THEN
        '(SELECT private.has_user_permission(tenant_id, ''canManagePurchases''))'
      WHEN tbl = 'expenses' THEN
        '(SELECT private.has_user_permission(tenant_id, ''canManageExpenses''))'
      WHEN tbl = 'waste_logs' THEN
        '(SELECT private.has_user_permission(tenant_id, ''canManageExpenses'')) OR (SELECT private.has_user_permission(tenant_id, ''canManageCatalog'')) OR (SELECT private.has_user_permission(tenant_id, ''canManagePurchases''))'
      WHEN tbl = 'production_batches' THEN
        '(SELECT private.has_user_permission(tenant_id, ''canManageCatalog'')) OR (SELECT private.has_user_permission(tenant_id, ''canManagePurchases'')) OR (SELECT private.has_user_permission(tenant_id, ''canViewKds''))'
      WHEN tbl IN ('pre_orders', 'quotations', 'delivery_routes', 'tray_custodies') THEN
        '(SELECT private.has_user_permission(tenant_id, ''canSell'')) OR (SELECT private.has_user_permission(tenant_id, ''canManageCatalog'')) OR (SELECT private.has_user_permission(tenant_id, ''canManageShift''))'
      WHEN tbl IN ('stocktakes', 'stock_transfers') THEN
        '(SELECT private.has_user_permission(tenant_id, ''canManageCatalog'')) OR (SELECT private.has_user_permission(tenant_id, ''canManagePurchases''))'
      WHEN tbl = 'staff_payroll_entries' THEN
        '(SELECT private.has_user_permission(tenant_id, ''canManageExpenses'')) OR (SELECT private.get_user_role_for_tenant(tenant_id)) IN (''owner'', ''manager'')'
      WHEN tbl = 'staff_attendance' THEN
        '(SELECT private.has_user_permission(tenant_id, ''canSell'')) OR (SELECT private.has_user_permission(tenant_id, ''canManageShift'')) OR (SELECT private.has_user_permission(tenant_id, ''canManageExpenses''))'
      WHEN tbl IN ('shifts', 'daily_closings') THEN
        '(SELECT private.has_user_permission(tenant_id, ''canManageShift''))'
      WHEN tbl = 'orders' THEN
        '(SELECT private.has_user_permission(tenant_id, ''canSell''))'
      WHEN tbl = 'table_tabs' THEN
        '(SELECT private.has_user_permission(tenant_id, ''canSell''))'
      WHEN tbl = 'credit_notes' THEN
        '(SELECT private.has_user_permission(tenant_id, ''canRefund''))'
      WHEN tbl = 'customer_payments' THEN
        '(SELECT private.has_user_permission(tenant_id, ''canSellCredit''))'
      WHEN tbl = 'stock_movements' THEN
        '(SELECT private.has_user_permission(tenant_id, ''canSell'')) OR (SELECT private.has_user_permission(tenant_id, ''canManageCatalog'')) OR (SELECT private.has_user_permission(tenant_id, ''canManagePurchases'')) OR (SELECT private.has_user_permission(tenant_id, ''canRefund''))'
      ELSE 'true'
    END;

    -- Stricter catalog/material write & delete check: non-stock-delta writes require canManageCatalog (except raw_materials/coupons updated inside process_pos_sale/process_credit_note SECURITY INVOKER)
    del_perm_expr := CASE
      WHEN tbl IN ('categories', 'products', 'raw_materials', 'product_recipes', 'coupons', 'feedbacks') THEN
        '(SELECT private.has_user_permission(tenant_id, ''canManageCatalog''))'
      WHEN tbl = 'inventory_batches' THEN
        '(SELECT private.has_user_permission(tenant_id, ''canManageCatalog'')) OR (SELECT private.has_user_permission(tenant_id, ''canManagePurchases''))'
      WHEN tbl IN ('purchases', 'suppliers') THEN
        '(SELECT private.has_user_permission(tenant_id, ''canManagePurchases''))'
      WHEN tbl = 'expenses' THEN
        '(SELECT private.has_user_permission(tenant_id, ''canManageExpenses''))'
      WHEN tbl = 'waste_logs' THEN
        '(SELECT private.has_user_permission(tenant_id, ''canManageExpenses'')) OR (SELECT private.has_user_permission(tenant_id, ''canManageCatalog'')) OR (SELECT private.has_user_permission(tenant_id, ''canManagePurchases''))'
      WHEN tbl = 'production_batches' THEN
        '(SELECT private.has_user_permission(tenant_id, ''canManageCatalog'')) OR (SELECT private.has_user_permission(tenant_id, ''canManagePurchases'')) OR (SELECT private.has_user_permission(tenant_id, ''canViewKds''))'
      WHEN tbl IN ('pre_orders', 'quotations', 'delivery_routes', 'tray_custodies') THEN
        '(SELECT private.has_user_permission(tenant_id, ''canManageCatalog'')) OR (SELECT private.has_user_permission(tenant_id, ''canManageShift''))'
      WHEN tbl IN ('stocktakes', 'stock_transfers') THEN
        '(SELECT private.has_user_permission(tenant_id, ''canManageCatalog'')) OR (SELECT private.has_user_permission(tenant_id, ''canManagePurchases''))'
      WHEN tbl IN ('staff_payroll_entries', 'staff_attendance') THEN
        '(SELECT private.get_user_role_for_tenant(tenant_id)) IN (''owner'', ''manager'')'
      WHEN tbl = 'table_tabs' THEN
        '(SELECT private.has_user_permission(tenant_id, ''canManageShift'')) OR (SELECT private.has_user_permission(tenant_id, ''canManageCatalog''))'
      WHEN tbl = 'customer_payments' THEN
        '(SELECT private.get_user_role_for_tenant(tenant_id)) IN (''owner'', ''manager'')'
      ELSE 'true'
    END;

    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', tbl || '_insert_tenant', tbl);
    IF tbl = 'branches' THEN
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK ((SELECT private.is_super_admin()) OR (tenant_id IN (SELECT private.get_user_tenant_ids()) AND (SELECT private.is_tenant_subscription_active(tenant_id)) AND (SELECT private.get_user_role_for_tenant(tenant_id)) = ''owner''))',
        tbl || '_insert_tenant', tbl
      );
    ELSIF tbl IN ('categories', 'products', 'product_recipes', 'coupons') THEN
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK ((SELECT private.is_super_admin()) OR (tenant_id IN (SELECT private.get_user_tenant_ids()) AND (SELECT private.is_tenant_subscription_active(tenant_id)) AND (SELECT private.has_user_permission(tenant_id, ''canManageCatalog''))))',
        tbl || '_insert_tenant', tbl
      );
    ELSIF tbl IN ('orders', 'credit_notes') THEN
      -- C-03: Block direct PostgREST INSERT on fiscal tables; all sales & returns MUST go through atomic process_pos_sale / process_credit_note RPCs
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK ((SELECT private.is_super_admin()) OR (tenant_id IN (SELECT private.get_user_tenant_ids()) AND (SELECT private.is_tenant_subscription_active(tenant_id)) AND (%s) AND (SELECT pg_catalog.current_setting(''nuzum.allow_fiscal_insert'', true)) = tenant_id::text))',
        tbl || '_insert_tenant', tbl, perm_expr
      );
    ELSE
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK ((SELECT private.is_super_admin()) OR (tenant_id IN (SELECT private.get_user_tenant_ids()) AND (SELECT private.is_tenant_subscription_active(tenant_id)) AND (%s)))',
        tbl || '_insert_tenant', tbl, perm_expr
      );
    END IF;

    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', tbl || '_update_tenant', tbl);
    IF tbl = 'branches' THEN
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING ((SELECT private.is_super_admin()) OR (tenant_id IN (SELECT private.get_user_tenant_ids()) AND (SELECT private.is_tenant_subscription_active(tenant_id)) AND (SELECT private.get_user_role_for_tenant(tenant_id)) = ''owner'')) WITH CHECK ((SELECT private.is_super_admin()) OR (tenant_id IN (SELECT private.get_user_tenant_ids()) AND (SELECT private.is_tenant_subscription_active(tenant_id)) AND (SELECT private.get_user_role_for_tenant(tenant_id)) = ''owner''))',
        tbl || '_update_tenant', tbl
      );
    ELSIF tbl IN ('categories', 'products', 'product_recipes') THEN
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING ((SELECT private.is_super_admin()) OR (tenant_id IN (SELECT private.get_user_tenant_ids()) AND (SELECT private.is_tenant_subscription_active(tenant_id)) AND (SELECT private.has_user_permission(tenant_id, ''canManageCatalog'')))) WITH CHECK ((SELECT private.is_super_admin()) OR (tenant_id IN (SELECT private.get_user_tenant_ids()) AND (SELECT private.is_tenant_subscription_active(tenant_id)) AND (SELECT private.has_user_permission(tenant_id, ''canManageCatalog''))))',
        tbl || '_update_tenant', tbl
      );
    ELSIF tbl = 'customer_payments' THEN
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING ((SELECT private.is_super_admin()) OR (tenant_id IN (SELECT private.get_user_tenant_ids()) AND (SELECT private.is_tenant_subscription_active(tenant_id)) AND (SELECT private.get_user_role_for_tenant(tenant_id)) IN (''owner'', ''manager''))) WITH CHECK ((SELECT private.is_super_admin()) OR (tenant_id IN (SELECT private.get_user_tenant_ids()) AND (SELECT private.is_tenant_subscription_active(tenant_id)) AND (SELECT private.get_user_role_for_tenant(tenant_id)) IN (''owner'', ''manager'')))',
        tbl || '_update_tenant', tbl
      );
    ELSE
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING ((SELECT private.is_super_admin()) OR (tenant_id IN (SELECT private.get_user_tenant_ids()) AND (SELECT private.is_tenant_subscription_active(tenant_id)) AND (%s))) WITH CHECK ((SELECT private.is_super_admin()) OR (tenant_id IN (SELECT private.get_user_tenant_ids()) AND (SELECT private.is_tenant_subscription_active(tenant_id)) AND (%s)))',
        tbl || '_update_tenant', tbl, perm_expr, perm_expr
      );
    END IF;

    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', tbl || '_delete_tenant', tbl);
    IF tbl IN ('orders', 'credit_notes', 'branches', 'shifts', 'stock_movements') THEN
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING ((SELECT private.is_super_admin()))',
        tbl || '_delete_tenant', tbl
      );
    ELSIF tbl = 'daily_closings' THEN
      -- Closings are the audit trail of each day: reopened, never deleted
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING ((SELECT private.is_super_admin()))',
        tbl || '_delete_tenant', tbl
      );
    ELSE
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING ((SELECT private.is_super_admin()) OR (tenant_id IN (SELECT private.get_user_tenant_ids()) AND (SELECT private.is_tenant_subscription_active(tenant_id)) AND (%s)))',
        tbl || '_delete_tenant', tbl, del_perm_expr
      );
    END IF;
  END LOOP;
END $$;

-- A closed day can be changed or reopened by the owner only. Other writes are ignored rather than
-- rejected, so a second device that closed the same day offline does not get stuck retrying.
CREATE OR REPLACE FUNCTION public.protect_daily_closing()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF OLD.status = 'closed'
     AND coalesce(auth.role(), '') <> 'service_role'
     AND NOT (SELECT private.is_super_admin())
     AND coalesce((SELECT private.get_user_role_for_tenant(OLD.tenant_id)), '') <> 'owner' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_protect_daily_closing ON public.daily_closings;
CREATE TRIGGER trg_protect_daily_closing BEFORE UPDATE ON public.daily_closings
  FOR EACH ROW EXECUTE FUNCTION public.protect_daily_closing();

-- Protect fiscal columns on orders & credit_notes against post-sale tampering (allow owner ZATCA reporting metadata updates only)
CREATE OR REPLACE FUNCTION public.protect_order_fiscal_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF coalesce(auth.role(), '') = 'service_role'
     OR (current_user IN ('postgres', 'supabase_admin') AND coalesce(auth.role(), '') = '')
     OR (SELECT private.is_super_admin()) THEN
    RETURN NEW;
  END IF;

  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
    OR NEW.shift_id IS DISTINCT FROM OLD.shift_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.invoice_number IS DISTINCT FROM OLD.invoice_number
    OR NEW.items IS DISTINCT FROM OLD.items
    OR NEW.subtotal IS DISTINCT FROM OLD.subtotal
    OR NEW.discount_amount IS DISTINCT FROM OLD.discount_amount
    OR NEW.coupon_code IS DISTINCT FROM OLD.coupon_code
    OR NEW.loyalty_points_redeemed IS DISTINCT FROM OLD.loyalty_points_redeemed
    OR NEW.vat_amount IS DISTINCT FROM OLD.vat_amount
    OR NEW.vat_mode IS DISTINCT FROM OLD.vat_mode
    OR NEW.total IS DISTINCT FROM OLD.total
    OR NEW.total_cost IS DISTINCT FROM OLD.total_cost
    OR NEW.payment_method IS DISTINCT FROM OLD.payment_method
    OR NEW.cash_paid IS DISTINCT FROM OLD.cash_paid
    OR NEW.card_paid IS DISTINCT FROM OLD.card_paid
    OR NEW.cash_received IS DISTINCT FROM OLD.cash_received
    OR NEW.cash_change IS DISTINCT FROM OLD.cash_change
    OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
    OR NEW.credit_amount IS DISTINCT FROM OLD.credit_amount
    OR NEW.due_date IS DISTINCT FROM OLD.due_date
    OR NEW.pricing_tier IS DISTINCT FROM OLD.pricing_tier
    OR NEW.sale_info IS DISTINCT FROM OLD.sale_info
    OR NEW.cashier_staff_id IS DISTINCT FROM OLD.cashier_staff_id
  THEN
    RAISE EXCEPTION 'FISCAL_RECORD_IMMUTABLE';
  END IF;

  -- Freeze cryptographic ZATCA stamp once recorded; only owners may update ZATCA reporting fields
  IF OLD.zatca_hash IS NOT NULL AND (
    NEW.zatca_icv IS DISTINCT FROM OLD.zatca_icv
    OR NEW.zatca_uuid IS DISTINCT FROM OLD.zatca_uuid
    OR NEW.zatca_pih IS DISTINCT FROM OLD.zatca_pih
    OR NEW.zatca_hash IS DISTINCT FROM OLD.zatca_hash
    OR NEW.zatca_xml IS DISTINCT FROM OLD.zatca_xml
  ) THEN
    RAISE EXCEPTION 'FISCAL_RECORD_IMMUTABLE';
  END IF;

  IF (
    NEW.zatca_icv IS DISTINCT FROM OLD.zatca_icv
    OR NEW.zatca_uuid IS DISTINCT FROM OLD.zatca_uuid
    OR NEW.zatca_pih IS DISTINCT FROM OLD.zatca_pih
    OR NEW.zatca_hash IS DISTINCT FROM OLD.zatca_hash
    OR NEW.zatca_xml IS DISTINCT FROM OLD.zatca_xml
    OR NEW.zatca_status IS DISTINCT FROM OLD.zatca_status
  ) AND (SELECT private.get_user_role_for_tenant(OLD.tenant_id)) <> 'owner' THEN
    RAISE EXCEPTION 'FISCAL_RECORD_IMMUTABLE';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_orders_fiscal ON public.orders;
CREATE TRIGGER trg_protect_orders_fiscal
  BEFORE UPDATE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_order_fiscal_columns();

CREATE OR REPLACE FUNCTION public.protect_credit_note_fiscal_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF coalesce(auth.role(), '') = 'service_role'
     OR (current_user IN ('postgres', 'supabase_admin') AND coalesce(auth.role(), '') = '')
     OR (SELECT private.is_super_admin()) THEN
    RETURN NEW;
  END IF;

  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
    OR NEW.shift_id IS DISTINCT FROM OLD.shift_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.credit_note_number IS DISTINCT FROM OLD.credit_note_number
    OR NEW.original_order_id IS DISTINCT FROM OLD.original_order_id
    OR NEW.reason IS DISTINCT FROM OLD.reason
    OR NEW.restock_bom IS DISTINCT FROM OLD.restock_bom
    OR NEW.items IS DISTINCT FROM OLD.items
    OR NEW.subtotal IS DISTINCT FROM OLD.subtotal
    OR NEW.discount_share IS DISTINCT FROM OLD.discount_share
    OR NEW.vat_amount IS DISTINCT FROM OLD.vat_amount
    OR NEW.total IS DISTINCT FROM OLD.total
    OR NEW.total_cost IS DISTINCT FROM OLD.total_cost
    OR NEW.refund_method IS DISTINCT FROM OLD.refund_method
  THEN
    RAISE EXCEPTION 'FISCAL_RECORD_IMMUTABLE';
  END IF;

  IF OLD.zatca_hash IS NOT NULL AND (
    NEW.zatca_icv IS DISTINCT FROM OLD.zatca_icv
    OR NEW.zatca_uuid IS DISTINCT FROM OLD.zatca_uuid
    OR NEW.zatca_pih IS DISTINCT FROM OLD.zatca_pih
    OR NEW.zatca_hash IS DISTINCT FROM OLD.zatca_hash
    OR NEW.zatca_xml IS DISTINCT FROM OLD.zatca_xml
  ) THEN
    RAISE EXCEPTION 'FISCAL_RECORD_IMMUTABLE';
  END IF;

  IF (
    NEW.zatca_icv IS DISTINCT FROM OLD.zatca_icv
    OR NEW.zatca_uuid IS DISTINCT FROM OLD.zatca_uuid
    OR NEW.zatca_pih IS DISTINCT FROM OLD.zatca_pih
    OR NEW.zatca_hash IS DISTINCT FROM OLD.zatca_hash
    OR NEW.zatca_xml IS DISTINCT FROM OLD.zatca_xml
    OR NEW.zatca_status IS DISTINCT FROM OLD.zatca_status
  ) AND (SELECT private.get_user_role_for_tenant(OLD.tenant_id)) <> 'owner' THEN
    RAISE EXCEPTION 'FISCAL_RECORD_IMMUTABLE';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_credit_notes_fiscal ON public.credit_notes;
CREATE TRIGGER trg_protect_credit_notes_fiscal
  BEFORE UPDATE ON public.credit_notes
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_credit_note_fiscal_columns();

-- audit_logs: super_admin sees all; tenant owners/managers see their tenant logs
DROP POLICY IF EXISTS audit_logs_select_scoped ON public.audit_logs;
CREATE POLICY audit_logs_select_scoped ON public.audit_logs
  FOR SELECT TO authenticated
  USING (
    (SELECT private.is_super_admin())
    OR (
      tenant_id IS NOT NULL
      AND tenant_id IN (SELECT private.get_user_tenant_ids())
      AND (SELECT private.get_user_role_for_tenant(tenant_id)) IN ('owner', 'manager')
    )
  );
DROP POLICY IF EXISTS audit_logs_insert_scoped ON public.audit_logs;
CREATE POLICY audit_logs_insert_scoped ON public.audit_logs
  FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT private.is_super_admin())
    OR (tenant_id IS NOT NULL AND tenant_id IN (SELECT private.get_user_tenant_ids()))
  );

-- public_order_status: tenant-scoped for authenticated members; anonymous customers read ONLY their own UUID via get_public_order_status RPC
DROP POLICY IF EXISTS public_order_status_select_recent ON public.public_order_status;
CREATE POLICY public_order_status_select_recent ON public.public_order_status
  FOR SELECT TO authenticated
  USING (tenant_id IN (SELECT private.get_user_tenant_ids()) OR (SELECT private.is_super_admin()));
DROP POLICY IF EXISTS public_order_status_write_auth ON public.public_order_status;
DROP POLICY IF EXISTS public_order_status_insert_auth ON public.public_order_status;
CREATE POLICY public_order_status_insert_auth ON public.public_order_status
  FOR INSERT TO authenticated
  WITH CHECK (tenant_id IN (SELECT private.get_user_tenant_ids()) OR (SELECT private.is_super_admin()));
DROP POLICY IF EXISTS public_order_status_update_auth ON public.public_order_status;
CREATE POLICY public_order_status_update_auth ON public.public_order_status
  FOR UPDATE TO authenticated
  USING (tenant_id IN (SELECT private.get_user_tenant_ids()) OR (SELECT private.is_super_admin()))
  WITH CHECK (tenant_id IN (SELECT private.get_user_tenant_ids()) OR (SELECT private.is_super_admin()));
DROP POLICY IF EXISTS public_order_status_delete_auth ON public.public_order_status;
CREATE POLICY public_order_status_delete_auth ON public.public_order_status
  FOR DELETE TO authenticated
  USING (tenant_id IN (SELECT private.get_user_tenant_ids()) OR (SELECT private.is_super_admin()));

-- UTF-8 percent-encoding helper matching JS encodeURIComponent for cart_key parity (L-05)
CREATE OR REPLACE FUNCTION private.uri_encode_component(p_text text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_bytes bytea;
  v_len integer;
  v_i integer;
  v_b integer;
  v_out text := '';
BEGIN
  IF p_text IS NULL OR p_text = '' THEN
    RETURN '';
  END IF;
  v_bytes := pg_catalog.convert_to(p_text, 'UTF8');
  v_len := pg_catalog.octet_length(v_bytes);
  FOR v_i IN 0 .. (v_len - 1) LOOP
    v_b := pg_catalog.get_byte(v_bytes, v_i);
    IF (v_b BETWEEN 48 AND 57) OR (v_b BETWEEN 65 AND 90) OR (v_b BETWEEN 97 AND 122)
       OR v_b IN (45, 95, 46, 33, 126, 42, 39, 40, 41) THEN
      v_out := v_out || pg_catalog.chr(v_b);
    ELSE
      v_out := v_out || '%' || upper(lpad(pg_catalog.to_hex(v_b), 2, '0'));
    END IF;
  END LOOP;
  RETURN v_out;
END;
$$;

-- Rate-limiting bucket table for public anonymous RPCs (C-02 / C-10 enumeration defense)
CREATE TABLE IF NOT EXISTS private.public_rpc_rate_limits (
  bucket_key text PRIMARY KEY,
  hits integer NOT NULL DEFAULT 0,
  window_started_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION private.check_public_rate_limit(
  p_bucket text,
  p_limit integer,
  p_window_sec integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row private.public_rpc_rate_limits%ROWTYPE;
BEGIN
  IF p_bucket IS NULL OR trim(p_bucket) = '' OR p_limit <= 0 OR p_window_sec <= 0 THEN
    RETURN true;
  END IF;

  INSERT INTO private.public_rpc_rate_limits (bucket_key, hits, window_started_at)
  VALUES (p_bucket, 0, now())
  ON CONFLICT (bucket_key) DO NOTHING;

  SELECT * INTO v_row
  FROM private.public_rpc_rate_limits
  WHERE bucket_key = p_bucket
  FOR UPDATE;

  IF v_row.window_started_at < now() - make_interval(secs => p_window_sec) THEN
    UPDATE private.public_rpc_rate_limits
    SET hits = 1, window_started_at = now()
    WHERE bucket_key = p_bucket;
    RETURN true;
  END IF;

  IF v_row.hits >= p_limit THEN
    RETURN false;
  END IF;

  UPDATE private.public_rpc_rate_limits
  SET hits = hits + 1
  WHERE bucket_key = p_bucket;
  RETURN true;
END;
$$;

-- Opportunistic TTL cleanup for ephemeral status & rate-limit tables (L-01, Free-tier safe without pg_cron)
CREATE OR REPLACE FUNCTION private.cleanup_ephemeral_tables()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  DELETE FROM public.public_order_status
  WHERE updated_at < now() - interval '7 days';

  DELETE FROM private.public_rpc_rate_limits
  WHERE window_started_at < now() - interval '24 hours';

  IF to_regclass('private.pin_verify_attempts') IS NOT NULL THEN
    DELETE FROM private.pin_verify_attempts
    WHERE updated_at < now() - interval '24 hours'
      AND (locked_until IS NULL OR locked_until < now());
  END IF;

  IF to_regclass('private.password_reset_attempts') IS NOT NULL THEN
    DELETE FROM private.password_reset_attempts
    WHERE updated_at < now() - interval '24 hours'
      AND (locked_until IS NULL OR locked_until < now());
  END IF;
END;
$$;

-- Zero-PII health ping RPC for client health checks & Cloudflare Keep-Alive Worker
CREATE OR REPLACE FUNCTION public.ping_health()
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  BEGIN
    PERFORM private.cleanup_ephemeral_tables();
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN true;
END;
$$;
GRANT EXECUTE ON FUNCTION public.ping_health() TO anon, authenticated;

-- ============================================================================
-- 7. ATOMIC RPC FUNCTIONS & PUBLIC QR MENU GATEWAY
-- ============================================================================

-- 7A. Public Menu Bundle (returns ONLY non-sensitive menu data for active restaurants)
CREATE OR REPLACE FUNCTION public.get_public_menu_bundle(p_slug text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant public.tenants%ROWTYPE;
  v_branches jsonb;
  v_categories jsonb;
  v_products jsonb;
  v_coupons jsonb;
  v_effective_status text;
  v_wallet_enabled boolean := false;
  v_qr_menu_enabled boolean := true;
  v_coupons_enabled boolean := false;
BEGIN
  SELECT * INTO v_tenant
  FROM public.tenants
  WHERE lower(slug) = lower(trim(p_slug))
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_effective_status := CASE
    WHEN v_tenant.subscription_status = 'suspended' THEN 'suspended'
    WHEN v_tenant.subscription_status = 'expired' OR v_tenant.expires_at < current_date THEN 'expired'
    ELSE v_tenant.subscription_status
  END;

  SELECT
    coalesce((v_tenant.feature_overrides ->> 'walletPass')::boolean, (pm.features ->> 'walletPass')::boolean, false),
    coalesce((v_tenant.feature_overrides ->> 'qrMenu')::boolean, (pm.features ->> 'qrMenu')::boolean, true),
    coalesce((v_tenant.feature_overrides ->> 'couponsLoyalty')::boolean, (pm.features ->> 'couponsLoyalty')::boolean, false)
  INTO v_wallet_enabled, v_qr_menu_enabled, v_coupons_enabled
  FROM public.plan_matrix pm
  WHERE pm.plan_id = v_tenant.plan_id
  LIMIT 1;
  v_wallet_enabled := coalesce(v_wallet_enabled, false);
  v_qr_menu_enabled := coalesce(v_qr_menu_enabled, true);
  v_coupons_enabled := coalesce(v_coupons_enabled, false);

  IF NOT v_qr_menu_enabled THEN
    RETURN NULL;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', b.id, 'name', b.name, 'active', b.active
  ) ORDER BY b.is_main DESC, b.created_at ASC), '[]'::jsonb)
  INTO v_branches
  FROM public.branches b
  WHERE b.tenant_id = v_tenant.id AND b.active = true;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id, 'tenant_id', c.tenant_id, 'name_ar', c.name_ar, 'name_en', c.name_en,
    'emoji', c.emoji, 'sort_order', c.sort_order, 'active', c.active
  ) ORDER BY c.sort_order ASC), '[]'::jsonb)
  INTO v_categories
  FROM public.categories c
  WHERE c.tenant_id = v_tenant.id AND c.active = true;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id, 'tenant_id', p.tenant_id, 'category_id', p.category_id,
    'name_ar', p.name_ar, 'name_en', p.name_en, 'description', p.description,
    'barcode', p.barcode, 'emoji', p.emoji, 'image_url', p.image_url,
    'price', p.price, 'cost', 0, 'calories', p.calories,
    'tags', p.tags, 'allergens', p.allergens,
    'modifiers', coalesce((
      -- Costs and recipes are the shop's own business
      SELECT jsonb_agg(m - 'cost' - 'uses')
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(p.modifiers) = 'array' THEN p.modifiers ELSE '[]'::jsonb END
      ) m
    ), '[]'::jsonb),
    'removals', coalesce((
      SELECT jsonb_agg(r - 'material_ids')
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(p.removals) = 'array' THEN p.removals ELSE '[]'::jsonb END
      ) r
    ), '[]'::jsonb),
    'available', p.available, 'updated_at', p.updated_at
  ) ORDER BY p.name_ar ASC), '[]'::jsonb)
  INTO v_products
  FROM public.products p
  WHERE p.tenant_id = v_tenant.id
    AND EXISTS (
      SELECT 1 FROM public.categories c
      WHERE c.id = p.category_id AND c.tenant_id = v_tenant.id AND c.active = true
    );

  -- Only expose public coupon codes when the merchant opted to display them AND has couponsLoyalty enabled
  IF v_coupons_enabled AND coalesce((v_tenant.menu_design ->> 'showActiveCouponsInMenu')::boolean, true) THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', cp.id, 'code', cp.code, 'type', cp.type, 'value', cp.value,
      'min_order', cp.min_order, 'expires_at', cp.expires_at, 'active', cp.active
    )), '[]'::jsonb)
    INTO v_coupons
    FROM public.coupons cp
    WHERE cp.tenant_id = v_tenant.id
      AND cp.active = true
      AND (cp.expires_at IS NULL OR cp.expires_at = '' OR (cp.expires_at ~ '^\d{4}-\d{2}-\d{2}$' AND cp.expires_at >= to_char(current_date, 'YYYY-MM-DD')));
  ELSE
    v_coupons := '[]'::jsonb;
  END IF;

  RETURN jsonb_build_object(
    'tenant', jsonb_build_object(
      'id', v_tenant.id,
      'slug', v_tenant.slug,
      'name_ar', v_tenant.name_ar,
      'name_en', v_tenant.name_en,
      'logo_url', v_tenant.logo_url,
      'logo_emoji', v_tenant.logo_emoji,
      'primary_color', v_tenant.primary_color,
      'accent_color', v_tenant.accent_color,
      'footer_note', v_tenant.footer_note,
      'currency_code', v_tenant.currency_code,
      'currency_symbol', v_tenant.currency_symbol,
      'vat_mode', v_tenant.vat_mode,
      'vat_rate', v_tenant.vat_rate,
      'table_count', v_tenant.table_count,
      'plan_id', v_tenant.plan_id,
      'subscription_status', v_effective_status,
      'menu_design', v_tenant.menu_design,
      'wallet_pass', v_tenant.wallet_pass,
      'wallet_feature_enabled', v_wallet_enabled,
      'phone', v_tenant.phone,
      'active_branch_id', v_tenant.active_branch_id
    ),
    'branches', v_branches,
    'categories', v_categories,
    'products', v_products,
    'coupons', v_coupons
  );
END;
$$;

-- 7B. Submit Sanitized Public QR Order (Server-side price & VAT verification)
CREATE OR REPLACE FUNCTION public.submit_public_qr_order(
  p_client_event_id uuid,
  p_tenant_slug text,
  p_branch_id uuid,
  p_table_number text,
  p_customer_name text,
  p_customer_phone text,
  p_notes text,
  p_coupon_code text,
  p_items jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant public.tenants%ROWTYPE;
  v_branch_id uuid;
  v_existing public.qr_pending_orders%ROWTYPE;
  v_existing_status_id uuid;
  v_item jsonb;
  v_prod public.products%ROWTYPE;
  v_qty integer;
  v_mod_sum numeric(12, 3);
  v_mod_cost numeric(12, 3);
  v_unit_price numeric(12, 3);
  v_unit_cost numeric(12, 3);
  v_resolved_items jsonb := '[]'::jsonb;
  v_subtotal numeric(12, 3) := 0;
  v_discount numeric(12, 3) := 0;
  v_after_disc numeric(12, 3) := 0;
  v_vat numeric(12, 3) := 0;
  v_total numeric(12, 3) := 0;
  v_coupon public.coupons%ROWTYPE;
  v_qr_id uuid;
  v_status_id uuid;
  v_selected_mods jsonb;
  v_selected_rems jsonb;
  v_generic_rems jsonb;
  v_mod_key text;
  v_rem_key text;
  v_item_note text;
  v_cart_key text;
  v_decimals integer := 2;
  v_tax_base numeric(12, 3) := 0;
BEGIN
  SELECT * INTO v_tenant
  FROM public.tenants
  WHERE lower(slug) = lower(trim(p_tenant_slug))
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'TENANT_NOT_FOUND';
  END IF;

  v_decimals := CASE
    WHEN v_tenant.currency_code IN ('KWD', 'BHD', 'OMR', 'JOD') THEN 3
    WHEN v_tenant.currency_code IN ('SYP', 'IQD') THEN 0
    ELSE 2
  END;

  IF v_tenant.subscription_status IN ('suspended', 'expired') OR v_tenant.expires_at < current_date THEN
    RAISE EXCEPTION 'TENANT_SUBSCRIPTION_INACTIVE';
  END IF;

  IF coalesce(v_tenant.menu_design ->> 'menuMode', 'ordering') = 'view-only' THEN
    RAISE EXCEPTION 'MENU_ORDERING_DISABLED';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'EMPTY_ORDER_ITEMS';
  END IF;

  IF jsonb_array_length(p_items) > 100 THEN
    RAISE EXCEPTION 'TOO_MANY_ORDER_ITEMS';
  END IF;

  -- Idempotency check (strictly tenant-scoped so foreign client_event_id never leaks cross-tenant data)
  SELECT * INTO v_existing
  FROM public.qr_pending_orders
  WHERE client_event_id = p_client_event_id
    AND tenant_id = v_tenant.id
  LIMIT 1;

  IF FOUND THEN
    SELECT id INTO v_existing_status_id
    FROM public.public_order_status
    WHERE qr_order_id = v_existing.id
    LIMIT 1;
    RETURN jsonb_build_object(
      'qr_order_id', v_existing.id,
      'status_id', v_existing_status_id,
      'pager_number', coalesce(nullif(v_existing.pager_number, ''), 'QR'),
      'subtotal', v_existing.subtotal,
      'discount_amount', v_existing.discount_amount,
      'vat_amount', v_existing.vat_amount,
      'total', v_existing.total
    );
  END IF;

  -- Resolve branch
  SELECT id INTO v_branch_id
  FROM public.branches
  WHERE tenant_id = v_tenant.id AND active = true AND (p_branch_id IS NULL OR id = p_branch_id)
  ORDER BY is_main DESC, created_at ASC
  LIMIT 1;

  IF v_branch_id IS NULL THEN
    RAISE EXCEPTION 'BRANCH_NOT_FOUND';
  END IF;

  -- Validate & price items server-side
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    IF NOT (coalesce(v_item ->> 'product_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
      RAISE EXCEPTION 'PRODUCT_UNAVAILABLE';
    END IF;

    SELECT * INTO v_prod
    FROM public.products
    WHERE id = (v_item ->> 'product_id')::uuid
      AND tenant_id = v_tenant.id
      AND available = true
      AND EXISTS (
        SELECT 1 FROM public.categories c
        WHERE c.id = public.products.category_id AND c.tenant_id = v_tenant.id AND c.active = true
      );

    IF NOT FOUND THEN
      RAISE EXCEPTION 'PRODUCT_UNAVAILABLE';
    END IF;

    v_qty := CASE
      WHEN coalesce(v_item ->> 'qty', '') ~ '^[0-9]+(\.[0-9]+)?$'
      THEN greatest(1, least(50, floor((v_item ->> 'qty')::numeric)))::integer
      ELSE 1
    END;

    SELECT coalesce(sum(CASE WHEN coalesce(m ->> 'price', '') ~ '^-?[0-9]+(\.[0-9]+)?$' THEN greatest(0, (m ->> 'price')::numeric) ELSE 0 END), 0),
           coalesce(sum(CASE WHEN coalesce(m ->> 'cost', '') ~ '^-?[0-9]+(\.[0-9]+)?$' THEN greatest(0, (m ->> 'cost')::numeric) ELSE 0 END), 0),
           coalesce(jsonb_agg(m), '[]'::jsonb)
    INTO v_mod_sum, v_mod_cost, v_selected_mods
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_prod.modifiers) = 'array' THEN v_prod.modifiers ELSE '[]'::jsonb END) m
    WHERE (m ->> 'id') = ANY (
      SELECT jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(v_item -> 'modifier_ids') = 'array' THEN v_item -> 'modifier_ids' ELSE '[]'::jsonb END
      )
    );

    SELECT coalesce(jsonb_agg(r), '[]'::jsonb)
    INTO v_selected_rems
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_prod.removals) = 'array' THEN v_prod.removals ELSE '[]'::jsonb END) r
    WHERE (r ->> 'id') = ANY (
      SELECT jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(v_item -> 'removal_ids') = 'array' THEN v_item -> 'removal_ids' ELSE '[]'::jsonb END
      )
    );

    -- Support fallback generic kitchen/barista removals when product has no custom removals
    IF jsonb_array_length(coalesce(v_selected_rems, '[]'::jsonb)) = 0
       AND jsonb_typeof(v_item -> 'removal_ids') = 'array'
       AND jsonb_array_length(v_item -> 'removal_ids') > 0 THEN
      SELECT coalesce(jsonb_agg(g), '[]'::jsonb)
      INTO v_generic_rems
      FROM jsonb_array_elements('[
        {"id":"gen_sauce","name_ar":"بدون صوص","name_en":"No Sauce"},
        {"id":"gen_salt","name_ar":"بدون ملح","name_en":"No Salt"},
        {"id":"gen_sugar","name_ar":"بدون سكر","name_en":"No Sugar"},
        {"id":"gen_ice","name_ar":"بدون ثلج","name_en":"No Ice"}
      ]'::jsonb) g
      WHERE (g ->> 'id') = ANY (
        SELECT jsonb_array_elements_text(v_item -> 'removal_ids')
      );
      v_selected_rems := coalesce(v_generic_rems, '[]'::jsonb);
    END IF;

    v_unit_price := round(v_prod.price + coalesce(v_mod_sum, 0), v_decimals);
    v_unit_cost := round(v_prod.cost + coalesce(v_mod_cost, 0), v_decimals);
    v_subtotal := round(v_subtotal + (v_unit_price * v_qty), v_decimals);

    v_mod_key := coalesce((
      SELECT string_agg(m ->> 'id', ',' ORDER BY m ->> 'id')
      FROM jsonb_array_elements(coalesce(v_selected_mods, '[]'::jsonb)) m
    ), '');
    v_rem_key := coalesce((
      SELECT string_agg(r ->> 'id', ',' ORDER BY r ->> 'id')
      FROM jsonb_array_elements(coalesce(v_selected_rems, '[]'::jsonb)) r
    ), '');
    v_item_note := left(trim(coalesce(v_item ->> 'item_note', '')), 160);
    v_cart_key := CASE
      WHEN v_mod_key <> '' OR v_rem_key <> '' OR v_item_note <> ''
      THEN v_prod.id::text || '__m:' || v_mod_key || '__r:' || v_rem_key || '__n:' || private.uri_encode_component(v_item_note)
      ELSE v_prod.id::text
    END;

    v_resolved_items := v_resolved_items || jsonb_build_array(jsonb_build_object(
      'cart_key', v_cart_key,
      'product_id', v_prod.id,
      'name_ar', v_prod.name_ar,
      'name_en', v_prod.name_en,
      'emoji', v_prod.emoji,
      'qty', v_qty,
      'unit_price', v_unit_price,
      'unit_cost', v_unit_cost,
      'modifiers', coalesce(v_selected_mods, '[]'::jsonb),
      'removals', coalesce(v_selected_rems, '[]'::jsonb),
      'item_note', v_item_note
    ));
  END LOOP;

  -- Coupon validation (enforces couponsLoyalty entitlement, expiry, and min_order; rejects invalid codes instead of silent full-price charge)
  IF p_coupon_code IS NOT NULL AND trim(p_coupon_code) <> '' THEN
    IF NOT coalesce((
      SELECT coalesce((v_tenant.feature_overrides ->> 'couponsLoyalty')::boolean, (pm.features ->> 'couponsLoyalty')::boolean, false)
      FROM public.plan_matrix pm WHERE pm.plan_id = v_tenant.plan_id LIMIT 1
    ), false) THEN
      RAISE EXCEPTION 'COUPON_INVALID_OR_EXPIRED';
    END IF;
    SELECT * INTO v_coupon
    FROM public.coupons
    WHERE tenant_id = v_tenant.id
      AND upper(code) = upper(trim(p_coupon_code))
      AND active = true
      AND (expires_at IS NULL OR expires_at = '' OR (expires_at ~ '^\d{4}-\d{2}-\d{2}$' AND expires_at >= to_char(current_date, 'YYYY-MM-DD')))
    LIMIT 1;
    IF NOT FOUND OR v_subtotal < v_coupon.min_order THEN
      RAISE EXCEPTION 'COUPON_INVALID_OR_EXPIRED';
    END IF;
    IF v_coupon.type = 'percent' THEN
      v_discount := round(v_subtotal * (least(100, v_coupon.value) / 100.0), v_decimals);
    ELSE
      v_discount := round(least(v_subtotal, v_coupon.value), v_decimals);
    END IF;
  END IF;

  v_after_disc := greatest(0, round(v_subtotal - v_discount, v_decimals));
  IF v_tenant.vat_mode = 'none' OR v_tenant.vat_rate <= 0 THEN
    v_vat := 0;
    v_total := v_after_disc;
  ELSIF v_tenant.vat_mode = 'inclusive' THEN
    v_tax_base := round(v_after_disc / (1 + (v_tenant.vat_rate / 100.0)), v_decimals);
    v_vat := greatest(0, round(v_after_disc - v_tax_base, v_decimals));
    v_total := v_after_disc;
  ELSE
    v_vat := round(v_after_disc * (v_tenant.vat_rate / 100.0), v_decimals);
    v_total := round(v_after_disc + v_vat, v_decimals);
  END IF;

  INSERT INTO public.qr_pending_orders (
    client_event_id, tenant_id, branch_id, table_number, customer_name, customer_phone,
    notes, coupon_code, items, subtotal, discount_amount, vat_amount, total, status
  )
  VALUES (
    p_client_event_id, v_tenant.id, v_branch_id,
    coalesce(nullif(left(trim(coalesce(p_table_number, '')), 24), ''), '1'),
    left(trim(coalesce(p_customer_name, '')), 100), left(trim(coalesce(p_customer_phone, '')), 32),
    left(trim(coalesce(p_notes, '')), 400),
    CASE WHEN v_discount > 0 THEN upper(trim(v_coupon.code)) ELSE NULL END,
    v_resolved_items, v_subtotal, v_discount, v_vat, v_total, 'pending'
  )
  ON CONFLICT (client_event_id) DO NOTHING
  RETURNING id INTO v_qr_id;

  IF v_qr_id IS NULL THEN
    SELECT * INTO v_existing
    FROM public.qr_pending_orders
    WHERE client_event_id = p_client_event_id
      AND tenant_id = v_tenant.id
    LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'CLIENT_EVENT_ID_CONFLICT';
    END IF;
    SELECT id INTO v_existing_status_id
    FROM public.public_order_status
    WHERE qr_order_id = v_existing.id
    LIMIT 1;
    RETURN jsonb_build_object(
      'qr_order_id', v_existing.id,
      'status_id', v_existing_status_id,
      'pager_number', coalesce(nullif(v_existing.pager_number, ''), 'QR'),
      'subtotal', v_existing.subtotal,
      'discount_amount', v_existing.discount_amount,
      'vat_amount', v_existing.vat_amount,
      'total', v_existing.total
    );
  END IF;

  INSERT INTO public.public_order_status (tenant_id, qr_order_id, status)
  VALUES (v_tenant.id, v_qr_id, 'pending')
  RETURNING id INTO v_status_id;

  RETURN jsonb_build_object(
    'qr_order_id', v_qr_id,
    'status_id', v_status_id,
    'pager_number', 'QR',
    'subtotal', v_subtotal,
    'discount_amount', v_discount,
    'vat_amount', v_vat,
    'total', v_total
  );
END;
$$;

-- 7C. Submit Public Waiter Call
CREATE OR REPLACE FUNCTION public.submit_public_waiter_call(
  p_tenant_slug text,
  p_branch_id uuid,
  p_table_number text,
  p_call_type text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id uuid;
  v_branch_id uuid;
  v_call_id uuid;
BEGIN
  IF p_call_type NOT IN ('waiter', 'bill', 'supplies') THEN
    RAISE EXCEPTION 'INVALID_CALL_TYPE';
  END IF;

  SELECT id INTO v_tenant_id
  FROM public.tenants
  WHERE lower(slug) = lower(trim(p_tenant_slug))
    AND subscription_status NOT IN ('suspended', 'expired')
    AND expires_at >= current_date
  LIMIT 1;

  IF v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'TENANT_NOT_FOUND';
  END IF;

  SELECT id INTO v_branch_id
  FROM public.branches
  WHERE tenant_id = v_tenant_id AND active = true AND (p_branch_id IS NULL OR id = p_branch_id)
  ORDER BY is_main DESC, created_at ASC
  LIMIT 1;

  IF v_branch_id IS NULL THEN
    RAISE EXCEPTION 'BRANCH_NOT_FOUND';
  END IF;

  INSERT INTO public.waiter_calls (tenant_id, branch_id, table_number, call_type, status)
  VALUES (
    v_tenant_id,
    v_branch_id,
    coalesce(nullif(left(trim(coalesce(p_table_number, '')), 24), ''), '1'),
    p_call_type,
    'open'
  )
  RETURNING id INTO v_call_id;

  RETURN v_call_id;
END;
$$;

-- 7D. Atomic POS Sale Processing (Idempotent + BOM Deduction + KDS Ticket + Wholesale/Credit + Customer Loyalty)
CREATE OR REPLACE FUNCTION public.process_pos_sale(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_client_event_id uuid := (p_payload ->> 'client_event_id')::uuid;
  v_tenant_id uuid := (p_payload ->> 'tenant_id')::uuid;
  v_branch_id uuid := (p_payload ->> 'branch_id')::uuid;
  v_existing_id uuid;
  v_order_id uuid;
  v_kds_id uuid;
  v_req_kds_id uuid := CASE
    WHEN coalesce(p_payload ->> 'kds_ticket_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN (p_payload ->> 'kds_ticket_id')::uuid
    ELSE gen_random_uuid()
  END;
  v_qr_order_id uuid := CASE
    WHEN coalesce(p_payload ->> 'qr_order_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN (p_payload ->> 'qr_order_id')::uuid
    ELSE NULL
  END;
  v_customer_id uuid := CASE
    WHEN trim(coalesce(p_payload ->> 'customer_id', '')) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN trim(p_payload ->> 'customer_id')::uuid
    ELSE NULL
  END;
  v_payment_method text := coalesce(nullif(trim(coalesce(p_payload ->> 'payment_method', '')), ''), 'cash');
  v_pricing_tier text := CASE
    WHEN lower(trim(coalesce(p_payload ->> 'pricing_tier', ''))) = 'wholesale' THEN 'wholesale'
    ELSE 'retail'
  END;
  v_due_date date := CASE
    WHEN trim(coalesce(p_payload ->> 'due_date', '')) ~ '^\d{4}-\d{2}-\d{2}$'
    THEN trim(p_payload ->> 'due_date')::date
    ELSE NULL
  END;
  v_credit_amount numeric(12, 3) := greatest(0, CASE
    WHEN trim(coalesce(p_payload ->> 'credit_amount', '')) ~ '^-?[0-9]+(\.[0-9]+)?$'
    THEN trim(p_payload ->> 'credit_amount')::numeric
    ELSE 0
  END);
  v_rec record;
  v_deduct numeric(14, 3);
  v_prev_stock numeric(14, 3);
  v_new_stock numeric(14, 3);
  v_actual_delta numeric(14, 3);
  v_raw_phone text := trim(coalesce(p_payload ->> 'customer_phone', ''));
  v_phone text := private.normalize_customer_phone(v_raw_phone);
  v_cust_name text := trim(coalesce(p_payload ->> 'customer_name', ''));
  v_total numeric(12, 3) := greatest(0, CASE
    WHEN trim(coalesce(p_payload ->> 'total', '')) ~ '^-?[0-9]+(\.[0-9]+)?$'
    THEN trim(p_payload ->> 'total')::numeric
    ELSE 0
  END);
  v_cash_paid numeric(12, 3) := greatest(0, CASE
    WHEN trim(coalesce(p_payload ->> 'cash_paid', '')) ~ '^-?[0-9]+(\.[0-9]+)?$'
    THEN trim(p_payload ->> 'cash_paid')::numeric
    ELSE 0
  END);
  v_card_paid numeric(12, 3) := greatest(0, CASE
    WHEN trim(coalesce(p_payload ->> 'card_paid', '')) ~ '^-?[0-9]+(\.[0-9]+)?$'
    THEN trim(p_payload ->> 'card_paid')::numeric
    ELSE 0
  END);
  v_earned_pts bigint := greatest(0, floor(v_total / 10)::bigint);
  v_redeemed_pts bigint := CASE
    WHEN trim(coalesce(p_payload ->> 'loyalty_points_redeemed', '')) ~ '^[0-9]{1,12}$'
    THEN trim(p_payload ->> 'loyalty_points_redeemed')::bigint
    ELSE 0
  END;
  v_existing_pts bigint := 0;
  v_existing_cust_id uuid;
  v_credit_enabled boolean := false;
  v_coupon_code text := nullif(trim(coalesce(p_payload ->> 'coupon_code', '')), '');
  v_zatca_icv integer := CASE
    WHEN coalesce(p_payload ->> 'zatca_icv', '') ~ '^[0-9]{1,9}$' THEN (p_payload ->> 'zatca_icv')::integer
    ELSE NULL
  END;
  v_zatca_hash text := p_payload ->> 'zatca_hash';
  v_shift_id uuid := CASE
    WHEN trim(coalesce(p_payload ->> 'shift_id', '')) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN trim(p_payload ->> 'shift_id')::uuid
    ELSE NULL
  END;
  v_cashier_staff_id uuid := CASE
    WHEN trim(coalesce(p_payload ->> 'cashier_staff_id', '')) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN trim(p_payload ->> 'cashier_staff_id')::uuid
    ELSE NULL
  END;
  v_items_json jsonb := CASE WHEN jsonb_typeof(p_payload -> 'items') = 'array' THEN p_payload -> 'items' ELSE '[]'::jsonb END;
  v_skip_kds boolean := coalesce((p_payload ->> 'skip_kds')::boolean, false);
  v_kds_items_json jsonb := CASE WHEN jsonb_typeof(p_payload -> 'kds_items') = 'array' THEN p_payload -> 'kds_items' ELSE v_items_json END;
  v_table_tab_id uuid := CASE
    WHEN trim(coalesce(p_payload ->> 'table_tab_id', '')) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN trim(p_payload ->> 'table_tab_id')::uuid
    ELSE NULL
  END;
  v_invoice_number text := coalesce(nullif(trim(coalesce(p_payload ->> 'invoice_number', '')), ''), 'INV-' || left(v_client_event_id::text, 8));
  v_sale_info jsonb := CASE WHEN jsonb_typeof(p_payload -> 'sale_info') = 'object' THEN p_payload -> 'sale_info' ELSE '{}'::jsonb END;
  v_stamps integer := CASE
    WHEN coalesce(v_sale_info ->> 'stamps_earned', '') ~ '^[0-9]{1,6}$' THEN (v_sale_info ->> 'stamps_earned')::integer
    ELSE 0
  END - CASE
    WHEN coalesce(v_sale_info ->> 'stamps_used', '') ~ '^[0-9]{1,6}$' THEN (v_sale_info ->> 'stamps_used')::integer
    ELSE 0
  END;
BEGIN
  IF NOT (v_tenant_id IN (SELECT private.get_user_tenant_ids()) OR (SELECT private.is_super_admin())) THEN
    RAISE EXCEPTION 'UNAUTHORIZED_TENANT';
  END IF;

  IF NOT (SELECT private.is_tenant_subscription_active(v_tenant_id)) THEN
    RAISE EXCEPTION 'TENANT_SUBSCRIPTION_INACTIVE';
  END IF;

  IF NOT (SELECT private.has_user_permission(v_tenant_id, 'canSell')) THEN
    RAISE EXCEPTION 'UNAUTHORIZED_SALE';
  END IF;

  IF v_payment_method = 'credit' AND NOT (SELECT private.has_user_permission(v_tenant_id, 'canSellCredit')) THEN
    RAISE EXCEPTION 'UNAUTHORIZED_CREDIT_SALE';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.branches WHERE id = v_branch_id AND tenant_id = v_tenant_id) THEN
    RAISE EXCEPTION 'INVALID_BRANCH_FOR_TENANT';
  END IF;

  IF v_shift_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.shifts WHERE id = v_shift_id AND tenant_id = v_tenant_id
  ) THEN
    v_shift_id := NULL;
  END IF;

  IF v_cashier_staff_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.staff_members WHERE id = v_cashier_staff_id AND tenant_id = v_tenant_id
  ) THEN
    v_cashier_staff_id := NULL;
  END IF;

  -- Idempotent lookup (strictly tenant-scoped)
  SELECT id INTO v_existing_id
  FROM public.orders
  WHERE client_event_id = v_client_event_id
    AND tenant_id = v_tenant_id
  LIMIT 1;

  IF v_existing_id IS NOT NULL THEN
    RETURN jsonb_build_object('order_id', v_existing_id, 'deduplicated', true);
  END IF;

  -- Resolve & lock customer row FOR UPDATE (by customer_id first, then normalized phone)
  IF v_customer_id IS NOT NULL THEN
    SELECT id, coalesce(loyalty_points, 0), coalesce(credit_enabled, false)
    INTO v_existing_cust_id, v_existing_pts, v_credit_enabled
    FROM public.customers
    WHERE id = v_customer_id
      AND tenant_id = v_tenant_id
    LIMIT 1
    FOR UPDATE;
    IF v_existing_cust_id IS NULL THEN
      v_customer_id := NULL;
    END IF;
  END IF;

  IF v_existing_cust_id IS NULL AND v_phone <> '' THEN
    SELECT id, coalesce(loyalty_points, 0), coalesce(credit_enabled, false)
    INTO v_existing_cust_id, v_existing_pts, v_credit_enabled
    FROM public.customers
    WHERE tenant_id = v_tenant_id
      AND private.normalize_customer_phone(phone) = v_phone
    ORDER BY (phone = v_phone) DESC, visits_count DESC
    LIMIT 1
    FOR UPDATE;
    IF v_customer_id IS NULL AND v_existing_cust_id IS NOT NULL THEN
      v_customer_id := v_existing_cust_id;
    END IF;
  END IF;

  IF v_payment_method = 'credit' THEN
    IF v_existing_cust_id IS NULL OR NOT v_credit_enabled THEN
      RAISE EXCEPTION 'INVALID_CREDIT_CUSTOMER';
    END IF;
    IF v_credit_amount <= 0 THEN
      v_credit_amount := greatest(0, round(v_total - v_cash_paid - v_card_paid, 3));
    END IF;
  ELSE
    v_credit_amount := 0;
    v_due_date := NULL;
  END IF;

  IF v_existing_cust_id IS NOT NULL AND v_redeemed_pts > 0 THEN
    v_redeemed_pts := least(v_redeemed_pts, coalesce(v_existing_pts, 0));
  ELSIF v_phone = '' THEN
    v_redeemed_pts := 0;
  END IF;

  -- Authorize transaction-local fiscal INSERT (enforced by orders_insert_tenant RLS policy)
  PERFORM pg_catalog.set_config('nuzum.allow_fiscal_insert', v_tenant_id::text, true);

  INSERT INTO public.orders (
    id, client_event_id, tenant_id, branch_id, shift_id, invoice_number, pager_number,
    source, order_type, table_number, customer_id, customer_name, customer_phone, notes, items,
    subtotal, discount_amount, coupon_code, loyalty_points_redeemed, vat_amount, total, total_cost,
    payment_method, cash_paid, card_paid, credit_amount, due_date, pricing_tier, cash_received, cash_change,
    cashier_staff_id, cashier_name, zatca_icv, zatca_uuid, zatca_hash, zatca_pih, zatca_status, zatca_xml, vat_mode, sale_info, created_at
  )
  VALUES (
    CASE
      WHEN trim(coalesce(p_payload ->> 'id', '')) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN trim(p_payload ->> 'id')::uuid
      ELSE gen_random_uuid()
    END,
    v_client_event_id,
    v_tenant_id,
    v_branch_id,
    v_shift_id,
    v_invoice_number,
    coalesce(p_payload ->> 'pager_number', ''),
    coalesce(p_payload ->> 'source', 'POS'),
    coalesce(p_payload ->> 'order_type', 'dine_in'),
    coalesce(p_payload ->> 'table_number', ''),
    v_customer_id,
    v_cust_name,
    v_phone,
    coalesce(p_payload ->> 'notes', ''),
    v_items_json,
    greatest(0, CASE WHEN trim(coalesce(p_payload ->> 'subtotal', '')) ~ '^-?[0-9]+(\.[0-9]+)?$' THEN trim(p_payload ->> 'subtotal')::numeric ELSE 0 END),
    greatest(0, CASE WHEN trim(coalesce(p_payload ->> 'discount_amount', '')) ~ '^-?[0-9]+(\.[0-9]+)?$' THEN trim(p_payload ->> 'discount_amount')::numeric ELSE 0 END),
    v_coupon_code,
    v_redeemed_pts,
    greatest(0, CASE WHEN trim(coalesce(p_payload ->> 'vat_amount', '')) ~ '^-?[0-9]+(\.[0-9]+)?$' THEN trim(p_payload ->> 'vat_amount')::numeric ELSE 0 END),
    v_total,
    greatest(0, CASE WHEN trim(coalesce(p_payload ->> 'total_cost', '')) ~ '^-?[0-9]+(\.[0-9]+)?$' THEN trim(p_payload ->> 'total_cost')::numeric ELSE 0 END),
    v_payment_method,
    v_cash_paid,
    v_card_paid,
    v_credit_amount,
    v_due_date,
    v_pricing_tier,
    greatest(0, CASE WHEN trim(coalesce(p_payload ->> 'cash_received', '')) ~ '^-?[0-9]+(\.[0-9]+)?$' THEN trim(p_payload ->> 'cash_received')::numeric ELSE 0 END),
    greatest(0, CASE WHEN trim(coalesce(p_payload ->> 'cash_change', '')) ~ '^-?[0-9]+(\.[0-9]+)?$' THEN trim(p_payload ->> 'cash_change')::numeric ELSE 0 END),
    v_cashier_staff_id,
    coalesce(p_payload ->> 'cashier_name', ''),
    v_zatca_icv,
    CASE
      WHEN trim(coalesce(p_payload ->> 'zatca_uuid', '')) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN trim(p_payload ->> 'zatca_uuid')::uuid
      ELSE NULL
    END,
    v_zatca_hash,
    p_payload ->> 'zatca_pih',
    coalesce(p_payload ->> 'zatca_status', 'pending_report'),
    p_payload ->> 'zatca_xml',
    nullif(p_payload ->> 'vat_mode', ''),
    v_sale_info,
    coalesce(nullif(trim(coalesce(p_payload ->> 'created_at', '')), '')::timestamptz, now())
  )
  ON CONFLICT (client_event_id) DO NOTHING
  RETURNING id INTO v_order_id;

  IF v_order_id IS NULL THEN
    SELECT id INTO v_existing_id FROM public.orders WHERE client_event_id = v_client_event_id AND tenant_id = v_tenant_id LIMIT 1;
    IF v_existing_id IS NULL THEN
      RAISE EXCEPTION 'CLIENT_EVENT_ID_CONFLICT';
    END IF;
    RETURN jsonb_build_object('order_id', v_existing_id, 'deduplicated', true);
  END IF;

  -- Create KDS ticket atomically ONLY when items were not already cooked on an Open Table Tab
  IF NOT v_skip_kds AND jsonb_array_length(v_kds_items_json) > 0 THEN
    INSERT INTO public.kds_tickets (
      id, tenant_id, branch_id, order_id, invoice_number, pager_number, order_type, table_number, notes, items, channel, status
    )
    VALUES (
      v_req_kds_id, v_tenant_id, v_branch_id, v_order_id, v_invoice_number,
      coalesce(p_payload ->> 'pager_number', ''),
      coalesce(p_payload ->> 'order_type', 'dine_in'),
      coalesce(p_payload ->> 'table_number', ''),
      coalesce(p_payload ->> 'notes', ''),
      v_kds_items_json,
      left(coalesce(v_sale_info ->> 'channel_name', ''), 60),
      'pending'
    )
    ON CONFLICT (id) DO NOTHING
    RETURNING id INTO v_kds_id;
  END IF;

  -- Close settled Open Table Tab atomically inside the same sale transaction
  IF v_table_tab_id IS NOT NULL THEN
    UPDATE public.table_tabs
    SET status = 'closed',
        items = v_items_json,
        settled_order_id = v_order_id,
        closed_at = coalesce(nullif(trim(coalesce(p_payload ->> 'created_at', '')), '')::timestamptz, now()),
        updated_at = now()
    WHERE id = v_table_tab_id
      AND tenant_id = v_tenant_id
      AND status = 'open';
  END IF;

  -- Link QR pending order & live public pager tracker atomically
  IF v_qr_order_id IS NOT NULL THEN
    UPDATE public.qr_pending_orders
    SET status = 'accepted',
        pager_number = CASE WHEN coalesce(p_payload ->> 'pager_number', '') <> '' THEN p_payload ->> 'pager_number' ELSE pager_number END
    WHERE id = v_qr_order_id AND tenant_id = v_tenant_id;

    UPDATE public.public_order_status
    SET kds_ticket_id = coalesce(v_kds_id, kds_ticket_id),
        status = 'accepted',
        pager_number = CASE WHEN coalesce(p_payload ->> 'pager_number', '') <> '' THEN p_payload ->> 'pager_number' ELSE pager_number END,
        updated_at = now()
    WHERE qr_order_id = v_qr_order_id AND tenant_id = v_tenant_id;
  END IF;

  -- Deduct aggregated BOM inventory in globally sorted material_id order (prevents 40P01 multi-item deadlocks)
  FOR v_rec IN
    SELECT
      n.material_id,
      rm.name AS material_name,
      rm.unit,
      round(sum(n.need), 3) AS total_deduct,
      string_agg(DISTINCT n.item_name, '، ') AS item_names
    FROM private.item_material_needs(v_tenant_id, v_items_json) n
    JOIN public.raw_materials rm
      ON rm.id = n.material_id
     AND rm.tenant_id = v_tenant_id
     AND rm.branch_id = v_branch_id
    GROUP BY n.material_id, rm.name, rm.unit
    ORDER BY n.material_id
  LOOP
    v_deduct := coalesce(v_rec.total_deduct, 0);
    IF v_deduct > 0 THEN
      SELECT current_stock INTO v_prev_stock
      FROM public.raw_materials
      WHERE id = v_rec.material_id
      FOR UPDATE;

      UPDATE public.raw_materials
      SET current_stock = greatest(0, round(current_stock - v_deduct, 3)),
          updated_at = now()
      WHERE id = v_rec.material_id
      RETURNING current_stock INTO v_new_stock;

      v_actual_delta := round(v_new_stock - coalesce(v_prev_stock, 0), 3);

      INSERT INTO public.stock_movements (
        tenant_id, branch_id, material_id, material_name, unit, delta_qty, balance_after, reason_type, ref_id, actor_name, note
      )
      VALUES (
        v_tenant_id, v_branch_id, v_rec.material_id, v_rec.material_name, v_rec.unit,
        v_actual_delta, v_new_stock, 'sale', v_invoice_number,
        coalesce(p_payload ->> 'cashier_name', ''),
        left('خصم تلقائي لبيع ' || coalesce(v_rec.item_names, ''), 200)
      );
    END IF;
  END LOOP;

  -- Update coupon uses count
  IF v_coupon_code IS NOT NULL THEN
    UPDATE public.coupons
    SET uses_count = uses_count + 1
    WHERE tenant_id = v_tenant_id AND upper(code) = upper(v_coupon_code);
  END IF;

  -- Upsert customer totals & loyalty points
  IF v_existing_cust_id IS NOT NULL THEN
    UPDATE public.customers
    SET
      name = CASE WHEN v_cust_name <> '' THEN v_cust_name ELSE public.customers.name END,
      loyalty_points = greatest(0, public.customers.loyalty_points + v_earned_pts - v_redeemed_pts),
      stamps = greatest(0, public.customers.stamps + v_stamps),
      redeemed_points = public.customers.redeemed_points + v_redeemed_pts,
      total_spent = public.customers.total_spent + v_total,
      visits_count = public.customers.visits_count + 1,
      last_order_at = now()
    WHERE id = v_existing_cust_id;
  ELSIF v_phone <> '' THEN
    INSERT INTO public.customers (tenant_id, name, phone, loyalty_points, redeemed_points, total_spent, visits_count, stamps, last_order_at)
    VALUES (v_tenant_id, v_cust_name, v_phone, greatest(0, v_earned_pts - v_redeemed_pts), v_redeemed_pts, v_total, 1, greatest(0, v_stamps), now())
    ON CONFLICT (tenant_id, phone) DO UPDATE
    SET
      name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE public.customers.name END,
      loyalty_points = greatest(0, public.customers.loyalty_points + v_earned_pts - v_redeemed_pts),
      stamps = greatest(0, public.customers.stamps + v_stamps),
      redeemed_points = public.customers.redeemed_points + v_redeemed_pts,
      total_spent = public.customers.total_spent + v_total,
      visits_count = public.customers.visits_count + 1,
      last_order_at = now();
  END IF;

  -- Advance tenant ZATCA ICV/PIH chain atomically even when operated by cashiers
  PERFORM private.advance_tenant_zatca_state(v_tenant_id, v_zatca_icv, v_zatca_hash);

  RETURN jsonb_build_object('order_id', v_order_id, 'kds_ticket_id', v_kds_id, 'deduplicated', false);
END;
$$;

-- 7E. Atomic Credit Note (Return + Optional BOM Restock)
CREATE OR REPLACE FUNCTION public.process_credit_note(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_client_event_id uuid := (p_payload ->> 'client_event_id')::uuid;
  v_tenant_id uuid := (p_payload ->> 'tenant_id')::uuid;
  v_branch_id uuid := (p_payload ->> 'branch_id')::uuid;
  v_existing_id uuid;
  v_cn_id uuid;
  v_restock boolean := coalesce((p_payload ->> 'restock_bom')::boolean, false);
  v_item jsonb;
  v_rec record;
  v_add numeric(14, 3);
  v_new_stock numeric(14, 3);
  v_orig_order_id uuid := (p_payload ->> 'original_order_id')::uuid;
  v_orig_order public.orders%ROWTYPE;
  v_already_refunded numeric(12, 3) := 0;
  v_refund_total numeric(12, 3) := greatest(0, CASE
    WHEN trim(coalesce(p_payload ->> 'total', '')) ~ '^-?[0-9]+(\.[0-9]+)?$'
    THEN trim(p_payload ->> 'total')::numeric
    ELSE 0
  END);
  v_orig_phone text;
  v_pts_to_reverse bigint := greatest(0, floor(v_refund_total / 10)::bigint);
  v_pts_to_restore bigint := 0;
  v_is_full_return boolean := false;
  v_zatca_icv integer := CASE
    WHEN coalesce(p_payload ->> 'zatca_icv', '') ~ '^[0-9]{1,9}$' THEN (p_payload ->> 'zatca_icv')::integer
    ELSE NULL
  END;
  v_zatca_hash text := p_payload ->> 'zatca_hash';
  v_shift_id uuid := CASE
    WHEN trim(coalesce(p_payload ->> 'shift_id', '')) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN trim(p_payload ->> 'shift_id')::uuid
    ELSE NULL
  END;
  v_actor_staff_id uuid := CASE
    WHEN trim(coalesce(p_payload ->> 'actor_staff_id', '')) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN trim(p_payload ->> 'actor_staff_id')::uuid
    ELSE NULL
  END;
  v_items_json jsonb := CASE WHEN jsonb_typeof(p_payload -> 'items') = 'array' THEN p_payload -> 'items' ELSE '[]'::jsonb END;
  v_credit_note_number text := coalesce(nullif(trim(coalesce(p_payload ->> 'credit_note_number', '')), ''), 'CN-' || left(v_client_event_id::text, 8));
  v_exceeded_qty boolean := false;
BEGIN
  IF NOT (v_tenant_id IN (SELECT private.get_user_tenant_ids()) OR (SELECT private.is_super_admin())) THEN
    RAISE EXCEPTION 'UNAUTHORIZED_TENANT';
  END IF;

  IF NOT (SELECT private.is_tenant_subscription_active(v_tenant_id)) THEN
    RAISE EXCEPTION 'TENANT_SUBSCRIPTION_INACTIVE';
  END IF;

  IF NOT (SELECT private.has_user_permission(v_tenant_id, 'canRefund')) THEN
    RAISE EXCEPTION 'UNAUTHORIZED_REFUND';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.branches WHERE id = v_branch_id AND tenant_id = v_tenant_id) THEN
    RAISE EXCEPTION 'INVALID_BRANCH_FOR_TENANT';
  END IF;

  -- Lock original order row FOR UPDATE to prevent concurrent duplicate / over-refunds
  SELECT * INTO v_orig_order
  FROM public.orders
  WHERE id = v_orig_order_id AND tenant_id = v_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORIGINAL_ORDER_NOT_FOUND';
  END IF;

  IF v_orig_order.branch_id <> v_branch_id THEN
    RAISE EXCEPTION 'CROSS_BRANCH_RETURN_NOT_ALLOWED';
  END IF;

  SELECT id INTO v_existing_id FROM public.credit_notes WHERE client_event_id = v_client_event_id AND tenant_id = v_tenant_id LIMIT 1;
  IF v_existing_id IS NOT NULL THEN
    RETURN jsonb_build_object('credit_note_id', v_existing_id, 'deduplicated', true);
  END IF;

  IF v_refund_total <= 0 AND jsonb_array_length(v_items_json) = 0 THEN
    RAISE EXCEPTION 'INVALID_REFUND_AMOUNT';
  END IF;

  -- Guard against infinite zero-total or over-quantity BOM restock abuse
  IF jsonb_array_length(v_items_json) > 0 THEN
    SELECT EXISTS (
      WITH req_qty AS (
        SELECT
          it ->> 'product_id' AS pid,
          sum(CASE WHEN coalesce(it ->> 'qty', '') ~ '^[0-9]+(\.[0-9]+)?$' THEN greatest(0, (it ->> 'qty')::numeric) ELSE 0 END) AS qty
        FROM jsonb_array_elements(v_items_json) it
        GROUP BY it ->> 'product_id'
      ),
      orig_qty AS (
        SELECT
          it ->> 'product_id' AS pid,
          sum(CASE WHEN coalesce(it ->> 'qty', '') ~ '^[0-9]+(\.[0-9]+)?$' THEN greatest(0, (it ->> 'qty')::numeric) ELSE 0 END) AS qty
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_orig_order.items) = 'array' THEN v_orig_order.items ELSE '[]'::jsonb END) it
        GROUP BY it ->> 'product_id'
      ),
      prev_ret AS (
        SELECT
          it ->> 'product_id' AS pid,
          sum(CASE WHEN coalesce(it ->> 'qty', '') ~ '^[0-9]+(\.[0-9]+)?$' THEN greatest(0, (it ->> 'qty')::numeric) ELSE 0 END) AS qty
        FROM public.credit_notes cn,
             LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(cn.items) = 'array' THEN cn.items ELSE '[]'::jsonb END) it
        WHERE cn.original_order_id = v_orig_order_id AND cn.tenant_id = v_tenant_id
        GROUP BY it ->> 'product_id'
      )
      SELECT 1
      FROM req_qty r
      LEFT JOIN orig_qty o ON o.pid = r.pid
      LEFT JOIN prev_ret p ON p.pid = r.pid
      WHERE r.qty > 0 AND (coalesce(p.qty, 0) + r.qty) > coalesce(o.qty, 0) + 0.001
    ) INTO v_exceeded_qty;

    IF v_exceeded_qty THEN
      RAISE EXCEPTION 'REFUND_EXCEEDS_ORDER_TOTAL';
    END IF;
  END IF;

  SELECT coalesce(sum(total), 0) INTO v_already_refunded
  FROM public.credit_notes
  WHERE original_order_id = v_orig_order_id AND tenant_id = v_tenant_id;

  IF v_already_refunded + v_refund_total > v_orig_order.total + 0.01 THEN
    RAISE EXCEPTION 'REFUND_EXCEEDS_ORDER_TOTAL';
  END IF;

  IF v_shift_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.shifts WHERE id = v_shift_id AND tenant_id = v_tenant_id
  ) THEN
    v_shift_id := NULL;
  END IF;

  IF v_actor_staff_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.staff_members WHERE id = v_actor_staff_id AND tenant_id = v_tenant_id
  ) THEN
    v_actor_staff_id := NULL;
  END IF;

  -- Authorize transaction-local fiscal INSERT (enforced by credit_notes_insert_tenant RLS policy)
  PERFORM pg_catalog.set_config('nuzum.allow_fiscal_insert', v_tenant_id::text, true);

  INSERT INTO public.credit_notes (
    id, client_event_id, tenant_id, branch_id, shift_id, original_order_id, original_invoice_number,
    credit_note_number, reason, refund_method, restock_bom, items,
    subtotal, discount_share, vat_amount, total, total_cost,
    actor_staff_id, actor_name, zatca_icv, zatca_uuid, zatca_hash, zatca_pih, zatca_status, zatca_xml, created_at
  )
  VALUES (
    CASE
      WHEN trim(coalesce(p_payload ->> 'id', '')) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN trim(p_payload ->> 'id')::uuid
      ELSE gen_random_uuid()
    END,
    v_client_event_id,
    v_tenant_id,
    v_branch_id,
    v_shift_id,
    v_orig_order_id,
    coalesce(p_payload ->> 'original_invoice_number', ''),
    v_credit_note_number,
    coalesce(p_payload ->> 'reason', 'مرتجع'),
    coalesce(p_payload ->> 'refund_method', 'cash'),
    v_restock,
    v_items_json,
    greatest(0, CASE WHEN trim(coalesce(p_payload ->> 'subtotal', '')) ~ '^-?[0-9]+(\.[0-9]+)?$' THEN trim(p_payload ->> 'subtotal')::numeric ELSE 0 END),
    greatest(0, CASE WHEN trim(coalesce(p_payload ->> 'discount_share', '')) ~ '^-?[0-9]+(\.[0-9]+)?$' THEN trim(p_payload ->> 'discount_share')::numeric ELSE 0 END),
    greatest(0, CASE WHEN trim(coalesce(p_payload ->> 'vat_amount', '')) ~ '^-?[0-9]+(\.[0-9]+)?$' THEN trim(p_payload ->> 'vat_amount')::numeric ELSE 0 END),
    v_refund_total,
    greatest(0, CASE WHEN trim(coalesce(p_payload ->> 'total_cost', '')) ~ '^-?[0-9]+(\.[0-9]+)?$' THEN trim(p_payload ->> 'total_cost')::numeric ELSE 0 END),
    v_actor_staff_id,
    coalesce(p_payload ->> 'actor_name', ''),
    v_zatca_icv,
    CASE
      WHEN trim(coalesce(p_payload ->> 'zatca_uuid', '')) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN trim(p_payload ->> 'zatca_uuid')::uuid
      ELSE NULL
    END,
    v_zatca_hash,
    p_payload ->> 'zatca_pih',
    coalesce(p_payload ->> 'zatca_status', 'pending_report'),
    p_payload ->> 'zatca_xml',
    coalesce(nullif(trim(coalesce(p_payload ->> 'created_at', '')), '')::timestamptz, now())
  )
  ON CONFLICT (client_event_id) DO NOTHING
  RETURNING id INTO v_cn_id;

  IF v_cn_id IS NULL THEN
    SELECT id INTO v_existing_id FROM public.credit_notes WHERE client_event_id = v_client_event_id AND tenant_id = v_tenant_id LIMIT 1;
    IF v_existing_id IS NULL THEN
      RAISE EXCEPTION 'CLIENT_EVENT_ID_CONFLICT';
    END IF;
    RETURN jsonb_build_object('credit_note_id', v_existing_id, 'deduplicated', true);
  END IF;

  IF v_restock THEN
    FOR v_rec IN
      SELECT
        n.material_id,
        rm.name AS material_name,
        rm.unit,
        round(sum(n.need), 3) AS total_add,
        string_agg(DISTINCT n.item_name, '، ') AS item_names
      FROM private.item_material_needs(v_tenant_id, v_items_json) n
      JOIN public.raw_materials rm
        ON rm.id = n.material_id
       AND rm.tenant_id = v_tenant_id
       AND rm.branch_id = v_branch_id
      GROUP BY n.material_id, rm.name, rm.unit
      ORDER BY n.material_id
    LOOP
      v_add := coalesce(v_rec.total_add, 0);
      IF v_add > 0 THEN
        PERFORM 1 FROM public.raw_materials WHERE id = v_rec.material_id FOR UPDATE;
        UPDATE public.raw_materials
        SET current_stock = round(current_stock + v_add, 3),
            updated_at = now()
        WHERE id = v_rec.material_id
        RETURNING current_stock INTO v_new_stock;

        INSERT INTO public.stock_movements (
          tenant_id, branch_id, material_id, material_name, unit, delta_qty, balance_after, reason_type, ref_id, actor_name, note
        )
        VALUES (
          v_tenant_id, v_branch_id, v_rec.material_id, v_rec.material_name, v_rec.unit,
          v_add, v_new_stock, 'return_restock', v_credit_note_number,
          coalesce(p_payload ->> 'actor_name', ''),
          left('إرجاع مخزون لمرتجع ' || coalesce(v_rec.item_names, ''), 200)
        );
      END IF;
    END LOOP;
  END IF;

  -- Reverse customer earned loyalty points, restore redeemed points proportionally, and adjust visits on full return
  v_orig_phone := nullif(private.normalize_customer_phone(v_orig_order.customer_phone), '');
  v_is_full_return := (
    v_orig_order.total > 0
    AND v_already_refunded < (v_orig_order.total - 0.01)
    AND (v_already_refunded + v_refund_total) >= (v_orig_order.total - 0.01)
  );
  IF v_orig_order.total > 0 AND coalesce(v_orig_order.loyalty_points_redeemed, 0) > 0 THEN
    v_pts_to_restore := greatest(
      0,
      floor(v_orig_order.loyalty_points_redeemed * least(1::numeric, v_refund_total / v_orig_order.total))::bigint
    );
  END IF;

  IF v_orig_phone IS NOT NULL AND v_refund_total > 0 THEN
    UPDATE public.customers
    SET loyalty_points = greatest(0, loyalty_points - v_pts_to_reverse + v_pts_to_restore),
        total_spent = greatest(0, round(total_spent - v_refund_total, 3)),
        visits_count = CASE WHEN v_is_full_return THEN greatest(0, visits_count - 1) ELSE visits_count END,
        stamps = CASE
          WHEN v_is_full_return THEN greatest(0, stamps
            - CASE
              WHEN coalesce(v_orig_order.sale_info ->> 'stamps_earned', '') ~ '^[0-9]{1,6}$' THEN (v_orig_order.sale_info ->> 'stamps_earned')::integer
              ELSE 0
            END
            + CASE
              WHEN coalesce(v_orig_order.sale_info ->> 'stamps_used', '') ~ '^[0-9]{1,6}$' THEN (v_orig_order.sale_info ->> 'stamps_used')::integer
              ELSE 0
            END)
          ELSE stamps
        END
    WHERE tenant_id = v_tenant_id
      AND private.normalize_customer_phone(phone) = v_orig_phone;
  END IF;

  -- Advance tenant ZATCA ICV/PIH chain atomically
  PERFORM private.advance_tenant_zatca_state(v_tenant_id, v_zatca_icv, v_zatca_hash);

  RETURN jsonb_build_object('credit_note_id', v_cn_id, 'deduplicated', false);
END;
$$;

-- 7E-2. Atomic Concurrent-Safe Raw Material Stock Delta RPC (H-08: prevents purchase/adjust sync from clobbering concurrent BOM deductions)
CREATE OR REPLACE FUNCTION public.apply_raw_material_stock_delta(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id uuid := (p_payload ->> 'tenant_id')::uuid;
  v_branch_id uuid := (p_payload ->> 'branch_id')::uuid;
  v_material_id uuid := (p_payload ->> 'material_id')::uuid;
  v_movement_id uuid := CASE
    WHEN trim(coalesce(p_payload ->> 'movement_id', '')) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN trim(p_payload ->> 'movement_id')::uuid
    ELSE gen_random_uuid()
  END;
  v_delta numeric(14, 3) := CASE
    WHEN trim(coalesce(p_payload ->> 'delta_qty', '')) ~ '^-?[0-9]+(\.[0-9]+)?$'
    THEN round(trim(p_payload ->> 'delta_qty')::numeric, 3)
    ELSE 0
  END;
  v_unit_cost numeric(12, 3) := CASE
    WHEN trim(coalesce(p_payload ->> 'unit_cost', '')) ~ '^[0-9]+(\.[0-9]+)?$'
    THEN round(trim(p_payload ->> 'unit_cost')::numeric, 3)
    ELSE NULL
  END;
  v_reason text := coalesce(nullif(trim(coalesce(p_payload ->> 'reason_type', '')), ''), 'manual_adjust');
  v_mat public.raw_materials%ROWTYPE;
  v_new_stock numeric(14, 3);
BEGIN
  IF NOT (v_tenant_id IN (SELECT private.get_user_tenant_ids()) OR (SELECT private.is_super_admin())) THEN
    RAISE EXCEPTION 'UNAUTHORIZED_TENANT';
  END IF;

  IF NOT (SELECT private.is_tenant_subscription_active(v_tenant_id)) THEN
    RAISE EXCEPTION 'TENANT_SUBSCRIPTION_INACTIVE';
  END IF;

  IF NOT (
    (SELECT private.has_user_permission(v_tenant_id, 'canManageCatalog'))
    OR (SELECT private.has_user_permission(v_tenant_id, 'canManagePurchases'))
  ) THEN
    RAISE EXCEPTION 'UNAUTHORIZED_STOCK_UPDATE';
  END IF;

  IF v_reason NOT IN ('sale_bom', 'purchase', 'manual_adjust', 'return_restock', 'waste') THEN
    v_reason := 'manual_adjust';
  END IF;

  -- Idempotency guard: if this exact stock movement already committed, do not double-apply delta
  IF EXISTS (
    SELECT 1 FROM public.stock_movements
    WHERE id = v_movement_id AND tenant_id = v_tenant_id
  ) THEN
    SELECT current_stock INTO v_new_stock
    FROM public.raw_materials
    WHERE id = v_material_id AND tenant_id = v_tenant_id
    LIMIT 1;
    RETURN jsonb_build_object(
      'movement_id', v_movement_id,
      'current_stock', coalesce(v_new_stock, 0),
      'deduplicated', true
    );
  END IF;

  SELECT * INTO v_mat
  FROM public.raw_materials
  WHERE id = v_material_id AND tenant_id = v_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('movement_id', v_movement_id, 'skipped', true);
  END IF;

  v_new_stock := greatest(0, round(coalesce(v_mat.current_stock, 0) + v_delta, 3));

  UPDATE public.raw_materials
  SET current_stock = v_new_stock,
      unit_cost = CASE WHEN v_unit_cost IS NOT NULL AND v_unit_cost > 0 THEN v_unit_cost ELSE unit_cost END,
      updated_at = now()
  WHERE id = v_material_id AND tenant_id = v_tenant_id;

  INSERT INTO public.stock_movements (
    id, tenant_id, branch_id, material_id, material_name, unit,
    delta_qty, balance_after, reason_type, ref_id, actor_name, note, created_at
  )
  VALUES (
    v_movement_id,
    v_tenant_id,
    coalesce(v_branch_id, v_mat.branch_id),
    v_material_id,
    coalesce(nullif(trim(coalesce(p_payload ->> 'material_name', '')), ''), v_mat.name),
    coalesce(nullif(trim(coalesce(p_payload ->> 'unit', '')), ''), v_mat.unit),
    v_delta,
    v_new_stock,
    v_reason,
    left(coalesce(p_payload ->> 'ref_id', 'ADJ'), 64),
    left(coalesce(p_payload ->> 'actor_name', ''), 120),
    left(coalesce(p_payload ->> 'note', ''), 240),
    coalesce(nullif(trim(coalesce(p_payload ->> 'created_at', '')), '')::timestamptz, now())
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN jsonb_build_object(
    'movement_id', v_movement_id,
    'current_stock', v_new_stock,
    'deduplicated', false
  );
END;
$$;
GRANT EXECUTE ON FUNCTION public.apply_raw_material_stock_delta(jsonb) TO authenticated;

-- 7F. Verify Supervisor/Staff PIN securely with server-side rate limiting without exposing pin_hash
CREATE TABLE IF NOT EXISTS private.pin_verify_attempts (
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);

CREATE OR REPLACE FUNCTION public.verify_staff_pin(
  p_tenant_id uuid,
  p_pin_hash text,
  p_require_supervisor boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_attempt private.pin_verify_attempts%ROWTYPE;
  v_next_attempts integer;
  v_staff public.staff_members%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT (p_tenant_id IN (SELECT private.get_user_tenant_ids()) OR (SELECT private.is_super_admin())) THEN
    RETURN jsonb_build_object('verified', false);
  END IF;

  INSERT INTO private.pin_verify_attempts (tenant_id, user_id, attempts, locked_until, updated_at)
  VALUES (p_tenant_id, v_uid, 0, NULL, now())
  ON CONFLICT (tenant_id, user_id) DO NOTHING;

  SELECT * INTO v_attempt
  FROM private.pin_verify_attempts
  WHERE tenant_id = p_tenant_id AND user_id = v_uid
  FOR UPDATE;

  IF v_attempt.locked_until IS NOT NULL AND v_attempt.locked_until > now() THEN
    RETURN jsonb_build_object(
      'verified', false,
      'locked', true,
      'retry_after_sec', greatest(1, ceil(extract(epoch FROM (v_attempt.locked_until - now())))::integer)
    );
  END IF;

  SELECT * INTO v_staff
  FROM public.staff_members
  WHERE tenant_id = p_tenant_id
    AND active = true
    AND pin_hash = p_pin_hash
    AND (NOT p_require_supervisor OR role IN ('owner', 'manager'))
  ORDER BY created_at ASC
  LIMIT 1;

  IF NOT FOUND THEN
    v_next_attempts := coalesce(v_attempt.attempts, 0) + 1;
    UPDATE private.pin_verify_attempts
    SET attempts = CASE WHEN v_next_attempts >= 10 THEN 0 ELSE v_next_attempts END,
        locked_until = CASE WHEN v_next_attempts >= 10 THEN now() + interval '5 minutes' ELSE NULL END,
        updated_at = now()
    WHERE tenant_id = p_tenant_id AND user_id = v_uid;
    RETURN jsonb_build_object(
      'verified', false,
      'locked', v_next_attempts >= 10,
      'retry_after_sec', CASE WHEN v_next_attempts >= 10 THEN 300 ELSE 0 END
    );
  END IF;

  UPDATE private.pin_verify_attempts
  SET attempts = 0, locked_until = NULL, updated_at = now()
  WHERE tenant_id = p_tenant_id AND user_id = v_uid;

  RETURN jsonb_build_object(
    'verified', true,
    'staff_id', v_staff.id,
    'staff_name', v_staff.name,
    'role', v_staff.role,
    'permissions', v_staff.permissions
  );
END;
$$;

-- Dedicated owner/manager PIN uniqueness checker that does NOT burn verify_staff_pin rate-limit budget
CREATE OR REPLACE FUNCTION public.check_staff_pin_in_use(
  p_tenant_id uuid,
  p_pin_hash text,
  p_exclude_staff_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conflict public.staff_members%ROWTYPE;
BEGIN
  IF NOT ((SELECT private.is_super_admin()) OR (SELECT private.get_user_can_manage_staff(p_tenant_id))) THEN
    RETURN jsonb_build_object('in_use', false);
  END IF;

  SELECT * INTO v_conflict
  FROM public.staff_members
  WHERE tenant_id = p_tenant_id
    AND pin_hash = p_pin_hash
    AND (p_exclude_staff_id IS NULL OR id <> p_exclude_staff_id)
  ORDER BY created_at ASC
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object('in_use', true, 'staff_id', v_conflict.id, 'staff_name', v_conflict.name);
  END IF;

  RETURN jsonb_build_object('in_use', false);
END;
$$;
REVOKE ALL ON FUNCTION public.check_staff_pin_in_use(uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_staff_pin_in_use(uuid, text, uuid) TO authenticated;

-- 7G. Sync public_order_status automatically when KDS ticket updates
CREATE OR REPLACE FUNCTION public.sync_kds_to_public_order_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.public_order_status
  SET status = NEW.status,
      pager_number = CASE WHEN NEW.pager_number <> '' THEN NEW.pager_number ELSE pager_number END,
      updated_at = now()
  WHERE kds_ticket_id = NEW.id;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_kds_public_status ON public.kds_tickets;
CREATE TRIGGER trg_sync_kds_public_status
  AFTER UPDATE OF status, pager_number, last_ring_at ON public.kds_tickets
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_kds_to_public_order_status();

-- 7H. Sync public_order_status automatically when QR pending order is accepted/rejected
CREATE OR REPLACE FUNCTION public.sync_qr_order_to_public_order_status()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.status IN ('accepted', 'rejected') THEN
    UPDATE public.public_order_status
    SET status = CASE
          WHEN NEW.status = 'rejected' THEN 'rejected'
          WHEN status = 'pending' THEN 'accepted'
          ELSE status
        END,
        pager_number = CASE WHEN NEW.pager_number <> '' THEN NEW.pager_number ELSE pager_number END,
        updated_at = now()
    WHERE qr_order_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_qr_order_public_status ON public.qr_pending_orders;
CREATE TRIGGER trg_sync_qr_order_public_status
  AFTER UPDATE OF status, pager_number ON public.qr_pending_orders
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_qr_order_to_public_order_status();

-- 7I. Anonymous Customer CSAT Feedback Gateway (bypasses authenticated-only RLS safely)
CREATE OR REPLACE FUNCTION public.submit_public_feedback(
  p_tenant_id uuid,
  p_qr_order_id uuid,
  p_pager_number text,
  p_rating integer,
  p_comment text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_fb_id uuid;
  v_safe_qr_order_id uuid := NULL;
BEGIN
  IF p_rating IS NULL OR p_rating < 1 OR p_rating > 5 THEN
    RAISE EXCEPTION 'INVALID_RATING';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.tenants
    WHERE id = p_tenant_id
      AND subscription_status NOT IN ('suspended', 'expired')
      AND expires_at >= current_date
  ) THEN
    RAISE EXCEPTION 'TENANT_NOT_ACTIVE';
  END IF;

  IF p_qr_order_id IS NOT NULL THEN
    SELECT id INTO v_safe_qr_order_id
    FROM public.qr_pending_orders
    WHERE id = p_qr_order_id AND tenant_id = p_tenant_id
    LIMIT 1;
  END IF;

  INSERT INTO public.feedbacks (tenant_id, qr_order_id, pager_number, rating, comment)
  VALUES (
    p_tenant_id,
    v_safe_qr_order_id,
    left(trim(coalesce(p_pager_number, '')), 24),
    p_rating,
    left(trim(coalesce(p_comment, '')), 500)
  )
  RETURNING id INTO v_fb_id;

  RETURN v_fb_id;
END;
$$;

-- 7J. Zero-PII Customer Loyalty Lookup for Digital Wallet Pass (/m/:slug)
CREATE OR REPLACE FUNCTION public.get_public_customer_loyalty(
  p_tenant_id uuid,
  p_phone text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_norm text := private.normalize_customer_phone(p_phone);
  v_tenant public.tenants%ROWTYPE;
  v_wallet_enabled boolean := false;
  v_points bigint := 0;
  v_visits integer := 0;
BEGIN
  IF length(v_norm) < 7 THEN
    RETURN jsonb_build_object('points', 0, 'visits', 0);
  END IF;

  IF NOT private.check_public_rate_limit('loyalty:' || coalesce(p_tenant_id::text, ''), 60, 300) THEN
    RETURN jsonb_build_object('points', 0, 'visits', 0);
  END IF;

  SELECT * INTO v_tenant
  FROM public.tenants
  WHERE id = p_tenant_id
    AND subscription_status NOT IN ('suspended', 'expired')
    AND expires_at >= current_date
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('points', 0, 'visits', 0);
  END IF;

  SELECT coalesce(
    (v_tenant.feature_overrides ->> 'walletPass')::boolean,
    (pm.features ->> 'walletPass')::boolean,
    false
  )
  INTO v_wallet_enabled
  FROM public.plan_matrix pm
  WHERE pm.plan_id = v_tenant.plan_id
  LIMIT 1;

  IF NOT coalesce(v_wallet_enabled, false)
     OR coalesce((v_tenant.wallet_pass ->> 'enabled')::boolean, true) = false THEN
    RETURN jsonb_build_object('points', 0, 'visits', 0);
  END IF;

  SELECT coalesce(c.loyalty_points, 0), coalesce(c.visits_count, 0)
  INTO v_points, v_visits
  FROM public.customers c
  WHERE c.tenant_id = p_tenant_id
    AND private.normalize_customer_phone(c.phone) = v_norm
  LIMIT 1;

  RETURN jsonb_build_object(
    'points', coalesce(v_points, 0),
    'visits', coalesce(v_visits, 0)
  );
END;
$$;

-- 7K. Zero-PII Single-Order Status Lookup & Public TV Pager Board (Cloud SaaS Safe)
CREATE OR REPLACE FUNCTION public.get_public_order_status(p_status_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', pos.id,
    'pager_number', pos.pager_number,
    'status', pos.status,
    'updated_at', pos.updated_at
  )
  FROM public.public_order_status pos
  WHERE pos.id = p_status_id
    AND pos.updated_at > now() - interval '24 hours'
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.get_public_tv_pager_board(
  p_slug text,
  p_branch_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant public.tenants%ROWTYPE;
  v_branch_id uuid;
  v_kds_enabled boolean := false;
  v_tickets jsonb;
BEGIN
  SELECT * INTO v_tenant
  FROM public.tenants
  WHERE lower(slug) = lower(trim(p_slug))
    AND subscription_status NOT IN ('suspended', 'expired')
    AND expires_at >= current_date
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_kds_enabled := coalesce(
    (v_tenant.feature_overrides ->> 'kdsPager')::boolean,
    (SELECT (pm.features ->> 'kdsPager')::boolean FROM public.plan_matrix pm WHERE pm.plan_id = v_tenant.plan_id),
    false
  );
  IF NOT v_kds_enabled THEN
    RETURN NULL;
  END IF;

  v_branch_id := coalesce(p_branch_id, v_tenant.active_branch_id);

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', k.id,
    'pager_number', k.pager_number,
    'invoice_number', k.invoice_number,
    'table_number', k.table_number,
    'order_type', k.order_type,
    'status', k.status,
    'last_ring_at', k.last_ring_at,
    'updated_at', coalesce(k.last_ring_at, k.ready_at, k.created_at)
  ) ORDER BY coalesce(k.last_ring_at, k.ready_at, k.created_at) DESC), '[]'::jsonb)
  INTO v_tickets
  FROM public.kds_tickets k
  WHERE k.tenant_id = v_tenant.id
    AND (v_branch_id IS NULL OR k.branch_id = v_branch_id)
    AND EXISTS (
      SELECT 1 FROM public.branches b
      WHERE b.id = k.branch_id AND b.tenant_id = v_tenant.id AND b.active = true
    )
    AND k.status IN ('pending', 'preparing', 'ready')
    AND k.created_at > now() - interval '18 hours';

  RETURN jsonb_build_object(
    'tenant', jsonb_build_object(
      'id', v_tenant.id,
      'slug', v_tenant.slug,
      'name_ar', v_tenant.name_ar,
      'name_en', v_tenant.name_en,
      'logo_url', v_tenant.logo_url,
      'logo_emoji', v_tenant.logo_emoji,
      'primary_color', v_tenant.primary_color,
      'accent_color', v_tenant.accent_color,
      'sound_enabled', v_tenant.sound_enabled
    ),
    'branch_id', v_branch_id,
    'tickets', v_tickets
  );
END;
$$;

-- 7I. B2B Wholesale Customer Ordering Portal (/b2b/:slug) — Hidden prices for public, authenticated per-shop custom pricing & server-authoritative order intake
CREATE TABLE IF NOT EXISTS private.b2b_portal_attempts (
  tenant_id uuid NOT NULL,
  phone_key text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, phone_key)
);

CREATE OR REPLACE FUNCTION private.normalize_b2b_phone_digits(p_raw text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_clean text := coalesce(p_raw, '');
BEGIN
  v_clean := translate(v_clean, '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789');
  v_clean := regexp_replace(v_clean, '[^0-9]', '', 'g');
  IF v_clean LIKE '009665%' AND length(v_clean) = 14 THEN
    v_clean := '0' || substr(v_clean, 6);
  ELSIF v_clean LIKE '9665%' AND length(v_clean) = 12 THEN
    v_clean := '0' || substr(v_clean, 4);
  ELSIF v_clean LIKE '5%' AND length(v_clean) = 9 THEN
    v_clean := '0' || v_clean;
  END IF;
  RETURN v_clean;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_b2b_portal_tenant_info(p_slug text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant public.tenants%ROWTYPE;
  v_effective_status text;
  v_branches jsonb;
BEGIN
  SELECT * INTO v_tenant
  FROM public.tenants
  WHERE lower(slug) = lower(trim(coalesce(p_slug, '')))
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_effective_status := CASE
    WHEN v_tenant.subscription_status = 'suspended' THEN 'suspended'
    WHEN v_tenant.subscription_status = 'expired' OR v_tenant.expires_at < current_date THEN 'expired'
    ELSE v_tenant.subscription_status
  END;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', b.id,
    'name', b.name,
    'address', b.address,
    'phone', b.phone
  ) ORDER BY b.created_at ASC), '[]'::jsonb)
  INTO v_branches
  FROM public.branches b
  WHERE b.tenant_id = v_tenant.id AND b.active = true;

  RETURN jsonb_build_object(
    'tenant', jsonb_build_object(
      'id', v_tenant.id,
      'slug', v_tenant.slug,
      'name_ar', v_tenant.name_ar,
      'name_en', v_tenant.name_en,
      'logo_url', v_tenant.logo_url,
      'logo_emoji', v_tenant.logo_emoji,
      'primary_color', v_tenant.primary_color,
      'accent_color', v_tenant.accent_color,
      'phone', v_tenant.phone,
      'address', v_tenant.address,
      'currency_code', v_tenant.currency_code,
      'currency_symbol', v_tenant.currency_symbol,
      'vat_mode', v_tenant.vat_mode,
      'vat_rate', v_tenant.vat_rate,
      'subscription_status', v_effective_status
    ),
    'branches', v_branches
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.authenticate_b2b_portal_customer(
  p_slug text,
  p_phone text,
  p_pin text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant public.tenants%ROWTYPE;
  v_phone_norm text := private.normalize_b2b_phone_digits(p_phone);
  v_pin_clean text := private.normalize_b2b_phone_digits(p_pin);
  v_cust public.customers%ROWTYPE;
  v_attempt private.b2b_portal_attempts%ROWTYPE;
  v_credit_invoiced numeric(14, 3) := 0;
  v_credit_returns numeric(14, 3) := 0;
  v_collected numeric(14, 3) := 0;
  v_current_balance numeric(14, 3) := 0;
  v_overdue_amount numeric(14, 3) := 0;
  v_available_credit numeric(14, 3) := 0;
  v_categories jsonb;
  v_products jsonb;
  v_recent_orders jsonb;
BEGIN
  IF length(v_phone_norm) < 7 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_PHONE', 'error', 'يرجى إدخال رقم جوال صحيح.');
  END IF;

  SELECT * INTO v_tenant
  FROM public.tenants
  WHERE lower(slug) = lower(trim(coalesce(p_slug, '')))
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'TENANT_NOT_FOUND', 'error', 'المعمل غير موجود.');
  END IF;

  IF v_tenant.subscription_status IN ('suspended', 'expired') OR v_tenant.expires_at < current_date THEN
    RETURN jsonb_build_object('ok', false, 'code', 'TENANT_INACTIVE', 'error', 'بوابة الطلبات متوقفة مؤقتاً.');
  END IF;

  INSERT INTO private.b2b_portal_attempts (tenant_id, phone_key, attempts, locked_until, updated_at)
  VALUES (v_tenant.id, v_phone_norm, 0, NULL, now())
  ON CONFLICT (tenant_id, phone_key) DO NOTHING;

  SELECT * INTO v_attempt
  FROM private.b2b_portal_attempts
  WHERE tenant_id = v_tenant.id AND phone_key = v_phone_norm
  FOR UPDATE;

  IF v_attempt.locked_until IS NOT NULL AND v_attempt.locked_until > now() THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'RATE_LIMITED',
      'error', 'تم تعليق المحاولات مؤقتاً لـ 5 دقائق حفاظاً على أمان حسابك.'
    );
  END IF;

  SELECT * INTO v_cust
  FROM public.customers
  WHERE tenant_id = v_tenant.id
    AND (customer_type = 'wholesale' OR credit_enabled = true)
    AND private.normalize_b2b_phone_digits(phone) = v_phone_norm
  LIMIT 1;

  IF NOT FOUND THEN
    UPDATE private.b2b_portal_attempts
    SET attempts = attempts + 1,
        locked_until = CASE WHEN attempts + 1 >= 6 THEN now() + interval '5 minutes' ELSE NULL END,
        updated_at = now()
    WHERE tenant_id = v_tenant.id AND phone_key = v_phone_norm;
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'CUSTOMER_NOT_FOUND',
      'error', 'رقم الجوال غير مسجّل ضمن عملاء الجملة المعتمدين لدى هذا المعمل.'
    );
  END IF;

  IF nullif(trim(coalesce(v_cust.portal_pin, '')), '') IS NOT NULL THEN
    IF v_pin_clean = '' THEN
      RETURN jsonb_build_object(
        'ok', false,
        'code', 'PIN_REQUIRED',
        'pin_required', true,
        'customer_name', v_cust.name,
        'error', 'يرجى إدخال رمز الدخول الخاص بحسابك للمتابعة.'
      );
    END IF;
    IF private.normalize_b2b_phone_digits(v_cust.portal_pin) <> v_pin_clean THEN
      UPDATE private.b2b_portal_attempts
      SET attempts = attempts + 1,
          locked_until = CASE WHEN attempts + 1 >= 5 THEN now() + interval '5 minutes' ELSE NULL END,
          updated_at = now()
      WHERE tenant_id = v_tenant.id AND phone_key = v_phone_norm;
      RETURN jsonb_build_object(
        'ok', false,
        'code', 'INVALID_PIN',
        'pin_required', true,
        'error', 'رمز الدخول غير صحيح — تأكد من الرمز أو تواصل مع المعمل.'
      );
    END IF;
  END IF;

  UPDATE private.b2b_portal_attempts
  SET attempts = 0, locked_until = NULL, updated_at = now()
  WHERE tenant_id = v_tenant.id AND phone_key = v_phone_norm;

  -- Compute live credit balance for this customer
  SELECT
    coalesce(sum(CASE WHEN payment_method = 'credit' THEN greatest(0, coalesce(credit_amount, total - cash_paid - card_paid)) ELSE 0 END), 0),
    coalesce(sum(CASE WHEN payment_method = 'credit' AND due_date IS NOT NULL AND due_date < current_date THEN greatest(0, coalesce(credit_amount, total - cash_paid - card_paid)) ELSE 0 END), 0)
  INTO v_credit_invoiced, v_overdue_amount
  FROM public.orders
  WHERE tenant_id = v_tenant.id
    AND (customer_id = v_cust.id OR private.normalize_b2b_phone_digits(customer_phone) = v_phone_norm);

  SELECT coalesce(sum(cn.total), 0)
  INTO v_credit_returns
  FROM public.credit_notes cn
  JOIN public.orders o ON o.id = cn.original_order_id AND o.tenant_id = v_tenant.id
  WHERE cn.tenant_id = v_tenant.id
    AND o.payment_method = 'credit'
    AND (o.customer_id = v_cust.id OR private.normalize_b2b_phone_digits(o.customer_phone) = v_phone_norm);

  SELECT coalesce(sum(amount), 0)
  INTO v_collected
  FROM public.customer_payments
  WHERE tenant_id = v_tenant.id
    AND (customer_id = v_cust.id OR private.normalize_b2b_phone_digits(customer_phone) = v_phone_norm);

  v_current_balance := greatest(0, round(coalesce(v_cust.opening_balance, 0) + v_credit_invoiced - v_credit_returns - v_collected, 2));
  v_overdue_amount := least(v_current_balance, greatest(0, round(v_overdue_amount - v_credit_returns - v_collected, 2)));
  v_available_credit := CASE
    WHEN coalesce(v_cust.credit_limit, 0) > 0 THEN greatest(0, round(v_cust.credit_limit - v_current_balance, 2))
    ELSE 0
  END;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id,
    'name_ar', c.name_ar,
    'name_en', c.name_en,
    'emoji', c.emoji,
    'sort_order', c.sort_order
  ) ORDER BY c.sort_order ASC), '[]'::jsonb)
  INTO v_categories
  FROM public.categories c
  WHERE c.tenant_id = v_tenant.id AND c.active = true;

  -- Personalized product catalog: strictly strips cost & other customers' prices; resolves custom_prices > wholesale_price > price
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id,
    'category_id', p.category_id,
    'name_ar', p.name_ar,
    'name_en', p.name_en,
    'description_ar', p.description,
    'emoji', p.emoji,
    'image_url', p.image_url,
    'retail_price', p.price,
    'unit_price', CASE
      WHEN (v_cust.custom_prices ->> p.id::text) IS NOT NULL
           AND (v_cust.custom_prices ->> p.id::text) ~ '^[0-9]+(\.[0-9]+)?$'
           AND ((v_cust.custom_prices ->> p.id::text)::numeric > 0)
      THEN round((v_cust.custom_prices ->> p.id::text)::numeric, 2)
      WHEN p.wholesale_price IS NOT NULL AND p.wholesale_price > 0
      THEN round(p.wholesale_price, 2)
      ELSE round(p.price, 2)
    END,
    'price_source', CASE
      WHEN (v_cust.custom_prices ->> p.id::text) IS NOT NULL
           AND (v_cust.custom_prices ->> p.id::text) ~ '^[0-9]+(\.[0-9]+)?$'
           AND ((v_cust.custom_prices ->> p.id::text)::numeric > 0)
      THEN 'custom'
      WHEN p.wholesale_price IS NOT NULL AND p.wholesale_price > 0
      THEN 'wholesale'
      ELSE 'retail'
    END
  ) ORDER BY p.name_ar ASC), '[]'::jsonb)
  INTO v_products
  FROM public.products p
  JOIN public.categories c ON c.id = p.category_id AND c.tenant_id = v_tenant.id AND c.active = true
  WHERE p.tenant_id = v_tenant.id AND p.available = true;

  -- Recent 6 B2B pre-orders (for status tracking & 1-click Repeat Last Order)
  SELECT coalesce(jsonb_agg(sub.obj ORDER BY sub.created_at DESC), '[]'::jsonb)
  INTO v_recent_orders
  FROM (
    SELECT
      po.created_at,
      jsonb_build_object(
        'id', po.id,
        'order_number', po.order_number,
        'delivery_date', po.delivery_date,
        'delivery_time', po.delivery_time,
        'fulfillment_type', po.fulfillment_type,
        'status', po.status,
        'total_amount', po.total_amount,
        'items', po.items,
        'notes', po.notes,
        'created_at', po.created_at
      ) AS obj
    FROM public.pre_orders po
    WHERE po.tenant_id = v_tenant.id
      AND (po.customer_id = v_cust.id OR private.normalize_b2b_phone_digits(po.customer_phone) = v_phone_norm)
    ORDER BY po.created_at DESC
    LIMIT 6
  ) sub;

  RETURN jsonb_build_object(
    'ok', true,
    'customer', jsonb_build_object(
      'id', v_cust.id,
      'name', v_cust.name,
      'phone', v_cust.phone,
      'customer_type', v_cust.customer_type,
      'credit_enabled', v_cust.credit_enabled,
      'credit_limit', v_cust.credit_limit,
      'payment_terms_days', v_cust.payment_terms_days,
      'current_balance', v_current_balance,
      'overdue_amount', v_overdue_amount,
      'available_credit', v_available_credit
    ),
    'categories', v_categories,
    'products', v_products,
    'recent_orders', v_recent_orders
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_b2b_portal_order(p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_slug text := lower(trim(coalesce(p_payload ->> 'slug', '')));
  v_phone_norm text := private.normalize_b2b_phone_digits(p_payload ->> 'phone');
  v_pin_clean text := private.normalize_b2b_phone_digits(p_payload ->> 'pin');
  v_branch_id uuid;
  v_tenant public.tenants%ROWTYPE;
  v_cust public.customers%ROWTYPE;
  v_raw_items jsonb := coalesce(p_payload -> 'items', '[]'::jsonb);
  v_item jsonb;
  v_prod public.products%ROWTYPE;
  v_qty numeric(12, 3);
  v_unit_price numeric(12, 3);
  v_line_total numeric(12, 3);
  v_clean_items jsonb := '[]'::jsonb;
  v_items_sum numeric(12, 3) := 0;
  v_total_amount numeric(12, 3) := 0;
  v_delivery_date date := coalesce(nullif(trim(coalesce(p_payload ->> 'delivery_date', '')), '')::date, current_date + 1);
  v_delivery_time text := left(coalesce(nullif(trim(coalesce(p_payload ->> 'delivery_time', '')), ''), '07:00'), 16);
  v_fulfillment text := CASE WHEN (p_payload ->> 'fulfillment_type') = 'pickup' THEN 'pickup' ELSE 'delivery' END;
  v_address text := left(trim(coalesce(p_payload ->> 'delivery_address', '')), 240);
  v_notes text := left(trim(coalesce(p_payload ->> 'notes', '')), 300);
  v_client_event_id uuid;
  v_existing public.pre_orders%ROWTYPE;
  v_next_seq integer;
  v_order_number text;
  v_new_id uuid := gen_random_uuid();
BEGIN
  SELECT * INTO v_tenant FROM public.tenants WHERE lower(slug) = v_slug LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'TENANT_NOT_FOUND';
  END IF;
  IF v_tenant.subscription_status IN ('suspended', 'expired') OR v_tenant.expires_at < current_date THEN
    RAISE EXCEPTION 'TENANT_SUBSCRIPTION_INACTIVE';
  END IF;

  SELECT * INTO v_cust
  FROM public.customers
  WHERE tenant_id = v_tenant.id
    AND (customer_type = 'wholesale' OR credit_enabled = true)
    AND private.normalize_b2b_phone_digits(phone) = v_phone_norm
  LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CUSTOMER_NOT_FOUND';
  END IF;

  IF nullif(trim(coalesce(v_cust.portal_pin, '')), '') IS NOT NULL
     AND private.normalize_b2b_phone_digits(v_cust.portal_pin) <> v_pin_clean THEN
    RAISE EXCEPTION 'INVALID_PIN';
  END IF;

  IF nullif(trim(coalesce(p_payload ->> 'branch_id', '')), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT id INTO v_branch_id
    FROM public.branches
    WHERE id = (p_payload ->> 'branch_id')::uuid AND tenant_id = v_tenant.id AND active = true
    LIMIT 1;
  END IF;
  IF v_branch_id IS NULL THEN
    SELECT id INTO v_branch_id
    FROM public.branches
    WHERE tenant_id = v_tenant.id AND active = true
    ORDER BY created_at ASC
    LIMIT 1;
  END IF;
  IF v_branch_id IS NULL THEN
    RAISE EXCEPTION 'BRANCH_NOT_FOUND';
  END IF;

  v_client_event_id := CASE
    WHEN trim(coalesce(p_payload ->> 'client_event_id', '')) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN (p_payload ->> 'client_event_id')::uuid
    ELSE gen_random_uuid()
  END;

  SELECT * INTO v_existing FROM public.pre_orders WHERE client_event_id = v_client_event_id LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'ok', true,
      'id', v_existing.id,
      'order_number', v_existing.order_number,
      'total_amount', v_existing.total_amount,
      'deduplicated', true
    );
  END IF;

  IF jsonb_typeof(v_raw_items) <> 'array' OR jsonb_array_length(v_raw_items) = 0 THEN
    RAISE EXCEPTION 'EMPTY_ORDER_ITEMS';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_raw_items) LOOP
    IF NOT (coalesce(v_item ->> 'product_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
      CONTINUE;
    END IF;
    SELECT p.* INTO v_prod
    FROM public.products p
    JOIN public.categories c ON c.id = p.category_id AND c.tenant_id = v_tenant.id AND c.active = true
    WHERE p.id = (v_item ->> 'product_id')::uuid AND p.tenant_id = v_tenant.id AND p.available = true
    LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'PRODUCT_UNAVAILABLE';
    END IF;

    v_qty := round(least(5000, greatest(0.1, coalesce((v_item ->> 'qty')::numeric, 1))), 3);
    v_unit_price := CASE
      WHEN (v_cust.custom_prices ->> v_prod.id::text) IS NOT NULL
           AND (v_cust.custom_prices ->> v_prod.id::text) ~ '^[0-9]+(\.[0-9]+)?$'
           AND ((v_cust.custom_prices ->> v_prod.id::text)::numeric > 0)
      THEN round((v_cust.custom_prices ->> v_prod.id::text)::numeric, 2)
      WHEN v_prod.wholesale_price IS NOT NULL AND v_prod.wholesale_price > 0
      THEN round(v_prod.wholesale_price, 2)
      ELSE round(v_prod.price, 2)
    END;
    v_line_total := round(v_qty * v_unit_price, 2);
    v_items_sum := round(v_items_sum + v_line_total, 2);

    v_clean_items := v_clean_items || jsonb_build_array(jsonb_build_object(
      'product_id', v_prod.id,
      'name_ar', v_prod.name_ar,
      'unit', left(coalesce(nullif(trim(coalesce(v_item ->> 'unit', '')), ''), 'علبة'), 24),
      'qty', v_qty,
      'unit_price', v_unit_price,
      'line_total', v_line_total,
      'notes', left(trim(coalesce(v_item ->> 'notes', '')), 120)
    ));
  END LOOP;

  IF jsonb_array_length(v_clean_items) = 0 THEN
    RAISE EXCEPTION 'EMPTY_ORDER_ITEMS';
  END IF;

  v_total_amount := CASE
    WHEN v_tenant.vat_mode = 'exclusive' AND v_tenant.vat_rate > 0
    THEN round(v_items_sum * (1 + v_tenant.vat_rate / 100.0), 2)
    ELSE v_items_sum
  END;

  PERFORM pg_advisory_xact_lock(hashtext('b2b_order_seq:' || v_tenant.id::text));
  SELECT coalesce(max(substring(order_number FROM '([0-9]+)$')::integer), 100) + 1
  INTO v_next_seq
  FROM public.pre_orders
  WHERE tenant_id = v_tenant.id AND order_number LIKE 'B2B-%';
  v_order_number := 'B2B-' || v_next_seq::text;

  INSERT INTO public.pre_orders (
    id, client_event_id, tenant_id, branch_id, order_number,
    customer_id, customer_name, customer_phone, occasion_label,
    delivery_date, delivery_time, fulfillment_type, delivery_address,
    items, total_amount, deposit_amount, deposit_method, remaining_amount,
    status, actor_name, notes
  )
  VALUES (
    v_new_id, v_client_event_id, v_tenant.id, v_branch_id, v_order_number,
    v_cust.id, v_cust.name, v_cust.phone, 'طلبية جملة (بوابة المحلات)',
    v_delivery_date, v_delivery_time, v_fulfillment, v_address,
    v_clean_items, v_total_amount, 0, 'transfer', v_total_amount,
    'booked', 'بوابة عملاء الجملة', v_notes
  );

  RETURN jsonb_build_object(
    'ok', true,
    'id', v_new_id,
    'order_number', v_order_number,
    'total_amount', v_total_amount,
    'delivery_date', v_delivery_date,
    'delivery_time', v_delivery_time,
    'items', v_clean_items,
    'deduplicated', false
  );
END;
$$;

-- Grants & least-privilege revocations for RPCs
REVOKE ALL ON FUNCTION public.process_pos_sale(jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.process_credit_note(jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.verify_staff_pin(uuid, text, boolean) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.get_public_menu_bundle(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_public_order_status(uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_public_tv_pager_board(text, uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_public_qr_order(uuid, text, uuid, text, text, text, text, text, jsonb) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_public_waiter_call(text, uuid, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_public_feedback(uuid, uuid, text, integer, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_public_customer_loyalty(uuid, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_b2b_portal_tenant_info(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.authenticate_b2b_portal_customer(text, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_b2b_portal_order(jsonb) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_pos_sale(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.process_credit_note(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.verify_staff_pin(uuid, text, boolean) TO authenticated;

-- ============================================================================
-- 8. REALTIME PUBLICATION & STORAGE BUCKET (tenant-assets)
-- ============================================================================

DO $$
DECLARE
  rt_tbl text;
  rt_tables text[] := ARRAY[
    'orders',
    'qr_pending_orders',
    'waiter_calls',
    'kds_tickets',
    'table_tabs',
    'public_order_status',
    'raw_materials',
    'production_batches',
    'pre_orders',
    'quotations',
    'delivery_routes',
    'tray_custodies',
    'shifts'
  ];
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH rt_tbl IN ARRAY rt_tables LOOP
      -- REPLICA IDENTITY FULL guarantees tenant_id-filtered Realtime DELETE events are delivered
      EXECUTE format('ALTER TABLE public.%I REPLICA IDENTITY FULL', rt_tbl);
      IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = rt_tbl
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', rt_tbl);
      END IF;
    END LOOP;
  END IF;
END $$;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'tenant-assets',
  'tenant-assets',
  true,
  524288,
  ARRAY['image/webp', 'image/png', 'image/jpeg']
)
ON CONFLICT (id) DO NOTHING;

-- Storage policies: public read, tenant-scoped owner/manager/super_admin INSERT+UPDATE+DELETE (folder = tenant_id)
DO $$
BEGIN
  DROP POLICY IF EXISTS tenant_assets_public_read ON storage.objects;
  CREATE POLICY tenant_assets_public_read ON storage.objects
    FOR SELECT TO anon, authenticated
    USING (bucket_id = 'tenant-assets');

  DROP POLICY IF EXISTS tenant_assets_insert_scoped ON storage.objects;
  CREATE POLICY tenant_assets_insert_scoped ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (
      bucket_id = 'tenant-assets'
      AND (
        (SELECT private.is_super_admin())
        OR (
          (storage.foldername(name))[1] IN (
            SELECT t::text FROM private.get_user_tenant_ids() AS t
            WHERE (SELECT private.get_user_role_for_tenant(t)) IN ('owner', 'manager')
          )
        )
      )
    );

  DROP POLICY IF EXISTS tenant_assets_update_scoped ON storage.objects;
  CREATE POLICY tenant_assets_update_scoped ON storage.objects
    FOR UPDATE TO authenticated
    USING (
      bucket_id = 'tenant-assets'
      AND (
        (SELECT private.is_super_admin())
        OR (
          (storage.foldername(name))[1] IN (
            SELECT t::text FROM private.get_user_tenant_ids() AS t
            WHERE (SELECT private.get_user_role_for_tenant(t)) IN ('owner', 'manager')
          )
        )
      )
    )
    WITH CHECK (
      bucket_id = 'tenant-assets'
      AND (
        (SELECT private.is_super_admin())
        OR (
          (storage.foldername(name))[1] IN (
            SELECT t::text FROM private.get_user_tenant_ids() AS t
            WHERE (SELECT private.get_user_role_for_tenant(t)) IN ('owner', 'manager')
          )
        )
      )
    );

  DROP POLICY IF EXISTS tenant_assets_delete_scoped ON storage.objects;
  CREATE POLICY tenant_assets_delete_scoped ON storage.objects
    FOR DELETE TO authenticated
    USING (
      bucket_id = 'tenant-assets'
      AND (
        (SELECT private.is_super_admin())
        OR (
          (storage.foldername(name))[1] IN (
            SELECT t::text FROM private.get_user_tenant_ids() AS t
            WHERE (SELECT private.get_user_role_for_tenant(t)) IN ('owner', 'manager')
          )
        )
      )
    );
END $$;

-- Seed default plan_matrix rows
INSERT INTO public.plan_matrix (plan_id, monthly_price, max_staff, max_branches, max_products, features)
VALUES
  ('free', 0, 2, 1, 15, '{"qrMenu":true,"menuDesigner":false,"kdsPager":false,"inventoryBom":false,"purchases":false,"expenses":true,"shiftsReturns":true,"couponsLoyalty":false,"walletPass":false,"feedbacks":false,"cloudZatca":false,"escPos":false,"aiAssistant":false}'::jsonb),
  ('basic', 149, 5, 2, 60, '{"qrMenu":true,"menuDesigner":true,"kdsPager":true,"inventoryBom":false,"purchases":true,"expenses":true,"shiftsReturns":true,"couponsLoyalty":false,"walletPass":false,"feedbacks":true,"cloudZatca":false,"escPos":false,"aiAssistant":false}'::jsonb),
  ('pro', 299, 15, 5, 300, '{"qrMenu":true,"menuDesigner":true,"kdsPager":true,"inventoryBom":true,"purchases":true,"expenses":true,"shiftsReturns":true,"couponsLoyalty":true,"walletPass":true,"feedbacks":true,"cloudZatca":true,"escPos":true,"aiAssistant":false}'::jsonb),
  ('enterprise', 599, 100, 50, 9999, '{"qrMenu":true,"menuDesigner":true,"kdsPager":true,"inventoryBom":true,"purchases":true,"expenses":true,"shiftsReturns":true,"couponsLoyalty":true,"walletPass":true,"feedbacks":true,"cloudZatca":true,"escPos":true,"aiAssistant":true}'::jsonb)
ON CONFLICT (plan_id) DO NOTHING;

-- Idempotently merge aiAssistant into pre-existing plan_matrix rows without overriding manual edits
UPDATE public.plan_matrix
SET features = coalesce(features, '{}'::jsonb) || jsonb_build_object(
  'aiAssistant',
  CASE WHEN plan_id = 'enterprise' THEN true ELSE false END
)
WHERE NOT (coalesce(features, '{}'::jsonb) ? 'aiAssistant');

-- ============================================================================
-- 9. SELF-SERVICE CLOUD SAAS ONBOARDING (7-DAY ENTERPRISE TRIAL)
-- ============================================================================

-- 9A. Zero-PII Phone Number Availability Checker (used live on /signup — Phone = Username)
CREATE OR REPLACE FUNCTION public.check_phone_available(p_phone text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_translated text := translate(coalesce(p_phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789');
  v_digits text := regexp_replace(v_translated, '[^0-9]', '', 'g');
  v_auth_email text;
BEGIN
  IF v_digits LIKE '00%' AND length(v_digits) > 8 THEN
    v_digits := substr(v_digits, 3);
  END IF;

  IF length(v_digits) < 6 OR length(v_digits) > 15 THEN
    RETURN jsonb_build_object(
      'available', false,
      'normalized', v_digits,
      'reason', 'أدخل رقم هاتف صحيح (من 6 إلى 15 رقماً).'
    );
  END IF;

  IF NOT private.check_public_rate_limit('phone_check:' || left(v_digits, 5), 30, 600) THEN
    RETURN jsonb_build_object(
      'available', false,
      'normalized', v_digits,
      'reason', 'تم تجاوز حد التحقق المؤقت — يرجى الانتظار بضع دقائق ثم المحاولة مجدداً.'
    );
  END IF;

  v_auth_email := 'u' || v_digits || '@nuzumpos.app';

  IF EXISTS (SELECT 1 FROM auth.users WHERE lower(email) = v_auth_email)
     OR EXISTS (
       SELECT 1 FROM public.staff_members
       WHERE lower(username) = v_digits
          OR lower(username) = v_auth_email
          OR (length(private.normalize_customer_phone(username)) >= 7 AND private.normalize_customer_phone(username) = private.normalize_customer_phone(v_digits))
     )
     OR EXISTS (
       SELECT 1 FROM public.tenants
       WHERE regexp_replace(
         regexp_replace(translate(coalesce(phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '[^0-9]', '', 'g'),
         '^00(?=.{7,})',
         ''
       ) = v_digits
       OR (length(private.normalize_customer_phone(phone)) >= 7 AND private.normalize_customer_phone(phone) = private.normalize_customer_phone(v_digits))
     ) THEN
    RETURN jsonb_build_object(
      'available', false,
      'normalized', v_digits,
      'reason', 'رقم الهاتف هذا مستخدم بالفعل لحساب آخر.'
    );
  END IF;

  RETURN jsonb_build_object(
    'available', true,
    'normalized', v_digits,
    'reason', ''
  );
END;
$$;

-- 9B. Zero-PII Slug Availability Checker (used live on /signup)
CREATE OR REPLACE FUNCTION public.check_slug_available(p_slug text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_clean text := lower(regexp_replace(trim(coalesce(p_slug, '')), '[^a-z0-9-]', '', 'g'));
  v_reserved text[] := ARRAY[
    'admin', 'login', 'signup', 'register', 'pos', 'kds', 'api', 'app', 'www',
    'demo', 'support', 'billing', 'settings', 'pricing', 'auth', 'dashboard',
    'admin-portal', 'invoices', 'shifts', 'management', 'purchases', 'expenses',
    'saas-hub', 'qr-studio', 'cloud-zatca', 'm', 'tv-menu', 'kds-screen', 'tv-pager'
  ];
BEGIN
  v_clean := regexp_replace(v_clean, '-{2,}', '-', 'g');
  v_clean := trim(both '-' from v_clean);

  IF length(v_clean) < 3 OR length(v_clean) > 40 THEN
    RETURN jsonb_build_object(
      'available', false,
      'normalized', v_clean,
      'reason', 'يجب أن يتكون الرابط من 3 إلى 40 حرفاً إنجليزياً أو رقماً.'
    );
  END IF;

  IF v_clean = ANY(v_reserved) THEN
    RETURN jsonb_build_object(
      'available', false,
      'normalized', v_clean,
      'reason', 'هذا المعرّف محجوز للنظام، اختر اسماً آخر لمنشأتك.'
    );
  END IF;

  IF EXISTS (SELECT 1 FROM public.tenants WHERE lower(slug) = v_clean) THEN
    RETURN jsonb_build_object(
      'available', false,
      'normalized', v_clean,
      'reason', 'هذا المعرّف مستخدم بالفعل لمطعم آخر.'
    );
  END IF;

  RETURN jsonb_build_object(
    'available', true,
    'normalized', v_clean,
    'reason', ''
  );
END;
$$;

-- 9B. Atomic Self-Service Tenant Provisioning (Server-Enforced 7-Day Enterprise Trial)
CREATE OR REPLACE FUNCTION public.provision_new_tenant_account(
  p_tenant_id uuid,
  p_name_ar text,
  p_name_en text DEFAULT '',
  p_slug text DEFAULT '',
  p_business_type text DEFAULT 'مخبز وحلويات',
  p_currency_code text DEFAULT 'SAR',
  p_currency_symbol text DEFAULT 'ر.س',
  p_vat_mode text DEFAULT 'exclusive',
  p_vat_rate numeric DEFAULT 15,
  p_phone text DEFAULT '',
  p_logo_emoji text DEFAULT '🧁',
  p_primary_color text DEFAULT '#1E4D3B',
  p_accent_color text DEFAULT '#D97706',
  p_owner_name text DEFAULT '',
  p_owner_pin_hash text DEFAULT '',
  p_seed_starter_menu boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_email text := '';
  v_existing_staff public.staff_members%ROWTYPE;
  v_existing_tenant public.tenants%ROWTYPE;
  v_tenant_id uuid := coalesce(p_tenant_id, gen_random_uuid());
  v_branch_id uuid := gen_random_uuid();
  v_staff_id uuid := gen_random_uuid();
  v_name_ar text := left(trim(coalesce(p_name_ar, '')), 120);
  v_name_en text := left(trim(coalesce(nullif(trim(p_name_en), ''), p_name_ar, '')), 120);
  v_clean_slug text;
  v_slug_check jsonb;
  v_vat_mode text := CASE WHEN p_vat_mode IN ('exclusive', 'inclusive', 'none') THEN p_vat_mode ELSE 'exclusive' END;
  v_vat_rate numeric(5, 2) := greatest(0, least(100, coalesce(p_vat_rate, 15)));
  v_expires date := current_date + 7;
  v_owner_name text;
  v_owner_username text;
  v_clean_phone text := regexp_replace(translate(coalesce(p_phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '[^0-9]', '', 'g');
  v_primary text := CASE WHEN p_primary_color ~ '^#[0-9A-Fa-f]{6}$' THEN p_primary_color ELSE '#1E4D3B' END;
  v_accent text := CASE WHEN p_accent_color ~ '^#[0-9A-Fa-f]{6}$' THEN p_accent_color ELSE '#D97706' END;
  v_cat1_id uuid;
  v_cat2_id uuid;
  v_menu_design jsonb;
  v_qr_design jsonb;
  v_wallet_pass jsonb;
  v_zatca_cfg jsonb;
  v_owner_perms jsonb := '{"canSell":true,"canViewKds":true,"canDiscount":true,"canRefund":true,"canManageShift":true,"canViewReports":true,"canManageCatalog":true,"canManagePurchases":true,"canManageExpenses":true,"canSellCredit":true,"canManageStaff":true}'::jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED';
  END IF;

  -- Serialize concurrent provisioning attempts for the same auth user
  PERFORM pg_advisory_xact_lock(hashtext('provision:' || v_uid::text));

  -- Idempotency: if this auth user already owns/belongs to a tenant, return it cleanly
  SELECT * INTO v_existing_staff
  FROM public.staff_members
  WHERE auth_user_id = v_uid
  ORDER BY created_at ASC
  LIMIT 1;

  IF FOUND THEN
    SELECT * INTO v_existing_tenant
    FROM public.tenants
    WHERE id = v_existing_staff.tenant_id
    LIMIT 1;

    RETURN jsonb_build_object(
      'tenant_id', v_existing_staff.tenant_id,
      'branch_id', v_existing_staff.branch_id,
      'staff_id', v_existing_staff.id,
      'slug', coalesce(v_existing_tenant.slug, ''),
      'plan_id', coalesce(v_existing_tenant.plan_id, 'enterprise'),
      'subscription_status', coalesce(v_existing_tenant.subscription_status, 'trial'),
      'expires_at', coalesce(v_existing_tenant.expires_at::text, v_expires::text),
      'already_provisioned', true
    );
  END IF;

  IF length(v_name_ar) < 2 THEN
    RAISE EXCEPTION 'INVALID_TENANT_NAME';
  END IF;

  IF length(trim(coalesce(p_owner_pin_hash, ''))) < 8 THEN
    RAISE EXCEPTION 'INVALID_OWNER_PIN_HASH';
  END IF;

  -- Validate slug availability
  v_slug_check := public.check_slug_available(p_slug);
  IF NOT coalesce((v_slug_check ->> 'available')::boolean, false) THEN
    RAISE EXCEPTION 'SLUG_UNAVAILABLE:%', coalesce(v_slug_check ->> 'reason', 'المعرّف غير متاح');
  END IF;
  v_clean_slug := v_slug_check ->> 'normalized';

  SELECT coalesce(u.email, '') INTO v_email
  FROM auth.users u
  WHERE u.id = v_uid;

  -- Bind phone-auth accounts strictly to the authenticated user's own phone digits (prevents phone squatting)
  IF lower(v_email) ~ '^u[0-9]{6,15}@nuzumpos\.app$' THEN
    v_clean_phone := substring(lower(v_email) FROM '^u([0-9]+)@nuzumpos\.app$');
  END IF;

  IF v_clean_phone LIKE '00%' AND length(v_clean_phone) > 8 THEN
    v_clean_phone := substr(v_clean_phone, 3);
  END IF;

  IF length(v_clean_phone) < 6 OR length(v_clean_phone) > 15 THEN
    RAISE EXCEPTION 'INVALID_PHONE_NUMBER';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.staff_members
    WHERE lower(username) = v_clean_phone
      AND (auth_user_id IS NULL OR auth_user_id <> v_uid)
  ) OR EXISTS (
    SELECT 1 FROM public.tenants
    WHERE regexp_replace(
      regexp_replace(translate(coalesce(phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '[^0-9]', '', 'g'),
      '^00(?=.{7,})',
      ''
    ) = v_clean_phone
  ) THEN
    RAISE EXCEPTION 'PHONE_ALREADY_USED';
  END IF;

  v_owner_name := left(coalesce(nullif(trim(p_owner_name), ''), 'مدير ' || v_name_ar), 100);
  v_owner_username := v_clean_phone;

  v_menu_design := jsonb_build_object(
    'themePreset', 'modern-light',
    'layout', 'cards',
    'categoryStyle', 'pills',
    'headerStyle', 'gradient',
    'headerAlign', 'right',
    'fontFamily', 'cairo',
    'fontScale', 'normal',
    'cornerStyle', 'rounded',
    'priceStyle', 'clean',
    'cardStyle', 'bordered',
    'bgPattern', 'none',
    'logoShape', 'rounded',
    'coverHeight', 'medium',
    'promoStyle', 'amber',
    'menuMode', 'ordering',
    'useCustomColors', false,
    'customPrimary', v_primary,
    'customAccent', v_accent,
    'customBgColor', '',
    'coverImage', '',
    'tagline', 'أهلاً بكم، اطلب من جوالك بسهولة وسرعة!',
    'promoText', '',
    'featuredTitle', '🌟 اختيارات الشيف',
    'featuredProductIds', '[]'::jsonb,
    'showSearchBar', true,
    'showImages', true,
    'showDescriptions', true,
    'showCaloriesAndTags', true,
    'showPopularSection', true,
    'showWaiterButton', true,
    'showLangSwitcher', true,
    'showStoriesBar', true,
    'showActiveCouponsInMenu', true,
    'showSoldOutItems', false,
    'disableTables', true,
    'autoPrintPrepTicket', false,
    'wifiInfo', '',
    'workingHours', '',
    'instagramHandle', '',
    'whatsappNumber', '',
    'mapsUrl', ''
  );

  v_qr_design := jsonb_build_object(
    'cardTheme', 'royal_brand',
    'cardCorners', 'rounded',
    'dotStyle', 'rounded',
    'eyeStyle', 'rounded',
    'qrDarkColor', '',
    'qrEyeColor', '',
    'qrBgColor', '#FFFFFF',
    'centerLogo', 'brand',
    'centerIcon', '🧁',
    'showHeaderLogo', true,
    'showTableBadge', false,
    'headlineText', 'امسح الكود لتصفح المنيو',
    'sublineText', 'واطلب مباشرة دون انتظار • Scan to Order'
  );

  v_wallet_pass := jsonb_build_object(
    'enabled', true,
    'title', 'نادي ولاء ' || v_name_ar,
    'rewardText', 'اجمع الأختام والنقاط لخصم فوري على طلبك القادم',
    'bgColor', v_primary,
    'accentColor', v_accent,
    'textColor', '#FFFFFF',
    'stampsTarget', 8,
    'geofenceMessage', 'أهلاً وسهلاً! أنت بالقرب من ' || v_name_ar || ' — تفضّل بخصمك وقهوتك',
    'latitude', 26.326,
    'longitude', 43.975,
    'radiusMeters', 100,
    'signerEndpointUrl', '',
    'applePassTypeId', 'pass.com.nuzum.loyalty',
    'appleTeamId', '',
    'googleIssuerId', '',
    'googleClassId', 'nuzum_loyalty_v1'
  );

  v_zatca_cfg := jsonb_build_object(
    'env', 'sandbox',
    'icv', 0,
    'last_pih', 'NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjcyOWQ3M2EyN2ZiNTdlOQ==',
    'street', '',
    'building', '',
    'district', '',
    'city', '',
    'postal_code', '',
    'proxy_url', ''
  );

  -- Insert tenant with server-enforced 7-day Enterprise trial
  INSERT INTO public.tenants (
    id, slug, name_ar, name_en, business_type, logo_url, logo_emoji,
    primary_color, accent_color, vat_number, cr_number, address, phone,
    footer_note, currency_code, currency_symbol, vat_mode, vat_rate, table_count,
    plan_id, subscription_status, expires_at,
    menu_design, qr_design, wallet_pass, zatca_config, active_branch_id,
    sound_enabled, pos_lang_mode, kds_lang_mode, menu_lang_mode
  )
  VALUES (
    v_tenant_id,
    v_clean_slug,
    v_name_ar,
    v_name_en,
    left(coalesce(nullif(trim(p_business_type), ''), 'مخبز وحلويات'), 80),
    '',
    left(coalesce(nullif(trim(p_logo_emoji), ''), '🧁'), 16),
    v_primary,
    v_accent,
    '',
    '',
    '',
    left(v_clean_phone, 32),
    'شكراً لزيارتكم، ونتشرف بكم دائماً!',
    left(coalesce(nullif(trim(p_currency_code), ''), 'SAR'), 8),
    left(coalesce(nullif(trim(p_currency_symbol), ''), 'ر.س'), 16),
    v_vat_mode,
    v_vat_rate,
    10,
    'enterprise',
    'trial',
    v_expires,
    v_menu_design,
    v_qr_design,
    v_wallet_pass,
    v_zatca_cfg,
    v_branch_id,
    true,
    'both',
    'both',
    'both'
  );

  INSERT INTO public.branches (id, tenant_id, name, address, phone, is_main, active)
  VALUES (v_branch_id, v_tenant_id, 'الفرع الرئيسي', '', left(v_clean_phone, 32), true, true);

  PERFORM pg_catalog.set_config('nuzum.allow_staff_auth_link', v_uid::text, true);
  INSERT INTO public.staff_members (
    id, tenant_id, branch_id, auth_user_id, name, username, role, pin_hash, active, permissions
  )
  VALUES (
    v_staff_id, v_tenant_id, v_branch_id, v_uid, v_owner_name, v_owner_username, 'owner', p_owner_pin_hash, true, v_owner_perms
  );
  PERFORM pg_catalog.set_config('nuzum.allow_staff_auth_link', '', true);

  -- Security: scrub any onboarding PIN hash / tenant_id from auth.users metadata so JWTs never carry PIN hashes
  UPDATE auth.users
  SET raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) - 'owner_pin_hash' - 'tenant_id'
  WHERE id = v_uid
    AND (raw_user_meta_data ? 'owner_pin_hash' OR raw_user_meta_data ? 'tenant_id');

  IF coalesce(p_seed_starter_menu, true) THEN
    v_cat1_id := gen_random_uuid();
    v_cat2_id := gen_random_uuid();

    INSERT INTO public.categories (id, tenant_id, name_ar, name_en, emoji, sort_order, active)
    VALUES
      (v_cat1_id, v_tenant_id, 'حلويات شرقية', 'Oriental Sweets', '🥮', 1, true),
      (v_cat2_id, v_tenant_id, 'كنافة وكيك ومناسبات', 'Kunafa & Cakes', '🎂', 2, true);

    INSERT INTO public.products (
      tenant_id, category_id, name_ar, name_en, description, barcode, emoji, image_url,
      price, cost, calories, tags, allergens, modifiers, removals, available
    )
    VALUES
      (
        v_tenant_id, v_cat1_id, 'بقلاوة فستق ملكي (500 جم)', 'Royal Pistachio Baklava (500g)',
        'رقائق بقلاوة مقرمشة بالسمن البلدي محشوة بالفستق الحلبي الفاخر', '1001', '🥮', '',
        35, 14.5, 520, '{"spicy":false,"isNew":true,"veg":true}'::jsonb, ARRAY['gluten','dairy','nuts']::text[],
        '[{"id":"m_pist","name_ar":"فستق حلبي إضافي","name_en":"Extra Pistachio","price":6,"cost":3},{"id":"m_wrap","name_ar":"تغليف هدايا فاخر","name_en":"Gift Wrap","price":8,"cost":2.5}]'::jsonb,
        '[{"id":"r_syrup","name_ar":"بدون قطر (سكر خفيف)","name_en":"Less Syrup"}]'::jsonb,
        true
      ),
      (
        v_tenant_id, v_cat1_id, 'معمول تمر بالسمن البلدي (500 جم)', 'Date Maamoul with Ghee (500g)',
        'معمول هش محشو بتمر خلاص فاخر منكّه بالهيل واليانسون', '1002', '🍪', '',
        34, 12, 450, '{"spicy":false,"isNew":false,"veg":true}'::jsonb, ARRAY['gluten','dairy','sesame']::text[],
        '[]'::jsonb, '[]'::jsonb, true
      ),
      (
        v_tenant_id, v_cat2_id, 'كنافة نابلسية بالجبن (وسط)', 'Nabulsi Cheese Kunafa',
        'كنافة ساخنة ذهبية محشوة بالجبن العكاوي مع القطر والفستق', '1003', '🍮', '',
        36, 13.5, 610, '{"spicy":false,"isNew":false,"veg":true}'::jsonb, ARRAY['gluten','dairy','nuts']::text[],
        '[{"id":"m_syrup","name_ar":"قطر إضافي","name_en":"Extra Syrup","price":3,"cost":0.8}]'::jsonb,
        '[{"id":"r_side","name_ar":"القطر جانبي","name_en":"Syrup on Side"}]'::jsonb, true
      ),
      (
        v_tenant_id, v_cat2_id, 'بسبوسة بالقشطة والمكسرات', 'Cream & Nuts Basbousa',
        'بسبوسة سميد ناعمة محشوة بالقشطة الطازجة ومزينة بالمكسرات', '1004', '🍰', '',
        28, 9.5, 470, '{"spicy":false,"isNew":true,"veg":true}'::jsonb, ARRAY['gluten','dairy','nuts']::text[],
        '[{"id":"m_cream","name_ar":"قشطة إضافية","name_en":"Extra Cream","price":5,"cost":2}]'::jsonb,
        '[{"id":"r_nuts","name_ar":"بدون مكسرات","name_en":"No Nuts"}]'::jsonb,
        true
      );
  END IF;

  INSERT INTO public.audit_logs (tenant_id, event_type, actor_label, details)
  VALUES (
    v_tenant_id,
    'tenant_ops',
    v_owner_name || ' (' || v_name_ar || ')',
    'تسجيل منشأة سحابية جديدة — تجربة مجانية 7 أيام (باقة المؤسسات Enterprise)'
  );

  RETURN jsonb_build_object(
    'tenant_id', v_tenant_id,
    'branch_id', v_branch_id,
    'staff_id', v_staff_id,
    'slug', v_clean_slug,
    'plan_id', 'enterprise',
    'subscription_status', 'trial',
    'expires_at', v_expires::text,
    'already_provisioned', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.provision_new_tenant_account(uuid, text, text, text, text, text, text, text, numeric, text, text, text, text, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_phone_available(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_slug_available(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provision_new_tenant_account(uuid, text, text, text, text, text, text, text, numeric, text, text, text, text, text, text, boolean) TO authenticated;

-- 9C. Rate-Limited Self-Service Password Recovery for Phone-Based Accounts (Phone + Owner PIN)
CREATE TABLE IF NOT EXISTS private.password_reset_attempts (
  phone_key text PRIMARY KEY,
  attempts integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP FUNCTION IF EXISTS public.reset_phone_account_password(text, text, text, text);

CREATE OR REPLACE FUNCTION public.reset_phone_account_password(
  p_phone text,
  p_owner_pin text,
  p_new_password text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions, public
AS $$
DECLARE
  v_translated text := translate(coalesce(p_phone, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789');
  v_digits text := regexp_replace(v_translated, '[^0-9]', '', 'g');
  v_pin text := regexp_replace(translate(trim(coalesce(p_owner_pin, '')), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '[^0-9]', '', 'g');
  v_pass text := trim(coalesce(p_new_password, ''));
  v_attempt private.password_reset_attempts%ROWTYPE;
  v_next_attempts integer;
  v_tenant public.tenants%ROWTYPE;
  v_staff public.staff_members%ROWTYPE;
  v_expected_hash text;
BEGIN
  IF v_digits LIKE '00%' AND length(v_digits) > 8 THEN
    v_digits := substr(v_digits, 3);
  END IF;

  IF length(v_digits) < 6 OR length(v_digits) > 15 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'أدخل رقم هاتف صحيح (من 6 إلى 15 رقماً).');
  END IF;

  IF length(v_pin) < 4 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'أدخل رمز PIN السريع للمالك (4 أرقام فأكثر).');
  END IF;

  IF length(v_pass) < 6 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'كلمة المرور الجديدة يجب أن لا تقل عن 6 أحرف.');
  END IF;

  IF octet_length(v_pass) > 72 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'كلمة المرور طويلة جداً (الحد الأقصى 72 بايت).');
  END IF;

  -- Atomic row-locked brute-force protection: strict max 3 failed attempts per 60 minutes per normalized phone
  INSERT INTO private.password_reset_attempts (phone_key, attempts, locked_until, updated_at)
  VALUES (coalesce(nullif(private.normalize_customer_phone(v_digits), ''), v_digits), 0, NULL, now())
  ON CONFLICT (phone_key) DO NOTHING;

  SELECT * INTO v_attempt
  FROM private.password_reset_attempts
  WHERE phone_key = coalesce(nullif(private.normalize_customer_phone(v_digits), ''), v_digits)
  FOR UPDATE;

  IF v_attempt.locked_until IS NOT NULL AND v_attempt.locked_until > now() THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', '🛡️ تم إيقاف محاولات استعادة كلمة المرور مؤقتاً لمدة 60 دقيقة بسبب تكرار البيانات الخاطئة.'
    );
  END IF;

  -- Strictly bind target auth.users email to phone account and forbid super_admin password mutation
  SELECT sm.* INTO v_staff
  FROM public.staff_members sm
  JOIN auth.users u ON u.id = sm.auth_user_id
  WHERE sm.role = 'owner'
    AND sm.active = true
    AND sm.auth_user_id IS NOT NULL
    AND lower(u.email) = 'u' || v_digits || '@nuzumpos.app'
    AND coalesce(u.raw_app_meta_data ->> 'role', '') <> 'super_admin'
    AND (
      lower(sm.username) = v_digits
      OR lower(sm.username) = 'u' || v_digits || '@nuzumpos.app'
    )
  ORDER BY sm.created_at ASC
  LIMIT 1;

  IF FOUND THEN
    SELECT * INTO v_tenant
    FROM public.tenants
    WHERE id = v_staff.tenant_id
    LIMIT 1;

    IF v_tenant.id IS NOT NULL THEN
      v_expected_hash := encode(digest(convert_to(v_tenant.id::text || ':' || v_pin, 'UTF8'), 'sha256'), 'hex');
    END IF;
  END IF;

  IF v_tenant.id IS NULL OR v_staff.id IS NULL OR v_staff.pin_hash IS DISTINCT FROM v_expected_hash THEN
    v_next_attempts := coalesce(v_attempt.attempts, 0) + 1;
    UPDATE private.password_reset_attempts
    SET attempts = CASE WHEN v_next_attempts >= 3 THEN 0 ELSE v_next_attempts END,
        locked_until = CASE WHEN v_next_attempts >= 3 THEN now() + interval '60 minutes' ELSE NULL END,
        updated_at = now()
    WHERE phone_key = coalesce(nullif(private.normalize_customer_phone(v_digits), ''), v_digits);

    RETURN jsonb_build_object(
      'ok', false,
      'error', '❌ رقم الهاتف أو رمز PIN الخاص بالمالك غير صحيح.'
    );
  END IF;

  -- Update Supabase Auth password securely via pgcrypto bcrypt cost 10 (non-super-admin only)
  UPDATE auth.users
  SET encrypted_password = crypt(v_pass, gen_salt('bf', 10)),
      raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) - 'owner_pin_hash' - 'tenant_id',
      updated_at = now()
  WHERE id = v_staff.auth_user_id
    AND lower(email) = 'u' || v_digits || '@nuzumpos.app'
    AND coalesce(raw_app_meta_data ->> 'role', '') <> 'super_admin';

  -- Revoke active cloud sessions so compromised or previous devices must sign in with the new password
  IF to_regclass('auth.sessions') IS NOT NULL THEN
    DELETE FROM auth.sessions WHERE user_id = v_staff.auth_user_id;
  END IF;

  DELETE FROM private.password_reset_attempts
  WHERE phone_key IN (v_digits, coalesce(nullif(private.normalize_customer_phone(v_digits), ''), v_digits));

  INSERT INTO public.audit_logs (tenant_id, event_type, actor_label, details)
  VALUES (
    v_tenant.id,
    'pin_override',
    v_staff.name || ' (' || v_tenant.name_ar || ')',
    'إعادة تعيين كلمة المرور ذاتياً عبر رقم الهاتف ورمز PIN المالك'
  );

  RETURN jsonb_build_object('ok', true, 'phone', v_digits);
END;
$$;

-- 9D. Super Admin Cloud Password Reset Helper (for WhatsApp support escalation)
CREATE OR REPLACE FUNCTION public.admin_reset_tenant_owner_password(
  p_tenant_id uuid,
  p_new_password text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, extensions, public
AS $$
DECLARE
  v_staff public.staff_members%ROWTYPE;
BEGIN
  IF NOT (SELECT private.is_super_admin()) THEN
    RAISE EXCEPTION 'SUPER_ADMIN_ONLY';
  END IF;

  IF length(trim(coalesce(p_new_password, ''))) < 6 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'كلمة المرور الجديدة يجب أن لا تقل عن 6 أحرف.');
  END IF;

  IF octet_length(trim(coalesce(p_new_password, ''))) > 72 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'كلمة المرور طويلة جداً (الحد الأقصى 72 بايت).');
  END IF;

  SELECT sm.* INTO v_staff
  FROM public.staff_members sm
  JOIN auth.users u ON u.id = sm.auth_user_id
  WHERE sm.tenant_id = p_tenant_id
    AND sm.role = 'owner'
    AND sm.auth_user_id IS NOT NULL
    AND coalesce(u.raw_app_meta_data ->> 'role', '') <> 'super_admin'
  ORDER BY sm.created_at ASC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'لا يوجد حساب سحابي مرتبط بمالك هذه المنشأة.');
  END IF;

  UPDATE auth.users
  SET encrypted_password = crypt(trim(p_new_password), gen_salt('bf', 10)),
      updated_at = now()
  WHERE id = v_staff.auth_user_id
    AND coalesce(raw_app_meta_data ->> 'role', '') <> 'super_admin';

  IF to_regclass('auth.sessions') IS NOT NULL THEN
    DELETE FROM auth.sessions WHERE user_id = v_staff.auth_user_id;
  END IF;

  RETURN jsonb_build_object('ok', true, 'username', v_staff.username);
END;
$$;

-- 9E. Super Admin Safe Tenant & Branch Deletion RPCs (handles credit_notes ON DELETE RESTRICT + cleans orphaned auth.users)
CREATE OR REPLACE FUNCTION public.admin_delete_tenant(p_tenant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_auth_ids uuid[];
  v_phone_keys text[];
  v_uid uuid;
BEGIN
  IF NOT (SELECT private.is_super_admin()) THEN
    RAISE EXCEPTION 'SUPER_ADMIN_ONLY';
  END IF;

  SELECT coalesce(array_agg(DISTINCT sm.auth_user_id), ARRAY[]::uuid[]),
         coalesce(array_agg(DISTINCT regexp_replace(
           translate(coalesce(sm.username, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'),
           '[^0-9]', '', 'g'
         )), ARRAY[]::text[])
  INTO v_auth_ids, v_phone_keys
  FROM public.staff_members sm
  WHERE sm.tenant_id = p_tenant_id
    AND sm.auth_user_id IS NOT NULL;

  -- Clean private rate-limit tables & delete credit_notes first to satisfy credit_notes.original_order_id ON DELETE RESTRICT
  DELETE FROM private.pin_verify_attempts WHERE tenant_id = p_tenant_id;
  DELETE FROM private.public_rpc_rate_limits WHERE bucket_key = 'loyalty:' || p_tenant_id::text;
  IF array_length(v_phone_keys, 1) IS NOT NULL THEN
    DELETE FROM private.password_reset_attempts WHERE phone_key = ANY(v_phone_keys);
  END IF;
  DELETE FROM public.credit_notes WHERE tenant_id = p_tenant_id;
  DELETE FROM public.tenants WHERE id = p_tenant_id;

  -- Remove orphaned non-super-admin auth.users so phone numbers can re-register cleanly
  FOREACH v_uid IN ARRAY v_auth_ids LOOP
    IF NOT EXISTS (SELECT 1 FROM public.staff_members WHERE auth_user_id = v_uid) THEN
      DELETE FROM auth.users
      WHERE id = v_uid
        AND coalesce(raw_app_meta_data ->> 'role', '') <> 'super_admin';
    END IF;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'tenant_id', p_tenant_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_delete_branch(p_branch_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_branch public.branches%ROWTYPE;
  v_fallback_branch_id uuid;
BEGIN
  SELECT * INTO v_branch FROM public.branches WHERE id = p_branch_id LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true, 'branch_id', p_branch_id);
  END IF;

  IF NOT (
    (SELECT private.is_super_admin())
    OR (
      v_branch.tenant_id IN (SELECT private.get_user_tenant_ids())
      AND (SELECT private.get_user_role_for_tenant(v_branch.tenant_id)) = 'owner'
    )
  ) THEN
    RAISE EXCEPTION 'UNAUTHORIZED_BRANCH_DELETE';
  END IF;

  IF v_branch.is_main THEN
    RAISE EXCEPTION 'CANNOT_DELETE_MAIN_BRANCH';
  END IF;

  -- Lock parent tenant to prevent concurrent branch deletion races
  PERFORM 1 FROM public.tenants WHERE id = v_branch.tenant_id FOR UPDATE;

  -- Preserve ZATCA Phase 2 hash chain integrity: do not delete branches that have stamped fiscal records
  IF EXISTS (
    SELECT 1 FROM public.orders WHERE branch_id = p_branch_id AND zatca_hash IS NOT NULL
  ) OR EXISTS (
    SELECT 1 FROM public.credit_notes
    WHERE (
      branch_id = p_branch_id
      OR original_order_id IN (SELECT id FROM public.orders WHERE branch_id = p_branch_id)
    )
    AND zatca_hash IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'BRANCH_HAS_FISCAL_RECORDS';
  END IF;

  SELECT id INTO v_fallback_branch_id
  FROM public.branches
  WHERE tenant_id = v_branch.tenant_id AND id <> p_branch_id
  ORDER BY is_main DESC, active DESC, created_at ASC
  LIMIT 1;

  IF v_fallback_branch_id IS NULL THEN
    RAISE EXCEPTION 'CANNOT_DELETE_LAST_BRANCH';
  END IF;

  UPDATE public.tenants
  SET active_branch_id = v_fallback_branch_id
  WHERE id = v_branch.tenant_id AND active_branch_id = p_branch_id;

  -- Reassign staff belonging to the deleted branch so ON DELETE CASCADE never erases staff/owner accounts
  UPDATE public.staff_members
  SET branch_id = v_fallback_branch_id,
      updated_at = now()
  WHERE tenant_id = v_branch.tenant_id AND branch_id = p_branch_id;

  DELETE FROM public.credit_notes
  WHERE branch_id = p_branch_id
     OR original_order_id IN (SELECT id FROM public.orders WHERE branch_id = p_branch_id);
  DELETE FROM public.branches WHERE id = p_branch_id;

  RETURN jsonb_build_object('ok', true, 'branch_id', p_branch_id, 'fallback_branch_id', v_fallback_branch_id);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_reset_tenant_owner_password(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_delete_tenant(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_delete_branch(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reset_phone_account_password(text, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reset_tenant_owner_password(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_tenant(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_branch(uuid) TO authenticated;

-- Restrict direct API/RPC execution of internal SECURITY DEFINER trigger functions (triggers execute automatically via engine)
REVOKE ALL ON FUNCTION public.protect_staff_invariants() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enforce_tenant_plan_quotas() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enforce_same_tenant_fk() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_kds_to_public_order_status() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_qr_order_to_public_order_status() FROM PUBLIC, anon, authenticated;
DO $$
BEGIN
  IF to_regprocedure('public.rls_auto_enable()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;
  END IF;
END $$;

-- ============================================================================
-- (اختياري) لترقية حسابك الرسمي إلى مالك المنصة (Super Admin) في Supabase Auth:
-- بعد إنشاء حسابك بالبريد الإلكتروني، نفّذ السطر التالي مرة واحدة في SQL Editor:
--
-- UPDATE auth.users
-- SET raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"role":"super_admin"}'::jsonb
-- WHERE lower(email) = lower('admin@yourdomain.com');
-- ============================================================================
