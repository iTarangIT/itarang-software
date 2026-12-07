// Channel-agnostic types for the CRM AI Assistant core (src/lib/assistant).
// Nothing here may import from a channel module (src/lib/wa-assistant) — the
// core must plug into a future in-CRM panel unchanged (BRD §8.7).

/** The only roles the Assistant serves in Phase 1 (BRD §5). */
export const ASSISTANT_ROLES = ["asm", "inside_sales_rep"] as const;
export type AssistantRole = (typeof ASSISTANT_ROLES)[number];

export function isAssistantRole(role: string | null | undefined): role is AssistantRole {
    return (ASSISTANT_ROLES as readonly string[]).includes(role ?? "");
}

/**
 * The acting user, resolved on EVERY message from a verified binding → users
 * row (never from message text, never from users.phone). Tools receive it from
 * their closure, never from model arguments.
 */
export type AssistantUser = {
    id: string;
    name: string;
    role: AssistantRole;
};

export const ROLE_LABEL: Record<AssistantRole, string> = {
    asm: "ASM",
    inside_sales_rep: "ISR",
};

// ── Tools ───────────────────────────────────────────────────────────────────

export const READ_TOOL_NAMES = [
    "my_queue",
    "search_lead",
    "get_lead_details",
    "my_numbers",
    "my_leads_by_temperature",
    "product_catalogue",
    "quote_status",
    "read_document",
    // ID 211 — dealer accounts.
    "my_dealers",
    "get_account_details",
    "account_visit_link",
    // E-401 — PJP (the ASM's weekly dealer visit plan).
    "get_pjp",
    "get_pjp_suggestions",
    "find_dealer",
    "get_last_visit",
    "pjp_checkin_link",
] as const;
export const WRITE_TOOL_NAMES = [
    "log_call",
    "log_visit",
    "mark_lost",
    "claim_lead",
    "set_follow_up",
    "transfer_to_asm",
    "reassign_lead",
    "escalate_lead",
    "mark_converted",
    "invite_dealer_onboarding",
    "create_lead",
    "create_quote",
    "send_quote",
    "withdraw_quote",
    "attach_document",
    "update_lead",
    // ID 137 — proposed by create_lead only; never in ROLE_TOOLS.
    "record_reinquiry",
    // ID 211 — a quotation on a dealer account.
    "create_account_quote",
    // E-401 — PJP writes (ASM only). Appliers are ownership "none"; a claim locks its own lead inside the store.
    "save_pjp_week",
    "add_pjp_stop",
    "drop_pjp_stop",
    "move_pjp_stop",
    "set_pjp_purpose",
    "set_pjp_day_off",
    "record_pjp_outcome",
    // E-403 — the visit report (voice note / typed words) after a stop.
    "record_pjp_visit_report",
] as const;
export type ReadToolName = (typeof READ_TOOL_NAMES)[number];
export type WriteToolName = (typeof WRITE_TOOL_NAMES)[number];
export type ToolName = ReadToolName | WriteToolName;

/** Hard cap on rows any tool hands the model or a list message (Invariant 5, BRD §9.4). */
export const MAX_TOOL_ROWS = 10;

/** Optional 1-based page of a list tool ("next 10" / "aur dikhao"); pages are MAX_TOOL_ROWS long. */
export const PAGE_MAX = 50;

/**
 * Which page of a longer list a result is, and the tool input that produced
 * it (minus `page`) — so a channel can offer "Next 10" and re-run the same
 * tool for the next page without the model. `args` are the tool's own
 * validated inputs; a replay goes through the tool's schema and scope again.
 */
export type Paging = { page: number; page_size: number; args: Record<string, string> };

/** Row offset of a 1-based page. */
export function pageOffset(page: number | undefined | null): number {
    return (Math.max(1, Math.min(PAGE_MAX, Math.trunc(page ?? 1))) - 1) * MAX_TOOL_ROWS;
}

