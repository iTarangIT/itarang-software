-- E-412 — Trontek salespersons send a customer KYC without a dealer (21 Dec 2026).
--
-- A customer file must belong to a dealer account (leads.dealer_id -> accounts), so
-- these go to one "Trontek (Direct)" account, the way iTarang's no-dealer customers
-- go to "iTarang (House)". partner_leads says which salesperson sent each one, which
-- decides the manager who reviews it. No row = the salesperson is the dealer's.
--
-- The account's user exists only because leads.uploader_id needs one. It has no
-- Supabase sign-in and no password, so nobody can log in with it.
--
-- Strictly additive, idempotent. Needs E-410.
CREATE TABLE IF NOT EXISTS "partner_leads" (
  "lead_id" varchar(255) PRIMARY KEY NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "partner_orgs" ("id"),
  "executive_id" uuid NOT NULL REFERENCES "partner_members" ("id"),
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "partner_leads_executive_idx" ON "partner_leads" ("executive_id");

INSERT INTO "accounts" ("id", "business_entity_name", "gstin", "dealer_code", "contact_name", "status", "onboarding_status")
VALUES ('ACC-TRONTEK-HOUSE', 'Trontek (Direct)', 'HOUSETRONTEK001', 'ACC-TRONTEK-HOUSE', 'Trontek', 'active', 'approved')
ON CONFLICT DO NOTHING;

INSERT INTO "dealers" ("dealer_id", "company_name", "company_type", "finance_enabled", "onboarding_status")
VALUES ('ACC-TRONTEK-HOUSE', 'Trontek (Direct)', 'individual', true, 'active')
ON CONFLICT DO NOTHING;

INSERT INTO "users" ("id", "email", "name", "role", "dealer_id", "is_active")
VALUES ('00000000-0000-4000-8000-00000000e412', 'trontek-direct@crm.invalid', 'Trontek (Direct)', 'dealer', 'ACC-TRONTEK-HOUSE', true)
ON CONFLICT DO NOTHING;

-- The tag that makes the account Trontek's. No executive: each file has its own.
INSERT INTO "partner_applications" ("application_id", "org_id", "channel", "account_id")
SELECT '00000000-0000-4000-8000-00000000e412', "id", 'direct', 'ACC-TRONTEK-HOUSE' FROM "partner_orgs" WHERE "slug" = 'trontek'
ON CONFLICT DO NOTHING;
