-- migration-gate: held
-- E-408 — Other/Self Finance charge mode + per-check prices (10 Dec 2026, Kartik review).
--
-- A dealer chooses how Other/Self Finance files are charged from the wallet:
--   'step'      — each check (Aadhaar / PAN / Bank / RC) is charged once per file
--                 on its first SUCCESSFUL result, plus the credit-report
--                 (processing) charge and the disbursal charge at dispatch;
--   'full_file' — ONE fee for the complete file (verification → disbursal),
--                 taken at KYC Submit, never refunded, nothing else charged.
-- Universal prices stay in app_settings 'other_finance_prices' (no DDL);
-- a dealer row may override them (NULL = universal).
--
-- other_finance_plans gains the "already paid" markers so a check is never
-- charged twice for the same file.
--
-- Strictly additive, idempotent.

DO $do$ BEGIN
  ALTER TABLE "other_finance_dealer_configs" ADD COLUMN IF NOT EXISTS "charge_mode" varchar(12);
  ALTER TABLE "other_finance_dealer_configs" ADD COLUMN IF NOT EXISTS "full_file_charge" numeric(14,2);
  ALTER TABLE "other_finance_dealer_configs" ADD COLUMN IF NOT EXISTS "verification_prices" jsonb;
EXCEPTION WHEN undefined_table THEN RAISE NOTICE 'skip: other_finance_dealer_configs absent';
END; $do$;

DO $do$ BEGIN
  ALTER TABLE "other_finance_plans" ADD COLUMN IF NOT EXISTS "charge_mode" varchar(12);
  ALTER TABLE "other_finance_plans" ADD COLUMN IF NOT EXISTS "full_file_charge_ledger_id" uuid;
  ALTER TABLE "other_finance_plans" ADD COLUMN IF NOT EXISTS "verification_charges" jsonb DEFAULT '{}'::jsonb;
EXCEPTION WHEN undefined_table THEN RAISE NOTICE 'skip: other_finance_plans absent';
END; $do$;
