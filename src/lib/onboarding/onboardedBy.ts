/**
 * Who onboarded a dealer on WhatsApp (22 Dec 2026): the salesperson number the
 * chat came from (dealer_onboarding_applications.onboarding_operator_id). Shown
 * at dealer validation until the Sales Head picks the salesperson, so a Trontek
 * executive's dealer says whose it is. `userId` is the number's CRM user — for a
 * Trontek executive their login-less users row — so the Sales Head can pick them.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { hasTrontekWhatsapp } from "@/lib/trontek/tables";

export type OnboardedBy = {
  name: string;
  mobile: string;
  /** users.id behind the number, when it has one that may be picked as salesperson. */
  userId: string | null;
  /** Set when the number belongs to a Trontek sales executive. */
  trontek: { code: string | null; manager: string | null } | null;
};

const rowsOf = <T,>(r: unknown): T[] => (Array.isArray(r) ? r : ((r as { rows?: T[] }).rows ?? [])) as T[];

export async function onboardedByMany(operatorIds: Array<string | null | undefined>): Promise<Map<string, OnboardedBy>> {
  const ids = [...new Set(operatorIds.filter((x): x is string => !!x))];
  const out = new Map<string, OnboardedBy>();
  if (!ids.length) return out;
  const list = sql.join(ids.map((id) => sql`${id}`), sql`, `);
  const trontek = await hasTrontekWhatsapp();
  const rows = rowsOf<{
    id: string; name: string; mobile: string; user_id: string | null;
    user_ok: boolean | null; code: string | null; manager: string | null; is_trontek: boolean; executive_id: string | null;
  }>(
    await db.execute(
      trontek
        ? sql`SELECT o.id::text AS id, o.display_name AS name, o.wa_phone AS mobile, o.user_id::text AS user_id,
                     (u.is_active AND LOWER(u.role) IN ('inside_sales_rep','asm','sales_head','trontek_executive')) AS user_ok,
                     m.code, mgr.full_name AS manager, (m.id IS NOT NULL) AS is_trontek,
                     CASE WHEN m.kind = 'executive' AND m.is_active THEN m.id::text END AS executive_id
                FROM whatsapp_operators o
                LEFT JOIN users u ON u.id = o.user_id
                LEFT JOIN partner_operators po ON po.operator_id = o.id
                LEFT JOIN partner_members m ON m.id = po.member_id
                LEFT JOIN partner_member_managers pmm ON pmm.executive_id = m.id AND pmm.effective_to IS NULL
                LEFT JOIN partner_members mgr ON mgr.id = pmm.manager_id
               WHERE o.id::text IN (${list})`
        : sql`SELECT o.id::text AS id, o.display_name AS name, o.wa_phone AS mobile, o.user_id::text AS user_id,
                     (u.is_active AND LOWER(u.role) IN ('inside_sales_rep','asm','sales_head')) AS user_ok,
                     NULL::text AS code, NULL::text AS manager, false AS is_trontek, NULL::text AS executive_id
                FROM whatsapp_operators o
                LEFT JOIN users u ON u.id = o.user_id
               WHERE o.id::text IN (${list})`,
    ),
  );
  for (const r of rows) {
    out.set(r.id, {
      name: r.name,
      mobile: r.mobile,
      // A Trontek executive is pickable by their own id even before their users row exists.
      userId: r.executive_id ?? (r.user_ok ? r.user_id : null),
      trontek: r.is_trontek ? { code: r.code, manager: r.manager } : null,
    });
  }
  return out;
}

/** "Trontek executive · TRN-RS01 · Manager: Asha" — the second line under the name. */
export function onboardedByWords(o: OnboardedBy): string {
  if (!o.trontek) return "WhatsApp salesperson";
  return ["Trontek executive", o.trontek.code, o.trontek.manager ? `Manager: ${o.trontek.manager}` : null]
    .filter(Boolean)
    .join(" · ");
}
