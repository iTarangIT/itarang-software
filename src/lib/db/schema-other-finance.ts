// E-404 — Other Finance (dealer-managed instalments) + prepaid dealer wallet.
// Mirrors drizzle/E-404_other_finance.sql, which is the source of truth. Own
// file, re-exported from schema.ts (same split as schema-linkedin.ts).
// Design: docs/other-finance-plan-v3.html.
// E-405 (Phase 2 + 3) adds device requests, customer messages, statements,
// alert notices and the auto-recharge / access / reminder columns below.
import {
  pgTable,
  text,
  timestamp,
  integer,
  boolean,
  varchar,
  jsonb,
  numeric,
  uuid,
  date,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";

// ── Dealer wallet (copy of the NBFC wallet, keyed by dealer code) ────────────

export const dealerWallets = pgTable(
  "dealer_wallets",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    dealer_code: varchar("dealer_code", { length: 50 }).notNull(),
    balance: numeric("balance", { precision: 14, scale: 2 }).default("0").notNull(),
    currency: varchar({ length: 8 }).default("INR").notNull(),
    provider_name: varchar("provider_name", { length: 40 }),
    // E-405 — auto-recharge mandate (mirrors nbfc_wallets.auto_nach_*).
    auto_recharge_enabled: boolean("auto_recharge_enabled").default(false).notNull(),
    auto_recharge_threshold: numeric("auto_recharge_threshold", { precision: 14, scale: 2 }),
    auto_recharge_amount: numeric("auto_recharge_amount", { precision: 14, scale: 2 }),
    auto_recharge_mandate_ref: varchar("auto_recharge_mandate_ref", { length: 120 }),
    auto_recharge_customer_id: varchar("auto_recharge_customer_id", { length: 64 }),
    auto_recharge_token_id: varchar("auto_recharge_token_id", { length: 64 }),
    auto_recharge_order_id: varchar("auto_recharge_order_id", { length: 64 }),
    auto_recharge_status: varchar("auto_recharge_status", { length: 24 }).default("none").notNull(), // none | pending | registered | failed
    auto_recharge_last_fired_at: timestamp("auto_recharge_last_fired_at", { withTimezone: true }),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    dealerUnique: uniqueIndex("dealer_wallets_dealer_unique").on(t.dealer_code),
  }),
);

export const dealerWalletLedger = pgTable(
  "dealer_wallet_ledger",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    dealer_code: varchar("dealer_code", { length: 50 }).notNull(),
    kind: varchar({ length: 20 }).notNull(), // charge | refund | topup | manual_credit | reversal | adjustment
    charge_type: varchar("charge_type", { length: 20 }), // processing | disbursal
    description: text("description").notNull(),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    balance_after: numeric("balance_after", { precision: 14, scale: 2 }).notNull(),
    plan_id: uuid("plan_id"),
    lead_id: varchar("lead_id", { length: 50 }),
    provider_event_id: varchar("provider_event_id", { length: 120 }),
    posted_by: uuid("posted_by"),
    reason: text("reason"),
    month: varchar({ length: 7 }).notNull(),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    dealerIdx: index("dealer_wallet_ledger_dealer_idx").on(t.dealer_code, t.created_at),
    monthIdx: index("dealer_wallet_ledger_month_idx").on(t.dealer_code, t.month),
    planIdx: index("dealer_wallet_ledger_plan_idx").on(t.plan_id),
  }),
);

export const dealerWalletInflows = pgTable(
  "dealer_wallet_inflows",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    dealer_code: varchar("dealer_code", { length: 50 }).notNull(),
    provider_name: varchar("provider_name", { length: 40 }).notNull(),
    provider_event_id: varchar("provider_event_id", { length: 120 }).notNull(),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    raw_status: varchar("raw_status", { length: 40 }),
    ledger_id: uuid("ledger_id"),
    raw_payload: jsonb("raw_payload"),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    eventUnique: uniqueIndex("dealer_wallet_inflows_event_unique").on(t.provider_name, t.provider_event_id),
    dealerIdx: index("dealer_wallet_inflows_dealer_idx").on(t.dealer_code),
  }),
);

