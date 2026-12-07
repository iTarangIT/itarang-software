/**
 * PJP (Pre-Journey Plan) — the rules, as pure functions. No database import,
 * so the web page, the WhatsApp tools and the unit tests share one copy.
 *
 * The week is Monday–Saturday (Sunday belongs to the NEXT week). A day is
 * LOCKED from 00:00 IST of that day: today's stops cannot be added, moved or
 * re-purposed — only cancelled with a reason. Past days are read-only.
 * Design: docs/pjp-whatsapp-crm-plan.html; schema: drizzle/E-401_pjp_plans.sql.
 */

export const PJP_PURPOSES = [
    "onboarding",
    "battery_sale",
    "finance_file",
    "payment",
    "finance_pitch",
    "buyback",
    "service",
    "other",
] as const;
export type PjpPurpose = (typeof PJP_PURPOSES)[number];

/** Short labels (≤ 20 chars: they also go on WhatsApp buttons / list rows). */
export const PURPOSE_LABEL: Record<PjpPurpose, string> = {
    onboarding: "Onboarding",
    battery_sale: "Battery sale",
    finance_file: "Finance file",
    payment: "Payment",
    finance_pitch: "Finance pitch",
    buyback: "Buyback",
    service: "Service",
    other: "Other",
};

/** What the chat asks after a verified visit, per purpose (2–3 short questions). */
export const PURPOSE_QUESTIONS: Record<PjpPurpose, string[]> = {
    onboarding: ["Documents mile? (haan / kuch / nahi)", "Agla step kya hai?"],
    battery_sale: ["Kitni battery ka order? (qty)", "Payment kab?"],
    finance_file: ["Kitni files pitch ki?", "Kya pending hai?"],
    payment: ["Kitna collect hua? (₹)", "Baaki kitna?"],
    finance_pitch: ["Dealer interested? (haan / sochega / nahi)", "Agli visit kab?"],
    buyback: ["Kitni purani battery? (qty)", "Pickup kab?"],
    service: ["Issue kya tha?", "Resolve hua? (haan / nahi)"],
    other: ["Kya hua?", "Agla step?"],
};

export const DROP_REASONS = [
    "dukaan_band",
    "time_nahi_mila",
    "dealer_unavailable",
    "kal_jaunga",
    "visit_kiya_tha",
    "other",
] as const;
export type DropReason = (typeof DROP_REASONS)[number];
export const DROP_REASON_LABEL: Record<DropReason, string> = {
    dukaan_band: "Dukaan band thi",
    time_nahi_mila: "Time nahi mila",
    dealer_unavailable: "Dealer nahi mila",
    kal_jaunga: "Kal jaunga",
    visit_kiya_tha: "Visit kiya, check-in nahi",
    other: "Aur kuch (likho)",
};

export const OFF_REASONS = ["leave", "week_off", "travel", "holiday"] as const;
export type OffReason = (typeof OFF_REASONS)[number];
export const OFF_REASON_LABEL: Record<OffReason, string> = {
    leave: "Leave",
    week_off: "Week off",
    travel: "Travel",
    holiday: "Holiday",
};

export const STOP_STATUSES = ["planned", "verified", "partial", "rescheduled", "not_visited", "off_plan"] as const;
export type StopStatus = (typeof STOP_STATUSES)[number];
export const STATUS_LABEL: Record<StopStatus, string> = {
    planned: "Planned",
    verified: "Verified",
    partial: "Partial",
    rescheduled: "Rescheduled",
    not_visited: "Not visited",
    off_plan: "Off-plan",
};
export const STATUS_EMOJI: Record<StopStatus, string> = {
    planned: "⏳",
    verified: "✅",
    partial: "⚠️",
    rescheduled: "↪️",
    not_visited: "❌",
    off_plan: "➕",
};

/** The CRM page every PJP link comes back to. */
export const PJP_PAGE = "/asm/pjp";

export const PJP_SOURCES = ["whatsapp", "crm", "auto"] as const;
export type PjpSource = (typeof PJP_SOURCES)[number];

