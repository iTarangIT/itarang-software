// PJP (Pre-Journey Plan) — what every PJP tool checks before doing anything.
//
// The rules live in src/lib/pjp/pjpRules.ts (lock, purposes, reasons) and the
// writes in src/lib/pjp/pjpStore.ts; this file only adapts them to the
// Assistant's tool contract: a gate (writes flag, migration applied), the lock
// answered BEFORE a card is built, and "a stop that is not yours does not
// exist" (Invariant 1).

import { crmBaseUrl } from "../../config";
import type { Preview, ToolContext, ToolResult, PjpStopSummary, PjpDaySummary } from "../../types";
import { NOT_FOUND, WRITES_OFF } from "../spec";
import { hasPjp, loadOwnStop, type Actor, type StopRow, type WeekDay } from "@/lib/pjp/pjpStore";
import {
    PJP_PAGE,
    PURPOSE_LABEL,
    STATUS_LABEL,
    addDays,
    isPurpose,
    istToday,
    lockedDay,
    opAllowed,
    shortDate,
    weekOf,
    type PjpOp,
    type StopStatus,
} from "@/lib/pjp/pjpRules";

export const PJP_OFF: ToolResult = { kind: "unavailable", message: "PJP abhi is server par on nahi hai. Thodi der baad try karo." };

export function pjpUrl(): string {
    return `${crmBaseUrl()}${PJP_PAGE}`;
}

/** The WhatsApp actor every PJP write records. */
export const waActor = (ctx: { user: { id: string } }): Actor => ({ id: ctx.user.id, source: "whatsapp" });

/** Reads: the tables must exist. (The tools are registered for the ASM role only.) */
export async function pjpReadGate(): Promise<ToolResult | null> {
    return (await hasPjp()) ? null : PJP_OFF;
}

/** Writes: the pilot flag first, then the tables. */
export async function pjpWriteGate(ctx: ToolContext): Promise<ToolResult | null> {
    if (!ctx.writesEnabled) return WRITES_OFF;
    return pjpReadGate();
}

/** The lock, as a `declined` result — returned INSTEAD of a card, never after one. */
export function lockOr(op: PjpOp, dateIst: string, now: Date): ToolResult | null {
    const ok = opAllowed(op, lockedDay(dateIst, istToday(now)));
    return ok.ok ? null : { kind: "declined", reason: ok.reason, crm_url: pjpUrl() };
}

/** A stop of the acting user, or NOT_FOUND (someone else's stop is indistinguishable from none). */
export async function ownStopOr(ctx: ToolContext, stopId: string): Promise<{ stop: StopRow; result?: undefined } | { stop?: undefined; result: ToolResult }> {
    const stop = await loadOwnStop(stopId, ctx.user.id);
    return stop ? { stop } : { result: NOT_FOUND };
}

/** "this" / "next" / "last" → the Monday of that week, from the IST day of `now`. */
export function weekStartFor(which: "this" | "next" | "last" | undefined, now: Date): string {
    const today = istToday(now);
    const base = weekOf(today).start;
    return which === "next" ? addDays(base, 7) : which === "last" ? addDays(base, -7) : base;
}

/** "today" / "tomorrow" / YYYY-MM-DD → an IST date, or null when unreadable. */
export function resolveDay(day: string | undefined, now: Date): string | null {
    if (!day) return null;
    const today = istToday(now);
    const d = day.trim().toLowerCase();
    if (d === "today" || d === "aaj") return today;
    if (d === "tomorrow" || d === "kal") return addDays(today, 1);
    return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
}

export function purposeLabel(p: string): string {
    return isPurpose(p) ? PURPOSE_LABEL[p] : p;
}

export function statusLabel(s: string): string {
    return STATUS_LABEL[s as StopStatus] ?? s;
}

/** A stop as a tool hands it to the model: an allowlisted projection. */
export function toStopSummary(s: StopRow): PjpStopSummary {
    return {
        stop_id: s.id,
        date: s.planned_date,
        dealer_name: s.dealer_name ?? "Dealer",
        purpose: s.purpose,
        purpose_label: purposeLabel(s.purpose),
        status: s.plan_status,
        status_label: statusLabel(s.plan_status),
        remark: s.remark,
        skip_reason: s.skip_reason,
        account_id: s.account_id,
        lead_id: s.dealer_lead_id,
    };
}

export function toDaySummary(d: WeekDay): PjpDaySummary {
    return {
        date: d.date,
        label: shortDate(d.date),
        lock: d.lock,
        off: d.off ? String(d.off.reason) : null,
        stops: d.stops.map(toStopSummary),
    };
}

/** Every PJP card: the plan page as its link, never a lead's idle clock. */
export function pjpPreview(title: string, lines: Preview["lines"], warning: string | null = null): Preview {
    return { title, lines, resets_idle_clock: false, warning, needs_second_confirm: false, crm_url: pjpUrl(), no_expiry: true };
}

/** The `before` snapshot a stop card stores for the audit. */
export function stopBefore(s: StopRow): Record<string, unknown> {
    return { stop_id: s.id, planned_date: s.planned_date, purpose: s.purpose, plan_status: s.plan_status, remark: s.remark };
}