// ── Per-dealer configuration ─────────────────────────────────────────────────

export const otherFinanceDealerConfigs = pgTable("other_finance_dealer_configs", {
  dealer_code: varchar("dealer_code", { length: 50 }).primaryKey().notNull(),
  enabled: boolean("enabled").default(false).notNull(),
  auto_credit_report: boolean("auto_credit_report").default(true).notNull(),
  auto_approve: boolean("auto_approve").default(false).notNull(),
  customer_reminders: boolean("customer_reminders").default(false).notNull(),
  overdue_days: integer("overdue_days"),
  processing_charge: numeric("processing_charge", { precision: 14, scale: 2 }),
  disbursal_charge: numeric("disbursal_charge", { precision: 14, scale: 2 }),
  access_months: integer("access_months"),
  min_credit_score: integer("min_credit_score"),
  required_docs: jsonb("required_docs"),
  // E-405 — { sms, whatsapp, kinds } and the battery alert switches.
  reminder_settings: jsonb("reminder_settings"),
  alert_prefs: jsonb("alert_prefs"),
  // E-408 — 'step' | 'full_file'; NULL = Settings default. Price overrides, NULL = universal.
  charge_mode: varchar("charge_mode", { length: 12 }),
  full_file_charge: numeric("full_file_charge", { precision: 14, scale: 2 }),
  verification_prices: jsonb("verification_prices"),
  // E-409 — Sales Head control per dealer; NULL = default (see src/lib/other-finance/wa-config.ts, rules.ts).
  required_checks: jsonb("required_checks"),
  recharge_amount: numeric("recharge_amount", { precision: 14, scale: 2 }),
  wa_notifications: jsonb("wa_notifications"),
  wa_templates: jsonb("wa_templates"),
  updated_by: uuid("updated_by"),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

// ── Files ────────────────────────────────────────────────────────────────────

export const otherFinancePlans = pgTable(
  "other_finance_plans",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    file_no: varchar("file_no", { length: 30 }).notNull(),
    lead_id: varchar("lead_id", { length: 50 }).notNull(),
    dealer_code: varchar("dealer_code", { length: 50 }).notNull(),
    // checks_pending | waiting_wallet | report_pending | needs_decision |
    // document_requested | approved | rejected | active | closed | cancelled
    status: varchar({ length: 24 }).default("checks_pending").notNull(),
    channel: varchar({ length: 10 }).default("web").notNull(),
    battery_serial: varchar("battery_serial", { length: 120 }),
    battery_model: text("battery_model"),
    inventory_item_id: varchar("inventory_item_id", { length: 255 }),
    selling_price: numeric("selling_price", { precision: 14, scale: 2 }),
    down_payment: numeric("down_payment", { precision: 14, scale: 2 }),
    loan_amount: numeric("loan_amount", { precision: 14, scale: 2 }),
    interest_pct: numeric("interest_pct", { precision: 6, scale: 2 }),
    tenure_months: integer("tenure_months"),
    emi: numeric("emi", { precision: 14, scale: 2 }),
    first_due_date: date("first_due_date"),
    plan_entered_at: timestamp("plan_entered_at", { withTimezone: true }),
    otp_verified_at: timestamp("otp_verified_at", { withTimezone: true }),
    disbursed_at: timestamp("disbursed_at", { withTimezone: true }),
    access_until: timestamp("access_until", { withTimezone: true }),
    processing_charge_amount: numeric("processing_charge_amount", { precision: 14, scale: 2 }),
    disbursal_charge_amount: numeric("disbursal_charge_amount", { precision: 14, scale: 2 }),
    processing_charge_ledger_id: uuid("processing_charge_ledger_id"),
    disbursal_charge_ledger_id: uuid("disbursal_charge_ledger_id"),
    refund_ledger_id: uuid("refund_ledger_id"),
    condition: jsonb("condition"),
    battery_snapshot: jsonb("battery_snapshot"),
    // E-405 — device link, access-period notices, renewal, last confirmed device state.
    device_id: varchar("device_id", { length: 100 }),
    access_warned_at: timestamp("access_warned_at", { withTimezone: true }),
    access_ended_notified_at: timestamp("access_ended_notified_at", { withTimezone: true }),
    renewed_count: integer("renewed_count").default(0).notNull(),
    renewal_ledger_id: uuid("renewal_ledger_id"),
    immobilised_at: timestamp("immobilised_at", { withTimezone: true }),
    mobilised_at: timestamp("mobilised_at", { withTimezone: true }),
    // E-408 — mode frozen at Submit; full-file fee ledger id; { aadhaar|pan|bank|rc: ledger id } = already paid.
    charge_mode: varchar("charge_mode", { length: 12 }),
    full_file_charge_ledger_id: uuid("full_file_charge_ledger_id"),
    verification_charges: jsonb("verification_charges").default({}),
    // E-409 — the checks frozen at KYC Submit; NULL = not submitted yet (the dealer's current setting applies).
    required_checks: jsonb("required_checks"),
    created_by: uuid("created_by"),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    closed_at: timestamp("closed_at", { withTimezone: true }),
    close_reason: text("close_reason"),
  },
  (t) => ({
    leadUnique: uniqueIndex("other_finance_plans_lead_unique").on(t.lead_id),
    fileNoUnique: uniqueIndex("other_finance_plans_file_no_unique").on(t.file_no),
    dealerStatusIdx: index("other_finance_plans_dealer_status_idx").on(t.dealer_code, t.status),
  }),
);

export const otherFinanceVerifications = pgTable(
  "other_finance_verifications",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    plan_id: uuid("plan_id").notNull(),
    lead_id: varchar("lead_id", { length: 50 }).notNull(),
    credit_report_mode: varchar("credit_report_mode", { length: 8 }).default("auto").notNull(), // auto | manual
    credit_report_status: varchar("credit_report_status", { length: 16 }).default("not_run").notNull(), // not_run | waiting_wallet | running | done | failed
    credit_score: integer("credit_score"),
    credit_verification_id: varchar("credit_verification_id", { length: 255 }),
    credit_report_run_by: uuid("credit_report_run_by"),
    credit_report_run_at: timestamp("credit_report_run_at", { withTimezone: true }),
    credit_report_runs: integer("credit_report_runs").default(0).notNull(),
    credit_report_error: text("credit_report_error"),
    doc_results: jsonb("doc_results"),
    results_ready_at: timestamp("results_ready_at", { withTimezone: true }),
    decision: varchar({ length: 24 }), // approved | approved_with_condition | ask_document | rejected
    condition: jsonb("condition"),
    decision_reason: text("decision_reason"),
    requested_doc: text("requested_doc"),
    decided_by: uuid("decided_by"),
    decided_by_name: text("decided_by_name"),
    decided_at: timestamp("decided_at", { withTimezone: true }),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    planUnique: uniqueIndex("other_finance_verifications_plan_unique").on(t.plan_id),
  }),
);

