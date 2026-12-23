"use client";

// R-17 — the target register (sheet 8 §A) and actual vs target (§B) on one
// screen. Cells the caller may edit are inputs; saving is per cell on blur.
//
// ID 189 (Kartik 14 Oct, confirmed 16 Oct):
//   CEO        enters the CEO target per person (drafts nobody else sees) and
//              presses "Post to Sales Head" — the only way targets move on;
//              adds people and metrics and removes targets (16 Oct gap fix)
//   Sales Head / Admin   see posted targets only, add an add-only STRETCH per
//              target with an optional note (final = CEO + stretch, no CEO
//              re-confirmation) and press "Approve & push"
//   member     accepts (optional remark) or asks for a correction (remark),
//              shown here for the Sales Head to act on; there is no reject
// A CEO change after Post is a draft revision and a stretch change on a target
// the member has waits for the next push: the version in force stays until
// then, and "History" lists every version. The rules live in
// src/lib/targets/service.ts.

import { useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { History, Loader2, Plus, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { roleLabel } from "@/lib/admin/reportHelpers";
import { TargetProgressCells, fmtTarget, fmtTargetPer, fmtTargetSum, progressHeaders } from "@/components/targets/TargetProgressCells";
import {
    SALES_HEAD_METRIC_FOR_ROLES,
    TARGET_METRIC_KEYS,
    TARGET_METRICS,
    NOT_MEASURED,
    TARGET_STATUS_LABEL,
    displayTargetNote,
    metricsForRole,
    type TargetStatus,
} from "@/lib/targets/rules";
import type { TargetRow, TargetVersionRow } from "@/lib/targets/service";

type Data = {
    month: string;
    rows: TargetRow[];
    context: { working_days_total: number; working_days_elapsed: number; actuals_up_to?: string | null };
    people: Array<{ user_id: string; name: string | null; role: string | null }>;
    /** Trontek page: executives who cannot be given targets yet. */
    without_login?: string[];
    /** Trontek page: what management sent per target id, before the manager changed it. */
    management?: Record<string, number>;
    can: {
        add_person: boolean;
        /** Trontek page: the manager types a new number, up or down. */
        revise?: boolean;
        set_ceo_target: boolean;
        set_stretch?: boolean;
        approve: boolean;
        /** ID 189 — add a metric: the CEO only. */
        edit_metrics?: boolean;
        /** Remove any target (CEO). */
        remove_any?: boolean;
        /** Remove a target that is not the CEO's (Sales Head / Admin). */
        remove_own?: boolean;
        /** Type in a custom metric's progress. */
        enter_progress?: boolean;
        post?: boolean;
        send_to_member?: boolean;
    };
};

const STATUS_TONE: Partial<Record<TargetStatus, string>> = {
    pending_approval: "text-sky-700",
    rejected: "font-semibold text-rose-700",
    accepted: "text-emerald-700",
};

const CUSTOM = "__custom__";

const EVENT_LABEL: Record<string, string> = {
    baseline: "Version in force at the change-over",
    ceo_draft: "CEO draft (not posted)",
    posted: "Posted by the CEO",
    stretch: "Stretch changed",
    pushed: "Pushed to the member",
    accepted: "Accepted",
    correction_requested: "Correction asked",
    removed: "Removed",
};

/**
 * What the screen calls each step. On the Trontek page (/trontek/targets) management
 * sets the targets, the executive's manager may change them and sends them on, and
 * iTarang only views (src/lib/trontek/targetRules.ts).
 */
export type TargetWords = {
    base: string;
    added: string;
    addedHint: string;
    /** "Post 5 to Sales Head" */
    postTo: string;
    /** Toast after posting. */
    posted: string;
    /** The button that sends targets to the member. */
    push: string;
    /** What to do about a correction the member asked for. */
    fix: string;
    /** Who is told when a posted target is removed. */
    reviewer: string;
    empty: string;
    status: Partial<Record<TargetStatus, string>>;
    events: Record<string, string>;
};

const ITARANG_WORDS: TargetWords = {
    base: "CEO target",
    added: "Stretch (Sales Head)",
    addedHint: "Added on top of the CEO target; never reduces it",
    postTo: "Sales Head",
    posted: "Posted to the Sales Head",
    push: "Approve & push",
    fix: "Change the stretch, then push again.",
    reviewer: "The Sales Head",
    empty: "No targets have been posted by the CEO for this month yet.",
    status: {},
    events: {},
};

const TRONTEK_WORDS: TargetWords = {
    base: "Set by Trontek management",
    added: "Sales manager's number",
    addedHint: "The sales manager can raise or lower the number, or leave it as it is",
    postTo: "sales manager",
    posted: "Sent to the sales manager",
    push: "Send",
    fix: "The sales manager can change the number, then send it again.",
    reviewer: "Their sales manager",
    empty: "Trontek management has not sent any targets for this month yet.",
    status: { draft: "Draft (not sent yet)", pending_approval: "With the sales manager", accepted: "Sent — accepted automatically" },
    events: {
        ceo_draft: "Draft (not sent)",
        posted: "Sent to the sales manager",
        stretch: "Changed by the sales manager",
        pushed: "Sent to the sales executive",
    },
};

async function postTo(api: string, body: unknown) {
    const res = await fetch(api, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    const json = await res.json();
    if (!json.success) throw new Error(json.error?.message ?? "Action failed");
    return json.data;
}

/** "22 Sept" (IST) — C15 "Waiting for Sonu since 22 Sept (41 days)". */
const fmtDayShort = (iso: string) =>
    new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });

function waitingText(r: TargetRow, name: string): string | null {
    if (r.status !== "pushed" || r.hours_since_push_unaccepted == null) return null;
    const since = r.first_pushed_at ?? r.pushed_at;
    const days = Math.floor(r.hours_since_push_unaccepted / 24);
    const who = name.trim().split(/\s+/)[0] || name;
    const when = since ? ` since ${fmtDayShort(since)}` : "";
    return `Waiting for ${who}${when} (${days === 1 ? "1 day" : `${days} days`})`;
}

const fmtWhen = (iso: string | null) =>
    iso ? new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "";

/** What the CEO's Post would move: never-posted drafts and draft revisions. */
const toPost = (rows: TargetRow[]) => rows.filter((r) => r.status === "draft" || r.draft_ceo_target != null).map((r) => r.id);
/** What the Sales Head's push would send: posted and waiting. */
const toPush = (rows: TargetRow[]) => rows.filter((r) => r.waiting_push).map((r) => r.id);

export function TargetsView({ trontek = false }: { trontek?: boolean }) {
    const api = trontek ? "/api/trontek/targets" : "/api/admin/targets";
    const words = trontek ? TRONTEK_WORDS : ITARANG_WORDS;
    const post = (body: unknown) => postTo(api, body);
    const qc = useQueryClient();
    const sp = useSearchParams();
    const [month, setMonth] = useState(() => {
        const m = sp.get("month") ?? "";
        return /^\d{4}-\d{2}$/.test(m) ? m : new Date().toISOString().slice(0, 7);
    });
    const [person, setPerson] = useState("");
    const [busy, setBusy] = useState(false);

    const { data, isLoading, error } = useQuery<Data>({
        queryKey: ["targets", month, api],
        queryFn: async () => {
            const res = await fetch(`${api}?month=${month}`, { cache: "no-store" });
            const json = await res.json();
            if (!json.success) throw new Error(json.error?.message ?? "Could not load targets");
            return json.data;
        },
        placeholderData: (prev) => prev,
    });
    const refresh = () => {
        qc.invalidateQueries({ queryKey: ["targets", month] });
        qc.invalidateQueries({ queryKey: ["targets-history"] });
    };

    const byPerson = useMemo(() => {
        const m = new Map<string, TargetRow[]>();
        for (const r of data?.rows ?? []) m.set(r.user_id, [...(m.get(r.user_id) ?? []), r]);
        return [...m.values()];
    }, [data]);

    const run = async (fn: () => Promise<unknown>, ok: string) => {
        setBusy(true);
        try {
            await fn();
            toast.success(ok);
            refresh();
        } catch (e) {
            toast.error((e as Error).message);
            refresh(); // puts a refused edit back to the saved number
        } finally {
            setBusy(false);
        }
    };

    const can = data?.can;
    const all = data?.rows ?? [];
    const postIds = toPost(all);
    const pushIds = toPush(all);
    const alreadyIn = new Set(all.map((r) => r.user_id));

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-end gap-3">
                <label className="text-xs text-ink-muted">
                    Month
                    <input
                        type="month"
                        value={month}
                        onChange={(e) => e.target.value && setMonth(e.target.value)}
                        className="mt-1 block rounded-lg border border-border bg-surface px-2 py-1 text-sm text-ink"
                    />
                </label>
                {data && (
                    <p className="pb-1 text-xs text-ink-muted">
                        {data.context.working_days_elapsed} of {data.context.working_days_total} working days elapsed
                        (everyone&apos;s month counts from the 1st)
                        {data.context.actuals_up_to && (
                            <span
                                title="Revenue, batteries and visits come from the Sales dashboard's per-person figures, up to and including this day. The daily Sales email shows the same figures up to the day it covers (yesterday), so an invoice read today appears here first."
                            >
                                {" "}
                                · actuals up to {data.context.actuals_up_to} (live)
                            </span>
                        )}
                    </p>
                )}
                {can?.add_person && (
                    <div className="flex items-end gap-2">
                        <select
                            value={person}
                            onChange={(e) => setPerson(e.target.value)}
                            className="rounded-lg border border-border bg-surface px-2 py-1 text-sm"
                        >
                            <option value="">Add a person…</option>
                            {(data?.people ?? [])
                                .filter((p) => !alreadyIn.has(p.user_id))
                                .map((p) => (
                                    <option key={p.user_id} value={p.user_id}>
                                        {p.name ?? p.user_id} · {roleLabel(p.role)}
                                    </option>
                                ))}
                        </select>
                        <button
                            type="button"
                            disabled={!person || busy}
                            onClick={() =>
                                run(async () => {
                                    await post({ action: "add_person", month, user_id: person });
                                    setPerson("");
                                }, "Targets added as drafts")
                            }
                            className="rounded-lg border border-border px-3 py-1 text-sm font-medium disabled:opacity-50"
                        >
                            Add
                        </button>
                    </div>
                )}
                <div className="ml-auto flex flex-wrap gap-2">
                    {can?.post && postIds.length > 0 && (
                        <button
                            type="button"
                            disabled={busy}
                            onClick={() => run(() => post({ action: "post", ids: postIds }), words.posted)}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-ink px-3 py-1.5 text-sm font-medium text-white"
                        >
                            <Send className="h-3.5 w-3.5" /> Post {postIds.length} to {words.postTo}
                        </button>
                    )}
                    {can?.send_to_member && pushIds.length > 0 && (
                        <button
                            type="button"
                            disabled={busy}
                            onClick={() => run(() => post({ action: "send_to_member", ids: pushIds }), "Pushed to the team")}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-ink px-3 py-1.5 text-sm font-medium text-white"
                        >
                            <Send className="h-3.5 w-3.5" /> {words.push} {pushIds.length} to the team
                        </button>
                    )}
                </div>
            </div>

            {isLoading && !data && (
                <div className="flex items-center gap-2 text-sm text-ink-muted">
                    <Loader2 className="h-4 w-4 animate-spin" /> Loading…
                </div>
            )}
            {error && <p className="text-sm text-rose-600">{(error as Error).message}</p>}
            {data && byPerson.length === 0 && (
                <p className="rounded-xl border border-dashed border-border px-4 py-10 text-center text-sm text-ink-muted">
                    {can?.add_person
                        ? "No targets for this month yet. Add a person to start."
                        : words.empty}
                </p>
            )}

            {can?.add_person && (data?.without_login?.length ?? 0) > 0 && (
                <p className="text-xs text-ink-muted">
                    No login yet, so they cannot be given targets: {data?.without_login?.join(", ")}. Create their login on My team first.
                </p>
            )}

            {byPerson.map((rows) => (
                <PersonCard
                    key={rows[0].user_id}
                    rows={rows}
                    api={api}
                    words={words}
                    month={month}
                    can={can}
                    management={trontek ? (data?.management ?? {}) : undefined}
                    ctx={data?.context}
                    busy={busy}
                    run={run}
                />
            ))}
        </div>
    );
}

