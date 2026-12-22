/**
 * Dealers credited to Trontek's sales executives: a manager's own team, or all
 * for management. View only (22 Dec 2026): iTarang's Sales Head verifies and
 * approves them, and tags the executive as the dealer's owner.
 */
import { requireRole } from "@/lib/auth-utils";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";
import { dealerStageWords } from "@/lib/trontek/dealerList";
import { trontekDealerRows } from "@/lib/trontek/dealers";
import { trontekScopeFor } from "@/lib/trontek/scope";

export const dynamic = "force-dynamic";
export const metadata = { title: "Trontek dealers" };

const day = (v: Date | null) =>
  v ? v.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }) : "—";

const TONE: Record<string, string> = {
  approved: "bg-emerald-50 text-emerald-700",
  rejected: "bg-rose-50 text-rose-700",
  correction_requested: "bg-amber-50 text-amber-800",
};

export default async function TrontekDealersPage() {
  const user = await requireRole([...TRONTEK_PAGE_ROLES]);
  const scope = await trontekScopeFor(user);
  const rows = scope ? await trontekDealerRows(scope) : [];
  const approved = rows.filter((r) => r.stage === "approved").length;

  return (
    <main className="mx-auto max-w-6xl p-6">
      <h1 className="text-2xl font-bold text-slate-900">Dealers</h1>
      <p className="mt-1 text-sm text-slate-500">
        Dealers your sales executives brought in. iTarang verifies and approves them; you can follow their progress here.
      </p>

      {!scope ? (
        <p className="mt-6 rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
          Your login is not linked to a Trontek team yet. Please ask iTarang to check it.
        </p>
      ) : rows.length === 0 ? (
        <p className="mt-6 rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">No dealer has been sent in yet.</p>
      ) : (
        <>
          <p className="mt-4 text-sm text-slate-600">
            {rows.length} dealer{rows.length === 1 ? "" : "s"} · {approved} approved
          </p>
          <div className="mt-3 overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table className="min-w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3">Dealer</th>
                  <th className="px-4 py-3">Salesperson</th>
                  <th className="px-4 py-3">Sent in</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Approved</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">{r.company}</div>
                      <div className="text-xs text-slate-500">{[r.dealerCode, r.city].filter(Boolean).join(" · ") || "—"}</div>
                    </td>
                    <td className="px-4 py-3 text-slate-700">{r.salesperson ?? "—"}</td>
                    <td className="px-4 py-3 text-slate-700">{day(r.sentIn)}</td>
                    <td className="px-4 py-3">
                      <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${TONE[r.stage] ?? "bg-slate-100 text-slate-700"}`}>
                        {dealerStageWords(r.stage)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-slate-700">{day(r.approvedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </main>
  );
}
