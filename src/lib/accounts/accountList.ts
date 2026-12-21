/**
 * Dealer accounts, one row each (tracker IDs 65 and 41, E-322).
 *
 * ID 148 — ONE set of rules, read by Account management, Dealer Health and the
 * Dealer accounts download (they used to count three different lists):
 *
 * WHO (dealerAccountSql). Every account except a scrap-vendor entity with no
 * dealer onboarding behind it — dealers onboarded directly included.
 *
 * GSTIN MISSING (gstinMissingSql). NULL, blank, "PENDING", or a GSTIN that can
 * never match an invoice (bad shape, bad check character, iTarang's own).
 *
 * SUGGESTED OWNER (ownership.suggestedOwners). One ranking, everywhere.
 *
 * ORDERS (invoiceAccountSql). The account the revenue matcher gives an invoice
 * — its GSTIN, an alias GSTIN, or a hand link — else the account sourced from
 * the invoice's matched lead. Non-void, drafts counted (the revenue rule);
 * "not a dealer sale" invoices count for nobody.
 *
 * Calendar days in IST; "today" comes from Postgres.
 */
// Owner, onboarded-by and came-through are read from account_ownership /
// account_owner_history (E-321, the account model kept after the 5 Oct merge) —
// not from columns on `accounts`. One model, so this list and the Accounts
// screens cannot disagree about who owns a dealer.
import { sql, type SQL } from "drizzle-orm";

import { db } from "@/lib/db";
import { matchedUnion, REVENUE_NOT_VOID } from "@/lib/dashboard/revenueSource";
import { accountBucket, type AccountBucket } from "@/lib/dealers/accountHealthRules";
import { GSTIN_KEY, gstinKeyIsMatchable } from "@/lib/leads/gstinMatch";
import { closedColumns, closedDetailColumns, notClosedSql } from "./accountClosures";
import { suggestedOwners } from "./ownership";

/** What the approve route writes when the onboarding carried no GSTIN. */
export const GSTIN_PENDING = "PENDING";

/** ID 148 — a dealer account (see the header). `a` is the accounts alias. */
export function dealerAccountSql(a: SQL = sql`a`): SQL {
    return sql`NOT (
        EXISTS (SELECT 1 FROM users v WHERE v.vendor_entity_id = ${a}.id)
        AND NOT EXISTS (SELECT 1 FROM dealer_onboarding_applications d WHERE d.dealer_code = ${a}.id)
    )`;
}

/**
 * ID 148 / ID 62 — the account's GSTIN is missing: NULL, blank, the 'PENDING'
 * placeholder, or one that can never match an invoice. `col` is the column.
 * E-410: a Trontek account ("TRONTEK-…") is not missing one, it is kept on
 * `dealers` so it cannot clash with the same dealer's iTarang account.
 */
export function gstinMissingSql(col: SQL): SQL {
    const key = GSTIN_KEY(col);
    return sql`((${key} IS NULL OR NOT ${gstinKeyIsMatchable(key)}) AND COALESCE(${col}, '') NOT LIKE 'TRONTEK-%')`;
}

/**
 * ID 148 — the account an invoice counts for. `r` is a matchedUnion() row:
 * its account (GSTIN, alias or hand link), else the account whose source lead
 * the invoice matched (an account still on a PENDING GSTIN).
 */
export function invoiceAccountSql(r: SQL = sql`r`): SQL {
    return sql`COALESCE(${r}.account_id,
        (SELECT ao_k.account_id FROM account_ownership ao_k
          WHERE ao_k.source_dealer_lead_id = ${r}.dealer_lead_id
          ORDER BY ao_k.account_id LIMIT 1))`;
}