/** The one sentence every channel uses when today's plan is touched. */
// 5 Dec: adding on today is allowed again (a closed shop → go somewhere else).
// Moving a stop, changing its purpose and marking the day Off still are not.
export const LOCK_MESSAGE = "Aaj ke stops move ya change nahi honge – cancel (reason ke saath) ya naya stop add kar sakte ho.";
export const PAST_MESSAGE = "Yeh din nikal gaya – purana plan change nahi hota.";

export const isPurpose = (v: unknown): v is PjpPurpose => typeof v === "string" && (PJP_PURPOSES as readonly string[]).includes(v);
export const isDropReason = (v: unknown): v is DropReason => typeof v === "string" && (DROP_REASONS as readonly string[]).includes(v);
export const isOffReason = (v: unknown): v is OffReason => typeof v === "string" && (OFF_REASONS as readonly string[]).includes(v);

export class PjpLockedError extends Error {
    readonly status = 409;
    readonly code = "locked";
    constructor(message = LOCK_MESSAGE) {
        super(message);
        this.name = "PjpLockedError";
    }
}
export class PjpConflictError extends Error {
    readonly status = 409;
    readonly code = "conflict";
    constructor(message: string) {
        super(message);
        this.name = "PjpConflictError";
    }
}

// ---------------------------------------------------------------------------
// Calendar (IST dates as YYYY-MM-DD strings; arithmetic in UTC on purpose)
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;
export const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Today's IST date for an instant. */
export function istToday(now: Date = new Date()): string {
    return new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
}

const toMs = (d: string): number => Date.parse(`${d}T00:00:00Z`);
const fromMs = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export function addDays(dateIst: string, n: number): string {
    return fromMs(toMs(dateIst) + n * DAY_MS);
}

/** 0 = Sunday … 6 = Saturday. */
export function weekday(dateIst: string): number {
    return new Date(toMs(dateIst)).getUTCDay();
}

const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** "Mon" */
export function dayName(dateIst: string): string {
    return DAY_SHORT[weekday(dateIst)]!;
}
/** "Mon 8 Dec" */
export function shortDate(dateIst: string): string {
    const d = new Date(toMs(dateIst));
    return `${DAY_SHORT[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH_SHORT[d.getUTCMonth()]}`;
}
/** "8–13 Dec" or "30 Nov – 5 Dec" */
export function weekLabel(weekStart: string): string {
    const a = new Date(toMs(weekStart));
    const b = new Date(toMs(addDays(weekStart, 5)));
    const ma = MONTH_SHORT[a.getUTCMonth()];
    const mb = MONTH_SHORT[b.getUTCMonth()];
    return ma === mb ? `${a.getUTCDate()}–${b.getUTCDate()} ${ma}` : `${a.getUTCDate()} ${ma} – ${b.getUTCDate()} ${mb}`;
}

/** The Mon–Sat week a date belongs to. Sunday → the week that starts tomorrow. */
export function weekOf(dateIst: string): { start: string; end: string } {
    const wd = weekday(dateIst);
    const start = wd === 0 ? addDays(dateIst, 1) : addDays(dateIst, -(wd - 1));
    return { start, end: addDays(start, 5) };
}

/** The six dates of a week. */
export function weekDays(weekStart: string): string[] {
    return [0, 1, 2, 3, 4, 5].map((i) => addDays(weekStart, i));
}

export function isWeekStart(dateIst: string): boolean {
    return weekday(dateIst) === 1;
}

// ---------------------------------------------------------------------------
// The lock
// ---------------------------------------------------------------------------

export type DayLock = "past" | "today" | "open";

/** Where a date stands against today (both IST dates). */
export function lockedDay(dateIst: string, todayIst: string): DayLock {
    if (dateIst < todayIst) return "past";
    if (dateIst === todayIst) return "today";
    return "open";
}

export type PjpOp = "add" | "move_from" | "move_to" | "purpose" | "drop" | "day_off" | "checkin" | "outcome";

/**
 * What the ASM may do on a day. Everything that changes the plan needs an
 * OPEN day; a cancel (with a reason) is also allowed TODAY; check-in and the
 * outcome questions are TODAY only.
 */
