"use client";

import { useEffect, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useAsmMobile } from "./useAsmMobile";

/** A page that exists for the phone layout; a laptop goes to My visits. */
export function PhoneOnly({ children }: { children: ReactNode }) {
    const phone = useAsmMobile();
    const router = useRouter();
    useEffect(() => {
        if (!phone) router.replace("/asm");
    }, [phone, router]);
    return phone ? <div>{children}</div> : null;
}