export type AccountRow = {
    account_id: string;
    dealer: string;
    gstin: string | null;
    gstin_missing: boolean;
    /**
     * No GSTIN on the account and no lead to fall back on, so no invoice can be
     * matched: "never ordered" here means "cannot tell", not "did not buy".
     */
    invoices_unmatchable: boolean;
    city: string | null;
    state: string | null;
    dealer_type: string | null;
    finance_enabled: boolean;
    agreement_status: string | null;
    business_type: string | null;
    application_id: string | null;
    gst_certificate_on_file: boolean;
    activated_on: string | null;
    came_through: "lead" | "direct" | null;
    lead_id: string | null;
    onboarded_by_id: string | null;
    onboarded_by_name: string | null;
    owner_id: string | null;
    owner_name: string | null;
    owner_since: string | null;
    /** A hint for the "No owner" queue — never applied automatically. */
    suggested_owner_id: string | null;
    suggested_owner_name: string | null;
    suggested_owner_why: string | null;
    first_order: string | null;
    last_order: string | null;
    days_since_last_order: number | null;
    days_since_activation: number | null;
    orders: number;
    revenue_90d: number;
    revenue_fy: number;
    revenue_lifetime: number;
    avg_reorder_days: number | null;
    /** For the reorder rate (M29): an invoice in the last 30 days / before them. */
    ordered_last_30d: boolean;
    ordered_before_30d: boolean;
    bucket: AccountBucket;
    /** ID 148 — the manual "Lost / closed dealer" (E-332), for the download. */
    closed: boolean;
    closed_reason: string | null;
    closed_on: string | null;
    closed_by_name: string | null;
};

export type AccountFilters = {
    ownerId?: string | null;
    onboardedById?: string | null;
    cameThrough?: "lead" | "direct" | null;
    bucket?: AccountBucket | null;
    dealerType?: string | null;
    noOwnerOnly?: boolean;
    gstinMissingOnly?: boolean;
    search?: string | null;
};

const day = (v: unknown): string | null => (v ? String(v).slice(0, 10) : null);
const num = (v: unknown): number | null => (v == null ? null : Number(v));

