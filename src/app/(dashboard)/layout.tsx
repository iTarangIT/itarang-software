import React from "react";
import { headers } from "next/headers";
import { LayoutWrapper } from "@/components/layout/LayoutWrapper";
import { AsmMobileProvider } from "@/components/asm-mobile/useAsmMobile";
import { enforceAccountGate } from "@/lib/auth/passwordMeta";

// Every dashboard route is auth-gated and renders per-request, per-user data —
// none can be meaningfully static-prerendered. Forcing the whole route group
// dynamic here (rather than reactively, page by page) stops Next.js from
// attempting static generation, which was failing the production build with
// "useSearchParams() should be wrapped in a suspense boundary".
export const dynamic = "force-dynamic";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // A39: a deactivated login goes to the login page; a forced or 90-day-old
  // password to /change-password — every role, every dashboard page.
  const role = await enforceAccountGate();
  // An ASM on a phone gets the phone layout; everyone else the usual one.
  const phoneUa = /Mobi|iPhone|iPod/i.test((await headers()).get("user-agent") ?? "");
  return (
    <AsmMobileProvider isAsm={(role ?? "").toLowerCase() === "asm"} phoneUa={phoneUa}>
      <LayoutWrapper>{children}</LayoutWrapper>
    </AsmMobileProvider>
  );
}