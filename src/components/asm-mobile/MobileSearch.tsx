"use client";

// Full-screen search on the phone: same endpoint and same recent searches as
// the desktop pop-up (GlobalSearchOverlay).

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search, Store } from "lucide-react";
import { loadRecents, saveRecent, type SearchItem, type SearchResponse } from "@/components/search/GlobalSearchOverlay";
import { useDebounce } from "@/lib/useDebounce";
import { FilterChip, Row } from "./kit";

export function MobileSearch() {
    const [q, setQ] = useState("");
    const [recents, setRecents] = useState<string[]>([]);
    const term = useDebounce(q.trim(), 250);
    useEffect(() => setRecents(loadRecents()), []);
    const res = useQuery({
        queryKey: ["asm-m-search", term],
        enabled: term.length >= 2,
        retry: false,
        queryFn: async () => {
            const r = await fetch(`/api/search/global?q=${encodeURIComponent(term)}`, { credentials: "include" });
            const json = (await r.json()) as SearchResponse;
            if (!r.ok || !json?.success) throw new Error("Search failed. Please try again.");
            return json.data;
        },
    });
    const d = term.length >= 2 ? res.data : undefined;
    const groups: Array<[string, SearchItem[]]> = d
        ? ([
              ["Leads", d.leads],
              ["Loans", d.loans],
              ["Inventory", d.inventory],
              ["Deployed assets", d.assets],
              ["Service tickets", d.services],
              ["Campaigns", d.campaigns],
          ] as Array<[string, SearchItem[]]>).filter(([, items]) => items?.length)
        : [];
    return (
        <div className="grid gap-3.5">
            <div className="m-srch">
                <Search />
                <input type="search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, phone, lead ID…" aria-label="Search" />
            </div>
            {term.length >= 2 && res.isFetching && !d ? <p className="m-mu" role="status">Searching…</p> : null}
            {res.error ? <p className="m-note rose" role="alert">{(res.error as Error).message}</p> : null}
            {d && groups.length === 0 ? <p className="m-empty">Nothing found for “{term}”.</p> : null}
            {groups.map(([title, items]) => (
                <section key={title} className="grid gap-2">
                    <h2 className="m-h3">{title}</h2>
                    <div className="m-lst">
                        {items.map((i) => (
                            <Row key={i.id} icon={Store} tone="sky" title={i.label} sub={i.subLabel} href={i.href} onClick={() => saveRecent(term)} />
                        ))}
                    </div>
                </section>
            ))}
            {term.length < 2 && recents.length > 0 ? (
                <>
                    <h2 className="m-h3">Recent searches</h2>
                    <div className="flex flex-wrap gap-2">
                        {recents.map((r) => (
                            <FilterChip key={r} onClick={() => setQ(r)}>
                                {r}
                            </FilterChip>
                        ))}
                    </div>
                </>
            ) : null}
        </div>
    );
}
