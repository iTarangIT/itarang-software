-- E-413 — Incentives for monthly targets a Trontek sales executive achieved (23 Dec 2026).
--
-- iTarang's CEO, Sales Head and admin, and Trontek management, assign an amount by
-- hand once an executive has met a target, with an optional Amazon voucher code, a
-- redeem link and other details.
--
-- Rows are never edited: changing a reward adds a row, and the newest row per
-- executive and month is the one in force. So who changed what, and when, is kept.
-- targets_met / targets_total are what the report showed when the row was saved.
--
-- Separate from partner_incentive_ledger (E-410), whose "earned" rows come from slabs.
--
-- Strictly additive, idempotent. Needs E-410.
DO $do$ BEGIN
  CREATE TABLE IF NOT EXISTS "partner_target_rewards" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    "org_id" uuid NOT NULL REFERENCES "partner_orgs" ("id"),
    "executive_id" uuid NOT NULL REFERENCES "partner_members" ("id"),
    "month" date NOT NULL,
    "amount" numeric(12,2) NOT NULL CHECK ("amount" > 0),
    "voucher_code" text,
    "voucher_link" text,
    "details" text,
    "targets_met" integer NOT NULL,
    "targets_total" integer NOT NULL,
    "created_by" uuid,
    "created_at" timestamptz DEFAULT now() NOT NULL
  );
  CREATE INDEX IF NOT EXISTS "partner_target_rewards_exec_month_idx"
    ON "partner_target_rewards" ("executive_id", "month", "created_at");
EXCEPTION WHEN undefined_table THEN
  RAISE NOTICE 'E-413 skipped: apply E-410 first';
END; $do$;
