-- E-405 — Other Finance Phase 2 + 3 (docs/other-finance-plan-v3.html §6, §11, §13).
--
-- Phase 2 — battery: device switch-off / switch-on requests (dealer asks, Sales
-- Head executes, customer is told first, 24 h expiry, IoT adapter seam), battery
-- alert notices, access-period warnings.
-- Phase 3 — comfort: auto-recharge mandate on the dealer wallet, customer
-- reminders per dealer (EMI SMS kinds), monthly GST statements, renewal after
-- the access period.
--
-- Strictly additive and idempotent. Builds on E-404 (other_finance_* + dealer_wallet*).
-- Apply: node scripts/_apply-e405.mjs database-1 | database-2 (twice = no-op).

-- ── 1. Device requests (doc §6.1, §7.6, §9.4) ────────────────────────────────
CREATE TABLE IF NOT EXISTS other_finance_device_requests (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    plan_id           uuid NOT NULL,
    lead_id           varchar(50) NOT NULL,
    dealer_code       varchar(50) NOT NULL,
    battery_serial    varchar(120),
    device_id         varchar(100),
    type              varchar(8)  NOT NULL,                 -- off | on
    reason            varchar(24) NOT NULL,                 -- emis_overdue | unreachable | moved_out_of_city | payment_received | other
    note              text,
    evidence          jsonb,                                -- CRM snapshot at raise time (overdue days, outstanding, last payment, last note, device position, access until)
    told_customer     boolean NOT NULL DEFAULT false,
    notice_text       text,                                 -- what the customer is told before the command
    status            varchar(16) NOT NULL DEFAULT 'raised',-- raised | approved | rejected | expired | cancelled | notice_sent | command_sent | acked | failed
    raised_by         uuid,
    raised_via        varchar(10) NOT NULL DEFAULT 'web',   -- web | whatsapp
    expires_at        timestamptz NOT NULL,
    decided_by        uuid,
    decided_at        timestamptz,
    decision_reason   text,
    notice_sent_at    timestamptz,
    notice_channels   jsonb,                                -- { sms: 'sent'|'failed'|'skipped', whatsapp: ... }
    command_sent_at   timestamptz,
    command_ref       varchar(128),
    command_adapter   varchar(40),
    acked_at          timestamptz,
    failed_reason     text,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now()
);
DO $do$ BEGIN
    ALTER TABLE other_finance_device_requests
        ADD CONSTRAINT other_finance_device_requests_type_check CHECK (type IN ('off', 'on'));
EXCEPTION WHEN duplicate_object THEN RAISE NOTICE 'skip type check'; END; $do$;
DO $do$ BEGIN
    ALTER TABLE other_finance_device_requests
        ADD CONSTRAINT other_finance_device_requests_status_check
        CHECK (status IN ('raised', 'approved', 'rejected', 'expired', 'cancelled', 'notice_sent', 'command_sent', 'acked', 'failed'));
EXCEPTION WHEN duplicate_object THEN RAISE NOTICE 'skip status check'; END; $do$;
CREATE INDEX IF NOT EXISTS other_finance_device_requests_plan_idx   ON other_finance_device_requests (plan_id, created_at DESC);
CREATE INDEX IF NOT EXISTS other_finance_device_requests_dealer_idx ON other_finance_device_requests (dealer_code, status);
CREATE INDEX IF NOT EXISTS other_finance_device_requests_open_idx   ON other_finance_device_requests (status, expires_at);

