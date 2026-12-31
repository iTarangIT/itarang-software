"use client";

// My dealers on the phone: the desktop table's rows as cards. Filtering and
// counts come from MyDealersView; nothing is fetched here.

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { MapPin } from "lucide-react";
import { OrderClaimBadge, OrderClaimsList } from "@/components/accounts/OrderClaims";
import { Chip, FilterChip, type Tone } from "@/components/asm-mobile/kit";
import { OrderPlacedSheetButton } from "@/components/asm-mobile/OrderSheet";
import { ACCOUNT_BUCKET_LABELS, type AccountBucket } from "@/lib/dealers/accountHealthRules";
import type { DealerHealthRow } from "@/lib/dealers/accountHealth";

type RowT = DealerHealthRow & { scope: "own" | "team" | "other"; can_log_visit: boolean; last_visit_date?: string | null; not_visited_30?: boolean };

export const BUCKET_CHIP: Record<AccountBucket, Tone> = {
    active: "em",
    cooling: "sky",
    orange: "amber",
    red: "rose",
    dormant: "gray",
    not_ordered_yet: "gray",
    never_ordered: "amber",
    closed: "gray",
};
/** The bar is full at 60 days without an invoice. */
const FULL_DAYS = 60;
const PAGE = 30;
const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;

export function MyDealersMobile({
    rows,
    scopes,
    buckets,
    canRecordOrders,
    visitLabel,
}: {
    rows: RowT[];
    scopes: Array<{ key: string; label: string; count: number; on: boolean; onClick: () => void }>;
    buckets: Array<{ key: string; label: string; count: number; on: boolean; onClick: () => void }>;
    canRecordOrders: boolean;
    visitLabel: (d: string) => string;
}) {
    const [shown, setShown] = useState(PAGE);
    const chips = (list: typeof buckets, label: string): ReactNode => (
        <div className="m-hs" role="group" aria-label={label}>
            {list.map((c) => (
                <FilterChip
                    key={c.key}
                    on={c.on}
                    count={c.count}
                    onClick={() => {
                        setShown(PAGE);
                        c.onClick();
                    }}
                >
                    {c.label}
                </FilterChip>
            ))}
        </div>
    );
    return (
        <div className="grid gap-3.5">
            {scopes.length > 0 ? chips(scopes, "Whose dealers") : null}
            {chips(buckets, "Reorder stage")}
            {rows.length === 0 ? <p className="m-empty">No dealers match this filter.</p> : null}
            {rows.slice(0, shown).map((r) => {
                const days = r.days_since_last_order;
                const visit = r.account_id && r.can_log_visit;
                const order = canRecordOrders && r.account_id && r.scope === "own" && r.bucket !== "closed" && !r.order_claim;
                const head = (
                    <>
                        <span className="flex items-start justify-between gap-2">
                            <span className="m-nm">{r.dealer}</span>
                            <span className="shrink-0">
                                <Chip tone={BUCKET_CHIP[r.bucket]}>{ACCOUNT_BUCKET_LABELS[r.bucket].split(" (")[0]}</Chip>
                            </span>
                        </span>
                        <span className="m-mu block">
                            {[r.city, r.gstin_missing ? "GSTIN missing" : null, r.scope !== "own" ? `Owner: ${r.owner_name ?? "none"}` : null].filter(Boolean).join(" · ")}
                        </span>
                        {days != null ? (
                            <>
                                <span className="m-pbar" aria-hidden>
                                    <i style={{ width: `${Math.min(100, (days / FULL_DAYS) * 100)}%`, background: days > 45 ? "#e11d48" : days > 30 ? "#d97706" : "#059669" }} />
                                </span>
                                <span className="flex justify-between gap-2 text-sm">
                                    <b>{days} days since invoice</b>
                                    {r.avg_reorder_days != null ? <span className="m-mu">usual gap {r.avg_reorder_days}</span> : null}
                                </span>
                            </>
                        ) : (
                            <span className="m-mu mt-2 block">
                                No invoice yet{r.days_since_conversion != null ? ` · dealer for ${r.days_since_conversion} days` : ""}
                            </span>
                        )}
                        <span className="m-mu mt-1.5 block">
                            {inr(r.revenue_90d)} in 90 days · <span className={r.not_visited_30 ? "m-late" : undefined}>{r.last_visit_date ? `last visit ${visitLabel(r.last_visit_date)}` : "no visit yet"}</span>
                        </span>
                        {r.closed_reason ? <span className="m-mu block">{r.closed_reason}</span> : null}
                    </>
                );
                return (
                    <article key={r.key} className="m-k">
                        {r.account_id ? (
                            <Link href={`/my-dealers/${encodeURIComponent(r.account_id)}`} className="block">
                                {head}
                            </Link>
                        ) : (
                            head
                        )}
                        {r.order_claim ? <OrderClaimBadge claim={r.order_claim} /> : null}
                        {visit || order ? (
                            <div className="m-bs">
                                {visit ? (
                                    <Link href={`/visits/capture?account=${encodeURIComponent(r.account_id!)}`} className="m-b pr s">
                                        <MapPin /> Log visit
                                    </Link>
                                ) : null}
                                {order ? <OrderPlacedSheetButton small accountId={r.account_id!} name={r.dealer} /> : null}
                            </div>
                        ) : null}
                    </article>
                );
            })}
            {rows.length > shown ? (
                <button type="button" className="m-b fw" onClick={() => setShown((n) => n + PAGE)}>
                    Show more ({rows.length - shown} left)
                </button>
            ) : null}
            {canRecordOrders ? <OrderClaimsList canWithdraw mine title="My orders placed, no invoice yet" /> : null}
        </div>
    );
}
