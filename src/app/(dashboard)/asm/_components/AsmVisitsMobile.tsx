"use client";

// My visits on the phone: today's route on top, then the same queue as the
// desktop table as cards. Filters, counts and rows all come from AsmQueueView.

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { CalendarPlus, Check, Eye, MapPin, Search, X } from "lucide-react";
import { CallIcon, DateBlock, DirectionsIcon, ErrorNote, FilterChip, Loading, MPager, MTop, Seg, WhatsAppIcon, cx } from "@/components/asm-mobile/kit";
import { HeaderTools } from "@/components/asm-mobile/HeaderTools";
import { useTodayPlan } from "@/components/asm-mobile/useTodayPlan";
import { IvrTag } from "@/components/leads/ivr-tag";
import { PastLimitChip } from "@/components/leads/past-limit-chip";
import { PURPOSE_LABEL, isPurpose } from "@/lib/pjp/pjpRules";
import { isOpen, type LeadStatus } from "@/lib/lifecycle/transitions";
import { InterestChip } from "@/app/(dashboard)/inside-sales/_components/InterestChip";
import { StatusChip } from "@/app/(dashboard)/inside-sales/_components/StatusChip";
import { api, type StopRow } from "@/app/(dashboard)/asm/pjp/_components/pjpClient";
import type { AsmQueueCounts, AsmQueueResponse, AsmQueueRow, AsmQueueTab } from "@/lib/asm/types";
import { ago } from "./AsmQueueTable";

const GROUP = ["Overdue", "Today", "Upcoming", "No visit planned"];

export function useCheckin() {
    const router = useRouter();
    return async (stop: StopRow) => {
        try {
            router.push((await api<{ url: string }>(`/api/pjp/checkin-url?stop=${stop.id}`)).url);
        } catch (e) {
            toast.error((e as Error).message);
        }
    };
}

function TodayRoute() {
    const { day, stops, planned, done, loading } = useTodayPlan();
    const checkin = useCheckin();
    const next = planned[0];
    const title = new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
    const sub = day?.off ? "Day off" : stops.length ? `${done} of ${stops.length} stops done` : loading ? undefined : "No stops planned today";
    return (
        <>
            <MTop title={title} sub={sub} right={<HeaderTools />} />
            {stops.length > 0 ? (
                <div className="m-hero">
                    <ol className="m-route" aria-label="Today's stops">
                        {stops.map((s, i) => {
                            const ok = s.plan_status === "verified" || s.plan_status === "partial" || s.plan_status === "off_plan";
                            const missed = s.plan_status === "not_visited";
                            return (
                                <li key={s.id} className={ok ? "dn" : missed ? "ms" : s.id === next?.id ? "nx" : ""}>
                                    <i>{ok ? <Check className="h-5 w-5" aria-label="Done" /> : missed ? <X className="h-5 w-5" aria-label="Not visited" /> : i + 1}</i>
                                    {s.dealer_name ?? "Dealer"}
                                </li>
                            );
                        })}
                    </ol>
                    {next ? (
                        <div className="m-next">
                            <p className="m-mu">Next stop{isPurpose(next.purpose) ? ` · ${PURPOSE_LABEL[next.purpose]}` : ""}</p>
                            <p className="m-nm" style={{ fontSize: 19 }}>{next.dealer_name ?? "Dealer"}</p>
                            {next.remark ? <p className="m-mu">{next.remark}</p> : null}
                            <div className="m-bs mt-3">
                                <button type="button" className="m-b pr" onClick={() => void checkin(next)}>
                                    <MapPin /> Check in
                                </button>
                                {next.dealer_lead_id ? <CallIcon leadId={next.dealer_lead_id} name={next.dealer_name ?? "this lead"} /> : null}
                            </div>
                        </div>
                    ) : null}
                </div>
            ) : null}
        </>
    );
}

function LeadCard({ row, closed }: { row: AsmQueueRow; closed: boolean }) {
    const bucket = row.visit_bucket ?? 3;
    const href = `/asm/lead/${encodeURIComponent(row.id)}`;
    const name = row.dealer_name || row.shop_name || "(unnamed dealer)";
    const late = row.visit_overdue_days ?? 0;
    const acted = row.last_action_at ? `${row.last_action ? row.last_action.replace(/_/g, " ") : "Worked"} ${ago(row.last_action_at)}` : row.assigned_at ? `assigned ${ago(String(row.assigned_at))}` : "No action yet";
    const open = row.lead_status ? isOpen(row.lead_status as LeadStatus) : true;
    return (
        <article className="m-k">
            <Link href={href} className="m-lead">
                {bucket < 3 ? (
                    <DateBlock iso={row.next_booking_date} tone={bucket === 0 ? "late" : bucket === 1 ? "now" : undefined} label={bucket === 1 ? "Today" : undefined} />
                ) : (
                    <DateBlock iso={row.actual_visit_date} tone={row.actual_visit_date ? "ok" : undefined} icon={CalendarPlus} />
                )}
                <span>
                    <span className="m-nm block">{name}</span>
                    <span className="m-mu block">
                        {row.city ? `${row.city} · ` : ""}
                        {bucket === 0 ? <b className="m-late">{late} day{late === 1 ? "" : "s"} late</b> : acted}
                    </span>
                    <span className="m-cs mt-2">
                        <InterestChip level={row.interest_level} />
                        <StatusChip status={row.lead_status} />
                        <IvrTag isIvr={row.is_ivr} />
                        {row.past_limit ? <PastLimitChip limits={row.past_limits} /> : null}
                    </span>
                </span>
            </Link>
            {closed ? null : (
                <div className="m-bs">
                    {bucket === 2 ? (
                        <Link href={href} className="m-b s">
                            <Eye /> Open lead
                        </Link>
                    ) : (
                        <Link href={`${href}?do=visit`} className={cx("m-b s", bucket < 2 && "pr")}>
                            {bucket < 2 ? <MapPin /> : <CalendarPlus />}
                            {bucket < 2 ? "Log visit" : "Plan visit"}
                        </Link>
                    )}
                    <CallIcon small leadId={row.id} name={row.shop_name || row.dealer_name || "this lead"} disabled={!open} />
                    <WhatsAppIcon small phone={row.phone} />
                    {bucket < 2 && row.city ? <DirectionsIcon small parts={[row.shop_name || row.dealer_name, row.city]} /> : null}
                </div>
            )}
        </article>
    );
}

