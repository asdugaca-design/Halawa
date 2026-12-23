-- ============================================================================
-- Halawa POS SaaS — Migration 003: Fixed vs Variable Expenses (Break-Even & P&L)
-- Idempotent & safe to re-run in Supabase SQL Editor after 001 & 002
-- ============================================================================

ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS cost_type text NOT NULL DEFAULT 'variable'
  CHECK (cost_type IN ('fixed', 'variable'));

-- Intelligently classify pre-existing rent/salary/subscription/license rows as fixed costs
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

CREATE INDEX IF NOT EXISTS expenses_tenant_cost_type_date_idx
  ON public.expenses (tenant_id, cost_type, expense_date DESC);
