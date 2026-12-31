"use client";

/**
 * The left column of the lead detail page, now tabbed: Touchpoint History (what
 * a human did) and AI Call History (what the dialer did).
 *
 * Extracted so BOTH detail views get the tab from one place — AsmLeadDetailView
 * already imports TouchpointHistoryPane and LeadDetailRightPane out of this
 * folder rather than owning copies, and the same reasoning applies here.
 */
import { useState } from "react";

import { FilterChip } from "@/components/asm-mobile/kit";
import { useAsmMobile } from "@/components/asm-mobile/useAsmMobile";
import { Tabs } from "@/components/ui/tabs";
import type { TabItem } from "@/components/ui/tabs";
import type { LeadDetailBundle } from "@/lib/inside-sales/types";
import { showsInActivity } from "@/lib/lifecycle/touchpointTypes";

import { LeadTrackingPanel } from "@/components/leads/lead-tracking-panel";
import { LeadDocumentsPanel } from "@/components/leads/lead-documents-panel";

import { AiCallHistoryPane } from "./AiCallHistoryPane";
import { CallHistoryPane } from "./CallHistoryPane";
import { TouchpointHistoryPane } from "./TouchpointHistoryPane";

type Tab = "touchpoints" | "phone" | "calls" | "tracking" | "documents";

export function LeadActivityPanes({
    leadId,
    bundle,
    canExportHistory,
}: {
    leadId: string;
    bundle: LeadDetailBundle;
    /** canExportLeadHistory() for the viewer — hides the history export otherwise (ID 58). */
    canExportHistory: boolean;
}) {
    const phone = useAsmMobile();
    const [tab, setTab] = useState<Tab>("touchpoints");
    // ID 249: Re-inquiry lines show on Lead tracking only (display filter).
    const activity = bundle.touchpoints.filter((t) => showsInActivity(t.touchpoint_type));

    const tabs: TabItem[] = [
        {
            value: "touchpoints",
            label: "Activity",
            count: activity.length,
        },
        // NeoDove task (26 Nov): every human call — CRM and NeoDove — with time and status.
        // No count here: the page holds the latest 100 touchpoints only; the tab's header shows the full count.
        { value: "phone", label: "Calls" },
        { value: "calls", label: "AI calls" },
        // E-295 — the journey (who held it, for how long, what they did) and
        // its CSV. The rep / ASM is on their own lead here, so the endpoint's
        // own-only scope passes.
        { value: "tracking", label: "Lead tracking" },
        // E-311 — documents filed on the lead + its visit photos.
        { value: "documents", label: "Documents & photos" },
    ];

    const pane = tab === "touchpoints" ? (
        <TouchpointHistoryPane
            leadId={leadId}
            touchpoints={activity}
            statusHistory={bundle.status_history}
            limitEvents={bundle.limit_events ?? []}
            canExport={canExportHistory}
        />
    ) : tab === "phone" ? (
        <CallHistoryPane leadId={leadId} />
    ) : tab === "calls" ? (
        <AiCallHistoryPane leadId={leadId} />
    ) : tab === "tracking" ? (
        <div className="overflow-y-auto border-r border-gray-100 bg-white">
            <LeadTrackingPanel leadId={leadId} canDownload />
        </div>
    ) : (
        <div className="overflow-y-auto border-r border-gray-100 bg-white">
            <LeadDocumentsPanel leadId={leadId} />
        </div>
    );

    if (phone) {
        return (
            <div className="grid gap-3">
                <div className="m-hs" role="group" aria-label="History">
                    {tabs.map((t) => (
                        <FilterChip key={t.value} on={t.value === tab} count={t.count ?? null} onClick={() => setTab(t.value as Tab)}>
                            {t.label}
                        </FilterChip>
                    ))}
                </div>
                <div className="m-k m-embed">{pane}</div>
            </div>
        );
    }

    return (
        <div className="flex min-h-0 flex-col border-r border-gray-100 bg-white">
            <div className="shrink-0 px-6 pt-3">
                <Tabs
                    tabs={tabs}
                    value={tab}
                    onValueChange={(v) => setTab(v as Tab)}
                />
            </div>
            {/* grid (not block) so the single child stretches to full height —
                both panes own their own overflow-y-auto and need a bounded box
                to scroll inside. */}
            <div className="grid min-h-0 flex-1 overflow-hidden">
                {pane}
            </div>
        </div>
    );
}
