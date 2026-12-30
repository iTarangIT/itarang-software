"use client";

import { XCircle } from "lucide-react";
import { canMarkUnownedLeadLost } from "@/lib/leads/access";

/**
 * ID 233: a lead with no owner (test rows, broken imports) can be closed by
 * Admin, Sales Head or CEO; the server checks the same. Sits in the action bar
 * next to Claim lead / Reassign. Renders nothing when the rule does not allow it.
 */
export function UnownedMarkLostButton({
    lead,
    viewerRole,
    onClick,
    compact = false,
}: {
    lead: { current_owner_id?: string | null; lead_status?: string | null };
    viewerRole: string;
    onClick: () => void;
    /** The smaller size, for a bar whose other buttons are small. */
    compact?: boolean;
}) {
    if (lead.current_owner_id || !canMarkUnownedLeadLost(viewerRole)) return null;
    if (["Lost", "Won", "Converted"].includes(lead.lead_status ?? "")) return null;
    const size = compact ? "gap-1.5 px-3 py-1.5 text-xs" : "gap-2 px-4 py-2 text-sm";
    return (
        <button
            type="button"
            onClick={onClick}
            className={`inline-flex items-center rounded-md border border-rose-300 bg-white font-semibold text-rose-700 shadow-sm transition hover:bg-rose-50 ${size}`}
        >
            <XCircle className={compact ? "h-3.5 w-3.5" : "h-4 w-4"} />
            Mark Lost
        </button>
    );
}
