-- =============================================================================
-- E-400 — PRE-JOURNEY PLAN (PJP) phase 2 — planning + planned-vs-actual (Kartik)
-- =============================================================================
-- migration-gate: held
--   DRAFT to seed the PJP phase-2 build. The feature is specced, not approved.
--   Remove the "migration-gate: held" line (and tick MIGRATION_CHECKLIST.md) only
--   once Kartik signs off and the file is applied, so the release gate
--   (scripts/check-migrations-applied.mjs --gate) does not stop a deploy for a
--   table nobody built yet.
--
-- WHY.
--   iTarang already has the PROOF-OF-VISIT half of PJP ("PJP phase 1", IDs
--   196/197): verified visits (live GPS within 100 m + live photo, visit_captures
--   / E-363), visit logging (lead_visits / E-114) and travel proof (E-364). What
--   is missing is the PLAN itself — the list of dealers a rep is SUPPOSED to visit
--   — so there is nothing to compare the actual visits against. This adds that
--   planning layer.
--
-- WHAT. Two new tables.
--   pjp_plans        one row per plan. plan_type daily | weekly | monthly;
--                    status draft -> pending -> active -> completed (or rejected,
--                    which goes back to the drafter). Both a field user and a
--                    manager may draft; a manager must approve before it goes
--                    active (approved_by / approved_at).
--   pjp_plan_stops   one row per planned dealer in a plan. plan_status
--                    planned -> completed | skipped, plus off_plan for a verified
--                    visit to a dealer NOT on the plan. The actual visit is linked
--                    by visit_id (-> lead_visits.visit_id) once matched; matching
--                    is by dealer (account_id / dealer_lead_id) + same user inside
--                    the plan window.
--
--   Dealer / user / visit references are loose columns (no FK), matching this
--   family's convention (E-114, E-386, E-399) — account_id and dealer_lead_id are
--   text like lead_visits, visit_id is uuid like lead_visits.visit_id.
--
-- NOT mirrored in schema.ts: to be written and read with raw SQL behind a probe
-- (hasPjp(), to live in src/lib/pjp/pjpStore.ts), the same pattern as
-- hasVerifiedVisits() / hasDealerVisitOutcomes(). Before this file is applied the
-- PJP Planner / dashboard screens stay hidden by that probe; nothing else changes.
-- Strictly additive, idempotent: re-running is a no-op.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- pjp_plans
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pjp_plans (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_user_id  text        NOT NULL,          -- the field user the plan is for
    created_by     text        NOT NULL,          -- may differ (manager-assigned)
    plan_type      varchar(10) NOT NULL,          -- daily | weekly | monthly
    title          text,                          -- optional label
    period_start   date        NOT NULL,
    period_end     date        NOT NULL,
    status         varchar(16) NOT NULL DEFAULT 'draft',
    approved_by    text,
    approved_at    timestamptz,
    reject_reason  text,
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

-- The field user's "my plans" list, and the manager's approvals queue.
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
    account_id       text,                         -- dealer account, if onboarded
    dealer_lead_id   text,                         -- lead, if not yet onboarded
    dealer_name      text,                         -- denormalized for display
    purpose          varchar(24),                  -- order | payment | relationship | other
    sequence         integer     NOT NULL DEFAULT 0,
    plan_status      varchar(12) NOT NULL DEFAULT 'planned',
    visit_id         uuid,                         -- -> lead_visits.visit_id, the matched actual visit
    visit_capture_id uuid,                         -- -> visit_captures.id (E-363), the verified capture
    skip_reason      text,
    completed_at     timestamptz,
    created_at       timestamptz NOT NULL DEFAULT now()
);

DO $do$
BEGIN
    ALTER TABLE pjp_plan_stops
        ADD CONSTRAINT pjp_plan_stops_status_chk
        CHECK (plan_status IN ('planned', 'completed', 'skipped', 'off_plan'));
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'skip: pjp_plan_stops_status_chk exists';
END;
$do$;

-- The ordered stops of a plan (the rep's route for the day).
CREATE INDEX IF NOT EXISTS pjp_plan_stops_plan_seq_idx
    ON pjp_plan_stops (plan_id, sequence);
-- Match an actual visit back to a planned stop by dealer.
CREATE INDEX IF NOT EXISTS pjp_plan_stops_account_idx
    ON pjp_plan_stops (account_id)
 WHERE account_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS pjp_plan_stops_lead_idx
    ON pjp_plan_stops (dealer_lead_id)
 WHERE dealer_lead_id IS NOT NULL;

COMMENT ON TABLE pjp_plans IS
    'E-400: Pre-Journey Plan (PJP) phase 2. One row per plan (daily/weekly/monthly); drafted by a field user or manager, approved by a manager before going active.';
COMMENT ON TABLE pjp_plan_stops IS
    'E-400: one planned dealer stop in a PJP. plan_status planned/completed/skipped/off_plan; the actual verified visit is linked by visit_id once matched.';
