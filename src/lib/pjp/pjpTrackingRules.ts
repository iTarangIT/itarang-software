/**
 * PJP tracking (5 Dec) — the pure half: filter parsing and the CSV writer. No
 * DB import, so the client page and the unit tests can load it; the query
 * lives in pjpTracking.ts.
 */
import { csvDateTime, csvEscape } from "@/lib/leads/queueCsv";
import { ACTION_LABEL, SOURCE_LABEL, STATUS_LABEL, PURPOSE_LABEL, changeDetail, isPjpAction, addDays, istToday, ISO_DATE_RE } from "./pjpRules";

export const TRACKING_PAGE_LIMIT = 500;
export const TRACKING_EXPORT_LIMIT = 10_000;
/** Longest range one search may span. */
export const TRACKING_MAX_RANGE_DAYS = 366;

export type TrackingDateBy = "planned" | "changed";

export type TrackingFilters = {
    /** YYYY-MM-DD (IST), inclusive. */
    from: string;
    to: string;
    /** Which date the range applies to: the stop's planned day, or when the change was made. */
    dateBy: TrackingDateBy;
    /** An ASM (plan owner) id, or null for everyone in scope. */
    member: string | null;
    /** Dealer / company name, substring, case-insensitive. */
    q: string | null;
    action: string | null;
    source: string | null;
};

const clean = (v: string | null | undefined, max = 120): string | null => {
    const s = (v ?? "").trim();
    return s ? s.slice(0, max) : null;
};
const day = (v: string | null | undefined): string | null => {
    const s = clean(v);
    return s && ISO_DATE_RE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) ? s : null;
};

/** Reads the filters from a URL query; defaults to two weeks back → one week ahead by planned day. */
export function trackingFiltersFromParams(sp: URLSearchParams, today = istToday()): TrackingFilters {
    const dateBy: TrackingDateBy = sp.get("dateBy") === "changed" ? "changed" : "planned";
    let to = day(sp.get("to")) ?? (dateBy === "changed" ? today : addDays(today, 7));
    let from = day(sp.get("from")) ?? addDays(to, dateBy === "changed" ? -30 : -21);
    if (from > to) [from, to] = [to, from];
    if (addDays(from, TRACKING_MAX_RANGE_DAYS) < to) from = addDays(to, -TRACKING_MAX_RANGE_DAYS);
    const action = clean(sp.get("action"));
    const source = clean(sp.get("source"));
    return {
        from,
        to,
        dateBy,
        member: clean(sp.get("member")),
        q: clean(sp.get("q")),
        action: action && isPjpAction(action) ? action : null,
        source: source && ["crm", "whatsapp", "auto"].includes(source) ? source : null,
    };
}

export type TrackingPerson = { id: string; name: string };

export type TrackingRow = {
    id: string;
    entity_type: string;
    entity_id: string;
    action: string;
    performed_by: string | null;
    performed_by_name: string | null;
    source: string | null;
    old_data: unknown;
    new_data: unknown;
    created_at: string;
    /** The stop's planned day (or the day a plan-level change is about). */
    planned_date: string | null;
    dealer_name: string | null;
    owner_id: string | null;
    owner_name: string | null;
    /** The stop as it is NOW (null once an open-day stop was deleted). */
    purpose: string | null;
    plan_status: string | null;
    account_id: string | null;
    dealer_lead_id: string | null;
};

const label = <T extends string>(map: Record<string, string>, v: T | null | undefined) => (v ? (map[v] ?? v) : "");

/** The CSV: BOM + CRLF so Excel opens it straight, IST timestamps. */
export function pjpHistoryCsv(rows: TrackingRow[], truncated: boolean): string {
    const head = ["Changed at (IST)", "Planned day", "ASM", "Dealer", "Change", "Detail", "By", "Channel", "Stop status now", "Purpose now", "Lead / account id"];
    const lines = rows.map((r) =>
        [
            csvDateTime(r.created_at),
            r.planned_date ?? "",
            r.owner_name ?? "",
            r.dealer_name ?? "",
            label(ACTION_LABEL, r.action),
            changeDetail(r.action, r.old_data, r.new_data),
            r.performed_by_name ?? (r.source === "auto" ? "system" : ""),
            label(SOURCE_LABEL, r.source),
            label(STATUS_LABEL, r.plan_status),
            label(PURPOSE_LABEL, r.purpose),
            r.dealer_lead_id ?? r.account_id ?? "",
        ]
            .map(csvEscape)
            .join(","),
    );
    const note = truncated ? [`"Showing the first ${rows.length} changes - narrow the date range or filters for the rest."`] : [];
    return "\uFEFF" + [head.join(","), ...lines, ...note].join("\r\n") + "\r\n";
}
