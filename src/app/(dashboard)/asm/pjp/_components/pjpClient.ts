/** Client-side bits shared by the PJP components: fetch helper, labels, types. */
import type { AuditRow, DealerHit, PjpWeek, RevisitCard, StopRow, Suggestion, WeekDay } from "@/lib/pjp/pjpStore";
import type { EnrichedDay, EnrichedStop, EnrichedWeek, StopInsight } from "@/lib/pjp/pjpReview";

export type { AuditRow, DealerHit, PjpWeek, RevisitCard, StopRow, Suggestion, WeekDay, EnrichedDay, EnrichedStop, EnrichedWeek, StopInsight };
/** E-403: the week comes enriched (new / repeat, previous visit, activity, outcome, targets, review state). */
export type WeekResponse = EnrichedWeek & { suggestions: Suggestion[]; can_edit: boolean; can_review: boolean; owner_id: string };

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

export { ACTION_LABEL, SOURCE_LABEL, changeDetail } from "@/lib/pjp/pjpRules";

export function fmtWhen(iso: string): string {
    return new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export const NEW_LEAD_HREF = "/leads/new";
