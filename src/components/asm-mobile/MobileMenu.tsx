"use client";

// "More": the sidebar's items for an ASM, grouped. Trontek sales executives get
// their own set, by the same rule as the sidebar (trontekAsmMenu).

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowRightLeft, Calculator, ChevronRight, Download, FileCheck, Gift, HardHat, History, Lock, LogOut, MessageCircle, Sun, TrendingUp, Users } from "lucide-react";
import { useAuth } from "@/components/auth/AuthProvider";
import { useUIStore } from "@/store/uiStore";
import { Chip, Row, initials } from "./kit";

export function signOut() {
    window.location.href = "/api/auth/logout";
}

export function MobileMenu() {
    const { user } = useAuth();
    const changePassword = useUIStore((s) => s.openChangePassword);
    const trontek = user?.trontek_executive === true;
    const ecofy = useQuery<{ open: number; followUpsDue: number } | null>({
        queryKey: ["asm-m-ecofy-counts"],
        enabled: Boolean(user) && !trontek,
        retry: false,
        queryFn: async () => {
            const r = await fetch("/api/ecofy/counts", { cache: "no-store" });
            return r.ok ? ((await r.json())?.data ?? null) : null;
        },
    });
    const e = ecofy.data;
    return (
        <div className="grid gap-3.5">
            <Link href="/profile" className="m-k" style={{ display: "flex", gap: 13, alignItems: "center" }}>
                <span className="m-av" aria-hidden>{initials(user?.name)}</span>
                <span className="min-w-0 flex-1">
                    <span className="m-nm block">{user?.name ?? "My profile"}</span>
                    <span className="m-mu block">{trontek ? "Sales executive, Trontek" : "Area Sales Manager"}</span>
                </span>
                <ChevronRight className="h-5 w-5 text-[#71808d]" />
            </Link>
            <h2 className="m-h3">My work</h2>
            <div className="m-lst">
                <Row icon={TrendingUp} tone="sky" title="My performance" href="/asm/performance" />
                {trontek ? <Row icon={Gift} tone="em" title="My incentives" href="/asm/incentives" /> : null}
                {trontek ? null : (
                    <Row icon={Sun} tone="amber" title="Ecofy leads" href="/asm/ecofy-leads" right={e?.followUpsDue ? <Chip tone="amber">{e.followUpsDue} due</Chip> : e?.open ? <Chip>{e.open} open</Chip> : undefined} />
                )}
                {trontek ? null : <Row icon={Calculator} tone="amber" title="Ecofy calculator" href="/asm/ecofy-calculator" />}
                {trontek ? null : <Row icon={HardHat} tone="amber" title="EPC agents" href="/asm/ecofy-epc-agents" />}
                <Row icon={FileCheck} tone="teal" title="Post-sanction docs" href="/leads/post-sanction-docs" />
            </div>
            <h2 className="m-h3">Team</h2>
            <div className="m-lst">
                <Row icon={Users} tone="sky" title="Team leads, visits and PJP" href="/leads/team" />
                <Row icon={History} title="PJP tracking" href="/leads/team/pjp" />
                <Row icon={ArrowRightLeft} tone="vio" title="Transfer requests" href="/leads/transfer-requests" />
            </div>
            <h2 className="m-h3">Settings</h2>
            <div className="m-lst">
                <Row icon={MessageCircle} tone="em" title="Link WhatsApp" href="/settings/whatsapp-link" />
                <Row icon={Download} title="Data downloads" href="/admin/reports" />
                <Row icon={Lock} title="Change password" onClick={changePassword} />
                <Row icon={LogOut} tone="rose" title="Log out" onClick={signOut} />
            </div>
        </div>
    );
}