export const otherFinanceInstallments = pgTable(
  "other_finance_installments",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    plan_id: uuid("plan_id").notNull(),
    seq: integer("seq").notNull(),
    due_date: date("due_date").notNull(),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    principal_part: numeric("principal_part", { precision: 14, scale: 2 }),
    interest_part: numeric("interest_part", { precision: 14, scale: 2 }),
    amount_paid: numeric("amount_paid", { precision: 14, scale: 2 }).default("0").notNull(),
    status: varchar({ length: 12 }).default("scheduled").notNull(), // scheduled | partial | paid
    paid_at: timestamp("paid_at", { withTimezone: true }),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    planSeqUnique: uniqueIndex("other_finance_installments_plan_seq_unique").on(t.plan_id, t.seq),
    dueIdx: index("other_finance_installments_due_idx").on(t.due_date, t.status),
  }),
);

export const otherFinancePayments = pgTable(
  "other_finance_payments",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    plan_id: uuid("plan_id").notNull(),
    kind: varchar({ length: 16 }).default("emi").notNull(), // down_payment | emi
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    mode: varchar({ length: 16 }).notNull(), // cash | upi | bank_transfer | cheque | qr
    reference: varchar({ length: 120 }),
    paid_on: date("paid_on").notNull(),
    receipt_url: text("receipt_url"),
    allocations: jsonb("allocations"),
    note: text("note"),
    recorded_by: uuid("recorded_by"),
    recorded_by_name: text("recorded_by_name"),
    channel: varchar({ length: 10 }).default("web").notNull(),
    recorded_at: timestamp("recorded_at", { withTimezone: true }).defaultNow().notNull(),
    reversed_at: timestamp("reversed_at", { withTimezone: true }),
    reversed_by: uuid("reversed_by"),
    reversal_reason: text("reversal_reason"),
  },
  (t) => ({
    planIdx: index("other_finance_payments_plan_idx").on(t.plan_id, t.recorded_at),
  }),
);

