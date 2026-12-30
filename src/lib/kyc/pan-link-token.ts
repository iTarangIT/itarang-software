/**
 * The signed links of the PAN-through-DigiLocker flow. The customer's link and
 * the address Decentro answers to are signed as different kinds: holding the
 * link must never let anybody post a PAN result.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type PanLinkApplicant = "primary" | "co_borrower";
export type PanLinkKind = "open" | "callback";
export interface PanLinkToken {
  leadId: string;
  applicant: PanLinkApplicant;
  expiresAt: Date;
}

function secret(): string {
  const s = process.env.PAN_LINK_TOKEN_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXTAUTH_SECRET;
  if (!s) throw new Error("No signing secret for PAN links. Set PAN_LINK_TOKEN_SECRET.");
  return s;
}

const sign = (payload: string) => createHmac("sha256", secret()).update(payload, "utf8").digest("hex").slice(0, 32);

export function mintPanLinkToken(kind: PanLinkKind, t: PanLinkToken): string {
  const payload = `pan1:${kind}:${t.applicant}:${Math.floor(t.expiresAt.getTime() / 1000)}:${t.leadId}`;
  return `${Buffer.from(payload, "utf8").toString("base64url")}.${sign(payload)}`;
}

/** Null when the token is not ours, is of the other kind, or is too old. */
export function readPanLinkToken(kind: PanLinkKind, token: string | null | undefined, now = new Date()): PanLinkToken | null {
  if (!token || token.length > 400) return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const payload = Buffer.from(token.slice(0, dot), "base64url").toString("utf8");
  const m = /^pan1:(open|callback):(primary|co_borrower):(\d{1,12}):(.+)$/.exec(payload);
  if (!m || m[1] !== kind) return null;
  const given = Buffer.from(token.slice(dot + 1), "utf8");
  const expected = Buffer.from(sign(payload), "utf8");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const expiresAt = new Date(Number(m[3]) * 1000);
  return expiresAt > now ? { applicant: m[2] as PanLinkApplicant, leadId: m[4], expiresAt } : null;
}
