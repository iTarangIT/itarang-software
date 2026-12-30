/** Pure rules for a PAN that comes on a DigiLocker link (30 Dec 2026). */
import { DIGILOCKER_READ_MS, STALE_RUN_MS } from "@/lib/other-finance/check-rules";

export const VIA_DIGILOCKER = "decentro_digilocker";

/**
 * Take the co-borrower's PAN from their DigiLocker session now? Only once the
 * Aadhaar is in, on a link that asked for the PAN, while DigiLocker still answers
 * (1 hour after consent), and once per consent.
 */
export function coBorrowerPanDue(
  session: Record<string, unknown>,
  pan: { status: string | null; api_provider: string | null; admin_action: string | null; updated_at: Date | string } | null,
  now: Date,
): boolean {
  if (session.with_pan !== true || typeof session.consent_given_at !== "string") return false;
  if (!session.aadhaarData || Object.keys(session.aadhaarData as object).length === 0) return false;
  const consent = new Date(session.consent_given_at).getTime();
  if (!(now.getTime() - consent < DIGILOCKER_READ_MS)) return false;
  if (!pan) return true;
  if (pan.status === "success" || pan.admin_action) return false;
  const at = new Date(pan.updated_at).getTime();
  if (pan.status === "in_progress") return now.getTime() - at >= STALE_RUN_MS;
  const answered = pan.status === "failed" || (pan.status === "pending" && pan.api_provider === VIA_DIGILOCKER);
  return !(answered && at > consent);
}

/** A PAN / Aadhaar date of birth in the form the match table compares ("01 Jan 1990"); unknown forms stay as they are. */
export function matchTableDob(value: string): string {
  const v = value.trim();
  const dmy = v.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  const iso = dmy ? `${dmy[3]}-${dmy[2]}-${dmy[1]}` : v.match(/^\d{4}-\d{2}-\d{2}$/) ? v : null;
  if (!iso) return value;
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
}
