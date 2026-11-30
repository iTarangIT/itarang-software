-- migration-gate: held
-- =============================================================================
-- E-399 — Post-sanction documents (27 Nov 2026 task list, item 5).
--
-- After the NBFC sanctions a loan, the dealer and the iTarang salesperson who
-- sent the file (ASM / ISR) upload what is still pending — the battery
-- installation photos, the invoice, and anything else the lender needs — from
-- Step 5 (Dispatch) on the dealer portal / iTarang House, from the salesperson's
-- CRM page, or over WhatsApp. One row per file.
--
--   doc_type     'installation_photo' | 'invoice' | 'other'
--   label        what an 'other' file is ("Delivery challan", …); optional
--   channel      'web' | 'whatsapp'
--   removed_at   soft delete (the uploader or iTarang staff removed it)
--
-- Files live in the documents bucket under leads/<lead id>/post-sanction/…, so
-- the file proxy treats them as the customer's files (fileRules.ts).
-- Strictly additive, idempotent: re-running is a no-op.
-- =============================================================================

CREATE TABLE IF NOT EXISTS lead_post_sanction_docs (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    lead_id          varchar(255) NOT NULL,
    doc_type         varchar(24)  NOT NULL,
    label            text,
    file_url         text         NOT NULL,
    file_name        text,
    mime_type        varchar(120),
    file_size        integer,
    uploaded_by      uuid,
    uploaded_by_name text,
    uploader_role    varchar(40),
    channel          varchar(16)  NOT NULL DEFAULT 'web',
    created_at       timestamptz  NOT NULL DEFAULT now(),
    removed_at       timestamptz,
    removed_by       uuid
);

DO $do$
BEGIN
    ALTER TABLE lead_post_sanction_docs
        ADD CONSTRAINT lead_post_sanction_docs_type_chk
        CHECK (doc_type IN ('installation_photo', 'invoice', 'other'));
EXCEPTION WHEN duplicate_object THEN
    RAISE NOTICE 'skip: lead_post_sanction_docs_type_chk exists';
END;
$do$;

CREATE INDEX IF NOT EXISTS lead_post_sanction_docs_lead_idx
    ON lead_post_sanction_docs (lead_id, created_at);