export function opAllowed(op: PjpOp, lock: DayLock): { ok: true } | { ok: false; reason: string } {
    switch (op) {
        case "drop":
        case "add":
            // 5 Dec (Kartik): a shop found closed → another shop may be added to today.
            if (lock === "past") return { ok: false, reason: PAST_MESSAGE };
            return { ok: true };
        case "checkin":
        case "outcome":
            if (lock === "today") return { ok: true };
            return { ok: false, reason: lock === "past" ? PAST_MESSAGE : "Check-in sirf visit ke din hota hai." };
        default:
            if (lock === "open") return { ok: true };
            return { ok: false, reason: lock === "past" ? PAST_MESSAGE : LOCK_MESSAGE };
    }
}

/** Sunday is never a plan day. */
export function isPlanDay(dateIst: string): boolean {
    return weekday(dateIst) !== 0;
}

/**
 * The next day after `dateIst` in the SAME week that is a plan day and not
 * Off — for "kal jaunga" and the auto follow-up. Null when the week is over.
 */
export function nextPlannableDay(dateIst: string, daysOff: readonly string[] = []): string | null {
    const { end } = weekOf(dateIst);
    let d = addDays(dateIst, 1);
    while (d <= end) {
        if (isPlanDay(d) && !daysOff.includes(d)) return d;
        d = addDays(d, 1);
    }
    return null;
}

// ---------------------------------------------------------------------------
// Day-wise text → days ("Mon – A, B / Tue – C / Sat off")
// ---------------------------------------------------------------------------

const DAY_WORDS: Record<string, number> = {
    mon: 1, monday: 1, som: 1, somvar: 1, somwar: 1,
    tue: 2, tues: 2, tuesday: 2, mangal: 2, mangalvar: 2, mangalwar: 2,
    wed: 3, weds: 3, wednesday: 3, budh: 3, budhvar: 3, budhwar: 3,
    thu: 4, thur: 4, thurs: 4, thursday: 4, guru: 4, guruvar: 4, guruwar: 4, brihaspativar: 4,
    fri: 5, friday: 5, shukra: 5, shukravar: 5, shukrawar: 5,
    sat: 6, saturday: 6, shani: 6, shanivar: 6, shaniwar: 6,
    sun: 0, sunday: 0, ravi: 0, ravivar: 0, raviwar: 0,
};
const OFF_WORDS = /^(off|leave|chutti|chhutti|holiday|week ?off|travel|band)\b/i;

export type ParsedDay = { date: string; names: string[]; off: boolean };

/**
 * Deterministic parse of a day-wise plan. One day per line (or per ";").
 * Accepts "Mon – A, B", "Monday: A, B", "Som - A", "9 Dec: A", "Sat off",
 * "Fri leave". Anything it cannot place returns a question instead of a guess.
 */
