/**
 * Other Finance — shared bits for the API routes: who is calling, and the
 * error → response mapping (OfError / InsufficientFundsError keep their status
 * through withErrorHandler; a missing E-404 table answers 503 not_configured).
 */
import { NextResponse } from "next/server";
import { inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { dealers } from "@/lib/db/schema";
import { requireRole } from "@/lib/auth-utils";
import { resolveDealerCode } from "@/lib/auth/requireLeadAccess";
import { TRONTEK_KYC_VIEW_ONLY, trontekKycViewOnly } from "@/lib/trontek/leads";
import { OfError, forbidden, isMissingTable } from "./errors";
import { requirePlan } from "./files";
import { InsufficientFundsError } from "./wallet";

export const OF_ADMIN_ROLES = ["admin", "sales_head", "ceo"] as const;

export interface DealerCaller {
  user: { id: string; name: string | null; role: string; dealer_id: string | null; email?: string | null };
  dealerCode: string;
}

/** A dealer login and the dealer code it acts under. */
export async function dealerCaller(): Promise<DealerCaller> {
  const user = await requireRole(["dealer"]);
  const dealerCode = await resolveDealerCode({ id: user.id, role: user.role, dealer_id: user.dealer_id ?? null });
  if (!dealerCode) throw new OfError("Your login is not linked to a dealer. Please contact iTarang.", 403, "no_dealer");
  return { user: { id: user.id, name: user.name ?? null, role: user.role, dealer_id: user.dealer_id ?? null, email: user.email }, dealerCode };
}

export async function adminCaller() {
  const user = await requireRole([...OF_ADMIN_ROLES]);
  return { id: user.id, name: user.name ?? null, role: user.role, email: user.email };
}

/** adminCaller for a step that CHANGES one file: iTarang staff only view a Trontek customer's (E-410). */
export async function adminCallerForFile(planId: string) {
  const user = await adminCaller();
  const plan = await requirePlan(planId);
  if (await trontekKycViewOnly(user.role, plan.lead_id)) throw forbidden(TRONTEK_KYC_VIEW_ONLY);
  return user;
}

export function ok(data: unknown, status = 200) {
  return NextResponse.json({ success: true, data, timestamp: new Date().toISOString() }, { status });
}

export function fail(message: string, status = 400, code = "bad_request", extra?: Record<string, unknown>) {
  return NextResponse.json({ success: false, error: { message, code, ...(extra ?? {}) }, timestamp: new Date().toISOString() }, { status });
}

/** Wrap a handler so Other Finance errors answer with their own status + code. */
export function ofRoute<A extends unknown[]>(handler: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      return await handler(...args);
    } catch (err) {
      if (err instanceof OfError) return fail(err.message, err.status, err.code, err.extra);
      if (err instanceof InsufficientFundsError) return fail(err.message, 402, "insufficient_funds", { balance: err.balance, needed: err.needed });
      if (isMissingTable(err)) return fail("Other/Self Finance is not set up on this database yet (migration E-404).", 503, "not_configured");
      const e = err as { status?: number; message?: string; digest?: string };
      if (typeof e?.digest === "string" && e.digest.startsWith("NEXT_REDIRECT")) throw err;
      if (typeof e?.status === "number" && e.status >= 400 && e.status < 600) return fail(e.message || "Request failed", e.status, "error");
      console.error("[other-finance/api]", err);
      return fail("Something went wrong. Please try again.", 500, "internal");
    }
  };
}

export async function readJson<T = Record<string, unknown>>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    return {} as T;
  }
}

/** dealer code → company / owner names, for Admin rows. */
export async function dealerNames(codes: string[]): Promise<Map<string, { company: string | null; owner: string | null; phone: string | null }>> {
  const uniq = [...new Set(codes.filter(Boolean))];
  if (uniq.length === 0) return new Map();
  const rows = await db
    .select({ dealer_id: dealers.dealer_id, company_name: dealers.company_name, owner_name: dealers.owner_name, owner_phone: dealers.owner_phone })
    .from(dealers)
    .where(inArray(dealers.dealer_id, uniq));
  const out = new Map<string, { company: string | null; owner: string | null; phone: string | null }>();
  for (const r of rows) if (r.dealer_id) out.set(r.dealer_id, { company: r.company_name, owner: r.owner_name, phone: r.owner_phone });
  return out;
}

export const num = (v: unknown, fallback = NaN): number => {
  const x = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(x) ? x : fallback;
};
