/** Client-side bits shared by the PJP components: fetch helper, labels, types. */
import type { AuditRow, DealerHit, PjpWeek, RevisitCard, StopRow, Suggestion, WeekDay } from "@/lib/pjp/pjpStore";

export type { AuditRow, DealerHit, PjpWeek, RevisitCard, StopRow, Suggestion, WeekDay };
export type WeekResponse = PjpWeek & { suggestions: Suggestion[]; can_edit: boolean };

export class ApiError extends Error {
    constructor(
        message: string,
        readonly status: number,
        readonly code?: string,
    ) {
        super(message);
    }
}

export async function api<T>(path: string, init?: Omit<RequestInit, "body"> & { json?: unknown }): Promise<T> {
    const { json, ...rest } = init ?? {};
    const res = await fetch(path, {
        ...rest,
        headers: { "content-type": "application/json", ...(rest.headers ?? {}) },
        body: json === undefined ? undefined : JSON.stringify(json),
        cache: "no-store",
    });
    const body = (await res.json().catch(() => null)) as { success?: boolean; data?: T; error?: { message?: string; code?: string } } | null;
    if (!res.ok || body?.success === false) {
        throw new ApiError(body?.error?.message ?? `Request failed (${res.status})`, res.status, body?.error?.code);
    }
    return body!.data as T;
}

export const STATUS_CLASS: Record<string, string> = {
    planned: "bg-gray-100 text-gray-700",
    verified: "bg-emerald-100 text-emerald-800",
    partial: "bg-amber-100 text-amber-800",
    rescheduled: "bg-sky-100 text-sky-800",
    not_visited: "bg-rose-100 text-rose-700",
    off_plan: "bg-violet-100 text-violet-800",
};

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

export function fmtWhen(iso: string): string {
    return new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export const NEW_LEAD_HREF = "/leads/new";
