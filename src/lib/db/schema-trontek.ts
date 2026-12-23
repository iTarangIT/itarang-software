// E-410 — Trontek partner module. Mirrors drizzle/E-410_trontek_partner.sql,
// which is the source of truth. Own file, re-exported from schema.ts (same
// split as schema-other-finance.ts).
//
// No partner_applications row = an iTarang application. Read these tables only
// behind hasTrontekTables() (src/lib/trontek/tables.ts).
import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

const createdAt = () => timestamp("created_at", { withTimezone: true }).defaultNow().notNull();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).defaultNow().notNull();

export const partnerOrgs = pgTable(
  "partner_orgs",
  {
    id: uuid("id").defaultRandom().primaryKey().notNull(),
    slug: varchar("slug", { length: 40 }).notNull(),
    name: text("name").notNull(),
    is_active: boolean("is_active").default(true).notNull(),
    created_at: createdAt(),
  },
  (t) => ({ slugUq: uniqueIndex("partner_orgs_slug_uq").on(t.slug) }),
);

export const partnerMembers = pgTable(
  "partner_members",
  {
    id: uuid("id").defaultRandom().primaryKey().notNull(),
    org_id: uuid("org_id").notNull().references(() => partnerOrgs.id),
    // management | manager | executive
    kind: varchar("kind", { length: 16 }).notNull(),
    employee_id: varchar("employee_id", { length: 40 }).notNull(),
    full_name: text("full_name").notNull(),
    designation: text("designation"),
    email: text("email"),
    mobile: varchar("mobile", { length: 10 }),
    base_location: text("base_location"),
    territory: text("territory"),
    states: jsonb("states").$type<string[]>().default([]).notNull(),
    districts: jsonb("districts").$type<string[]>().default([]).notNull(),
    cities: jsonb("cities").$type<string[]>().default([]).notNull(),
    distributors: jsonb("distributors").$type<string[]>().default([]).notNull(),
    /** Executives only, e.g. TRN-HD01. */
    code: varchar("code", { length: 20 }),
    /** users.id of a manager / management login. Always NULL for an executive. */
    user_id: uuid("user_id"),
    is_active: boolean("is_active").default(true).notNull(),
    created_by: uuid("created_by"),
    created_at: createdAt(),
    updated_at: updatedAt(),
  },
  (t) => ({
    employeeUq: uniqueIndex("partner_members_employee_uq").on(t.org_id, sql`upper(${t.employee_id})`),
    codeUq: uniqueIndex("partner_members_code_uq").on(sql`upper(${t.code})`).where(sql`${t.code} IS NOT NULL`),
    userUq: uniqueIndex("partner_members_user_uq").on(t.user_id).where(sql`${t.user_id} IS NOT NULL`),
  }),
);

/** Which manager an executive reports to. The open row (effective_to NULL) is current. */
export const partnerMemberManagers = pgTable(
  "partner_member_managers",
  {
    id: uuid("id").defaultRandom().primaryKey().notNull(),
    executive_id: uuid("executive_id").notNull().references(() => partnerMembers.id),
    manager_id: uuid("manager_id").notNull().references(() => partnerMembers.id),
    effective_from: timestamp("effective_from", { withTimezone: true }).defaultNow().notNull(),
    effective_to: timestamp("effective_to", { withTimezone: true }),
    changed_by: uuid("changed_by"),
    reason: text("reason"),
  },
  (t) => ({
    openUq: uniqueIndex("partner_member_managers_open_uq").on(t.executive_id).where(sql`${t.effective_to} IS NULL`),
    managerIdx: index("partner_member_managers_manager_idx").on(t.manager_id),
  }),
);

export const partnerApplications = pgTable(
  "partner_applications",
  {
    application_id: uuid("application_id").primaryKey().notNull(),
    org_id: uuid("org_id").notNull().references(() => partnerOrgs.id),
    /** NULL = "executive not known". */
    executive_id: uuid("executive_id").references(() => partnerMembers.id),
    entered_code: varchar("entered_code", { length: 40 }),
    // web | whatsapp | staff
    channel: varchar("channel", { length: 16 }).default("web").notNull(),
    /** accounts.id once approved. */
    account_id: varchar("account_id", { length: 255 }),
    created_at: createdAt(),
    updated_at: updatedAt(),
  },
  (t) => ({
    accountUq: uniqueIndex("partner_applications_account_uq").on(t.account_id).where(sql`${t.account_id} IS NOT NULL`),
    executiveIdx: index("partner_applications_executive_idx").on(t.executive_id),
  }),
);

export const partnerAttributionHistory = pgTable(
  "partner_attribution_history",
  {
    id: uuid("id").defaultRandom().primaryKey().notNull(),
    application_id: uuid("application_id"),
    // tagged | corrected | removed | code_refused
    action: varchar("action", { length: 20 }).notNull(),
    from_executive_id: uuid("from_executive_id"),
    to_executive_id: uuid("to_executive_id"),
    entered_code: varchar("entered_code", { length: 40 }),
    reason: text("reason"),
    changed_by: uuid("changed_by"),
    created_at: createdAt(),
  },
  (t) => ({ appIdx: index("partner_attribution_history_app_idx").on(t.application_id, t.created_at) }),
);

