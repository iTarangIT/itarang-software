-- E-407 — Step 2 reference contact numbers (10 Dec 2026).
--
-- Two OPTIONAL reference contact numbers for the customer (leads) and for the
-- co-borrower (co_borrowers), captured on the web Step 2 / Step 3 pages and on
-- WhatsApp. Stored as +91XXXXXXXXXX, NULL = not given.
--
-- The new optional Step 2 documents (voter ID, electricity bill, e-rickshaw
-- photo, chassis photo, battery serial no. photo) need NO DDL: they are plain
-- kyc_documents rows (doc_type is free text, no CHECK).
--
-- Strictly additive, idempotent.

DO $do$ BEGIN
  ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "reference_phone_1" varchar(20);
  ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS "reference_phone_2" varchar(20);
EXCEPTION WHEN undefined_table THEN RAISE NOTICE 'skip: leads table absent';
END; $do$;

DO $do$ BEGIN
  ALTER TABLE "co_borrowers" ADD COLUMN IF NOT EXISTS "reference_phone_1" varchar(20);
  ALTER TABLE "co_borrowers" ADD COLUMN IF NOT EXISTS "reference_phone_2" varchar(20);
EXCEPTION WHEN undefined_table THEN RAISE NOTICE 'skip: co_borrowers table absent';
END; $do$;
