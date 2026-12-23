-- ============================================================================
-- Halawa POS SaaS — Migration 002: Wholesale Pricing, Credit Sales & Accounts Receivable
-- Idempotent & safe to re-run in Supabase SQL Editor after 001_schema_rls_rpc.sql
-- ============================================================================

-- 1. Products: optional wholesale price for shops / B2B buyers
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS wholesale_price numeric(12, 3)
  CHECK (wholesale_price IS NULL OR wholesale_price >= 0);

-- 2. Customers: wholesale classification, credit authorization, limits & opening balance
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS customer_type text NOT NULL DEFAULT 'retail'
    CHECK (customer_type IN ('retail', 'wholesale')),
  ADD COLUMN IF NOT EXISTS credit_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS credit_limit numeric(12, 3) NOT NULL DEFAULT 0
    CHECK (credit_limit >= 0),
  ADD COLUMN IF NOT EXISTS payment_terms_days integer NOT NULL DEFAULT 0
    CHECK (payment_terms_days >= 0 AND payment_terms_days <= 365),
  ADD COLUMN IF NOT EXISTS opening_balance numeric(12, 3) NOT NULL DEFAULT 0
    CHECK (opening_balance >= 0),
  ADD COLUMN IF NOT EXISTS vat_number text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS notes text NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS customers_tenant_credit_idx
  ON public.customers (tenant_id, customer_type)
  WHERE credit_enabled = true;

-- 3. Orders: credit sales columns & expanded payment_method constraint
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS customer_id uuid REFERENCES public.customers(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS credit_amount numeric(12, 3) NOT NULL DEFAULT 0
    CHECK (credit_amount >= 0),
  ADD COLUMN IF NOT EXISTS due_date date,
  ADD COLUMN IF NOT EXISTS pricing_tier text NOT NULL DEFAULT 'retail'
    CHECK (pricing_tier IN ('retail', 'wholesale'));

-- Replace existing payment_method CHECK constraint to permit 'credit'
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

CREATE INDEX IF NOT EXISTS orders_customer_id_idx
  ON public.orders (tenant_id, customer_id)
  WHERE customer_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS orders_tenant_due_date_idx
  ON public.orders (tenant_id, due_date)
  WHERE payment_method = 'credit' AND credit_amount > 0;

-- 4. Customer Payments (Accounts Receivable Collections)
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

-- Foreign-key & RLS query indexes
CREATE INDEX IF NOT EXISTS customer_payments_tenant_customer_idx
  ON public.customer_payments (tenant_id, customer_id, payment_date DESC);
CREATE INDEX IF NOT EXISTS customer_payments_tenant_branch_idx
  ON public.customer_payments (tenant_id, branch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS customer_payments_shift_id_idx
  ON public.customer_payments (shift_id)
  WHERE shift_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS customer_payments_actor_staff_id_idx
  ON public.customer_payments (actor_staff_id)
  WHERE actor_staff_id IS NOT NULL;

-- 5. Staff RBAC: backfill canSellCredit & align helper/trigger
UPDATE public.staff_members
SET permissions = coalesce(permissions, '{}'::jsonb) || jsonb_build_object(
  'canSellCredit',
  CASE WHEN role IN ('owner', 'manager') THEN true ELSE false END
)
WHERE NOT (coalesce(permissions, '{}'::jsonb) ? 'canSellCredit');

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

-- 6. RLS on public.customer_payments (strict multi-tenant isolation + RBAC)
ALTER TABLE public.customer_payments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS customer_payments_select_tenant ON public.customer_payments;
CREATE POLICY customer_payments_select_tenant ON public.customer_payments
  FOR SELECT TO authenticated
  USING (
    tenant_id IN (SELECT private.get_user_tenant_ids())
    OR (SELECT private.is_super_admin())
  );

DROP POLICY IF EXISTS customer_payments_insert_tenant ON public.customer_payments;
CREATE POLICY customer_payments_insert_tenant ON public.customer_payments
  FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT private.is_super_admin())
    OR (
      tenant_id IN (SELECT private.get_user_tenant_ids())
      AND (SELECT private.is_tenant_subscription_active(tenant_id))
      AND (SELECT private.has_user_permission(tenant_id, 'canSellCredit'))
    )
  );

