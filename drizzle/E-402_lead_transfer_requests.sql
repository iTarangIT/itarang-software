-- migration-gate: held
-- E-402 — Lead transfer requests (4 Dec 2026; PJP follow-up).
--
-- An ASM planning his week finds a dealer whose lead is OWNED BY SOMEONE ELSE
-- (another ASM, an ISR). He cannot claim it (that is for unowned leads only),
-- so he asks: one row here, a bell + email to the current owner and to the
-- Sales Head / Partner / CEO. Any of those approves (the lead is reassigned to
-- the requester through the ordinary reassignLead path, with its
-- ownership_transfer touchpoint) or declines. The requester then adds the
-- dealer to his PJP himself.
--
-- Read and written with raw SQL (src/lib/leads/transferRequests.ts) behind a
-- 60-s probe, so a database without this table shows "not set up" instead of
-- failing. Not mirrored in schema.ts. Additive and idempotent.

CREATE TABLE IF NOT EXISTS lead_transfer_requests (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    lead_id        varchar(255) NOT NULL,                 -- -> dealer_leads.id (no FK, per family)
    requested_by   uuid         NOT NULL,                 -- the ASM / ISR who wants the lead
    from_owner_id  uuid,                                  -- dealer_leads.current_owner_id when asked
    status         varchar(12)  NOT NULL DEFAULT 'pending', -- pending | approved | declined | cancelled
    note           text,                                  -- the requester's reason
    context        jsonb        NOT NULL DEFAULT '{}'::jsonb, -- {"source":"pjp","planned_date":"2026-12-08","purpose":"battery_sale"}
    decided_by     uuid,
    decided_at     timestamptz,
    decision_note  text,
    created_at     timestamptz  NOT NULL DEFAULT now(),
    updated_at     timestamptz  NOT NULL DEFAULT now()
);

DO $do$ BEGIN
    ALTER TABLE lead_transfer_requests
        ADD CONSTRAINT lead_transfer_requests_status_chk
        CHECK (status IN ('pending', 'approved', 'declined', 'cancelled'));
EXCEPTION WHEN duplicate_object THEN RAISE NOTICE 'skip lead_transfer_requests_status_chk';
END; $do$;

-- One open ask per (lead, requester).
CREATE UNIQUE INDEX IF NOT EXISTS lead_transfer_requests_open_uniq
    ON lead_transfer_requests (lead_id, requested_by)
    WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS lead_transfer_requests_owner_idx
    ON lead_transfer_requests (from_owner_id, status);

CREATE INDEX IF NOT EXISTS lead_transfer_requests_requester_idx
    ON lead_transfer_requests (requested_by, status, created_at DESC);

CREATE INDEX IF NOT EXISTS lead_transfer_requests_status_idx
    ON lead_transfer_requests (status, created_at DESC);

CREATE INDEX IF NOT EXISTS lead_transfer_requests_lead_idx
    ON lead_transfer_requests (lead_id, status);
