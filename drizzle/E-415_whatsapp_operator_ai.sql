-- E-415 — AI Assistant on the Onboarding number, on/off per person (30 Dec 2026).
--
-- One row = the switch for one whatsapp_operators number (E-214). No row, or
-- enabled = false, means that number behaves exactly as before. The person must
-- also have linked the same number to an ASM / ISR login (E-309); the switch
-- alone gives no access.
--
-- Its own table, not a column on whatsapp_operators: that table is read on every
-- inbound message, and a missing column there would turn every operator into an
-- unknown sender. Without this table nobody gets the Assistant on this number.
--
-- Strictly additive, idempotent. Needs E-214.
CREATE TABLE IF NOT EXISTS "whatsapp_operator_ai" (
  "operator_id" uuid PRIMARY KEY NOT NULL REFERENCES "whatsapp_operators" ("id") ON DELETE CASCADE,
  "enabled" boolean DEFAULT false NOT NULL,
  "updated_by" uuid,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
