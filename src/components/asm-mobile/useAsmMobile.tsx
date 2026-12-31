"use client";

// The phone layout for the ASM login (design: docs/asm-mobile-redesign.html).
//
// ONE SWITCH for the whole app: useAsmMobile() is true only for an ASM on a
// phone. Every other role, and an ASM on a laptop or tablet, gets false and
// so exactly the screens they had. Pages keep their own queries, rules and
// API calls and only pick a different layout when this is true.
//
// The server guesses "phone" from the User-Agent so the first paint is already
// the phone layout; the browser then corrects it from the real width.

import { createContext, useCallback, useContext, useMemo, useSyncExternalStore, type ReactNode } from "react";

export const PHONE_MAX_WIDTH = 767;
/** A phone turned sideways keeps the phone layout (and what was typed in it). */
const PHONE_LANDSCAPE_MAX_WIDTH = 960;

type Ctx = { isAsm: boolean; phoneUa: boolean };
const AsmMobileContext = createContext<Ctx>({ isAsm: false, phoneUa: false });

export function AsmMobileProvider({ isAsm, phoneUa, children }: Ctx & { children: ReactNode }) {
    const value = useMemo(() => ({ isAsm, phoneUa }), [isAsm, phoneUa]);
    return <AsmMobileContext.Provider value={value}>{children}</AsmMobileContext.Provider>;
}

function useMaxWidth(px: number, onServer: boolean): boolean {
    const query = `(max-width: ${px}px)`;
    const subscribe = useCallback(
        (cb: () => void) => {
            const m = window.matchMedia(query);
            m.addEventListener("change", cb);
            return () => m.removeEventListener("change", cb);
        },
        [query],
    );
    return useSyncExternalStore(
        subscribe,
        () => window.matchMedia(query).matches,
        () => onServer,
    );
}

export function useAsmMobile(): boolean {
    const { isAsm, phoneUa } = useContext(AsmMobileContext);
    const narrow = useMaxWidth(phoneUa ? PHONE_LANDSCAPE_MAX_WIDTH : PHONE_MAX_WIDTH, phoneUa);
    return isAsm && narrow;
}

/** For server pages: `desktop` everywhere, `mobile` for an ASM on a phone. */
export function AsmMobileSwitch({ mobile, desktop = null }: { mobile?: ReactNode; desktop?: ReactNode }) {
    return <>{useAsmMobile() ? (mobile ?? null) : desktop}</>;
}