/** Dealers from Trontek's master-data sheet: a mapping hint, never an account. */
export const partnerDealerHints = pgTable(
  "partner_dealer_hints",
  {
    id: uuid("id").defaultRandom().primaryKey().notNull(),
    org_id: uuid("org_id").notNull().references(() => partnerOrgs.id),
    executive_id: uuid("executive_id").references(() => partnerMembers.id),
    dealership_name: text("dealership_name").notNull(),
    proprietor_name: text("proprietor_name"),
    mobile: varchar("mobile", { length: 10 }).notNull(),
    location: text("location"),
    pincode: varchar("pincode", { length: 6 }),
    distributor: text("distributor"),
    itarang_dealer_code: varchar("itarang_dealer_code", { length: 50 }),
    created_by: uuid("created_by"),
    created_at: createdAt(),
    updated_at: updatedAt(),
  },
  (t) => ({ mobileUq: uniqueIndex("partner_dealer_hints_mobile_uq").on(t.org_id, t.mobile) }),
);

/** NBFCs that serve this partner's dealers only. No row = an iTarang lender. */
export const partnerLenders = pgTable("partner_lenders", {
  nbfc_id: integer("nbfc_id").primaryKey().notNull(),
  org_id: uuid("org_id").notNull().references(() => partnerOrgs.id),
  added_by: uuid("added_by"),
  created_at: createdAt(),
});

export const partnerIncentiveSlabs = pgTable("partner_incentive_slabs", {
  id: uuid("id").defaultRandom().primaryKey().notNull(),
  org_id: uuid("org_id").notNull().references(() => partnerOrgs.id),
  event: varchar("event", { length: 30 }).notNull(),
  min_count: integer("min_count").default(1).notNull(),
  max_count: integer("max_count"),
  amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
  effective_from: date("effective_from").notNull(),
  effective_to: date("effective_to"),
  created_by: uuid("created_by"),
  created_at: createdAt(),
});

export const partnerIncentiveLedger = pgTable(
  "partner_incentive_ledger",
  {
    id: uuid("id").defaultRandom().primaryKey().notNull(),
    org_id: uuid("org_id").notNull().references(() => partnerOrgs.id),
    executive_id: uuid("executive_id").notNull().references(() => partnerMembers.id),
    // earned | released | adjustment
    kind: varchar("kind", { length: 12 }).notNull(),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    slab_id: uuid("slab_id").references(() => partnerIncentiveSlabs.id),
    /** e.g. file_disbursed:<lead id>. Unique, so nothing pays twice. */
    event_key: varchar("event_key", { length: 160 }),
    voucher_reference: text("voucher_reference"),
    note: text("note"),
    created_by: uuid("created_by"),
    created_at: createdAt(),
  },
  (t) => ({
    eventUq: uniqueIndex("partner_incentive_ledger_event_uq").on(t.org_id, t.event_key).where(sql`${t.event_key} IS NOT NULL`),
    executiveIdx: index("partner_incentive_ledger_executive_idx").on(t.executive_id, t.created_at),
  }),
);

/** E-412: a customer sent in with no dealer, and by whom. No row = the dealer's salesperson. */
export const partnerLeads = pgTable(
  "partner_leads",
  {
    lead_id: varchar("lead_id", { length: 255 }).primaryKey().notNull(),
    org_id: uuid("org_id").notNull().references(() => partnerOrgs.id),
    executive_id: uuid("executive_id").notNull().references(() => partnerMembers.id),
    created_at: createdAt(),
  },
  (t) => ({ executiveIdx: index("partner_leads_executive_idx").on(t.executive_id) }),
);

/** E-411: whatsapp_operators rows that are a Trontek executive's number. No row = iTarang's. */
export const partnerOperators = pgTable(
  "partner_operators",
  {
    operator_id: uuid("operator_id").primaryKey().notNull(),
    member_id: uuid("member_id").notNull().references(() => partnerMembers.id),
    added_by: uuid("added_by"),
    created_at: createdAt(),
  },
  (t) => ({ memberIdx: index("partner_operators_member_idx").on(t.member_id) }),
);

/** E-413: incentive for a month's targets. Rows are never edited; the newest per executive and month is in force. */
export const partnerTargetRewards = pgTable(
  "partner_target_rewards",
  {
    id: uuid("id").defaultRandom().primaryKey().notNull(),
    org_id: uuid("org_id").notNull().references(() => partnerOrgs.id),
    executive_id: uuid("executive_id").notNull().references(() => partnerMembers.id),
    /** First day of the month. */
    month: date("month").notNull(),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    voucher_code: text("voucher_code"),
    voucher_link: text("voucher_link"),
    details: text("details"),
    targets_met: integer("targets_met").notNull(),
    targets_total: integer("targets_total").notNull(),
    created_by: uuid("created_by"),
    created_at: createdAt(),
  },
  (t) => ({ execMonthIdx: index("partner_target_rewards_exec_month_idx").on(t.executive_id, t.month, t.created_at) }),
);