export function parseDayWisePlan(text: string, weekStart: string): { ok: true; days: ParsedDay[] } | { ok: false; question: string } {
    const days = weekDays(weekStart);
    const byWd = new Map<number, string>(days.map((d) => [weekday(d), d]));
    const out: ParsedDay[] = [];
    const lines = text
        .split(/\r?\n|;/)
        .map((l) => l.trim())
        .filter(Boolean);
    if (lines.length === 0) return { ok: false, question: "Plan khaali hai. Day-wise likho, jaise: Mon – Rk Agency, Infinity" };
    for (const line of lines) {
        const m = /^([A-Za-z]+|\d{1,2}\s+[A-Za-z]{3,})\s*[-–—:]\s*(.*)$/.exec(line) ?? /^([A-Za-z]+)\s+(off|leave|chutti|chhutti|holiday|week ?off|travel)\s*$/i.exec(line);
        if (!m) return { ok: false, question: `"${line.slice(0, 40)}" samajh nahi aaya. Din pehle likho, jaise: Tue – Avadh battery` };
        const head = m[1]!.trim().toLowerCase();
        const rest = (m[2] ?? "").trim();
        let date: string | undefined;
        if (/^\d/.test(head)) {
            const dm = /^(\d{1,2})\s+([a-z]{3,})/.exec(head);
            const mon = dm ? MONTH_SHORT.findIndex((x) => x.toLowerCase() === dm[2]!.slice(0, 3)) : -1;
            if (dm && mon >= 0) {
                const y = Number(weekStart.slice(0, 4));
                const cand = `${y}-${String(mon + 1).padStart(2, "0")}-${dm[1]!.padStart(2, "0")}`;
                date = days.includes(cand) ? cand : undefined;
            }
        } else {
            const wd = DAY_WORDS[head];
            if (wd === 0) return { ok: false, question: "Sunday plan mein nahi aata (default off). Mon–Sat likho." };
            if (wd !== undefined) date = byWd.get(wd);
        }
        if (!date) return { ok: false, question: `"${m[1]}" is hafte (${weekLabel(weekStart)}) ka din nahi hai.` };
        if (OFF_WORDS.test(rest) || rest === "") {
            out.push({ date, names: [], off: OFF_WORDS.test(rest) });
            continue;
        }
        const names = rest
            .split(/,|\band\b|\baur\b|\//i)
            .map((s) => s.replace(/\(.*?\)/g, "").trim())
            .filter((s) => s.length > 1);
        out.push({ date, names, off: false });
    }
    return { ok: true, days: out };
}

// ---------------------------------------------------------------------------
// Counts
// ---------------------------------------------------------------------------

export type WeekSummary = {
    planned: number;
    verified: number;
    partial: number;
    rescheduled: number;
    not_visited: number;
    off_plan: number;
    pending: number;
    /** verified ÷ (verified + partial + not_visited + pending) — rescheduled copies count once, off-plan not at all. */
    adherence_pct: number | null;
};

export function summarizeWeek(stops: ReadonlyArray<{ plan_status: string }>): WeekSummary {
    const c = { planned: 0, verified: 0, partial: 0, rescheduled: 0, not_visited: 0, off_plan: 0, pending: 0 };
    for (const s of stops) {
        switch (s.plan_status) {
            case "verified": c.verified++; break;
            case "partial": c.partial++; break;
            case "rescheduled": c.rescheduled++; break;
            case "not_visited": c.not_visited++; break;
            case "off_plan": c.off_plan++; break;
            default: c.pending++;
        }
    }
    c.planned = c.verified + c.partial + c.not_visited + c.pending;
    const adherence_pct = c.planned > 0 ? Math.round((c.verified / c.planned) * 100) : null;
    return { ...c, adherence_pct };
}

/** "Rk Agency (Finance file)" */
export function stopLine(s: { dealer_name: string | null; purpose: string }): string {
    const p = isPurpose(s.purpose) ? PURPOSE_LABEL[s.purpose] : s.purpose;
    return `${s.dealer_name ?? "Dealer"} (${p})`;
}

// ---------------------------------------------------------------------------
// History rows (audit_logs) — labels and the one-line detail. Pure, so the web
// drawer, the tracking page and its CSV all describe a change the same way.
// ---------------------------------------------------------------------------

export const PJP_ACTIONS = [
    "pjp_plan_save",
    "pjp_stop_add",
    "pjp_stop_drop",
    "pjp_stop_move",
    "pjp_stop_purpose",
    "pjp_stop_outcome",
    "pjp_stop_matched",
    "pjp_off_plan",
    "pjp_day_off",
    "pjp_claim_from_plan",
    "pjp_tomorrow_confirmed",
    "pjp_sweep",
    "pjp_week_close",
    // E-403 (7 Dec) — review + visit report.
    "pjp_plan_submit",
    "pjp_plan_review",
    "pjp_visit_report",
] as const;
export type PjpAction = (typeof PJP_ACTIONS)[number];

export const ACTION_LABEL: Record<string, string> = {
    pjp_plan_save: "Plan created",
    pjp_stop_add: "Stop added",
    pjp_stop_drop: "Stop cancelled",
    pjp_stop_move: "Moved to another day",
    pjp_stop_purpose: "Purpose / remark changed",
    pjp_stop_outcome: "Outcome recorded",
    pjp_stop_matched: "Visit verified",
    pjp_off_plan: "Off-plan visit",
    pjp_day_off: "Day off changed",
    pjp_claim_from_plan: "Lead claimed from plan",
    pjp_tomorrow_confirmed: "Tomorrow confirmed",
    pjp_sweep: "Not visited (auto)",
    pjp_week_close: "Week closed",
    pjp_plan_submit: "Week submitted for review",
    pjp_plan_review: "Week reviewed",
    pjp_visit_report: "Visit report",
};

export const SOURCE_LABEL: Record<string, string> = { crm: "Web", whatsapp: "WhatsApp", auto: "System" };

export const isPjpAction = (v: unknown): v is PjpAction => typeof v === "string" && (PJP_ACTIONS as readonly string[]).includes(v);

/** What changed, in one line — "payment → service", "2026-12-04 → 2026-12-05", the cancel reason… */
export function changeDetail(action: string, oldData: unknown, newData: unknown): string {
    const n = (newData && typeof newData === "object" ? newData : {}) as Record<string, unknown>;
    const o = (oldData && typeof oldData === "object" ? oldData : {}) as Record<string, unknown>;
    const bits: string[] = [];
    if (action === "pjp_stop_add" && n.planned_date) bits.push(`${n.dealer ?? ""} on ${n.planned_date} · ${n.purpose ?? ""}`);
    if (action === "pjp_stop_drop") bits.push(String(n.reason_text ?? n.reason ?? ""), n.moved_to_date ? `→ ${n.moved_to_date}` : "");
    if (action === "pjp_stop_move") bits.push(`${o.planned_date ?? "?"} → ${n.planned_date ?? "?"}`);
    if (action === "pjp_stop_purpose") {
        const same = `${o.purpose ?? ""} → ${n.purpose ?? ""}`.trim() === "→";
        bits.push(same ? `remark: ${n.remark ?? ""}` : `${o.purpose ?? ""} → ${n.purpose ?? ""}`);
    }
    if (action === "pjp_day_off") bits.push(`${n.date}: ${n.reason ?? "working day"}`);
    if (action === "pjp_stop_matched") bits.push(String(n.plan_status ?? ""));
    if (action === "pjp_week_close") bits.push(`adherence ${(n as { adherence_pct?: number | null }).adherence_pct ?? "–"}%`);
    if (action === "pjp_plan_submit") bits.push(`${n.stops ?? 0} stops · ${n.days ?? 0} days`);
    if (action === "pjp_plan_review") bits.push(REVIEW_LABEL[String(n.review_status ?? "")] ?? String(n.review_status ?? ""), n.note ? `— ${n.note}` : "");
    if (action === "pjp_visit_report") bits.push(n.achieved ? `${ACHIEVED_LABEL[String(n.achieved)] ?? n.achieved}` : "", n.summary ? `· ${String(n.summary).slice(0, 80)}` : "");
    return bits.filter(Boolean).join(" ");
}

// ---------------------------------------------------------------------------
// E-403 (7 Dec) — weekly review, visit report, planned purpose vs actual
// outcome, new vs repeat, daily target flag. Pure.
// ---------------------------------------------------------------------------

export const REVIEW_STATUSES = ["not_submitted", "submitted", "approved", "changes_requested"] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];
export const REVIEW_LABEL: Record<string, string> = {
    not_submitted: "Not submitted",
    submitted: "Waiting for review",
    approved: "Approved",
    changes_requested: "Sent back",
};
export const isReviewStatus = (v: unknown): v is ReviewStatus => typeof v === "string" && (REVIEW_STATUSES as readonly string[]).includes(v);

