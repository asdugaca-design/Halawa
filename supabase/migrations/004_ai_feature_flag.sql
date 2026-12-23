-- ============================================================================
-- Halawa POS SaaS — Migration 004: Subscription Feature Gate for AI & Vision OCR
-- Idempotent & safe to re-run in Supabase SQL Editor after 001..003
-- Enables `aiAssistant` (AI Assistant + Purchase OCR) by default on `enterprise`,
-- and preserves any manual per-plan or per-tenant `feature_overrides` already set.
-- ============================================================================

UPDATE public.plan_matrix
SET features = coalesce(features, '{}'::jsonb) || jsonb_build_object(
  'aiAssistant',
  CASE WHEN plan_id = 'enterprise' THEN true ELSE false END
)
WHERE NOT (coalesce(features, '{}'::jsonb) ? 'aiAssistant');