function PersonCard({
    rows,
    api,
    words,
    month,
    can,
    management,
    ctx,
    busy,
    run,
}: {
    rows: TargetRow[];
    api: string;
    words: TargetWords;
    month: string;
    can: Data["can"] | undefined;
    /** Set on the Trontek page only. */
    management?: Record<string, number>;
    ctx: Data["context"] | undefined;
    busy: boolean;
    run: (fn: () => Promise<unknown>, ok: string) => Promise<void>;
}) {
    const post = (body: unknown) => postTo(api, body);
    const first = rows[0];
    const name = first.user_name ?? first.user_id;
    // C16: "Nothing recorded …" is said once, under the name.
    const noData = rows.some((r) => r.progress?.not_measured_reason === NOT_MEASURED.no_data);
    const rejected = rows.filter((r) => r.status === "rejected");
    const corrections = rows.filter((r) => r.correction_open);
    const postIds = toPost(rows);
    const pushIds = toPush(rows);
    const [showHistory, setShowHistory] = useState(false);

    // Add a metric: the role's own first, then every other built-in, then custom.
    const [pick, setPick] = useState("");
    const [label, setLabel] = useState("");
    const [unit, setUnit] = useState("");
    const [target, setTarget] = useState("");
    const present = new Set(rows.map((r) => r.metric));
    const own = metricsForRole(first.user_role).filter((m) => !present.has(m));
    const other = TARGET_METRIC_KEYS.filter((m) => !present.has(m) && !own.includes(m));
    // ID 189 (16 Oct): the CEO adds a metric for anyone (his draft); the Sales
    // Head only for an ISR or an ASM (his own number, ready to push).
    const isCeoAdder = !!can?.set_ceo_target;
    const mayAddHere =
        !!can?.edit_metrics &&
        (isCeoAdder || (SALES_HEAD_METRIC_FOR_ROLES as readonly string[]).includes((first.user_role ?? "").toLowerCase()));

    const addMetric = () =>
        run(async () => {
            await post({
                action: "add_metric",
                month,
                user_id: first.user_id,
                ...(pick === CUSTOM ? { custom: { label, unit: unit || null } } : { metric: pick }),
                target: target.trim() === "" ? 0 : Number(target),
            });
            setPick("");
            setLabel("");
            setUnit("");
            setTarget("");
        }, isCeoAdder ? "Metric added as a draft — post it to send it on" : "Metric added — push it to send it to the member");

    const saveActual = (r: TargetRow, raw: string) => {
        const v = raw.trim() === "" ? null : Number(raw);
        if (v === r.progress.actual) return;
        run(() => post({ action: "set_actual", id: r.id, value: v }), "Progress saved");
    };

    const saveCeo = (r: TargetRow, raw: string) => {
        const n = Number(raw);
        if (raw.trim() === "" || n === baseShown(r)) return;
        run(
            () => post({ action: "update", id: r.id, ceo_target: n }),
            r.status === "draft" ? "Saved" : "Saved as a draft revision — post it to send it on",
        );
    };

    /** The first number column: on the Trontek page, management's own number even after the manager changed it. */
    const baseShown = (r: TargetRow) => r.draft_ceo_target ?? management?.[r.id] ?? r.next_ceo_target ?? r.ceo_target;
    /** Trontek page: the number the manager has, sent or about to be. */
    const managerNumber = (r: TargetRow) => (r.next_ceo_target ?? r.ceo_target) + (r.next_stretch ?? r.stretch);

    const saveRevised = (r: TargetRow, raw: string) => {
        const n = Number(raw);
        if (raw.trim() === "" || n === managerNumber(r)) return;
        run(
            () => post({ action: "revise", id: r.id, value: n }),
            r.status === "pending_approval" ? "Saved" : `Saved — ${name} sees it when you send it`,
        );
    };

    const saveStretch = (r: TargetRow, raw: string, note: string | null) => {
        const n = raw.trim() === "" ? 0 : Number(raw);
        const shown = r.next_stretch ?? r.stretch;
        const shownNote = (r.next_stretch != null ? r.next_stretch_note : r.stretch_note) ?? "";
        if (n === shown && (note ?? "") === shownNote) return;
        run(
            () => post({ action: "update", id: r.id, stretch: n, stretch_note: note }),
            r.status === "pushed" || r.status === "accepted" || r.status === "rejected"
                ? "Stretch saved — it reaches the member when you push"
                : "Stretch saved",
        );
    };

    return (
        <div className="rounded-xl border border-border bg-surface shadow-card">
            <div className="flex flex-wrap items-center gap-3 px-4 py-3">
                <h2 className="text-sm font-semibold text-ink">
                    {name}
                    <span className="ml-2 text-[11px] font-normal text-ink-muted">{roleLabel(first.user_role)}</span>
                    {noData && (
                        <span className="block text-[11px] font-normal text-ink-muted">Not measured: {NOT_MEASURED.no_data}</span>
                    )}
                </h2>
                <button
                    type="button"
                    onClick={() => setShowHistory((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-muted hover:text-ink"
                >
                    <History className="h-3 w-3" /> {showHistory ? "Hide history" : "History"}
                </button>
                <div className="ml-auto flex flex-wrap gap-2">
                    {can?.post && postIds.length > 0 && (
                        <button
                            type="button"
                            disabled={busy}
                            onClick={() => run(() => post({ action: "post", ids: postIds }), `${name}: ${words.posted}`)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1 text-xs font-medium"
                        >
                            <Send className="h-3 w-3" /> Post {postIds.length} to {words.postTo}
                        </button>
                    )}
                    {can?.send_to_member && pushIds.length > 0 && (
                        <button
                            type="button"
                            disabled={busy}
                            onClick={() => run(() => post({ action: "send_to_member", ids: pushIds }), `Pushed to ${name}`)}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-ink px-2.5 py-1 text-xs font-medium text-white"
                        >
                            <Send className="h-3 w-3" /> {words.push} {pushIds.length} to {name}
                        </button>
                    )}
                </div>
            </div>

            {corrections.length > 0 && (
                <div className="mx-4 mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                    <span className="font-semibold">
                        {name} asked for a correction on {corrections.length} target{corrections.length === 1 ? "" : "s"}
                        {corrections[0].correction_requested_at ? ` on ${fmtWhen(corrections[0].correction_requested_at)}` : ""}:
                    </span>{" "}
                    “{corrections[0].correction_remark ?? ""}”
                    <span className="block text-amber-800/80">
                        Targets stay in force and the 48-hour clock keeps running. {words.fix}
                    </span>
                </div>
            )}
            {rejected.length > 0 && (
                <div className="mx-4 mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                    <span className="font-semibold">
                        {name} rejected {rejected.length} target{rejected.length === 1 ? "" : "s"} (old flow)
                        {rejected[0].rejected_at ? ` on ${fmtWhen(rejected[0].rejected_at)}` : ""}:
                    </span>{" "}
                    “{rejected[0].reject_comment ?? "no comment"}”
                    <span className="block text-rose-700/80">Change the stretch below if needed, then push again.</span>
                </div>
            )}

            {showHistory && <HistoryPanel api={api} words={words} month={month} userId={first.user_id} />}

            <div className="overflow-x-auto border-t border-border">
                <table className="w-full min-w-[1250px] text-sm">
                    <thead className="bg-bg/60 text-[11px] uppercase tracking-wide text-ink-muted">
                        <tr>
                            <th className="px-3 py-2 text-left font-semibold">Metric</th>
                            <th className="px-3 py-2 text-right font-semibold">{words.base}</th>
                            <th className="px-3 py-2 text-right font-semibold" title={words.addedHint}>
                                {words.added}
                            </th>
                            <th className="px-3 py-2 text-right font-semibold">Final target</th>
                            <th className="px-3 py-2 text-left font-semibold">Status</th>
                            {progressHeaders(ctx).map((h) => (
                                <th key={h} className="px-3 py-2 text-right font-semibold">{h}</th>
                            ))}
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                        {rows.map((r) => (
                            <tr key={r.id}>
                                <td className="px-3 py-2 text-ink">
                                    <span className="inline-flex items-center gap-2">
                                        {r.metric_label}
                                        {r.is_custom && (
                                            <span className="rounded-full bg-violet-50 px-1.5 py-0.5 text-[10px] font-semibold text-violet-700">custom</span>
                                        )}
                                        {(can?.remove_any || (can?.remove_own && !r.ceo_owned)) && (
                                            <button
                                                type="button"
                                                disabled={busy}
                                                title="Remove this metric (its history is kept)"
                                                onClick={() => {
                                                    const told =
                                                        r.status === "pushed" || r.status === "accepted" || r.status === "rejected"
                                                            ? ` ${name} will be told. ${words.reviewer} will be told too.`
                                                            : r.status === "pending_approval"
                                                              ? ` ${words.reviewer} will be told.`
                                                              : "";
                                                    if (confirm(`Remove "${r.metric_label}" from ${name}'s targets?${told}`)) {
                                                        run(() => post({ action: "remove", id: r.id }), "Metric removed");
                                                    }
                                                }}
                                                className="text-ink-muted hover:text-rose-600"
                                            >
                                                <Trash2 className="h-3.5 w-3.5" />
                                            </button>
                                        )}
                                    </span>
                                    <span className="block text-[10px] text-ink-muted">{r.kind === "per_day" ? "per day" : "per month"}</span>
                                </td>
                                <td className="px-3 py-2 text-right">
                                    {can?.set_ceo_target ? (
                                        <input
                                            key={`${r.id}:${baseShown(r)}`}
                                            type="number"
                                            min={0}
                                            defaultValue={baseShown(r)}
                                            aria-label={`${words.base}: ${r.metric_label} for ${name}`}
                                            onBlur={(e) => saveCeo(r, e.target.value)}
                                            className="w-24 rounded border border-border px-2 py-1 text-right tabular-nums"
                                        />
                                    ) : (
                                        <span className="tabular-nums">{fmtTarget(r.metric, baseShown(r), r.unit)}</span>
                                    )}
                                    {r.draft_ceo_target != null && (
                                        <span className="block text-[10px] font-semibold text-amber-700">
                                            Draft revision — not posted. In force: {fmtTarget(r.metric, r.ceo_target, r.unit)}
                                        </span>
                                    )}
                                    {!management && r.next_ceo_target != null && (
                                        <span className="block text-[10px] text-sky-700">
                                            Posted change — waits for the push. In force: {fmtTarget(r.metric, r.ceo_target, r.unit)}
                                        </span>
                                    )}
                                </td>
                                <td className="px-3 py-2 text-right">
                                    {management ? (
                                        r.status === "draft" ? (
                                            "—"
                                        ) : can?.revise ? (
                                            <input
                                                key={`${r.id}:m:${managerNumber(r)}`}
                                                type="number"
                                                min={0}
                                                defaultValue={managerNumber(r)}
                                                onBlur={(e) => saveRevised(r, e.target.value)}
                                                aria-label={`${words.added}: ${r.metric_label} for ${name}`}
                                                className="w-24 rounded border border-border px-2 py-1 text-right tabular-nums"
                                            />
                                        ) : (
                                            <span className="tabular-nums">{fmtTarget(r.metric, managerNumber(r), r.unit)}</span>
                                        )
                                    ) : can?.set_stretch && r.status !== "draft" ? (
                                        <StretchCell row={r} busy={busy} onSave={saveStretch} />
                                    ) : (
                                        <span className="tabular-nums">
                                            {(r.next_stretch ?? r.stretch) > 0 ? `+ ${fmtTarget(r.metric, r.next_stretch ?? r.stretch, r.unit)}` : "—"}
                                            {(r.next_stretch != null ? r.next_stretch_note : r.stretch_note) && (
                                                <span className="block max-w-[180px] text-[10px] italic text-ink-muted">
                                                    “{displayTargetNote(r.next_stretch != null ? r.next_stretch_note : r.stretch_note)}”
                                                </span>
                                            )}
                                        </span>
                                    )}
                                    {management && (r.next_ceo_target != null || r.next_stretch != null) && (
                                        <span className="block text-[10px] text-sky-700">
                                            Not sent yet. {name} still has {fmtTarget(r.metric, r.final_target, r.unit)}
                                        </span>
                                    )}
                                    {!management && r.next_stretch != null && (
                                        <span className="block text-[10px] text-sky-700">
                                            Waits for the push. In force: + {fmtTarget(r.metric, r.stretch, r.unit)}
                                        </span>
                                    )}
                                </td>
                                <td className="px-3 py-2 text-right tabular-nums">
                                    <span className="font-semibold">{fmtTargetPer(r.metric, r.final_target, r.unit, r.kind)}</span>
                                    {!management && (
                                        <span className="block text-[10px] font-normal text-ink-muted">{fmtTargetSum(r.metric, r.ceo_target, r.stretch, r.unit, r.set_by)}</span>
                                    )}
                                    {r.version > 0 && <span className="block text-[10px] font-normal text-ink-muted">version {r.version}</span>}
                                </td>
                                <td className="px-3 py-2 text-[12px]">
                                    <span
                                        className={
                                            (r.status === "pushed" || r.status === "rejected") && (r.hours_since_push_unaccepted ?? 0) >= 48
                                                ? "font-semibold text-rose-700"
                                                : (STATUS_TONE[r.status] ?? "text-ink-muted")
                                        }
                                    >
                                        {waitingText(r, name) ?? words.status[r.status] ?? TARGET_STATUS_LABEL[r.status] ?? r.status}
                                    </span>
                                    {r.posted_at && r.status !== "draft" && (
                                        <span className="block text-[10px] text-ink-muted">Posted {fmtWhen(r.posted_at)}</span>
                                    )}
                                    {r.pushed_at && <span className="block text-[10px] text-ink-muted">Arrived {fmtWhen(r.pushed_at)}</span>}
                                    {r.status === "accepted" && r.accept_remark && (
                                        <span className="block max-w-[200px] text-[10px] italic text-emerald-800">“{r.accept_remark}”</span>
                                    )}
                                    {r.correction_open && <span className="block text-[10px] font-semibold text-amber-700">Correction asked</span>}
                                </td>
                                <TargetProgressCells
                                    metric={r.metric}
                                    p={r.progress}
                                    hideReason={NOT_MEASURED.no_data}
                                    unit={r.unit}
                                    kind={r.kind}
                                    actualSlot={
                                        r.is_custom && (can?.enter_progress ?? can?.edit_metrics) ? (
                                            <input
                                                key={`${r.id}:a:${r.progress.actual}`}
                                                type="number"
                                                min={0}
                                                defaultValue={r.progress.actual ?? ""}
                                                placeholder="enter"
                                                title="A custom metric's progress is entered by hand"
                                                onBlur={(e) => saveActual(r, e.target.value)}
                                                className="w-20 rounded border border-border px-2 py-1 text-right tabular-nums"
                                            />
                                        ) : undefined
                                    }
                                />
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>

            {mayAddHere && (
                <div className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-3 text-sm">
                    <select
                        value={pick}
                        onChange={(e) => setPick(e.target.value)}
                        aria-label="Metric to add"
                        className="rounded-lg border border-border bg-surface px-2 py-1"
                    >
                        <option value="">Add a metric…</option>
                        {own.length > 0 && (
                            <optgroup label={`${roleLabel(first.user_role)} metrics`}>
                                {own.map((m) => (
                                    <option key={m} value={m}>
                                        {TARGET_METRICS[m].label}
                                    </option>
                                ))}
                            </optgroup>
                        )}
                        {other.length > 0 && (
                            <optgroup label="Other metrics">
                                {other.map((m) => (
                                    <option key={m} value={m}>
                                        {TARGET_METRICS[m].label}
                                    </option>
                                ))}
                            </optgroup>
                        )}
                        <option value={CUSTOM}>Custom metric…</option>
                    </select>
                    {pick === CUSTOM && (
                        <>
                            <input
                                value={label}
                                onChange={(e) => setLabel(e.target.value)}
                                placeholder="Metric name, e.g. Demo rides"
                                maxLength={80}
                                className="w-56 rounded-lg border border-border px-2 py-1"
                            />
                            <input
                                value={unit}
                                onChange={(e) => setUnit(e.target.value)}
                                placeholder="Unit (optional, ₹ for money)"
                                maxLength={20}
                                className="w-44 rounded-lg border border-border px-2 py-1"
                            />
                        </>
                    )}
                    {pick && (
                        <input
                            type="number"
                            min={0}
                            value={target}
                            onChange={(e) => setTarget(e.target.value)}
                            placeholder={isCeoAdder ? words.base : "Target"}
                            className="w-24 rounded-lg border border-border px-2 py-1 text-right"
                        />
                    )}
                    <button
                        type="button"
                        disabled={!pick || busy || (pick === CUSTOM && label.trim().length < 2)}
                        onClick={addMetric}
                        className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1 font-medium disabled:opacity-50"
                    >
                        <Plus className="h-3.5 w-3.5" /> Add
                    </button>
                    {pick === CUSTOM && (
                        <span className="text-[11px] text-ink-muted">A custom metric is not measured by the CRM — its progress is entered by hand.</span>
                    )}
                </div>
            )}
        </div>
    );
}

/** The Sales Head's stretch: a number (add only) and an optional note, saved on blur. */
function StretchCell({
    row,
    busy,
    onSave,
}: {
    row: TargetRow;
    busy: boolean;
    onSave: (r: TargetRow, raw: string, note: string | null) => void;
}) {
    const shown = row.next_stretch ?? row.stretch;
    const shownNote = displayTargetNote(row.next_stretch != null ? row.next_stretch_note : row.stretch_note) ?? "";
    const [value, setValue] = useState(shown ? String(shown) : "");
    const [note, setNote] = useState(shownNote);
    const save = () => onSave(row, value, note.trim() || null);
    return (
        <span className="inline-flex flex-col items-end gap-1">
            <input
                type="number"
                min={0}
                value={value}
                disabled={busy}
                onChange={(e) => setValue(e.target.value)}
                onBlur={save}
                placeholder="+ 0"
                title="Added on top. It can never reduce the target."
                className="w-24 rounded border border-border px-2 py-1 text-right tabular-nums placeholder:text-[11px]"
            />
            <input
                value={note}
                disabled={busy}
                onChange={(e) => setNote(e.target.value)}
                onBlur={save}
                maxLength={1000}
                placeholder="Note (optional)"
                className="w-40 rounded border border-border px-2 py-0.5 text-right text-[11px]"
            />
        </span>
    );
}

/** Every version of one person's targets this month (E-343 sales_target_versions). */
function HistoryPanel({ api, words, month, userId }: { api: string; words: TargetWords; month: string; userId: string }) {
    const { data, isLoading, error } = useQuery<{ rows: TargetVersionRow[] }>({
        queryKey: ["targets-history", month, userId, api],
        queryFn: async () => {
            const res = await fetch(`${api}?month=${month}&history=${encodeURIComponent(userId)}`, { cache: "no-store" });
            const json = await res.json();
            if (!json.success) throw new Error(json.error?.message ?? "Could not load the history");
            return json.data;
        },
    });
    const trontek = words === TRONTEK_WORDS;
    const num = (n: number | null) => (n == null ? "—" : n.toLocaleString("en-IN", { maximumFractionDigits: 1 }));
    return (
        <div className="mx-4 mb-3 rounded-lg border border-border bg-bg/40 px-3 py-2 text-xs">
            {isLoading && <p className="text-ink-muted">Loading history…</p>}
            {error && <p className="text-rose-600">{(error as Error).message}</p>}
            {data && data.rows.length === 0 && <p className="text-ink-muted">No changes recorded yet.</p>}
            {data && data.rows.length > 0 && (
                <table className="w-full">
                    <thead className="text-[10px] uppercase tracking-wide text-ink-muted">
                        <tr>
                            <th className="py-1 text-left font-semibold">When</th>
                            <th className="py-1 text-left font-semibold">Metric</th>
                            <th className="py-1 text-left font-semibold">What</th>
                            <th className="py-1 text-right font-semibold">Version</th>
                            <th className="py-1 text-right font-semibold">{trontek ? "Target" : words.base}</th>
                            {!trontek && <th className="py-1 text-right font-semibold">Stretch</th>}
                            <th className="py-1 text-left font-semibold">Who</th>
                            <th className="py-1 text-left font-semibold">Note / remark</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                        {data.rows.map((v, i) => (
                            <tr key={`${v.target_id}:${v.changed_at}:${i}`}>
                                <td className="py-1 pr-2 text-ink-muted">{fmtWhen(v.changed_at)}</td>
                                <td className="py-1 pr-2">{v.metric_label}</td>
                                <td className="py-1 pr-2">{words.events[v.event] ?? EVENT_LABEL[v.event] ?? v.event}</td>
                                <td className="py-1 pr-2 text-right tabular-nums">{v.version || "—"}</td>
                                <td className="py-1 pr-2 text-right tabular-nums">
                                    {v.old_ceo_target != null && v.old_ceo_target !== v.ceo_target ? `${num(v.old_ceo_target)} → ` : ""}
                                    {num(v.ceo_target)}
                                </td>
                                {!trontek && (
                                    <td className="py-1 pr-2 text-right tabular-nums">
                                        {v.old_stretch != null && v.old_stretch !== v.stretch ? `${num(v.old_stretch)} → ` : ""}
                                        {num(v.stretch)}
                                    </td>
                                )}
                                <td className="py-1 pr-2">{v.changed_by_name ?? "—"}</td>
                                <td className="py-1 text-ink-muted">{displayTargetNote(v.note) ?? ""}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
        </div>
    );
}
