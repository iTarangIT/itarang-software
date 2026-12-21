-- E-411 — Trontek salespersons on WhatsApp (21 Dec 2026).
--
-- Says which whatsapp_operators rows (E-214) are a Trontek executive's number.
-- An operator with no row here is iTarang's, so existing operators are untouched.
-- Without this table nobody at Trontek can be given WhatsApp access.
--
-- Strictly additive, idempotent. Needs E-214 and E-410.
CREATE TABLE IF NOT EXISTS "partner_operators" (
  "operator_id" uuid PRIMARY KEY NOT NULL REFERENCES "whatsapp_operators" ("id"),
  "member_id" uuid NOT NULL REFERENCES "partner_members" ("id"),
  "added_by" uuid,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "partner_operators_member_idx" ON "partner_operators" ("member_id");
