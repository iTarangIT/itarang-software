"use client";

// Building blocks of the ASM phone layout: top bar, sheet, chips, cards, rows.
// Looks only — no data and no rules live here.

import { createContext, useContext, useEffect, useLayoutEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ArrowLeft, ChevronRight, MessageCircle, Navigation, Phone, X, type LucideIcon } from "lucide-react";
import { CallNowButton } from "@/components/leads/call-now-button";
import { readNavStack } from "@/lib/nav/backTarget";
import { directionsHref, whatsappHref } from "@/lib/leads/whatsappHref";

export type Tone = "gray" | "rose" | "amber" | "sky" | "em" | "vio" | "teal";

export const cx = (...c: Array<string | false | null | undefined>) => c.filter(Boolean).join(" ");

// ── Top bar ──────────────────────────────────────────────────────────────
/** The shell owns the bar; a page fills it through <MTop>. */
export const MShellContext = createContext<{ topNode: HTMLElement | null; setCustomTop: (on: boolean) => void }>({
    topNode: null,
    setCustomTop: () => undefined,
});

export function MBackButton({ fallback = "/asm" }: { fallback?: string }) {
    const router = useRouter();
    return (
        <button
            type="button"
            className="m-ib"
            aria-label="Back"
            // Opened straight from a link (WhatsApp, email): there is nothing to go back to.
            onClick={() => (readNavStack().length > 1 ? router.back() : router.push(fallback))}
        >
            <ArrowLeft />
        </button>
    );
}

export function MBar({ title, sub, back, right }: { title: ReactNode; sub?: ReactNode; back?: string | false; right?: ReactNode }) {
    return (
        <div className={cx("m-bar", back && "bk")}>
            {back ? <MBackButton fallback={back} /> : null}
            <h1>
                <span>{title}</span>
                {sub ? <small>{sub}</small> : null}
            </h1>
            {right}
        </div>
    );
}

/** Replaces the shell's default bar for this page; `children` go below the title (day strip …). */
export function MTop({ children, ...bar }: { title: ReactNode; sub?: ReactNode; back?: string | false; right?: ReactNode; children?: ReactNode }) {
    const { topNode, setCustomTop } = useContext(MShellContext);
    useLayoutEffect(() => {
        setCustomTop(true);
        return () => setCustomTop(false);
    }, [setCustomTop]);
    if (!topNode) return null;
    return createPortal(
        <>
            <MBar {...bar} />
            {children}
        </>,
        topNode,
    );
}

/** Buttons that stay under the thumb. Pages with one are listed in the shell's NO_TABS. */
export function MFooter({ children }: { children: ReactNode }) {
    return <div className="m-foot">{children}</div>;
}

// ── Sheet ────────────────────────────────────────────────────────────────
export function MSheet({
    open = true,
    onClose,
    title,
    sub,
    full,
    footer,
    closeOnBackdrop = true,
    children,
}: {
    open?: boolean;
    onClose: () => void;
    title: ReactNode;
    sub?: ReactNode;
    full?: boolean;
    footer?: ReactNode;
    closeOnBackdrop?: boolean;
    children: ReactNode;
}) {
    const ref = useRef<HTMLDivElement>(null);
    const close = useRef(onClose);
    useEffect(() => {
        close.current = onClose;
    });
    useEffect(() => {
        if (!open) return;
        const back = document.activeElement as HTMLElement | null;
        ref.current?.focus({ preventScroll: true });
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") close.current();
        };
        document.body.style.overflow = "hidden";
        window.addEventListener("keydown", onKey);
        return () => {
            document.body.style.overflow = "";
            window.removeEventListener("keydown", onKey);
            back?.focus?.({ preventScroll: true });
        };
    }, [open]);
    // A link inside the sheet moves to another page: do not leave the sheet over it.
    const pathname = usePathname();
    const openedOn = useRef(pathname);
    useEffect(() => {
        if (!open) openedOn.current = pathname;
        else if (openedOn.current !== pathname) {
            openedOn.current = pathname;
            close.current();
        }
    }, [open, pathname]);
    if (!open || typeof document === "undefined") return null;
    return createPortal(
        <div>
            <div className="m-dim" onClick={closeOnBackdrop ? onClose : undefined} aria-hidden />
            <div ref={ref} tabIndex={-1} className={cx("m-sheet outline-none", full && "full")} role="dialog" aria-modal="true" aria-label={typeof title === "string" ? title : undefined}>
                <header>
                    <h2>
                        {title}
                        {sub ? <small>{sub}</small> : null}
                    </h2>
                    <button type="button" className="m-ib" aria-label="Close" onClick={onClose}>
                        <X />
                    </button>
                </header>
                <div className="m-sb">{children}</div>
                {footer ? <footer>{footer}</footer> : null}
            </div>
        </div>,
        document.body,
    );
}

// ── Small pieces ─────────────────────────────────────────────────────────
export const Chip = ({ tone = "gray", children }: { tone?: Tone; children: ReactNode }) => <span className={cx("m-c", tone !== "gray" && tone)}>{children}</span>;

export function IconButton({ icon: Icon, label, count, ...rest }: { icon: LucideIcon; label: string; count?: number } & ButtonHTMLAttributes<HTMLButtonElement>) {
    return (
        <button type="button" className="m-ib" aria-label={count ? `${label}, ${count} new` : label} {...rest}>
            <Icon />
            {count ? <b>{count > 99 ? "99+" : count}</b> : null}
        </button>
    );
}

export function IconLink({ icon: Icon, label, href, count }: { icon: LucideIcon; label: string; href: string; count?: number }) {
    return (
        <Link href={href} className="m-ib" aria-label={count ? `${label}, ${count} new` : label}>
            <Icon />
            {count ? <b>{count > 99 ? "99+" : count}</b> : null}
        </Link>
    );
}