/** Who decides a submitted week besides the ASM's own manager (reporting line). */
export const PJP_REVIEWER_ROLES = ["sales_head", "business_head", "ceo", "admin"] as const;

/** Can this plan be submitted now? Needs at least one stop, a week that is not over, and not already approved. */
export function canSubmitWeek(p: { review_status: string | null | undefined; status: string }, stops: number, weekEnd: string, todayIst: string): { ok: true } | { ok: false; reason: string } {
    if (p.status === "completed" || weekEnd < todayIst) return { ok: false, reason: "Yeh hafta nikal gaya – submit nahi hota." };
    if (stops === 0) return { ok: false, reason: "Pehle kam se kam ek stop add karo." };
    if (p.review_status === "submitted") return { ok: false, reason: "Yeh plan already review mein hai." };
    if (p.review_status === "approved") return { ok: false, reason: "Yeh plan approved hai." };
    return { ok: true };
}

export const ACHIEVED = ["yes", "partial", "no"] as const;
export type Achieved = (typeof ACHIEVED)[number];
export const ACHIEVED_LABEL: Record<string, string> = { yes: "Done", partial: "Partly done", no: "Not done" };
export const isAchieved = (v: unknown): v is Achieved => typeof v === "string" && (ACHIEVED as readonly string[]).includes(v);

