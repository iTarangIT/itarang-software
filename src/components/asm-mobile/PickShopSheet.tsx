"use client";

// "Which shop?" for the quick actions: today's PJP stops first, then a search
// over the ASM's own dealers and leads (GET /api/pjp/dealers, as Add stop uses).

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { MapPin, Search, Store } from "lucide-react";
import { toast } from "sonner";
import { api, type DealerHit, type StopRow } from "@/app/(dashboard)/asm/pjp/_components/pjpClient";
import { useDebounce } from "@/lib/useDebounce";
import { MSheet, Row } from "./kit";
import { useTodayPlan } from "./useTodayPlan";

export type PickPurpose = "checkin" | "activity" | "quote";

const TITLE: Record<PickPurpose, string> = { checkin: "Check in at a shop", activity: "Log a call or WhatsApp", quote: "Make a quote" };

export function PickShopSheet({ purpose, onClose }: { purpose: PickPurpose; onClose: () => void }) {
    const router = useRouter();
    const [q, setQ] = useState("");
    const term = useDebounce(q.trim(), 300);
    const { planned } = useTodayPlan();
    const hits = useQuery({
        queryKey: ["asm-m-pick-shop", term],
        queryFn: () => api<{ accounts: DealerHit[]; leads: DealerHit[] }>(`/api/pjp/dealers?q=${encodeURIComponent(term)}`),
        enabled: term.length >= 2,
        retry: false,
    });

    const go = (href: string) => {
        onClose();
        router.push(href);
    };
    const open = (kind: "account" | "lead", id: string) => {
        const e = encodeURIComponent(id);
        if (purpose === "checkin") go(kind === "lead" ? `/visits/capture?lead=${e}` : `/visits/capture?account=${e}`);
        else if (kind === "account") go(`/my-dealers/${e}`);
        else go(`/asm/lead/${e}?do=${purpose === "quote" ? "commercials" : "touchpoint"}`);
    };
    const checkin = async (s: StopRow) => {
        try {
            go((await api<{ url: string }>(`/api/pjp/checkin-url?stop=${s.id}`)).url);
        } catch (e) {
            toast.error((e as Error).message);
        }
    };

    // An activity is logged on a lead; a dealer has quotes and visits only.
    const accounts = purpose === "activity" ? [] : (hits.data?.accounts ?? []);
    const leads = hits.data?.leads ?? [];
    return (
        <MSheet onClose={onClose} title={TITLE[purpose]} full>
            <div className="grid gap-4">
                <div className="m-srch">
                    <Search />
                    <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Shop, dealer or phone" aria-label="Search your dealers and leads" />
                </div>
                {purpose === "checkin" && term.length < 2 && planned.length > 0 ? (
                    <>
                        <h3 className="m-h3">On today&apos;s plan</h3>
                        <div className="m-lst flat">
                            {planned.map((s) => (
                                <Row key={s.id} icon={MapPin} tone="sky" title={s.dealer_name ?? "Dealer"} sub={s.remark} onClick={() => void checkin(s)} />
                            ))}
                        </div>
                    </>
                ) : null}
                {term.length < 2 ? <p className="m-mu">Type two letters or digits to search your {purpose === "activity" ? "leads" : "dealers and leads"}.</p> : null}
                {hits.isFetching ? <p className="m-mu" role="status">Searching…</p> : null}
                {hits.error ? <p className="m-note rose" role="alert">{(hits.error as Error).message}</p> : null}
                {hits.data && accounts.length + leads.length === 0 ? <p className="m-mu">No dealer or lead of yours matches.</p> : null}
                {leads.length > 0 ? <h3 className="m-h3">My leads</h3> : null}
                {leads.length > 0 ? (
                    <div className="m-lst flat">
                        {leads.map((h) => (
                            <Row key={h.id} icon={Store} tone="sky" title={h.name} sub={[h.city, h.phone].filter(Boolean).join(" · ")} onClick={() => open("lead", h.id)} />
                        ))}
                    </div>
                ) : null}
                {accounts.length > 0 ? <h3 className="m-h3">My dealers</h3> : null}
                {accounts.length > 0 ? (
                    <div className="m-lst flat">
                        {accounts.map((h) => (
                            <Row key={h.id} icon={Store} tone="em" title={h.name} sub={[h.city, h.phone].filter(Boolean).join(" · ")} onClick={() => open("account", h.id)} />
                        ))}
                    </div>
                ) : null}
            </div>
        </MSheet>
    );
}
