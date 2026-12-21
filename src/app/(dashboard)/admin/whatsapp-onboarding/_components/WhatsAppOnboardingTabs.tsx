"use client";

import { useCallback, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Tabs } from "@/components/ui/tabs";
import { LiveConversationsView } from "./LiveConversationsView";
import { CustomerLeadsView } from "./CustomerLeadsView";
import { WhatsAppOperatorsView } from "./WhatsAppOperatorsView";
import { MultiDealerNumbersView } from "./MultiDealerNumbersView";
import type { ConversationSummary } from "./types";

const TAB_VALUES = ["live", "leads", "team", "multi"] as const;
type TabValue = (typeof TAB_VALUES)[number];

export function WhatsAppOnboardingTabs({
    viewerRole,
    trontek = false,
}: {
    viewerRole: string;
    /** E-410 — on Trontek's page: links stay inside /trontek, iTarang-only parts are left out. */
    trontek?: boolean;
}) {
    const router = useRouter();
    const searchParams = useSearchParams();
    const [summary, setSummary] = useState<ConversationSummary | null>(null);

    const param = searchParams.get("tab");
    const active: TabValue =
        TAB_VALUES.includes(param as TabValue) && !(trontek && param === "multi")
        ? (param as TabValue)
        : "live";

    const setTab = useCallback(
        (value: string) => {
            const next = new URLSearchParams(searchParams.toString());
            next.set("tab", value);
            router.replace(`?${next.toString()}`, { scroll: false });
        },
        [router, searchParams],
    );

    return (
        <div className="space-y-4">
            <Tabs
                value={active}
                onValueChange={setTab}
                tabs={[
                    {
                        value: "live",
                        label: "Live conversations",
                        count: summary?.total ?? null,
                    },
                    { value: "leads", label: "Customer leads" },
                    { value: "team", label: "Onboarding team" },
                    ...(trontek ? [] : [{ value: "multi", label: "Multiple dealer" }]),
                ]}
            />

            {active === "live" && (
                <LiveConversationsView onSummary={setSummary} trontek={trontek} />
            )}
            {active === "leads" && <CustomerLeadsView trontek={trontek} />}
            {active === "team" && (
                <WhatsAppOperatorsView viewerRole={viewerRole} trontek={trontek} />
            )}
            {active === "multi" && (
                <MultiDealerNumbersView viewerRole={viewerRole} />
            )}
        </div>
    );
}