export async function listAccounts(f: AccountFilters = {}): Promise<AccountRow[]> {
    const invoices = await matchedUnion();
    const closed = await closedColumns(sql`a.id`);
    const closedDetail = await closedDetailColumns(sql`a.id`);
    const conds: SQL[] = [sql`TRUE`];
    // ID 148 — the "No owner" and "GSTIN missing" lists are live dealers, as the
    // Accounts tab counts them (countAccounts); a closed one only shows under bucket=closed.
    if ((f.noOwnerOnly || f.gstinMissingOnly) && f.bucket !== "closed") conds.push(await notClosedSql(sql`a.id`));
    if (f.ownerId) conds.push(sql`ao.owner_user_id::text = ${f.ownerId}`);
    if (f.onboardedById) conds.push(sql`ao.onboarded_by_user_id::text = ${f.onboardedById}`);
    if (f.cameThrough) conds.push(sql`ao.came_through = ${f.cameThrough}`);
    if (f.dealerType) conds.push(sql`d.dealer_type = ${f.dealerType}`);
    if (f.noOwnerOnly) conds.push(sql`ao.owner_user_id IS NULL`);
    if (f.gstinMissingOnly) conds.push(gstinMissingSql(sql`a.gstin`));
    if (f.search?.trim()) {
        const like = `%${f.search.trim()}%`;
        conds.push(sql`(a.business_entity_name ILIKE ${like} OR a.gstin ILIKE ${like} OR a.city ILIKE ${like} OR a.id ILIKE ${like})`);
    }

    const rows = (await db.execute(sql`
        WITH today AS (SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date AS d),
        fy AS (
            SELECT make_date(
                EXTRACT(YEAR FROM (SELECT d FROM today))::int
                  - CASE WHEN EXTRACT(MONTH FROM (SELECT d FROM today)) < 4 THEN 1 ELSE 0 END, 4, 1) AS start
        ),
        orders AS (
            -- ID 71: a credit note nets revenue but is never an order.
            SELECT ${invoiceAccountSql()}            AS account_id,
                   COUNT(*) FILTER (WHERE r.source <> 'credit')                AS n,
                   MIN(r.invoice_date) FILTER (WHERE r.source <> 'credit')     AS first_order,
                   MAX(r.invoice_date) FILTER (WHERE r.source <> 'credit')     AS last_order,
                   COALESCE(SUM(r.total), 0)         AS lifetime,
                   COALESCE(SUM(r.total) FILTER (
                       WHERE r.invoice_date > (SELECT d FROM today) - 90), 0) AS last_90d,
                   COALESCE(SUM(r.total) FILTER (
                       WHERE r.invoice_date >= (SELECT start FROM fy)), 0)    AS this_fy,
                   COUNT(DISTINCT r.invoice_date) FILTER (WHERE r.source <> 'credit') AS order_days,
                   COALESCE(bool_or(r.invoice_date >= (SELECT d FROM today) - 30) FILTER (WHERE r.source <> 'credit'), FALSE) AS within_30d,
                   COALESCE(bool_or(r.invoice_date <  (SELECT d FROM today) - 30) FILTER (WHERE r.source <> 'credit'), FALSE) AS before_30d
              FROM ${invoices} AS r
             WHERE ${REVENUE_NOT_VOID}
             GROUP BY 1
        )
        SELECT a.id                                              AS account_id,
               COALESCE(a.business_entity_name, '(unnamed)')     AS dealer,
               a.gstin,
               ${gstinMissingSql(sql`a.gstin`)}                  AS gstin_missing,
               ${closed},
               ${closedDetail},
               a.city, a.state,
               d.dealer_type,
               COALESCE(d.finance_enabled, false)                AS finance_enabled,
               app.agreement_status,
               to_jsonb(dl) ->> 'business_type'                  AS business_type,
               app.id::text                                      AS application_id,
               EXISTS (SELECT 1 FROM dealer_onboarding_documents doc
                        WHERE doc.application_id::text = app.id::text
                          AND doc.document_type IN ('gst_certificate', 'gst')
                          AND COALESCE(doc.doc_status, '') <> 'superseded') AS gst_certificate_on_file,
               (COALESCE((to_jsonb(a) ->> 'activated_at')::timestamptz, a.created_at) AT TIME ZONE 'Asia/Kolkata')::date AS activated_on,
               ao.came_through,
               ao.source_dealer_lead_id                      AS lead_id,
               ao.onboarded_by_user_id::text                      AS onboarded_by_id,
               ob.name                                           AS onboarded_by_name,
               ao.owner_user_id::text                          AS owner_id,
               ow.name                                           AS owner_name,
               (SELECT (h.effective_from AT TIME ZONE 'Asia/Kolkata')::date FROM account_owner_history h WHERE h.account_id = a.id AND h.effective_to IS NULL LIMIT 1)                             AS owner_since,
               o.first_order, o.last_order,
               ((SELECT d FROM today) - o.last_order)            AS days_since_last_order,
               ((SELECT d FROM today)
                  - (COALESCE((to_jsonb(a) ->> 'activated_at')::timestamptz, a.created_at) AT TIME ZONE 'Asia/Kolkata')::date) AS days_since_activation,
               COALESCE(o.n, 0)                                  AS orders,
               COALESCE(o.last_90d, 0)                           AS revenue_90d,
               COALESCE(o.this_fy, 0)                            AS revenue_fy,
               COALESCE(o.lifetime, 0)                           AS revenue_lifetime,
               CASE WHEN o.order_days > 1
                    THEN ROUND((o.last_order - o.first_order)::numeric / (o.order_days - 1), 1)
               END                                               AS avg_reorder_days,
               COALESCE(o.within_30d, false)                     AS ordered_last_30d,
               COALESCE(o.before_30d, false)                     AS ordered_before_30d
          FROM accounts a
            LEFT JOIN account_ownership ao ON ao.account_id = a.id
          LEFT JOIN dealers d ON d.dealer_id = a.id
          LEFT JOIN dealer_onboarding_applications app
                 ON app.id::text = COALESCE(d.application_id,
                        (SELECT x.id::text FROM dealer_onboarding_applications x
                          WHERE x.dealer_code = a.id ORDER BY x.created_at ASC LIMIT 1))
          LEFT JOIN dealer_leads dl ON dl.id = ao.source_dealer_lead_id
          LEFT JOIN users ob ON ob.id = ao.onboarded_by_user_id
          LEFT JOIN users ow ON ow.id = ao.owner_user_id
          LEFT JOIN orders o ON o.account_id = a.id
         WHERE ${dealerAccountSql()} AND ${sql.join(conds, sql` AND `)}
         ORDER BY days_since_last_order DESC NULLS FIRST, dealer
    `)) as unknown as Array<Record<string, unknown>>;

    const mapped = rows.map((r): AccountRow => {
        const sinceOrder = num(r.days_since_last_order);
        const sinceActivation = num(r.days_since_activation);
        return {
            account_id: String(r.account_id),
            dealer: String(r.dealer),
            gstin: (r.gstin as string | null) ?? null,
            gstin_missing: r.gstin_missing === true,
            invoices_unmatchable: r.gstin_missing === true && !r.lead_id,
            city: (r.city as string | null) ?? null,
            state: (r.state as string | null) ?? null,
            dealer_type: (r.dealer_type as string | null) ?? null,
            finance_enabled: r.finance_enabled === true,
            agreement_status: (r.agreement_status as string | null) ?? null,
            business_type: (r.business_type as string | null) ?? null,
            application_id: (r.application_id as string | null) ?? null,
            gst_certificate_on_file: r.gst_certificate_on_file === true,
            activated_on: day(r.activated_on),
            came_through: (r.came_through as "lead" | "direct" | null) ?? null,
            lead_id: (r.lead_id as string | null) ?? null,
            onboarded_by_id: (r.onboarded_by_id as string | null) ?? null,
            onboarded_by_name: (r.onboarded_by_name as string | null) ?? null,
            owner_id: (r.owner_id as string | null) ?? null,
            owner_name: (r.owner_name as string | null) ?? null,
            owner_since: day(r.owner_since),
            suggested_owner_id: null,
            suggested_owner_name: null,
            suggested_owner_why: null,
            first_order: day(r.first_order),
            last_order: day(r.last_order),
            days_since_last_order: sinceOrder,
            days_since_activation: sinceActivation,
            orders: Number(r.orders ?? 0),
            revenue_90d: Number(r.revenue_90d ?? 0),
            revenue_fy: Number(r.revenue_fy ?? 0),
            revenue_lifetime: Number(r.revenue_lifetime ?? 0),
            avg_reorder_days: num(r.avg_reorder_days),
            ordered_last_30d: r.ordered_last_30d === true,
            ordered_before_30d: r.ordered_before_30d === true,
            bucket: accountBucket(sinceOrder, sinceActivation, r.closed === true),
            closed: r.closed === true,
            closed_reason: (r.closed_reason as string | null) ?? null,
            closed_on: day(r.closed_on),
            closed_by_name: (r.closed_by_name as string | null) ?? null,
        };
    });
    // ID 148 — one bucket rule: Dealer Health's, which also applies an open
    // "Order placed" claim (E-334), so the download and Dealer Health never
    // show the same dealer in two buckets. Lazy import: accountHealth imports this file.
    const { listDealerHealth } = await import("@/lib/dealers/accountHealth");
    const health = new Map((await listDealerHealth()).map((h) => [h.account_id, h.bucket]));
    for (const r of mapped) r.bucket = health.get(r.account_id) ?? r.bucket;
    // ID 148 — the same suggestion the Accounts screen shows, for the unowned.
    const hints = await suggestedOwners(mapped.filter((r) => !r.owner_id).map((r) => r.account_id));
    for (const r of mapped) {
        const h = hints.get(r.account_id);
        if (!h) continue;
        r.suggested_owner_id = h.user_id;
        r.suggested_owner_name = h.name;
        r.suggested_owner_why = h.basis;
    }
    // The bucket is the pure rule applied to the row, so it is filtered here.
    return f.bucket ? mapped.filter((r) => r.bucket === f.bucket) : mapped;
}

/** Headline counts for the Account management tabs — live dealers (ID 148), plus the closed. */
export async function countAccounts(): Promise<{ total: number; no_owner: number; gstin_missing: number; closed: number }> {
    const live = await notClosedSql(sql`a.id`);
    const [r] = (await db.execute(sql`
        SELECT COUNT(*) FILTER (WHERE ${live})                                                     AS total,
               COUNT(*) FILTER (WHERE ${live} AND ao.owner_user_id IS NULL)                        AS no_owner,
               COUNT(*) FILTER (WHERE ${live} AND ${gstinMissingSql(sql`a.gstin`)})                AS gstin_missing,
               COUNT(*) FILTER (WHERE NOT ${live})                                                 AS closed
          FROM accounts a
            LEFT JOIN account_ownership ao ON ao.account_id = a.id
         WHERE ${dealerAccountSql()}
    `)) as unknown as Array<Record<string, unknown>>;
    return {
        total: Number(r?.total ?? 0),
        no_owner: Number(r?.no_owner ?? 0),
        gstin_missing: Number(r?.gstin_missing ?? 0),
        closed: Number(r?.closed ?? 0),
    };
}