/** `input` without `page` / empty values, as strings — Paging.args. Pure. */
export function pagingArgs(input: Record<string, unknown>): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(input)) {
        if (k === "page" || v == null || v === "") continue;
        out[k] = String(v);
    }
    return out;
}

/** One lead as a tool hands it back: an allowlisted projection, never a raw row. */
export type LeadSummary = {
    id: string;
    shop_name: string | null;
    dealer_name: string | null;
    city: string | null;
    status: string | null;
    /** The screens' label for `status` (LEAD_STATUS_LABEL) — what to say to the user. */
    status_label: string | null;
    interest: string | null;
    /** The dealer's phone — so a list answers "naam aur number" without a detail call per lead. */
    phone: string | null;
    /** dealer_leads.last_touchpoint_at, IST ISO ("…+05:30"). */
    last_activity_at: string | null;
    owner_name: string | null;
    /** True when the acting user owns it — anything else is read-only. */
    owned_by_you: boolean;
    next_date: string | null;
    crm_url: string;
};

/** ID 211 — one dealer account as a tool hands it back: an allowlisted projection. */
export type AccountRowSummary = {
    id: string;
    name: string;
    city: string | null;
    owner_name: string | null;
    owned_by_you: boolean;
    /** Date of the last order (invoice), YYYY-MM-DD. */
    last_order: string | null;
    days_since_last_order: number | null;
    /** Dealer Health's bucket label (Active, Cooling, …). */
    health: string;
    crm_url: string;
};

/** One catalogue product as a tool hands it back. No price: the OEM floor stays with the CEO. */
export type ProductSummary = {
    product_id: string;
    asset_type: "battery" | "charger" | "paraphernalia";
    product_name: string;
    model_id: string;
    detail: string | null;
};

/**
 * What a write will do, shown to the user BEFORE anything is saved. Built by
 * the server from the resolved plan — exactly what the executor will write —
 * never from model wording.
 */
export type Preview = {
    /** "Log call — ABC Traders" */
    title: string;
    lines: { label: string; value: string }[];
    /** Does this write reset the lead's idle clock (isWorkedTouchpoint)? */
    resets_idle_clock: boolean;
    /** A consequence the user must see (high-impact Lost, schedule caveat…). */
    warning: string | null;
    /** true = Confirm on THIS preview leads to a second, final confirmation. */
    needs_second_confirm: boolean;
    crm_url: string;
    /**
     * ID 137 — a question card: the two buttons read these instead of
     * Confirm / Cancel, and there is no Edit. Confirm still writes; cancel
     * (or letting it expire) writes nothing.
     */
    answers?: { confirm: string; cancel: string };
    /**
     * 5 Dec (Kartik): a PJP card does not expire — the ASM confirms, edits or
     * cancels it whenever; only a newer card of theirs replaces it. The card
     * shows no expiry line either.
     */
    no_expiry?: boolean;
};

/** E-401 — one PJP stop as a tool hands it back. */
export type PjpStopSummary = {
    stop_id: string;
    date: string;
    dealer_name: string;
    purpose: string;
    purpose_label: string;
    status: string;
    status_label: string;
    remark: string | null;
    skip_reason: string | null;
    account_id: string | null;
    lead_id: string | null;
};

/** E-401 — one PJP day: its lock decides what the ASM may still do. */
export type PjpDaySummary = {
    date: string;
    /** "Thu 10 Dec" */
    label: string;
    lock: "past" | "today" | "open";
    /** Off reason, or null on a working day. */
    off: string | null;
    stops: PjpStopSummary[];
};

/** E-401 — a dealer find_dealer matched. */
export type PjpDealerHit = { id: string; name: string; city: string | null; last_visit: string | null };

/**
 * What a tool returns. Plain JSON — never pre-rendered WhatsApp text. The model
 * sees it (rows capped at MAX_TOOL_ROWS); the channel renders it deterministically.
 *
 * `not_found` is deliberately bare: a lead outside the user's scope must be
 * indistinguishable from one that does not exist (Invariant 1).
 */
