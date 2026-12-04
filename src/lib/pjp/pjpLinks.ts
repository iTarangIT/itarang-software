/** Where PJP sends the ASM to log a verified visit (the existing GPS + photo capture page). */
import { PJP_PAGE } from "./pjpRules";

export function checkinPath(stop: { account_id: string | null; dealer_lead_id: string | null }): string {
    const q = stop.account_id ? `account=${encodeURIComponent(stop.account_id)}` : `lead=${encodeURIComponent(stop.dealer_lead_id ?? "")}`;
    return `/visits/capture?${q}&next=${encodeURIComponent(PJP_PAGE)}`;
}
