"use client";

// The frame of the ASM phone layout: navy top bar, page, five-tab bar with the
// "+" for quick actions. Replaces the sidebar and header (LayoutWrapper).

import "./asm-mobile.css";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { CalendarCheck, CalendarPlus, FileText, Hash, LayoutGrid, MapPin, MapPinned, Phone, Plus, Store, UserPlus } from "lucide-react";
import { MBar, MSheet, MShellContext, Row } from "./kit";
import { PickShopSheet, type PickPurpose } from "./PickShopSheet";
import { HeaderTools } from "./HeaderTools";

type Page = { re: RegExp; title: string; sub?: string; back?: string };

/** First match wins. `back` is where Back goes when the page was opened straight from a link. */
const PAGES: Page[] = [
    { re: /^\/asm$/, title: "My visits" },
    { re: /^\/asm\/menu$/, title: "More" },
    { re: /^\/asm\/search$/, title: "Search", back: "/asm" },
    { re: /^\/asm\/notifications$/, title: "Notifications", back: "/asm" },
    { re: /^\/asm\/pjp$/, title: "PJP" },
    { re: /^\/asm\/lead\//, title: "Lead", back: "/asm" },
    { re: /^\/asm\/performance/, title: "My performance", back: "/asm/menu" },
    { re: /^\/asm\/incentives/, title: "My incentives", sub: "For achieving monthly targets", back: "/asm/menu" },
    { re: /^\/asm\/ecofy-leads\/./, title: "Ecofy lead", back: "/asm/ecofy-leads" },
    { re: /^\/asm\/ecofy-leads/, title: "Ecofy leads", sub: "Solar and storage", back: "/asm/menu" },
    { re: /^\/asm\/ecofy-calculator/, title: "Calculator", sub: "Quick estimate, not stored", back: "/asm/menu" },
    { re: /^\/asm\/ecofy-epc-agents/, title: "EPC agents", back: "/asm/menu" },
    { re: /^\/my-dealers$/, title: "My dealers" },
    { re: /^\/my-dealers\//, title: "Dealer", back: "/my-dealers" },
    { re: /^\/visits\/capture/, title: "Log visit", back: "/asm" },
    { re: /^\/leads\/team\/pjp\/summary/, title: "Team PJP", back: "/asm/menu" },
    { re: /^\/leads\/team\/pjp/, title: "PJP changes", back: "/asm/menu" },
    { re: /^\/leads\/team\/visits/, title: "Team visits", back: "/asm/menu" },
    { re: /^\/leads\/team/, title: "Team leads", sub: "Newest action first", back: "/asm/menu" },
    { re: /^\/leads\/transfer-requests/, title: "Transfer requests", back: "/asm/menu" },
    { re: /^\/leads\/post-sanction-docs/, title: "Post-sanction docs", sub: "Installation photos and invoices", back: "/asm/menu" },
    { re: /^\/leads\/new/, title: "New lead", back: "/asm" },
    { re: /^\/admin\/reports/, title: "Data downloads", sub: "Your own rows only", back: "/asm/menu" },
    { re: /^\/settings\/whatsapp-link/, title: "Link WhatsApp", back: "/asm/menu" },
    { re: /^\/profile/, title: "Profile", back: "/asm/menu" },
];
const OTHER: Page = { re: /./, title: "iTarang CRM", back: "/asm" };

/** Pages with their own buttons at the bottom (MFooter), or a long form. */
const NO_TABS = [/^\/asm\/lead\/./, /^\/my-dealers\/./, /^\/visits\/capture/, /^\/dealer-onboarding/, /^\/leads\/new/];

const TABS = [
    { href: "/asm", label: "Visits", icon: MapPinned, on: (p: string) => p === "/asm" || p.startsWith("/asm/lead") },
    { href: "/asm/pjp", label: "PJP", icon: CalendarCheck, on: (p: string) => p === "/asm/pjp" },
    { href: "/my-dealers", label: "Dealers", icon: Store, on: (p: string) => p.startsWith("/my-dealers") },
    { href: "/asm/menu", label: "More", icon: LayoutGrid, on: () => false },
] as const;

export function AsmMobileShell({ children }: { children: ReactNode }) {
    const pathname = usePathname() ?? "";
    const router = useRouter();
    const [topNode, setTopNode] = useState<HTMLElement | null>(null);
    const [customTop, setCustomTop] = useState(false);
    const [quick, setQuick] = useState(false);
    const [pick, setPick] = useState<PickPurpose | null>(null);
    const ctx = useMemo(() => ({ topNode, setCustomTop }), [topNode]);

    // Pop-ups are drawn on <body>, outside this tree: the class reaches them from <html>.
    useEffect(() => {
        document.documentElement.classList.add("asm-m");
        return () => document.documentElement.classList.remove("asm-m");
    }, []);

    const page = PAGES.find((p) => p.re.test(pathname)) ?? OTHER;
    const tabs = !NO_TABS.some((re) => re.test(pathname));
    const active = TABS.find((t) => t.on(pathname))?.href ?? "/asm/menu";

    const closeQuick = useCallback(() => setQuick(false), []);
    const go = (href: string) => {
        setQuick(false);
        // Already on that page: no second copy of it behind the Back button.
        if (href.split("?")[0] === pathname) router.replace(href);
        else router.push(href);
    };
    const choose = (p: PickPurpose) => {
        setQuick(false);
        setPick(p);
    };

    const tab = (t: (typeof TABS)[number]) => (
        <Link key={t.href} href={t.href} className={active === t.href ? "on" : ""} aria-current={active === t.href ? "page" : undefined}>
            <t.icon />
            {t.label}
        </Link>
    );

    return (
        <MShellContext.Provider value={ctx}>
            <div className="asm-m m-shell">
                <header className="m-top">
                    {customTop ? null : <MBar title={page.title} sub={page.sub} back={page.back ?? false} right={page.back ? undefined : <HeaderTools />} />}
                    <div ref={setTopNode} />
                </header>
                <main className="m-main m-legacy">{children}</main>
                {tabs ? (
                    <nav className="m-tabs" aria-label="Main">
                        {TABS.slice(0, 2).map(tab)}
                        <button type="button" className="plus" aria-label="Quick actions" onClick={() => setQuick(true)}>
                            <span>
                                <Plus />
                            </span>
                        </button>
                        {TABS.slice(2).map(tab)}
                    </nav>
                ) : null}
                <MSheet open={quick} onClose={closeQuick} title="What do you want to do?">
                    <div className="m-lst flat">
                        <Row icon={MapPin} tone="sky" title="Check in at a shop" sub="Photo and live location" onClick={() => choose("checkin")} />
                        <Row icon={UserPlus} tone="em" title="New lead" sub="A dealer you just met" onClick={() => go("/asm?do=newlead")} />
                        <Row icon={CalendarPlus} tone="vio" title="Add a PJP stop" sub="Today or later this week" onClick={() => go("/asm/pjp?add=1")} />
                        <Row icon={Phone} tone="amber" title="Log a call or WhatsApp" onClick={() => choose("activity")} />
                        <Row icon={FileText} tone="teal" title="Make a quote" onClick={() => choose("quote")} />
                        <Row icon={Hash} title="Claim a lead by number" onClick={() => go("/asm?do=claim")} />
                    </div>
                </MSheet>
                {pick ? <PickShopSheet purpose={pick} onClose={() => setPick(null)} /> : null}
            </div>
        </MShellContext.Provider>
    );
}