// ── E-405 Phase 2 — device requests (doc §6.1, §7.6, §9.4) ───────────────────

export const otherFinanceDeviceRequests = pgTable(
  "other_finance_device_requests",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    plan_id: uuid("plan_id").notNull(),
    lead_id: varchar("lead_id", { length: 50 }).notNull(),
    dealer_code: varchar("dealer_code", { length: 50 }).notNull(),
    battery_serial: varchar("battery_serial", { length: 120 }),
    device_id: varchar("device_id", { length: 100 }),
    type: varchar({ length: 8 }).notNull(), // off | on
    reason: varchar({ length: 24 }).notNull(), // emis_overdue | unreachable | moved_out_of_city | payment_received | other
    note: text("note"),
    evidence: jsonb("evidence"),
    told_customer: boolean("told_customer").default(false).notNull(),
    notice_text: text("notice_text"),
    // raised | approved | rejected | expired | cancelled | notice_sent | command_sent | acked | failed
    status: varchar({ length: 16 }).default("raised").notNull(),
    raised_by: uuid("raised_by"),
    raised_via: varchar("raised_via", { length: 10 }).default("web").notNull(),
    expires_at: timestamp("expires_at", { withTimezone: true }).notNull(),
    decided_by: uuid("decided_by"),
    decided_at: timestamp("decided_at", { withTimezone: true }),
    decision_reason: text("decision_reason"),
    notice_sent_at: timestamp("notice_sent_at", { withTimezone: true }),
    notice_channels: jsonb("notice_channels"),
    command_sent_at: timestamp("command_sent_at", { withTimezone: true }),
    command_ref: varchar("command_ref", { length: 128 }),
    command_adapter: varchar("command_adapter", { length: 40 }),
    acked_at: timestamp("acked_at", { withTimezone: true }),
    failed_reason: text("failed_reason"),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    planIdx: index("other_finance_device_requests_plan_idx").on(t.plan_id, t.created_at),
    dealerIdx: index("other_finance_device_requests_dealer_idx").on(t.dealer_code, t.status),
    openIdx: index("other_finance_device_requests_open_idx").on(t.status, t.expires_at),
  }),
);

// ── E-405 Phase 3 — customer messages (reminders, plan summary, device notice) ─

