-- migration-gate: held
-- =============================================================================
-- E-403 — PJP: weekly plan review (submit → approve / send back) + visit report
-- =============================================================================
--   Remove the line above (and tick MIGRATION_CHECKLIST.md) once the file is
--   applied, so the release gate (scripts/check-migrations-applied.mjs --gate)
--   does not stop a deploy for columns that are not there yet.
--
-- WHY (7 Dec 2026 PJP action points, owner Rushikesh).
--   7  PJP approval workflow — the ASM submits the week, the manager reviews
--      it and approves it (or sends it back with a note).
--   4/5/12 Visit report — what was discussed, what was completed and what is
--      pending at a stop, taken from the ASM's voice note (WhatsApp) or typed
--      report (web), extracted by AI and kept on the stop.
--
-- WHAT. Columns only, on the two E-401 tables.
--   pjp_plans.review_status     not_submitted → submitted → approved |
--                               changes_requested (back to submitted on resubmit)
--   pjp_plans.submitted_at / reviewed_by / reviewed_at / review_note
--   pjp_plan_stops.visit_report jsonb — { transcript, summary, discussed[],
--                               completed[], pending[], next_step, achieved
--                               yes|partial|no|null, source voice|text,
--                               channel whatsapp|crm, recorded_at, extracted_by }
--
-- The review is NON-BLOCKING by design (3 Dec decision: a saved plan is live
-- at once): check-in and every stop action work whatever the review state;
-- the state is what the manager sees and the ASM is told about.
--
-- NOT mirrored in schema.ts: raw SQL behind hasPjpReview() (pjpStore.ts),
-- the same probe pattern as hasPjp(). Before this file is applied the Submit
-- button and the visit report are hidden; nothing else changes.
-- Strictly additive, idempotent: re-running is a no-op.
-- =============================================================================

DO $do$
BEGIN
    ALTER TABLE pjp_plans ADD COLUMN IF NOT EXISTS review_status varchar(20) NOT NULL DEFAULT 'not_submitted';
    ALTER TABLE pjp_plans ADD COLUMN IF NOT EXISTS submitted_at  timestamptz;
    ALTER TABLE pjp_plans ADD COLUMN IF NOT EXISTS reviewed_by   text;
    ALTER TABLE pjp_plans ADD COLUMN IF NOT EXISTS reviewed_at   timestamptz;
    ALTER TABLE pjp_plans ADD COLUMN IF NOT EXISTS review_note   text;
EXCEPTION WHEN undefined_table THEN
    RAISE NOTICE 'skip: pjp_plans missing (apply E-401 first)';
END;
$do$;

DO $do$
BEGIN
    ALTER TABLE pjp_plans
        ADD CONSTRAINT pjp_plans_review_status_chk
        CHECK (review_status IN ('not_submitted', 'submitted', 'approved', 'changes_requested'));
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'skip: pjp_plans_review_status_chk exists';
WHEN undefined_table THEN
    RAISE NOTICE 'skip: pjp_plans missing';
END;
$do$;

-- The manager's "waiting for me" list.
DO $do$
BEGIN
    CREATE INDEX IF NOT EXISTS pjp_plans_review_status_idx ON pjp_plans (review_status, period_start);
EXCEPTION WHEN undefined_table THEN
    RAISE NOTICE 'skip: pjp_plans missing';
END;
$do$;

DO $do$
BEGIN
    ALTER TABLE pjp_plan_stops ADD COLUMN IF NOT EXISTS visit_report jsonb;
EXCEPTION WHEN undefined_table THEN
    RAISE NOTICE 'skip: pjp_plan_stops missing (apply E-401 first)';
END;
$do$;

COMMENT ON COLUMN pjp_plans.review_status IS
    'E-403: weekly plan review — not_submitted / submitted / approved / changes_requested. Non-blocking: stops work in every state.';
COMMENT ON COLUMN pjp_plan_stops.visit_report IS
    'E-403: the ASM''s visit report (voice note transcript or typed), AI-extracted: summary, discussed[], completed[], pending[], next_step, achieved yes|partial|no.';
