-- migration-gate: held
-- E-414 — Other/Self Finance payment receipts to the dealer (29 Dec 2026).
--
-- One row per dealer wallet ledger line that is a payment: a recharge (money
-- received by iTarang) or a charge (one-time file fee, step payments, dispatch,
-- access renewal). The unique ledger_id is what makes a receipt go out once.
-- Each channel keeps its own outcome: pending | sent | skipped | failed.
--
-- Without it nothing is sent (the sender logs and stops); payments still work.
--
-- Strictly additive, idempotent.
CREATE TABLE IF NOT EXISTS "other_finance_receipts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "receipt_no" varchar(40) NOT NULL,
  "ledger_id" uuid NOT NULL,
  "dealer_code" varchar(50) NOT NULL,
  "email_status" varchar(12) DEFAULT 'pending' NOT NULL,
  "email_error" text,
  "whatsapp_status" varchar(12) DEFAULT 'pending' NOT NULL,
  "whatsapp_error" text,
  "sms_status" varchar(12) DEFAULT 'pending' NOT NULL,
  "sms_error" text,
  "attempts" integer DEFAULT 1 NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "other_finance_receipts_ledger_unique" ON "other_finance_receipts" ("ledger_id");
CREATE INDEX IF NOT EXISTS "other_finance_receipts_dealer_idx" ON "other_finance_receipts" ("dealer_code", "created_at");