export const otherFinanceCustomerMessages = pgTable(
  "other_finance_customer_messages",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    plan_id: uuid("plan_id").notNull(),
    lead_id: varchar("lead_id", { length: 50 }).notNull(),
    dealer_code: varchar("dealer_code", { length: 50 }).notNull(),
    installment_id: uuid("installment_id"),
    kind: varchar({ length: 24 }).notNull(),
    channel: varchar({ length: 10 }).notNull(), // sms | whatsapp
    dedupe_key: varchar("dedupe_key", { length: 160 }).notNull(),
    phone: varchar({ length: 20 }),
    body: text("body"),
    status: varchar({ length: 10 }).notNull(), // sent | failed | skipped
    error: text("error"),
    provider_id: varchar("provider_id", { length: 120 }),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    dedupeUnique: uniqueIndex("other_finance_customer_messages_dedupe_unique").on(t.dedupe_key),
    planIdx: index("other_finance_customer_messages_plan_idx").on(t.plan_id, t.created_at),
  }),
);

// ── E-405 Phase 3 — monthly statements with GST ──────────────────────────────

export const otherFinanceStatements = pgTable(
  "other_finance_statements",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    dealer_code: varchar("dealer_code", { length: 50 }).notNull(),
    month: varchar({ length: 7 }).notNull(),
    lines: jsonb("lines").notNull(),
    charges: numeric("charges", { precision: 14, scale: 2 }).default("0").notNull(),
    gst_pct: numeric("gst_pct", { precision: 5, scale: 2 }).default("0").notNull(),
    gst_amount: numeric("gst_amount", { precision: 14, scale: 2 }).default("0").notNull(),
    total: numeric("total", { precision: 14, scale: 2 }).default("0").notNull(),
    recharges: numeric("recharges", { precision: 14, scale: 2 }).default("0").notNull(),
    opening_balance: numeric("opening_balance", { precision: 14, scale: 2 }),
    closing_balance: numeric("closing_balance", { precision: 14, scale: 2 }),
    pdf_key: text("pdf_key"),
    generated_at: timestamp("generated_at", { withTimezone: true }).defaultNow().notNull(),
    generated_by: uuid("generated_by"),
  },
  (t) => ({
    dealerMonthUnique: uniqueIndex("other_finance_statements_dealer_month_unique").on(t.dealer_code, t.month),
  }),
);

// ── E-405 — alert / warning notices already sent (dedupe) ────────────────────

export const otherFinanceAlertNotices = pgTable(
  "other_finance_alert_notices",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    plan_id: uuid("plan_id").notNull(),
    dealer_code: varchar("dealer_code", { length: 50 }).notNull(),
    kind: varchar({ length: 40 }).notNull(),
    dedupe_key: varchar("dedupe_key", { length: 160 }).notNull(),
    payload: jsonb("payload"),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    dedupeUnique: uniqueIndex("other_finance_alert_notices_dedupe_unique").on(t.dedupe_key),
    planIdx: index("other_finance_alert_notices_plan_idx").on(t.plan_id, t.created_at),
  }),
);

// ── E-414 — payment receipts to the dealer, one per wallet payment ───────────

export const otherFinanceReceipts = pgTable(
  "other_finance_receipts",
  {
    id: uuid().defaultRandom().primaryKey().notNull(),
    receipt_no: varchar("receipt_no", { length: 40 }).notNull(),
    ledger_id: uuid("ledger_id").notNull(),
    dealer_code: varchar("dealer_code", { length: 50 }).notNull(),
    // Each channel: pending | sent | skipped | failed
    email_status: varchar("email_status", { length: 12 }).default("pending").notNull(),
    email_error: text("email_error"),
    whatsapp_status: varchar("whatsapp_status", { length: 12 }).default("pending").notNull(),
    whatsapp_error: text("whatsapp_error"),
    sms_status: varchar("sms_status", { length: 12 }).default("pending").notNull(),
    sms_error: text("sms_error"),
    attempts: integer("attempts").default(1).notNull(),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    ledgerUnique: uniqueIndex("other_finance_receipts_ledger_unique").on(t.ledger_id),
    dealerIdx: index("other_finance_receipts_dealer_idx").on(t.dealer_code, t.created_at),
  }),
);
