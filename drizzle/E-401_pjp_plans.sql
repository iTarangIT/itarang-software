-- =============================================================================
-- E-401 — PRE-JOURNEY PLAN (PJP): the ASM's weekly dealer plan + planned-vs-actual
-- =============================================================================
-- migration-gate: held
--   Remove the line above (and tick MIGRATION_CHECKLIST.md) once the file is
--   applied, so the release gate (scripts/check-migrations-applied.mjs --gate)
--   does not stop a deploy for a table that is not there yet.
--
-- WHY.
--   iTarang already has the PROOF-OF-VISIT half of PJP (IDs 196/197: verified
--   visits = live GPS within 100 m + live photo, visit_captures / E-363, visit
--   logging in lead_visits). What is missing is the PLAN — which dealers an ASM
--   is supposed to visit on which day — so there is nothing to compare the
--   actual visits against, and the ASMs keep a Google Sheet for it. This adds
--   the plan. Design: docs/pjp-whatsapp-crm-plan.html (3 Dec 2026).
--
-- WHAT. Two tables.
--   pjp_plans        one row per ASM per week (Mon–Sat). status draft → active →
--                    completed; no approval in Phase 1 (pending / rejected and
--                    the approved_* columns are kept for a later gate). days_off
--                    marks leave / week-off / travel / holiday days.
--   pjp_plan_stops   one dealer on one day (planned_date), with a purpose
--                    (8 codes). plan_status planned → verified | partial |
--                    rescheduled | not_visited; off_plan for a verified visit to
--                    a dealer that was not planned that day. The actual visit is
--                    linked by visit_id / visit_capture_id once matched.
--
--   Dealer / user / visit references are loose columns (no FK), matching this
--   family's convention (E-114, E-363, E-386, E-399): account_id and
--   dealer_lead_id are text like lead_visits, visit_id is uuid.
--
-- RULES the code enforces (not DDL): a day is locked from 00:00 IST — today's
-- stops cannot be added, moved or re-purposed, only cancelled with a reason;
-- every change is also written to audit_logs (entity_type pjp_plan / pjp_stop).
--
-- NOT mirrored in schema.ts: read and written with raw SQL behind hasPjp()
-- (src/lib/pjp/pjpStore.ts), the same pattern as hasVerifiedVisits(). Before
-- this file is applied the PJP page says "not set up" and the WhatsApp
-- Assistant answers that PJP is not on yet; nothing else changes.
-- Strictly additive, idempotent: re-running is a no-op.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- pjp_plans
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pjp_plans (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_user_id  text        NOT NULL,          -- the ASM the plan is for
    created_by     text        NOT NULL,          -- who saved it first
    plan_type      varchar(10) NOT NULL DEFAULT 'weekly',
    title          text,
    period_start   date        NOT NULL,          -- Monday
    period_end     date        NOT NULL,          -- Saturday
    status         varchar(16) NOT NULL DEFAULT 'active',
    approved_by    text,                          -- unused in Phase 1
    approved_at    timestamptz,                   -- unused in Phase 1
    reject_reason  text,                          -- unused in Phase 1
    source         varchar(10) NOT NULL DEFAULT 'crm',   -- whatsapp | crm | auto
    days_off       jsonb       NOT NULL DEFAULT '[]'::jsonb, -- [{"date":"2026-12-13","reason":"week_off"}]
    closed_at      timestamptz,
    summary_json   jsonb,                         -- week-close snapshot (counts + adherence)
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now()
);

DO $do$
BEGIN
    ALTER TABLE pjp_plans
        ADD CONSTRAINT pjp_plans_type_chk
        CHECK (plan_type IN ('daily', 'weekly', 'monthly'));
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'skip: pjp_plans_type_chk exists';
END;
$do$;

DO $do$
BEGIN
    ALTER TABLE pjp_plans
        ADD CONSTRAINT pjp_plans_status_chk
        CHECK (status IN ('draft', 'pending', 'active', 'rejected', 'completed'));
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'skip: pjp_plans_status_chk exists';
END;
$do$;

DO $do$
BEGIN
    ALTER TABLE pjp_plans
        ADD CONSTRAINT pjp_plans_source_chk
        CHECK (source IN ('whatsapp', 'crm', 'auto'));
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'skip: pjp_plans_source_chk exists';
END;
$do$;

-- One open plan per ASM per week (the upsert key).
CREATE UNIQUE INDEX IF NOT EXISTS pjp_plans_owner_week_open_uniq
    ON pjp_plans (owner_user_id, period_start)
 WHERE status IN ('draft', 'active');