-- ── 2. Customer messages (doc §11: plan summary, reminders, device notice) ────
CREATE TABLE IF NOT EXISTS other_finance_customer_messages (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    plan_id           uuid NOT NULL,
    lead_id           varchar(50) NOT NULL,
    dealer_code       varchar(50) NOT NULL,
    installment_id    uuid,
    kind              varchar(24) NOT NULL,                 -- due_3d | due_today | overdue_1 | overdue_3 | overdue_7 | received | plan_summary | device_notice | device_restored | low_charge
    channel           varchar(10) NOT NULL,                 -- sms | whatsapp
    dedupe_key        varchar(160) NOT NULL,
    phone             varchar(20),
    body              text,
    status            varchar(10) NOT NULL,                 -- sent | failed | skipped
    error             text,
    provider_id       varchar(120),
    created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS other_finance_customer_messages_dedupe_unique ON other_finance_customer_messages (dedupe_key);
CREATE INDEX IF NOT EXISTS other_finance_customer_messages_plan_idx ON other_finance_customer_messages (plan_id, created_at DESC);

-- ── 3. Monthly statements with GST (doc §13 Phase 3) ─────────────────────────
CREATE TABLE IF NOT EXISTS other_finance_statements (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    dealer_code       varchar(50) NOT NULL,
    month             varchar(7)  NOT NULL,                 -- YYYY-MM
    lines             jsonb NOT NULL,                       -- itemised ledger lines
    charges           numeric(14,2) NOT NULL DEFAULT 0,     -- taxable value (charges − refunds)
    gst_pct           numeric(5,2)  NOT NULL DEFAULT 0,
    gst_amount        numeric(14,2) NOT NULL DEFAULT 0,
    total             numeric(14,2) NOT NULL DEFAULT 0,
    recharges         numeric(14,2) NOT NULL DEFAULT 0,
    opening_balance   numeric(14,2),
    closing_balance   numeric(14,2),
    pdf_key           text,                                 -- storage key of the rendered PDF
    generated_at      timestamptz NOT NULL DEFAULT now(),
    generated_by      uuid
);
CREATE UNIQUE INDEX IF NOT EXISTS other_finance_statements_dealer_month_unique ON other_finance_statements (dealer_code, month);

-- ── 4. Alert / warning notices already sent (dedupe) ─────────────────────────
CREATE TABLE IF NOT EXISTS other_finance_alert_notices (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    plan_id           uuid NOT NULL,
    dealer_code       varchar(50) NOT NULL,
    kind              varchar(40) NOT NULL,                 -- battery_offline | battery_out_of_city | battery_deep_discharge | battery_over_temp | battery_health_85 | battery_health_70 | access_30d | access_ended | ...
    dedupe_key        varchar(160) NOT NULL,
    payload           jsonb,
    created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS other_finance_alert_notices_dedupe_unique ON other_finance_alert_notices (dedupe_key);
CREATE INDEX IF NOT EXISTS other_finance_alert_notices_plan_idx ON other_finance_alert_notices (plan_id, created_at DESC);

-- ── 5. Dealer wallet: auto-recharge mandate (mirrors nbfc_wallets.auto_nach_*) ─
DO $do$ BEGIN
    ALTER TABLE dealer_wallets ADD COLUMN IF NOT EXISTS auto_recharge_enabled       boolean NOT NULL DEFAULT false;
    ALTER TABLE dealer_wallets ADD COLUMN IF NOT EXISTS auto_recharge_threshold     numeric(14,2);
    ALTER TABLE dealer_wallets ADD COLUMN IF NOT EXISTS auto_recharge_amount        numeric(14,2);
    ALTER TABLE dealer_wallets ADD COLUMN IF NOT EXISTS auto_recharge_mandate_ref   varchar(120);
    ALTER TABLE dealer_wallets ADD COLUMN IF NOT EXISTS auto_recharge_customer_id   varchar(64);
    ALTER TABLE dealer_wallets ADD COLUMN IF NOT EXISTS auto_recharge_token_id      varchar(64);
    ALTER TABLE dealer_wallets ADD COLUMN IF NOT EXISTS auto_recharge_order_id      varchar(64);
    ALTER TABLE dealer_wallets ADD COLUMN IF NOT EXISTS auto_recharge_status        varchar(24) NOT NULL DEFAULT 'none'; -- none | pending | registered | failed
    ALTER TABLE dealer_wallets ADD COLUMN IF NOT EXISTS auto_recharge_last_fired_at timestamptz;
EXCEPTION WHEN undefined_table THEN RAISE NOTICE 'skip dealer_wallets (E-404 not applied)'; END; $do$;

-- ── 6. Plans: access warnings, renewal, device link ──────────────────────────
DO $do$ BEGIN
    ALTER TABLE other_finance_plans ADD COLUMN IF NOT EXISTS device_id                varchar(100);
    ALTER TABLE other_finance_plans ADD COLUMN IF NOT EXISTS access_warned_at         timestamptz;  -- 30-day warning sent
    ALTER TABLE other_finance_plans ADD COLUMN IF NOT EXISTS access_ended_notified_at timestamptz;
    ALTER TABLE other_finance_plans ADD COLUMN IF NOT EXISTS renewed_count            integer NOT NULL DEFAULT 0;
    ALTER TABLE other_finance_plans ADD COLUMN IF NOT EXISTS renewal_ledger_id        uuid;
    ALTER TABLE other_finance_plans ADD COLUMN IF NOT EXISTS immobilised_at           timestamptz;  -- last confirmed switch-off
    ALTER TABLE other_finance_plans ADD COLUMN IF NOT EXISTS mobilised_at             timestamptz;  -- last confirmed switch-on
EXCEPTION WHEN undefined_table THEN RAISE NOTICE 'skip other_finance_plans (E-404 not applied)'; END; $do$;

-- ── 7. Dealer config: reminder channels + battery alert preferences ──────────
DO $do$ BEGIN
    ALTER TABLE other_finance_dealer_configs ADD COLUMN IF NOT EXISTS reminder_settings jsonb; -- { sms: bool, whatsapp: bool, kinds: [...] }
    ALTER TABLE other_finance_dealer_configs ADD COLUMN IF NOT EXISTS alert_prefs       jsonb; -- { offline: bool, out_of_city: bool, deep_discharge: bool, over_temp: bool, health: bool }
EXCEPTION WHEN undefined_table THEN RAISE NOTICE 'skip other_finance_dealer_configs (E-404 not applied)'; END; $do$;