/** The ASM's visit report on a stop (voice note or typed), as stored in pjp_plan_stops.visit_report. */
export type VisitReport = {
    /** The words as heard / typed (capped). */
    transcript: string;
    summary: string;
    discussed: string[];
    completed: string[];
    pending: string[];
    next_step: string | null;
    achieved: Achieved | null;
    source: "voice" | "text";
    channel: PjpSource;
    recorded_at: string;
    /** "gemini:<model>" or "none" when the words were stored as they came. */
    extracted_by: string;
};

/** What the planned purpose should have produced — the manager's "Planned purpose → Actual outcome" column. */
export const OUTCOME_QUESTION: Record<PjpPurpose, string> = {
    onboarding: "Onboarding initiated",
    battery_sale: "Order / quotation issued",
    finance_file: "File submitted",
    payment: "Payment collected",
    finance_pitch: "Dealer interested",
    buyback: "Pickup arranged",
    service: "Issue resolved",
    other: "Discussion",
};

/** One thing that happened on the lead on the visit day (C — simple date-wise mapping, Kartik 7 Dec). */
export type ActivityKind = "visit" | "call" | "whatsapp" | "meeting" | "quotation" | "status" | "onboarding" | "kyc" | "file" | "payment" | "touchpoint";
export type ActivityItem = { kind: ActivityKind; at: string; label: string; detail: string | null; by: string | null };

export const ACTIVITY_LABEL: Record<ActivityKind, string> = {
    visit: "Visit logged",
    call: "Call",
    whatsapp: "WhatsApp",
    meeting: "Meeting",
    quotation: "Quotation issued",
    status: "Status changed",
    onboarding: "Onboarding initiated",
    kyc: "Customer KYC received",
    file: "File submitted",
    payment: "Payment recorded",
    touchpoint: "Activity",
};

/** Which activities count as the purpose being achieved when the ASM has not said so. */
const OUTCOME_FROM_ACTIVITY: Record<PjpPurpose, ActivityKind[]> = {
    onboarding: ["onboarding"],
    battery_sale: ["quotation", "payment"],
    finance_file: ["file", "kyc"],
    payment: ["payment", "quotation"],
    finance_pitch: [],
    buyback: [],
    service: [],
    other: [],
};

export type Outcome = { question: string; done: Achieved | null; detail: string | null; from: "report" | "activity" | "answers" | "none" };

/**
 * Planned purpose → actual outcome, without opening the lead (B). Order of
 * trust: the ASM's own report (achieved), then an activity on the lead that
 * day that answers the purpose, then the purpose questions' answers as text.
 * A stop not visited has no outcome.
 */