CREATE INDEX IF NOT EXISTS pjp_plans_owner_status_idx
    ON pjp_plans (owner_user_id, status);
CREATE INDEX IF NOT EXISTS pjp_plans_status_period_idx
    ON pjp_plans (status, period_start);

-- ---------------------------------------------------------------------------
-- pjp_plan_stops
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pjp_plan_stops (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    plan_id          uuid        NOT NULL,         -- -> pjp_plans.id (no FK, per family)
    planned_date     date        NOT NULL,         -- the day of this stop
    account_id       text,                         -- dealer account, if onboarded
    dealer_lead_id   text,                         -- lead, if not yet onboarded
    dealer_name      text,                         -- denormalised for display
    purpose          varchar(24) NOT NULL DEFAULT 'other',
    remark           text,                         -- mandatory when purpose = other
    sequence         integer     NOT NULL DEFAULT 0,
    plan_status      varchar(12) NOT NULL DEFAULT 'planned',
    visit_id         uuid,                         -- -> lead_visits.visit_id, the matched actual visit
    visit_capture_id uuid,                         -- -> visit_captures.id (E-363), the verified capture
    outcome_json     jsonb,                        -- the purpose questions' answers
    skip_reason      text,                         -- why it was cancelled / not visited
    moved_to_stop_id uuid,                         -- rescheduled → the copy
    from_stop_id     uuid,                         -- the copy → its origin (or the auto follow-up's origin)
    source           varchar(10) NOT NULL DEFAULT 'crm',  -- whatsapp | crm | auto
    created_by       text,
    edited_by        text,
    edited_at        timestamptz,
    completed_at     timestamptz,
    created_at       timestamptz NOT NULL DEFAULT now()
);

DO $do$
BEGIN
    ALTER TABLE pjp_plan_stops
        ADD CONSTRAINT pjp_plan_stops_purpose_chk
        CHECK (purpose IN ('onboarding', 'battery_sale', 'finance_file', 'payment',
                           'finance_pitch', 'buyback', 'service', 'other'));
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'skip: pjp_plan_stops_purpose_chk exists';
END;
$do$;

DO $do$
BEGIN
    ALTER TABLE pjp_plan_stops
        ADD CONSTRAINT pjp_plan_stops_status_chk
        CHECK (plan_status IN ('planned', 'verified', 'partial', 'rescheduled', 'not_visited', 'off_plan'));
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'skip: pjp_plan_stops_status_chk exists';
END;
$do$;

DO $do$
BEGIN
    ALTER TABLE pjp_plan_stops
        ADD CONSTRAINT pjp_plan_stops_source_chk
        CHECK (source IN ('whatsapp', 'crm', 'auto'));
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'skip: pjp_plan_stops_source_chk exists';
END;
$do$;

DO $do$
BEGIN
    ALTER TABLE pjp_plan_stops
        ADD CONSTRAINT pjp_plan_stops_dealer_chk
        CHECK (account_id IS NOT NULL OR dealer_lead_id IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'skip: pjp_plan_stops_dealer_chk exists';
END;
$do$;

-- The week view and the day lists.
CREATE INDEX IF NOT EXISTS pjp_plan_stops_plan_day_idx
    ON pjp_plan_stops (plan_id, planned_date, sequence);
-- The nightly sweep and the 07:00 / 19:00 lists.
CREATE INDEX IF NOT EXISTS pjp_plan_stops_day_status_idx
    ON pjp_plan_stops (planned_date, plan_status);
-- Match an actual visit back to a planned stop by dealer.
CREATE INDEX IF NOT EXISTS pjp_plan_stops_account_idx
    ON pjp_plan_stops (account_id)
 WHERE account_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS pjp_plan_stops_lead_idx
    ON pjp_plan_stops (dealer_lead_id)
 WHERE dealer_lead_id IS NOT NULL;
-- A visit is bound to one stop only.
CREATE UNIQUE INDEX IF NOT EXISTS pjp_plan_stops_visit_uniq
    ON pjp_plan_stops (visit_id)
 WHERE visit_id IS NOT NULL;

COMMENT ON TABLE pjp_plans IS
    'E-401: Pre-Journey Plan. One row per ASM per week (Mon–Sat); saved from the CRM or the WhatsApp Assistant; active on save (no approval in Phase 1).';
COMMENT ON TABLE pjp_plan_stops IS
    'E-401: one planned dealer stop (dealer × day × purpose). plan_status planned/verified/partial/rescheduled/not_visited/off_plan; the actual visit is linked by visit_id once matched. Every change is also in audit_logs (pjp_stop).';
