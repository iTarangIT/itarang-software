"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Search, Send } from "lucide-react";
import { PJP_PURPOSES, PURPOSE_LABEL, shortDate, type PjpPurpose } from "@/lib/pjp/pjpRules";
import { TapSelect } from "@/components/asm-mobile/fields";
import { Sheet } from "./Sheet";
import { ApiError, NEW_LEAD_HREF, api, type DealerHit, type RevisitCard, type Suggestion, type WeekDay } from "./pjpClient";

export type Prefill = { kind: DealerHit["kind"]; id: string; name: string; purpose?: PjpPurpose | null };

export function AddStopSheet({
    open,
    onClose,
    days,
    initialDate,
    prefill,
    suggestions = [],
    onSaved,
}: {
    open: boolean;
    onClose: () => void;
    days: WeekDay[];
    initialDate?: string | null;
    prefill?: Prefill | null;
    /** 5 Dec — the week's system suggestions; shown under the search box until the ASM types. */
    suggestions?: Suggestion[];
    onSaved: () => void;
}) {
    // 5 Dec: today is a valid day too (a closed shop → add another one); a past day is not.
    const openDays = useMemo(() => days.filter((d) => d.lock !== "past" && !d.off), [days]);
    const [date, setDate] = useState<string>("");
    const [q, setQ] = useState("");
    const [hits, setHits] = useState<{ accounts: DealerHit[]; leads: DealerHit[]; unowned: DealerHit[]; others?: DealerHit[] } | null>(null);
    // E-402 — a lead someone else owns: the ASM asks for it instead of adding it.
    const [asking, setAsking] = useState<DealerHit | null>(null);
    const [askNote, setAskNote] = useState("");
    const [sending, setSending] = useState(false);
    const [searching, setSearching] = useState(false);
    const [dealer, setDealer] = useState<Prefill | null>(null);
    const [card, setCard] = useState<RevisitCard | null>(null);
    const [purpose, setPurpose] = useState<PjpPurpose | null>(null);
    const [remark, setRemark] = useState("");
    const [saving, setSaving] = useState(false);
    const [dup, setDup] = useState(false);

    useEffect(() => {
        if (!open) return;
        setDate(initialDate && openDays.some((d) => d.date === initialDate) ? initialDate : openDays[0]?.date ?? "");
        setDealer(prefill ?? null);
        setPurpose(prefill?.purpose ?? null);
        setQ("");
        setHits(null);
        setRemark("");
        setDup(false);
        setCard(null);
        setAsking(null);
        setAskNote("");
    }, [open, initialDate, prefill, openDays]);

    useEffect(() => {
        if (!open || dealer || q.trim().length < 2) {
            setHits(null);
            return;
        }
        const t = setTimeout(async () => {
            setSearching(true);
            try {
                setHits(await api(`/api/pjp/dealers?q=${encodeURIComponent(q.trim())}`));
            } catch (e) {
                toast.error((e as Error).message);
            } finally {
                setSearching(false);
            }
        }, 300);
        return () => clearTimeout(t);
    }, [q, open, dealer]);

    useEffect(() => {
        if (!dealer) {
            setCard(null);
            return;
        }
        const param = dealer.kind === "account" ? `account=${encodeURIComponent(dealer.id)}` : `lead=${encodeURIComponent(dealer.id)}`;
        api<RevisitCard | null>(`/api/pjp/last-visit?${param}`).then(setCard).catch(() => setCard(null));
    }, [dealer]);

    // Suggestions with something to add (an account or a lead id), newest-date first within the kind order.
    const suggestable = useMemo(() => suggestions.filter((x) => x.account_id || x.dealer_lead_id), [suggestions]);
    function pickSuggestion(x: Suggestion) {
        setDealer({ kind: x.account_id ? "account" : "lead", id: x.account_id ?? x.dealer_lead_id ?? "", name: x.dealer_name, purpose: x.purpose ?? null });
        if (x.purpose) setPurpose(x.purpose);
    }

    const needsRemark = purpose === "other" && !remark.trim();
    const canSave = Boolean(date && dealer && purpose) && !needsRemark && !saving;

    async function save(force = false) {
        if (!dealer || !purpose || !date) return;
        setSaving(true);
        try {
            await api("/api/pjp/stops", {
                method: "POST",
                json: {
                    planned_date: date,
                    account_id: dealer.kind === "account" ? dealer.id : null,
                    dealer_lead_id: dealer.kind === "lead" ? dealer.id : null,
                    claim_lead_id: dealer.kind === "unowned_lead" ? dealer.id : null,
                    dealer_name: dealer.name,
                    purpose,
                    remark: remark.trim() || null,
                    force,
                },
            });
            toast.success(dealer.kind === "unowned_lead" ? `${dealer.name} claimed and added for ${shortDate(date)}` : `${dealer.name} added for ${shortDate(date)}`);
            onSaved();
            onClose();
        } catch (e) {
            const err = e as ApiError;
            if (err.status === 409 && /already/i.test(err.message)) setDup(true);
            toast.error(err.message);
        } finally {
            setSaving(false);
        }
    }

    async function sendRequest() {
        if (!asking) return;
        setSending(true);
        try {
            const out = await api<{ request: { id: string }; created: boolean }>("/api/pjp/transfer-requests", {
                method: "POST",
                json: { lead_id: asking.id, note: askNote.trim() || null, planned_date: date || null, purpose },
            });
            toast.success(out.created ? `Request sent to ${asking.owner?.name ?? "the owner"} and the Sales Head. You can add ${asking.name} once it is approved.` : "You already asked for this lead — waiting for a decision.");
            setHits((h) => (h ? { ...h, others: (h.others ?? []).map((o) => (o.id === asking.id ? { ...o, request_id: out.request.id } : o)) } : h));
            setAsking(null);
            setAskNote("");
        } catch (e) {
            toast.error((e as Error).message);
        } finally {
            setSending(false);
        }
    }

    const ownerRole = (r: string | null | undefined) => {
        const x = (r ?? "").toLowerCase();
        return x === "asm" ? "ASM" : x === "inside_sales_rep" ? "ISR" : x === "sales_head" ? "Sales Head" : x === "partner" ? "Partner" : x ? x.replace(/_/g, " ") : "";
    };

    const Group = ({ title, rows, note }: { title: string; rows: DealerHit[]; note?: string }) =>
        rows.length === 0 ? null : (
            <div>
                <div className="mt-2 text-[11px] font-semibold uppercase tracking-wide text-gray-500">
                    {title}
                    {note ? <span className="ml-1 font-normal normal-case text-gray-400">{note}</span> : null}
                </div>
                <ul className="mt-1 divide-y divide-gray-100 rounded-md border border-gray-200">
                    {rows.map((h) => (
                        <li key={`${h.kind}:${h.id}`}>
                            <button
                                type="button"
                                onClick={() => (h.kind === "other_lead" ? setAsking(h) : setDealer({ kind: h.kind, id: h.id, name: h.name }))}
                                className="flex min-h-[44px] w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-gray-50"
                            >
                                <span className="min-w-0">
                                    <span className="block truncate font-medium text-gray-900">{h.name}</span>
                                    <span className="block truncate text-xs text-gray-500">
                                        {h.city ?? ""}
                                        {h.last_visit ? ` · last visit ${h.last_visit}` : ""}
                                        {h.kind === "other_lead" && h.owner ? `${h.city ? " · " : ""}with ${h.owner.name ?? "someone else"}${ownerRole(h.owner.role) ? ` (${ownerRole(h.owner.role)})` : ""}` : ""}
                                    </span>
                                </span>
                                {h.claimable ? <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800">Unowned · claim</span> : null}
                                {h.kind === "other_lead" ? (
                                    h.request_id ? (
                                        <span className="shrink-0 rounded bg-sky-100 px-1.5 py-0.5 text-[11px] font-medium text-sky-800">Requested · waiting</span>
                                    ) : (
                                        <span className="shrink-0 rounded bg-violet-100 px-1.5 py-0.5 text-[11px] font-medium text-violet-800">Owned · request</span>
                                    )
                                ) : null}
                            </button>
                        </li>
                    ))}
                </ul>
            </div>
        );

    return (
        <Sheet open={open} onClose={onClose} title="Add stop">
            {openDays.length === 0 ? (
                <p className="text-sm text-gray-600">No open day left this week. Use ▶ to plan next week.</p>
            ) : (
                <div className="space-y-3">
                    <label className="block text-sm">
                        <span className="text-gray-700">Day</span>
                        <TapSelect aria-label="Day" value={date} onChange={(e) => setDate(e.target.value)} className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm">
                            {openDays.map((d) => (
                                <option key={d.date} value={d.date}>
                                    {shortDate(d.date)}
                                    {d.stops.length ? ` · ${d.stops.length} stop${d.stops.length === 1 ? "" : "s"}` : ""}
                                </option>
                            ))}
                        </TapSelect>
                    </label>

                    {asking ? (
                        <div className="rounded-md border border-violet-200 bg-violet-50 p-3 text-sm">
                            <div className="font-medium text-gray-900">{asking.name}</div>
                            <p className="mt-1 text-xs text-gray-700">
                                This lead is with <span className="font-medium">{asking.owner?.name ?? "someone else"}</span>
                                {ownerRole(asking.owner?.role) ? ` (${ownerRole(asking.owner?.role)})` : ""}. You cannot add it until it is transferred to you.
                                {asking.request_id
                                    ? " You have already asked — waiting for the owner or the Sales Head."
                                    : " Send a request: the owner, the Sales Head, Admin and CEO get it and can approve or decline. Once approved, add it here."}
                            </p>
                            {!asking.request_id ? (
                                <textarea
                                    value={askNote}
                                    onChange={(e) => setAskNote(e.target.value)}
                                    rows={2}
                                    maxLength={500}
                                    placeholder="Why do you need it? (optional) e.g. dealer is on my Tuesday route"
                                    className="mt-2 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                                />
                            ) : null}
                            <div className="mt-2 flex items-center justify-end gap-2">
                                <button type="button" onClick={() => setAsking(null)} className="min-h-[40px] rounded-md border border-gray-300 px-3 py-1.5 text-sm text-gray-700">
                                    Back
                                </button>
                                {!asking.request_id ? (
                                    <button
                                        type="button"
                                        onClick={sendRequest}
                                        disabled={sending}
                                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-md bg-violet-600 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50"
                                    >
                                        <Send className="h-3.5 w-3.5" /> {sending ? "Sending…" : "Send transfer request"}
                                    </button>
                                ) : null}
                            </div>
                        </div>
                    ) : dealer ? (
                        <div className="rounded-md border border-gray-200 bg-gray-50 p-3 text-sm">
                            <div className="flex items-center justify-between gap-2">
                                <div className="min-w-0">
                                    <div className="truncate font-medium text-gray-900">{dealer.name}</div>
                                    <div className="text-xs text-gray-500">
                                        {dealer.kind === "account" ? "Dealer account" : dealer.kind === "lead" ? "My lead" : "Unowned lead in your territory — will be claimed to you"}
                                    </div>
                                </div>
                                <button type="button" onClick={() => setDealer(null)} className="text-xs font-medium text-brand-sky hover:underline">
                                    Change
                                </button>
                            </div>
                            {card ? (
                                <div className="mt-2 border-t border-gray-200 pt-2 text-xs text-gray-700">
                                    <div className="font-medium text-gray-800">Last visit</div>
                                    <div>
                                        {card.last_visit_date ?? "–"}
                                        {card.visit_outcome ? ` · ${card.visit_outcome.replace(/_/g, " ")}` : ""}
                                        {card.last_purpose ? ` · ${PURPOSE_LABEL[card.last_purpose]}` : ""}
                                    </div>
                                    {card.remarks ? <div className="mt-0.5 line-clamp-2 text-gray-600">{card.remarks}</div> : null}
                                    {card.pending_count > 0 ? <div className="mt-0.5 text-amber-700">{card.pending_count} planned stop(s) not visited before</div> : null}
                                </div>
                            ) : null}
                        </div>
                    ) : (
                        <div>
                            <label className="block text-sm">
                                <span className="text-gray-700">Dealer</span>
                                <span className="m-findbox mt-1 flex items-center gap-2 rounded-md border border-gray-300 px-3">
                                    <Search className="h-4 w-4 text-gray-400" />
                                    <input
                                        autoFocus
                                        value={q}
                                        onChange={(e) => setQ(e.target.value)}
                                        placeholder="Shop name, dealer name or phone"
                                        className="min-h-[44px] w-full border-0 text-sm outline-none"
                                    />
                                </span>
                            </label>
                            {searching ? <p className="mt-2 text-xs text-gray-500">Searching…</p> : null}
                            {!hits && q.trim().length < 2 && suggestable.length > 0 ? (
                                <>
                                    <Suggested
                                        title={`Suggested for ${date ? shortDate(date) : "this day"}`}
                                        rows={suggestable.filter((x) => x.date === date)}
                                        onPick={pickSuggestion}
                                    />
                                    <Suggested title="Other suggestions this week" rows={suggestable.filter((x) => x.date !== date)} onPick={pickSuggestion} />
                                </>
                            ) : null}
                            {hits ? (
                                <>
                                    <Group title="My dealers" rows={hits.accounts} />
                                    <Group title="My leads" rows={hits.leads} />
                                    <Group title="Unowned in my territory" rows={hits.unowned} note="adding claims the lead to you" />
                                    <Group title="Owned by someone else" rows={hits.others ?? []} note="ask for a transfer — add after approval" />
                                    {hits.accounts.length + hits.leads.length + hits.unowned.length + (hits.others?.length ?? 0) === 0 ? (
                                        <p className="mt-2 text-sm text-gray-600">
                                            Nothing matches.{" "}
                                            <Link href={`${NEW_LEAD_HREF}?shop_name=${encodeURIComponent(q.trim())}`} className="font-medium text-brand-sky hover:underline">
                                                Create a new lead
                                            </Link>{" "}
                                            and add it after.
                                        </p>
                                    ) : null}
                                </>
                            ) : null}
                        </div>
                    )}

                    <div>
                        <div className="text-sm text-gray-700">Purpose</div>
                        <div className="mt-1 flex flex-wrap gap-1.5">
                            {PJP_PURPOSES.map((p) => (
                                <button
                                    key={p}
                                    type="button"
                                    onClick={() => setPurpose(p)}
                                    className={`min-h-[36px] rounded-full border px-3 py-1 text-sm ${purpose === p ? "border-brand-sky bg-sky-50 text-sky-900" : "border-gray-300 text-gray-700 hover:bg-gray-50"}`}
                                >
                                    {PURPOSE_LABEL[p]}
                                </button>
                            ))}
                        </div>
                    </div>

                    <label className="block text-sm">
                        <span className="text-gray-700">Remark {purpose === "other" ? <span className="text-rose-600">(required for Other)</span> : <span className="text-gray-400">(optional)</span>}</span>
                        <textarea value={remark} onChange={(e) => setRemark(e.target.value)} rows={2} maxLength={500} className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm" />
                    </label>

                    <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                        {dup ? (
                            <button type="button" onClick={() => save(true)} disabled={saving} className="min-h-[44px] rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-800">
                                Add anyway
                            </button>
                        ) : null}
                        <button
                            type="button"
                            onClick={() => save(false)}
                            disabled={!canSave}
                            className="min-h-[44px] rounded-md bg-brand-sky px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
                        >
                            {saving ? "Saving…" : dealer?.kind === "unowned_lead" ? "Claim + add stop" : "Add stop"}
                        </button>
                    </div>
                </div>
            )}
        </Sheet>
    );
}

const SUGGESTION_KIND_LABEL: Record<Suggestion["kind"], string> = {
    pending: "Not visited last week",
    due: "Visit booked",
    next: "Next visit due",
    stale: "Not seen 30+ days",
};

/** System suggestions under the empty search box: tap one and it becomes the dealer. */
function Suggested({ title, rows, onPick }: { title: string; rows: Suggestion[]; onPick: (x: Suggestion) => void }) {
    if (rows.length === 0) return null;
    return (
        <div className="mt-3">
            <div className="text-xs font-semibold uppercase tracking-wide text-sky-800">{title}</div>
            <ul className="mt-1 divide-y divide-sky-100 rounded-md border border-sky-200 bg-sky-50/50">
                {rows.slice(0, 8).map((x, i) => (
                    <li key={`${x.account_id ?? x.dealer_lead_id}:${i}`}>
                        <button type="button" onClick={() => onPick(x)} className="flex min-h-[44px] w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-sky-100/70">
                            <span className="min-w-0">
                                <span className="block truncate text-sm font-medium text-gray-900">{x.dealer_name}</span>
                                <span className="block text-xs text-gray-600">
                                    {SUGGESTION_KIND_LABEL[x.kind]}
                                    {x.purpose ? ` · ${PURPOSE_LABEL[x.purpose]}` : ""} · {x.note}
                                </span>
                            </span>
                            <span className="shrink-0 text-xs font-medium text-sky-800">Use</span>
                        </button>
                    </li>
                ))}
            </ul>
        </div>
    );
}