DROP POLICY IF EXISTS customer_payments_update_tenant ON public.customer_payments;
CREATE POLICY customer_payments_update_tenant ON public.customer_payments
  FOR UPDATE TO authenticated
  USING (
    (SELECT private.is_super_admin())
    OR (
      tenant_id IN (SELECT private.get_user_tenant_ids())
      AND (SELECT private.is_tenant_subscription_active(tenant_id))
      AND (SELECT private.get_user_role_for_tenant(tenant_id)) IN ('owner', 'manager')
    )
  )
  WITH CHECK (
    (SELECT private.is_super_admin())
    OR (
      tenant_id IN (SELECT private.get_user_tenant_ids())
      AND (SELECT private.is_tenant_subscription_active(tenant_id))
      AND (SELECT private.get_user_role_for_tenant(tenant_id)) IN ('owner', 'manager')
    )
  );

DROP POLICY IF EXISTS customer_payments_delete_tenant ON public.customer_payments;
CREATE POLICY customer_payments_delete_tenant ON public.customer_payments
  FOR DELETE TO authenticated
  USING (
    (SELECT private.is_super_admin())
    OR (
      tenant_id IN (SELECT private.get_user_tenant_ids())
      AND (SELECT private.is_tenant_subscription_active(tenant_id))
      AND (SELECT private.get_user_role_for_tenant(tenant_id)) IN ('owner', 'manager')
    )
  );

-- 7. Freeze new fiscal credit columns on public.orders against post-sale tampering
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
    OR NEW.cashier_staff_id IS DISTINCT FROM OLD.cashier_staff_id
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

-- 8. Update Atomic POS Sale RPC to support credit sales, due dates & wholesale pricing tier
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
    cashier_staff_id, cashier_name, zatca_icv, zatca_uuid, zatca_hash, zatca_pih, zatca_status, zatca_xml, vat_mode, created_at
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
      id, tenant_id, branch_id, order_id, invoice_number, pager_number, order_type, table_number, notes, items, status
    )
    VALUES (
      v_req_kds_id, v_tenant_id, v_branch_id, v_order_id, v_invoice_number,
      coalesce(p_payload ->> 'pager_number', ''),
      coalesce(p_payload ->> 'order_type', 'dine_in'),
      coalesce(p_payload ->> 'table_number', ''),
      coalesce(p_payload ->> 'notes', ''),
      v_kds_items_json,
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
      pr.material_id,
      rm.name AS material_name,
      rm.unit,
      round(sum(pr.qty_per_unit * CASE
        WHEN coalesce(it ->> 'qty', '') ~ '^[0-9]+(\.[0-9]+)?$'
        THEN greatest(0, (it ->> 'qty')::numeric)
        ELSE 0
      END), 3) AS total_deduct,
      string_agg(DISTINCT nullif(trim(coalesce(it ->> 'name_ar', '')), ''), '، ') AS item_names
    FROM jsonb_array_elements(v_items_json) it
    JOIN public.product_recipes pr
      ON pr.tenant_id = v_tenant_id
     AND pr.product_id = CASE
       WHEN coalesce(it ->> 'product_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       THEN (it ->> 'product_id')::uuid
       ELSE NULL
     END
    JOIN public.raw_materials rm
      ON rm.id = pr.material_id
     AND rm.tenant_id = v_tenant_id
     AND rm.branch_id = v_branch_id
    GROUP BY pr.material_id, rm.name, rm.unit
    ORDER BY pr.material_id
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
      redeemed_points = public.customers.redeemed_points + v_redeemed_pts,
      total_spent = public.customers.total_spent + v_total,
      visits_count = public.customers.visits_count + 1,
      last_order_at = now()
    WHERE id = v_existing_cust_id;
  ELSIF v_phone <> '' THEN
    INSERT INTO public.customers (tenant_id, name, phone, loyalty_points, redeemed_points, total_spent, visits_count, last_order_at)
    VALUES (v_tenant_id, v_cust_name, v_phone, greatest(0, v_earned_pts - v_redeemed_pts), v_redeemed_pts, v_total, 1, now())
    ON CONFLICT (tenant_id, phone) DO UPDATE
    SET
      name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE public.customers.name END,
      loyalty_points = greatest(0, public.customers.loyalty_points + v_earned_pts - v_redeemed_pts),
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
