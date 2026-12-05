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
    return bits.filter(Boolean).join(" ");
}
