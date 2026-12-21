-- E-410 — Trontek partner module: team, dealer attribution, lenders, incentives (21 Dec 2026).
--
-- NEW tables only. Nothing is added to leads, accounts, users or
-- dealer_onboarding_applications: an application with no partner_applications
-- row is an iTarang application, so existing data needs no backfill.
--
--   partner_orgs                 the partner company (seeded: trontek)
--   partner_members              management / managers (may have a login) and executives (never)
--   partner_member_managers      which manager an executive reports to, with dates
--   partner_applications         one row per onboarding that belongs to a partner
--   partner_attribution_history  every tag, correction and refused later code
--   partner_dealer_hints         dealers from the master-data sheet, for mapping only
--   partner_lenders              NBFCs that serve this partner's dealers ONLY
--   partner_incentive_slabs      filled when Trontek / business send the slabs
--   partner_incentive_ledger     earned, released (voucher sent) and adjustments
--
-- Strictly additive, idempotent.

CREATE TABLE IF NOT EXISTS "partner_orgs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "slug" varchar(40) NOT NULL,
  "name" text NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "partner_orgs_slug_uq" ON "partner_orgs" ("slug");
INSERT INTO "partner_orgs" ("slug", "name") VALUES ('trontek', 'Trontek') ON CONFLICT ("slug") DO NOTHING;

CREATE TABLE IF NOT EXISTS "partner_members" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "partner_orgs" ("id"),
  "kind" varchar(16) NOT NULL CHECK ("kind" IN ('management', 'manager', 'executive')),
  "employee_id" varchar(40) NOT NULL,
  "full_name" text NOT NULL,
  "designation" text,
  "email" text,
  "mobile" varchar(10),
  "base_location" text,
  "territory" text,
  "states" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "districts" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "cities" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "distributors" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "code" varchar(20),
  "user_id" uuid,
  "is_active" boolean DEFAULT true NOT NULL,
  "created_by" uuid,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL,
  -- Executives have a code and no login; managers and management the reverse.
  CONSTRAINT "partner_members_login_chk" CHECK ("kind" <> 'executive' OR "user_id" IS NULL),
  CONSTRAINT "partner_members_code_chk" CHECK ("kind" = 'executive' OR "code" IS NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS "partner_members_employee_uq" ON "partner_members" ("org_id", upper("employee_id"));
CREATE UNIQUE INDEX IF NOT EXISTS "partner_members_code_uq" ON "partner_members" (upper("code")) WHERE "code" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "partner_members_user_uq" ON "partner_members" ("user_id") WHERE "user_id" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "partner_member_managers" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "executive_id" uuid NOT NULL REFERENCES "partner_members" ("id"),
  "manager_id" uuid NOT NULL REFERENCES "partner_members" ("id"),
  "effective_from" timestamptz DEFAULT now() NOT NULL,
  "effective_to" timestamptz,
  "changed_by" uuid,
  "reason" text,
  CONSTRAINT "partner_member_managers_self_chk" CHECK ("executive_id" <> "manager_id"),
  CONSTRAINT "partner_member_managers_range_chk" CHECK ("effective_to" IS NULL OR "effective_to" >= "effective_from")
);
CREATE UNIQUE INDEX IF NOT EXISTS "partner_member_managers_open_uq" ON "partner_member_managers" ("executive_id") WHERE "effective_to" IS NULL;
CREATE INDEX IF NOT EXISTS "partner_member_managers_manager_idx" ON "partner_member_managers" ("manager_id");

CREATE TABLE IF NOT EXISTS "partner_applications" (
  "application_id" uuid PRIMARY KEY NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "partner_orgs" ("id"),
  -- NULL = "executive not known": inside sales or Trontek management picks one.
  "executive_id" uuid REFERENCES "partner_members" ("id"),
  "entered_code" varchar(40),
  "channel" varchar(16) DEFAULT 'web' NOT NULL,
  -- accounts.id once approved.
  "account_id" varchar(255),
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "partner_applications_account_uq" ON "partner_applications" ("account_id") WHERE "account_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "partner_applications_executive_idx" ON "partner_applications" ("executive_id");

CREATE TABLE IF NOT EXISTS "partner_attribution_history" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "application_id" uuid,
  -- tagged | corrected | removed | code_refused
  "action" varchar(20) NOT NULL,
  "from_executive_id" uuid,
  "to_executive_id" uuid,
  "entered_code" varchar(40),
  "reason" text,
  "changed_by" uuid,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "partner_attribution_history_app_idx" ON "partner_attribution_history" ("application_id", "created_at");

CREATE TABLE IF NOT EXISTS "partner_dealer_hints" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "partner_orgs" ("id"),
  "executive_id" uuid REFERENCES "partner_members" ("id"),
  "dealership_name" text NOT NULL,
  "proprietor_name" text,
  "mobile" varchar(10) NOT NULL,
  "location" text,
  "pincode" varchar(6),
  "distributor" text,
  "itarang_dealer_code" varchar(50),
  "created_by" uuid,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "partner_dealer_hints_mobile_uq" ON "partner_dealer_hints" ("org_id", "mobile");

CREATE TABLE IF NOT EXISTS "partner_lenders" (
  -- nbfc.id. Primary key: a lender serves one partner, or everyone (no row).
  "nbfc_id" integer PRIMARY KEY NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "partner_orgs" ("id"),
  "added_by" uuid,
  "created_at" timestamptz DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "partner_incentive_slabs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "partner_orgs" ("id"),
  "event" varchar(30) NOT NULL,
  "min_count" integer DEFAULT 1 NOT NULL,
  "max_count" integer,
  "amount" numeric(12,2) NOT NULL,
  "effective_from" date NOT NULL,
  "effective_to" date,
  "created_by" uuid,
  "created_at" timestamptz DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "partner_incentive_ledger" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "org_id" uuid NOT NULL REFERENCES "partner_orgs" ("id"),
  "executive_id" uuid NOT NULL REFERENCES "partner_members" ("id"),
  "kind" varchar(12) NOT NULL CHECK ("kind" IN ('earned', 'released', 'adjustment')),
  "amount" numeric(12,2) NOT NULL,
  "slab_id" uuid REFERENCES "partner_incentive_slabs" ("id"),
  -- What earned it, e.g. file_disbursed:<lead id>. Unique, so nothing pays twice.
  "event_key" varchar(160),
  "voucher_reference" text,
  "note" text,
  "created_by" uuid,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "partner_incentive_ledger_event_uq" ON "partner_incentive_ledger" ("org_id", "event_key") WHERE "event_key" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "partner_incentive_ledger_executive_idx" ON "partner_incentive_ledger" ("executive_id", "created_at");