export function AsmVisitsMobile(p: {
    notes?: React.ReactNode;
    memberPick?: React.ReactNode;
    member: string;
    tab: AsmQueueTab;
    onTab: (t: AsmQueueTab) => void;
    onHot: () => void;
    counts?: AsmQueueCounts;
    search: string;
    onSearch: (v: string) => void;
    filterButton: React.ReactNode;
    filtered: boolean;
    pastLimitOnly: boolean;
    onPastLimit: () => void;
    finalisedOnly: boolean;
    onFinalised: () => void;
    onClaim?: () => void;
    csv: React.ReactNode;
    data?: AsmQueueResponse;
    loading: boolean;
    fetching: boolean;
    error: string | null;
    page: number;
    pageSize: number;
    onPage: (n: number) => void;
}) {
    // The server lists overdue visits first, so the first page holds them all (or a full page of them).
    const first = useQuery<{ success: true; data: AsmQueueResponse }>({
        queryKey: ["asm-queue", "my_visits", 1, p.member ? `member=${encodeURIComponent(p.member)}` : ""],
        queryFn: async () => {
            const qs = new URLSearchParams({ tab: "my_visits", page: "1", limit: String(p.pageSize), ...(p.member ? { member: p.member } : {}) });
            const res = await fetch(`/api/asm/queue?${qs}`, { cache: "no-store" });
            if (!res.ok) throw new Error("Failed to load queue");
            return res.json();
        },
    });
    const late = first.data?.data.rows.filter((r) => (r.visit_bucket ?? 3) === 0).length;
    const overdue = late === undefined ? "…" : late >= p.pageSize ? `${late}+` : String(late);
    const strip = p.counts?.strip;
    const rows = p.data?.rows ?? [];
    const total = p.data?.total ?? 0;
    const grouped = p.tab === "my_visits";
    const closed = p.tab === "my_closed";
    return (
        <>
            <TodayRoute />
            {p.memberPick}
            <div className="m-stats">
                <button type="button" onClick={() => p.onTab("my_visits")}>
                    <b className={late ? "m-late" : ""}>{overdue}</b>Overdue
                </button>
                <button type="button" onClick={() => p.onTab("today")}>
                    <b>{strip?.visits_today ?? "–"}</b>Today
                </button>
                <button type="button" onClick={p.onHot}>
                    <b>{strip?.hot ?? "–"}</b>Hot
                </button>
                <button type="button" onClick={() => p.onTab("my_visits")}>
                    <b>{strip?.open_leads ?? "–"}</b>Open
                </button>
            </div>
            <Seg
                label="Which leads"
                value={p.tab}
                onChange={p.onTab}
                options={[
                    ["my_visits", "Open leads"],
                    ["today", "Today"],
                    ["my_closed", "Closed"],
                ]}
            />
            <div className="flex gap-2">
                <div className="m-srch">
                    <Search />
                    <input type="search" value={p.search} onChange={(e) => p.onSearch(e.target.value)} placeholder="Dealer, shop or phone" aria-label="Search dealer, shop or phone" />
                </div>
                {p.filterButton}
            </div>
            <div className="m-hs">
                <FilterChip on={p.pastLimitOnly} count={p.counts?.past_limit || null} onClick={p.onPastLimit}>
                    Past a limit
                </FilterChip>
                <FilterChip on={p.finalisedOnly} count={p.counts?.finalised_not_won || null} onClick={p.onFinalised}>
                    Dealer agreed, not Won
                </FilterChip>
                {p.onClaim ? <FilterChip onClick={p.onClaim}>Claim by number</FilterChip> : null}
                {p.csv}
            </div>
            {p.tab === "my_visits" && !p.filtered ? p.notes : null}
            {p.error ? <ErrorNote>{p.error}</ErrorNote> : null}
            {p.loading ? <Loading /> : null}
            {!p.loading && !p.error && rows.length === 0 ? (
                <p className="m-empty">{p.filtered ? "No lead matches this search or filter." : p.tab === "today" ? "No visits booked for today." : closed ? "No leads closed in the last 90 days." : "No open leads."}</p>
            ) : null}
            {rows.map((row, i) => {
                const b = row.visit_bucket ?? 3;
                const starts = grouped && (i === 0 || (rows[i - 1].visit_bucket ?? 3) !== b);
                return (
                    <div key={row.id}>
                        {starts ? (
                            <div className="m-sh !mb-3">
                                <h2 className={cx("m-h3", b === 0 && "m-late")}>{GROUP[b]}</h2>
                            </div>
                        ) : null}
                        <LeadCard row={row} closed={closed} />
                    </div>
                );
            })}
            <MPager page={p.page} totalPages={Math.max(1, Math.ceil(total / p.pageSize))} total={total} onPage={p.onPage} busy={p.fetching} />
        </>
    );
}