export function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: ReadonlyArray<readonly [T, ReactNode]>; onChange: (v: T) => void; label: string }) {
    return (
        <div className="m-seg" role="group" aria-label={label}>
            {options.map(([v, l]) => (
                <button key={v} type="button" aria-pressed={v === value} className={v === value ? "on" : ""} onClick={() => onChange(v)}>
                    {l}
                </button>
            ))}
        </div>
    );
}

export function FilterChip({ on, count, children, ...rest }: { on?: boolean; count?: number | null } & ButtonHTMLAttributes<HTMLButtonElement>) {
    return (
        <button type="button" className={cx("m-fc", on && "on")} aria-pressed={on} {...rest}>
            {children}
            {count != null ? <b>{count}</b> : null}
        </button>
    );
}

export function Row({ icon: Icon, tone, title, sub, href, onClick, right, disabled }: { icon?: LucideIcon; tone?: Tone; title: ReactNode; sub?: ReactNode; href?: string; onClick?: () => void; right?: ReactNode; disabled?: boolean }) {
    const inner = (
        <>
            {Icon ? (
                <span className={cx("m-sqi", tone)}>
                    <Icon />
                </span>
            ) : null}
            <span className="tx">
                {title}
                {sub ? <small>{sub}</small> : null}
            </span>
            {right}
            <ChevronRight className="go" />
        </>
    );
    return href ? (
        <Link href={href} onClick={onClick}>
            {inner}
        </Link>
    ) : (
        <button type="button" onClick={onClick} disabled={disabled} className={disabled ? "opacity-50" : undefined}>
            {inner}
        </button>
    );
}

/** The dated square on the left of a visit card. */
export function DateBlock({ iso, tone, label, icon: Icon }: { iso?: string | null; tone?: "late" | "now" | "ok"; label?: string; icon?: LucideIcon }) {
    const t = iso ? new Date(`${iso.slice(0, 10)}T00:00:00Z`) : null;
    const ok = t && !Number.isNaN(t.getTime());
    return (
        <span className={cx("m-dt", tone)}>
            {ok ? (
                <>
                    <b>{t.getUTCDate()}</b>
                    {label ?? t.toLocaleDateString("en-IN", { month: "short", timeZone: "UTC" })}
                </>
            ) : Icon ? (
                <Icon className="h-6 w-6" />
            ) : (
                "—"
            )}
        </span>
    );
}

export function KV({ rows }: { rows: Array<[ReactNode, ReactNode]> }) {
    const shown = rows.filter(([, v]) => v !== null && v !== undefined && v !== "");
    return (
        <dl className="m-kv">
            {shown.map(([k, v], i) => (
                <div key={i} className="contents">
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                </div>
            ))}
        </dl>
    );
}

export const Loading = ({ rows = 3 }: { rows?: number }) => (
    <div role="status" aria-label="Loading">
        {Array.from({ length: rows }, (_, i) => (
            <div key={i} className="m-k mb-3.5 h-28 animate-pulse !bg-[#e6edf2] !shadow-none" />
        ))}
    </div>
);

export const ErrorNote = ({ children }: { children: ReactNode }) => (
    <p className="m-note rose" role="alert">
        {children}
    </p>
);

export function MPager({ page, totalPages, total, onPage, busy }: { page: number; totalPages: number; total: number; onPage: (p: number) => void; busy?: boolean }) {
    if (totalPages <= 1) return null;
    const go = (p: number) => {
        onPage(p);
        window.scrollTo({ top: 0 });
    };
    return (
        <div>
            <div className="m-bs">
                <button type="button" className="m-b" disabled={page <= 1 || busy} onClick={() => go(page - 1)}>
                    Previous
                </button>
                <button type="button" className="m-b" disabled={page >= totalPages || busy} onClick={() => go(page + 1)}>
                    Next
                </button>
            </div>
            <p className="m-mu mt-2 text-center">
                Page {page} of {totalPages} · {total.toLocaleString("en-IN")} in all
            </p>
        </div>
    );
}

// ── Call, WhatsApp, directions ───────────────────────────────────────────
/** Calls stay on NeoDove (recorded and tracked): this opens the same "Call now" pop-up as the desktop. */
export function CallIcon({ leadId, name, disabled, small, onQueued }: { leadId: string; name: string; disabled?: boolean; small?: boolean; onQueued?: () => void }) {
    return (
        <CallNowButton
            leadId={leadId}
            leadName={name}
            disabled={disabled}
            onQueued={onQueued}
            trigger={(open) => (
                <button type="button" className={cx("m-b sq", small && "s")} aria-label="Call now" disabled={disabled} onClick={open}>
                    <Phone />
                </button>
            )}
        />
    );
}

export function WhatsAppIcon({ phone, small }: { phone: string | null | undefined; small?: boolean }) {
    const href = phone ? whatsappHref(phone) : null;
    return href ? (
        <a href={href} target="_blank" rel="noreferrer" className={cx("m-b sq", small && "s")} aria-label="WhatsApp">
            <MessageCircle />
        </a>
    ) : null;
}

export function DirectionsIcon({ parts, small }: { parts: Array<string | null | undefined>; small?: boolean }) {
    const href = directionsHref(...parts);
    return href ? (
        <a href={href} target="_blank" rel="noreferrer" className={cx("m-b sq", small && "s")} aria-label="Directions">
            <Navigation />
        </a>
    ) : null;
}

export const initials = (name: string | null | undefined) =>
    (name ?? "")
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((w) => w[0]?.toUpperCase())
        .join("") || "?";
