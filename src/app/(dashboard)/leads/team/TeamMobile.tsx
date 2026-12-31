"use client";

// Phone pieces shared by the Team pages: the filter button + sheet, and the chip row of pages.

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Download, SlidersHorizontal } from "lucide-react";
import { Chip, FilterChip, Loading, ErrorNote, MSheet } from "@/components/asm-mobile/kit";
import { businessTypeLabel } from "@/lib/leads/businessType";
import { storedSegments } from "@/lib/leads/segments";

export function TeamPagesRow({ pages }: { pages: Array<{ href: string; label: string; on: boolean }> }) {
    const router = useRouter();
    return (
        <nav className="m-hs" aria-label="Team pages">
            {pages.map((p) => (
                <FilterChip key={p.href} on={p.on} onClick={() => (p.on ? undefined : router.push(p.href))}>
                    {p.label}
                </FilterChip>
            ))}
        </nav>
    );
}

/** Filters and download on one line; the fields open in a sheet. Each field applies as it is changed, as on the desktop. */
export function TeamFilterRow({ active, csvHref, onClear, children }: { active: number; csvHref?: string; onClear?: () => void; children: ReactNode }) {
    const [open, setOpen] = useState(false);
    return (
        <div className="m-hs">
            <FilterChip on={active > 0} count={active || null} onClick={() => setOpen(true)}>
                <SlidersHorizontal className="h-4 w-4" /> Filters
            </FilterChip>
            {active > 0 && onClear ? <FilterChip onClick={onClear}>Clear</FilterChip> : null}
            {csvHref ? (
                <a href={csvHref} className="m-fc">
                    <Download className="h-4 w-4" /> CSV
                </a>
            ) : null}
            <MSheet
                open={open}
                onClose={() => setOpen(false)}
                title="Filters"
                footer={
                    <button type="button" className="m-b pr fw" onClick={() => setOpen(false)}>
                        Show results
                    </button>
                }
            >
                <div className="m-form m-fields grid gap-4">{children}</div>
            </MSheet>
        </div>
    );
}

export function TeamCards({ loading, error, count, truncated, empty, children }: { loading: boolean; error: string | null; count: number; truncated?: boolean; empty: string; children: ReactNode }) {
    if (error) return <ErrorNote>{error}</ErrorNote>;
    if (loading && count === 0) return <Loading />;
    if (count === 0) return <p className="m-empty">{empty}</p>;
    return (
        <div className={loading ? "grid gap-3.5 opacity-60" : "grid gap-3.5"} aria-busy={loading}>
            <p className="m-mu">
                {count} {count === 1 ? "row" : "rows"}
                {truncated ? ". Showing the first 500; use the filters or the CSV for the rest." : ""}
            </p>
            {children}
        </div>
    );
}

export function BizChips({ type, segments }: { type: string | null; segments?: unknown }) {
    return (
        <>
            <Chip>{businessTypeLabel(type)}</Chip>
            {storedSegments(segments).map((s) => (
                <Chip key={s} tone="sky">
                    {s}
                </Chip>
            ))}
        </>
    );
}