export function deriveOutcome(
    stop: { purpose: string; plan_status: string; outcome_json: Record<string, unknown> | null; visit_report?: VisitReport | null },
    activities: ReadonlyArray<ActivityItem>,
): Outcome {
    const purpose: PjpPurpose = isPurpose(stop.purpose) ? stop.purpose : "other";
    const question = OUTCOME_QUESTION[purpose];
    const visited = stop.plan_status === "verified" || stop.plan_status === "partial" || stop.plan_status === "off_plan";
    if (!visited) return { question, done: null, detail: null, from: "none" };
    const r = stop.visit_report ?? null;
    if (r?.achieved) {
        const detail = r.summary || r.completed[0] || r.pending[0] || null;
        return { question, done: r.achieved, detail, from: "report" };
    }
    const hits = activities.filter((a) => OUTCOME_FROM_ACTIVITY[purpose].includes(a.kind));
    if (hits.length > 0) return { question, done: "yes", detail: hits.map((a) => a.label).join(", "), from: "activity" };
    if (r) {
        const done: Achieved | null = r.completed.length > 0 && r.pending.length === 0 ? "yes" : r.completed.length > 0 ? "partial" : r.pending.length > 0 ? "no" : null;
        return { question, done, detail: r.summary || null, from: "report" };
    }
    const answers = stop.outcome_json ? Object.values(stop.outcome_json).filter((v): v is string => typeof v === "string" && v.trim().length > 0) : [];
    if (answers.length > 0) return { question, done: null, detail: answers.join(" · "), from: "answers" };
    return { question, done: null, detail: null, from: "none" };
}

export type VisitKind = "new" | "repeat";
export const VISIT_KIND_LABEL: Record<VisitKind, string> = { new: "New visit", repeat: "Repeat visit" };

/** New = nobody from iTarang has a visited visit to this dealer before the stop's day. */
export function visitKind(prevVisitDate: string | null | undefined): VisitKind {
    return prevVisitDate ? "repeat" : "new";
}

/** When no target is set for the person: the default visits a field day should carry. */
export const DEFAULT_DAILY_VISIT_TARGET = 4;

/**
 * Monthly dealer-visit target → visits per working day (rounded up). Null
 * target → the default. Zero or missing working days → the default.
 */
export function dailyTargetFrom(monthlyTarget: number | null | undefined, workingDays: number | null | undefined): number {
    if (monthlyTarget == null || !Number.isFinite(monthlyTarget) || monthlyTarget <= 0) return DEFAULT_DAILY_VISIT_TARGET;
    if (!workingDays || workingDays <= 0) return DEFAULT_DAILY_VISIT_TARGET;
    return Math.max(1, Math.ceil(monthlyTarget / workingDays));
}

export type DayFlag = "ok" | "short" | "off" | "none";

/** Red flag (9): a working day with fewer live stops than the daily target. Past days judge what was planned, not what is left. */
export function dayFlag(d: { off: unknown; stops: ReadonlyArray<{ plan_status: string }> }, target: number): DayFlag {
    if (d.off) return "off";
    const live = d.stops.filter((s) => s.plan_status !== "rescheduled").length;
    if (live === 0) return "none";
    return live < target ? "short" : "ok";
}

export type TargetSummary = { target_per_day: number; working_days: number; target_week: number; planned: number; short_days: string[]; empty_days: string[] };

/** Target vs achievement for a week (8): planned stops against target × working (non-Off) days. */
export function weekTargets(days: ReadonlyArray<{ date: string; off: unknown; stops: ReadonlyArray<{ plan_status: string }> }>, target: number): TargetSummary {
    const working = days.filter((d) => !d.off);
    const planned = working.reduce((n, d) => n + d.stops.filter((s) => s.plan_status !== "rescheduled").length, 0);
    return {
        target_per_day: target,
        working_days: working.length,
        target_week: target * working.length,
        planned,
        short_days: working.filter((d) => dayFlag(d, target) === "short").map((d) => d.date),
        empty_days: working.filter((d) => dayFlag(d, target) === "none").map((d) => d.date),
    };
}

/** Weekly new vs repeat counts (10) over the stops that were visited or are still planned. */
export function newRepeatCounts(stops: ReadonlyArray<{ plan_status: string; visit_kind?: VisitKind | null }>): { new: number; repeat: number; new_done: number; repeat_done: number } {
    const c = { new: 0, repeat: 0, new_done: 0, repeat_done: 0 };
    for (const s of stops) {
        if (s.plan_status === "rescheduled") continue;
        const k = s.visit_kind ?? "new";
        const done = s.plan_status === "verified" || s.plan_status === "partial" || s.plan_status === "off_plan";
        if (k === "new") {
            c.new++;
            if (done) c.new_done++;
        } else {
            c.repeat++;
            if (done) c.repeat_done++;
        }
    }
    return c;
}