export type ToolResult =
    | { kind: "leads"; title: string; rows: LeadSummary[]; total: number; crm_url: string | null; paging?: Paging }
    | { kind: "candidates"; question: string; rows: LeadSummary[]; total?: number; crm_url?: string | null; paging?: Paging }
    /**
     * The leads behind a Hot / Warm / Cold card (my_leads_by_temperature),
     * rendered as text with phone and ageing. `total` is the card's number;
     * `definition` says what is counted.
     */
    | {
          kind: "lead_report";
          title: string;
          definition: string;
          rows: (LeadSummary & { age_days: number })[];
          total: number;
          crm_url: string | null;
          paging?: Paging;
      }
    | { kind: "lead"; lead: Record<string, unknown> }
    /** ID 211 — dealer accounts (my_dealers), rendered as text. */
    | { kind: "accounts"; title: string; rows: AccountRowSummary[]; total: number; crm_url: string | null; paging?: Paging }
    /** ID 211 — one dealer account (get_account_details). */
    | { kind: "account"; account: Record<string, unknown> }
    | { kind: "numbers"; data: Record<string, unknown> }
    /** Catalogue products — names and models only, never a price. */
    | { kind: "products"; rows: ProductSummary[]; total: number; paging?: Paging }
    /** One lead's latest quote (quote_status). */
    | { kind: "quote"; quote: Record<string, unknown> }
    /**
     * A photo / PDF read by read_document: what it is and the checked fields
     * printed on it. Never a PAN / Aadhaar / bank value (Invariant 8).
     */
    | {
          kind: "document";
          attachment_id: string;
          doc_kind: string;
          summary: string;
          fields: Record<string, string | null>;
          /** Fields that were printed but failed their format check. */
          unreadable: string[];
      }
    | {
          kind: "preview";
          action_id: string;
          preview: Preview;
          /**
           * E-396: a done visit whose proof is still to come. The channel asks
           * for the location pin instead of showing Confirm; the card with
           * Confirm follows the camera photo (wa-assistant/visitProof.ts).
           */
          proof?: "location";
      }
    // E-401 — PJP. Allowlisted projections (tools/pjp/common.ts), rendered by wa-assistant/renderPjp.ts.
    | {
          kind: "pjp_week";
          week_start: string;
          week_end: string;
          /** "7–12 Dec" */
          label: string;
          today: string;
          plan_status: "active" | "closed" | null;
          days: PjpDaySummary[];
          summary: { planned: number; verified: number; partial: number; rescheduled: number; not_visited: number; off_plan: number; pending: number; adherence_pct: number | null };
          /** The one day asked for (today / tomorrow / a date), else null = the whole week. */
          focus_day: string | null;
          crm_url: string;
      }
    | {
          kind: "pjp_suggestions";
          week_start: string;
          label: string;
          total: number;
          rows: { kind: string; account_id: string | null; lead_id: string | null; dealer_name: string; purpose: string | null; purpose_label: string | null; date: string | null; note: string }[];
          crm_url: string;
      }
    | {
          kind: "dealer_matches";
          query: string;
          accounts: PjpDealerHit[];
          leads: PjpDealerHit[];
          /** Unowned leads in the ASM's territory — adding one claims it (ask first). */
          unowned: PjpDealerHit[];
          total: number;
      }
    /** A link the rep opens (the Check-in page): title, URL, one line of what to do there. */
    | { kind: "link"; title: string; url: string; note: string | null; stop_id?: string }
    | { kind: "not_found" }
    | { kind: "question"; question: string }
    | { kind: "declined"; reason: string; crm_url?: string | null }
    | { kind: "unavailable"; message: string }
    | { kind: "error"; message: string };

/** Everything a tool may know about the caller — built by the server, never by the model. */
export type ToolContext = {
    user: AssistantUser;
    /** assistant_wa_messages.id (or another channel's message id) that started the turn. */
    messageId: string | null;
    /** Server clock for the turn — relative dates resolve against this, in IST. */
    now: Date;
    writesEnabled: boolean;
    /** Epoch ms the agent turn must end by — slow tools (read_document) budget against it. */
    deadline?: number;
};
