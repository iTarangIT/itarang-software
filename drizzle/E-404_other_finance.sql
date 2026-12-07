-- migration-gate: held
-- =============================================================================
-- E-404 — Other Finance: dealer-managed instalment files + prepaid dealer wallet
-- =============================================================================
--   Design: docs/other-finance-plan-v3.html (5 Dec 2026, Kartik's 4 Dec review).
--   "Other Finance" = the DEALER lends to the customer and collects the EMIs.
--   iTarang verifies the customer (documents + Equifax report), keeps the plan
--   and the EMI book, and is paid from a PREPAID DEALER WALLET charged per file:
--     • processing charge  — when the credit report + checks run (step 5)
--     • disbursal charge   — when the battery is dispatched (step 11); buys
--                            12 months of full access to that file
--   No subscription. A file that stops before dispatch costs only the
--   processing charge; a disbursed file cancelled inside the refund window gets
--   the disbursal part back as a credit line.
--
-- WHAT. New tables only — nothing on an existing table.
--   dealer_wallets                 one per dealer code (balance)
--   dealer_wallet_ledger           append-only: charge / refund / topup /
--                                  manual_credit / reversal / adjustment
--   dealer_wallet_inflows          Razorpay event id UNIQUE → a webhook
--                                  delivered twice never credits twice
--   other_finance_dealer_configs   per-dealer switches + price overrides
--   other_finance_plans            one per file (lead): status machine, plan,
--                                  charges, access_until
--   other_finance_verifications    credit report control + decision
--   other_finance_installments     the EMI schedule
--   other_finance_payments         every rupee the dealer records
--   sequence other_finance_file_seq → file numbers OF-2026-00001
--
--   Prices / defaults live in app_settings['other_finance_prices'] (no DDL).
--   Mirrored in src/lib/db/schema-other-finance.ts (re-exported from schema.ts).
--   Modelled one-for-one on the NBFC wallet (E-137 / E-160), keyed by dealer.
--
-- Strictly additive, idempotent: re-running is a no-op.
-- Apply: node scripts/_apply-e404.mjs database-1|database-2 (twice).
-- =============================================================================

CREATE SEQUENCE IF NOT EXISTS other_finance_file_seq START 1;

-- ── Dealer wallet ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS dealer_wallets (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    dealer_code   varchar(50)  NOT NULL,
    balance       numeric(14,2) NOT NULL DEFAULT 0,
    currency      varchar(8)   NOT NULL DEFAULT 'INR',
    provider_name varchar(40),
    created_at    timestamptz  NOT NULL DEFAULT now(),
    updated_at    timestamptz  NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS dealer_wallets_dealer_unique ON dealer_wallets (dealer_code);

CREATE TABLE IF NOT EXISTS dealer_wallet_ledger (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    dealer_code       varchar(50)  NOT NULL,
    kind              varchar(20)  NOT NULL,           -- charge | refund | topup | manual_credit | reversal | adjustment
    charge_type       varchar(20),                     -- processing | disbursal (on charge / refund lines)
    description       text         NOT NULL,
    amount            numeric(14,2) NOT NULL,          -- < 0 debit, > 0 credit
    balance_after     numeric(14,2) NOT NULL,
    plan_id           uuid,
    lead_id           varchar(50),
    provider_event_id varchar(120),
    posted_by         uuid,
    reason            text,
    month             varchar(7)   NOT NULL,           -- YYYY-MM
    created_at        timestamptz  NOT NULL DEFAULT now()
);
DO $do$
BEGIN
    ALTER TABLE dealer_wallet_ledger
        ADD CONSTRAINT dealer_wallet_ledger_kind_chk
        CHECK (kind IN ('charge', 'refund', 'topup', 'manual_credit', 'reversal', 'adjustment'));
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'skip: dealer_wallet_ledger_kind_chk exists';
END;
$do$;
CREATE INDEX IF NOT EXISTS dealer_wallet_ledger_dealer_idx ON dealer_wallet_ledger (dealer_code, created_at DESC);
CREATE INDEX IF NOT EXISTS dealer_wallet_ledger_month_idx  ON dealer_wallet_ledger (dealer_code, month);
CREATE INDEX IF NOT EXISTS dealer_wallet_ledger_plan_idx   ON dealer_wallet_ledger (plan_id);

CREATE TABLE IF NOT EXISTS dealer_wallet_inflows (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    dealer_code       varchar(50)  NOT NULL,
    provider_name     varchar(40)  NOT NULL,
    provider_event_id varchar(120) NOT NULL,
    amount            numeric(14,2) NOT NULL,
    raw_status        varchar(40),
    ledger_id         uuid,
    raw_payload       jsonb,
    created_at        timestamptz  NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS dealer_wallet_inflows_event_unique ON dealer_wallet_inflows (provider_name, provider_event_id);
CREATE INDEX IF NOT EXISTS dealer_wallet_inflows_dealer_idx ON dealer_wallet_inflows (dealer_code);

-- ── Per-dealer configuration ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS other_finance_dealer_configs (
    dealer_code         varchar(50) PRIMARY KEY,
    enabled             boolean NOT NULL DEFAULT false,
    auto_credit_report  boolean NOT NULL DEFAULT true,
    auto_approve        boolean NOT NULL DEFAULT false,
    customer_reminders  boolean NOT NULL DEFAULT false,
    overdue_days        integer,                        -- NULL = global default (N)
    processing_charge   numeric(14,2),                  -- NULL = global default
    disbursal_charge    numeric(14,2),                  -- NULL = global default
    access_months       integer,                        -- NULL = global default
    min_credit_score    integer,                        -- NULL = global default
    required_docs       jsonb,                          -- NULL = the global customer KYC list
    updated_by          uuid,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);

-- ── Files (one per lead) ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS other_finance_plans (
    id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    file_no                     varchar(30) NOT NULL,
    lead_id                     varchar(50) NOT NULL,
    dealer_code                 varchar(50) NOT NULL,
    status                      varchar(24) NOT NULL DEFAULT 'checks_pending',
    channel                     varchar(10) NOT NULL DEFAULT 'web',   -- web | whatsapp
    -- the plan (step 10)
    battery_serial              varchar(120),
    battery_model               text,
    inventory_item_id           varchar(255),
    selling_price               numeric(14,2),
    down_payment                numeric(14,2),
    loan_amount                 numeric(14,2),
    interest_pct                numeric(6,2),
    tenure_months               integer,
    emi                         numeric(14,2),
    first_due_date              date,
    plan_entered_at             timestamptz,
    otp_verified_at             timestamptz,
    -- dispatch + access (steps 11–12)
    disbursed_at                timestamptz,
    access_until                timestamptz,
    -- wallet lines
    processing_charge_amount    numeric(14,2),
    disbursal_charge_amount     numeric(14,2),
    processing_charge_ledger_id uuid,
    disbursal_charge_ledger_id  uuid,
    refund_ledger_id            uuid,
    -- misc
    condition                   jsonb,                 -- copy of the approval condition the plan must honour
    battery_snapshot            jsonb,
    created_by                  uuid,
    created_at                  timestamptz NOT NULL DEFAULT now(),
    updated_at                  timestamptz NOT NULL DEFAULT now(),
    closed_at                   timestamptz,
    close_reason                text
);
CREATE UNIQUE INDEX IF NOT EXISTS other_finance_plans_lead_unique ON other_finance_plans (lead_id);
CREATE UNIQUE INDEX IF NOT EXISTS other_finance_plans_file_no_unique ON other_finance_plans (file_no);
CREATE INDEX IF NOT EXISTS other_finance_plans_dealer_status_idx ON other_finance_plans (dealer_code, status);
DO $do$
BEGIN
    ALTER TABLE other_finance_plans
        ADD CONSTRAINT other_finance_plans_status_chk
        CHECK (status IN ('checks_pending', 'waiting_wallet', 'report_pending', 'needs_decision',
                          'document_requested', 'approved', 'rejected', 'active', 'closed', 'cancelled'));
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'skip: other_finance_plans_status_chk exists';
END;
$do$;

-- ── Verification + credit report control (one per file) ─────────────────────
CREATE TABLE IF NOT EXISTS other_finance_verifications (
    id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    plan_id                 uuid NOT NULL,
    lead_id                 varchar(50) NOT NULL,
    credit_report_mode      varchar(8)  NOT NULL DEFAULT 'auto',      -- auto | manual
    credit_report_status    varchar(16) NOT NULL DEFAULT 'not_run',   -- not_run | waiting_wallet | running | done | failed
    credit_score            integer,
    credit_verification_id  varchar(255),                             -- kyc_verifications.id of the cibil row
    credit_report_run_by    uuid,
    credit_report_run_at    timestamptz,
    credit_report_runs      integer NOT NULL DEFAULT 0,
    credit_report_error     text,
    doc_results             jsonb,                                    -- [{doc_type,label,status,reason}]
    results_ready_at        timestamptz,                              -- SLA clock start
    decision                varchar(24),                              -- approved | approved_with_condition | ask_document | rejected
    condition               jsonb,                                    -- {text,min_down_pct,max_tenure,max_loan}
    decision_reason         text,
    requested_doc           text,
    decided_by              uuid,
    decided_by_name         text,
    decided_at              timestamptz,
    created_at              timestamptz NOT NULL DEFAULT now(),
    updated_at              timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS other_finance_verifications_plan_unique ON other_finance_verifications (plan_id);

-- ── Schedule ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS other_finance_installments (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    plan_id         uuid NOT NULL,
    seq             integer NOT NULL,
    due_date        date NOT NULL,
    amount          numeric(14,2) NOT NULL,
    principal_part  numeric(14,2),
    interest_part   numeric(14,2),
    amount_paid     numeric(14,2) NOT NULL DEFAULT 0,
    status          varchar(12) NOT NULL DEFAULT 'scheduled',    -- scheduled | partial | paid
    paid_at         timestamptz,
    created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS other_finance_installments_plan_seq_unique ON other_finance_installments (plan_id, seq);
CREATE INDEX IF NOT EXISTS other_finance_installments_due_idx ON other_finance_installments (due_date, status);

-- ── Payments the dealer records ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS other_finance_payments (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    plan_id           uuid NOT NULL,
    kind              varchar(16) NOT NULL DEFAULT 'emi',          -- down_payment | emi
    amount            numeric(14,2) NOT NULL,
    mode              varchar(16) NOT NULL,                        -- cash | upi | bank_transfer | cheque | qr
    reference         varchar(120),
    paid_on           date NOT NULL,
    receipt_url       text,
    allocations       jsonb,                                       -- [{installment_id, seq, amount}]
    note              text,
    recorded_by       uuid,
    recorded_by_name  text,
    channel           varchar(10) NOT NULL DEFAULT 'web',          -- web | whatsapp
    recorded_at       timestamptz NOT NULL DEFAULT now(),
    reversed_at       timestamptz,
    reversed_by       uuid,
    reversal_reason   text
);
CREATE INDEX IF NOT EXISTS other_finance_payments_plan_idx ON other_finance_payments (plan_id, recorded_at DESC);

COMMENT ON TABLE other_finance_plans IS
    'E-404: Other Finance file — the dealer lends and collects; iTarang verifies, keeps the EMI book and is paid per file from dealer_wallets.';
COMMENT ON TABLE dealer_wallet_ledger IS
    'E-404: append-only dealer wallet ledger. amount < 0 debit (charge), > 0 credit (topup / refund / manual_credit / reversal). balance_after snapshots the running balance.';
