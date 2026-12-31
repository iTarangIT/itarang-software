/**
 * /asm/incentives — a Trontek sales executive's own incentives (22 Dec 2026).
 * What they were given for their monthly targets, with the voucher code or link.
 * The slab-based earnings and their history show only while AUTO_INCENTIVES is on.
 * Only their own rows: the executive id is their users.id.
 */
import Link from "next/link";

import { requireRole } from "@/lib/auth-utils";
import { AUTO_INCENTIVES, inr, totalsOf } from "@/lib/trontek/incentiveRules";
import { executiveLedger, slabsReady, syncEarned } from "@/lib/trontek/incentives";
import { isExecutiveUser } from "@/lib/trontek/executiveUser";
import { hasTrontekTables } from "@/lib/trontek/tables";
import { monthLabel, myTargetRewards } from "@/lib/trontek/targetReport";
import VoucherText from "../../trontek/incentives/VoucherText";

export const dynamic = "force-dynamic";
export const metadata = { title: "My incentives" };

const KIND_LABEL: Record<string, string> = { earned: "Earned", released: "Voucher sent", adjustment: "Adjustment" };
const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

export default async function MyIncentivesPage() {
  const user = await requireRole(["asm"]);
  const mine = (await hasTrontekTables()) && (await isExecutiveUser(user.id));

  if (!mine) {
    return (
      <main className="mx-auto max-w-3xl p-6">
        <h1 className="m-hide text-2xl font-bold text-slate-900">My incentives</h1>
        <p className="mt-4 rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-600">
          Incentives here are for Trontek sales executives. Your login is not one.
        </p>
      </main>
    );
  }

  await syncEarned();
  const [lines, ready, targetRewards] = await Promise.all([AUTO_INCENTIVES ? executiveLedger(user.id) : [], slabsReady(), myTargetRewards(user.id)]);
  const t = totalsOf(lines.map((l) => ({ kind: l.kind, amount: l.amount })));
  const vouchers = lines.filter((l) => l.kind === "released");
  const cards: Array<[string, number, string]> = [
    ["Earned", t.earned + t.adjustments, "text-slate-900"],
    ["Vouchers sent", t.released, "text-slate-900"],
    ["Still to come", t.pending, t.pending > 0 ? "text-amber-700" : "text-slate-900"],
  ];

  return (
    <main className="mx-auto max-w-4xl space-y-6 p-6">
      <header className="m-hide flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">My incentives</h1>
          <p className="mt-1 text-sm text-slate-500">
            {AUTO_INCENTIVES
              ? "Amazon vouchers you earn for dealers onboarded and activated, and files disbursed. Your vouchers appear here once sent."
              : "What you were given for achieving your monthly targets."}
          </p>
        </div>
        <Link href="/asm" className="shrink-0 text-sm font-semibold text-[#0047AB] hover:underline">Back to my visits</Link>
      </header>

      {AUTO_INCENTIVES && !ready && (
        <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          The incentive rates are not set yet. What you earned will show once they are.
        </p>
      )}

      {AUTO_INCENTIVES && (<section className="grid gap-4 sm:grid-cols-3">
        {cards.map(([label, value, tone]) => (
          <div key={label} className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-sm text-slate-500">{label}</p>
            <p className={`mt-1 text-2xl font-bold tabular-nums ${tone}`}>{inr(value)}</p>
          </div>
        ))}
      </section>)}

      {!AUTO_INCENTIVES && targetRewards.length === 0 && (
        <p className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-500">
          No incentive yet. When you achieve a monthly target and an incentive is given, it shows here.
        </p>
      )}

      {targetRewards.length > 0 && (
        <section>
          <h2 className="text-lg font-semibold text-slate-900">For my monthly targets</h2>
          {AUTO_INCENTIVES && <p className="text-sm text-slate-500">Given in addition to the amounts above.</p>}
          <ul className="m-rewards mt-2 divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
            {targetRewards.map((r) => (
              <li key={r.month} className="flex flex-wrap items-start justify-between gap-3 p-4 text-sm">
                <div>
                  <p className="font-semibold text-slate-900">{inr(r.amount)} · {monthLabel(r.month)}</p>
                  {r.details && <p className="text-slate-500">{r.details}</p>}
                </div>
                <div className="space-y-1 text-right">
                  {r.voucherCode && <div><VoucherText voucher={r.voucherCode} /></div>}
                  {r.voucherLink && <div><VoucherText voucher={r.voucherLink} /></div>}
                  {!r.voucherCode && !r.voucherLink && <span className="text-slate-500">No voucher added yet</span>}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {AUTO_INCENTIVES && (<>
      <section>
        <h2 className="text-lg font-semibold text-slate-900">My vouchers</h2>
        {vouchers.length === 0 ? (
          <p className="mt-2 rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-500">No voucher sent yet.</p>
        ) : (
          <ul className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
            {vouchers.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
                <div>
                  <p className="font-semibold text-slate-900">{inr(v.amount)} · {day(v.at)}</p>
                  {v.what !== v.kind && <p className="text-slate-500">{v.what}</p>}
                </div>
                <div>{v.voucherReference ? <VoucherText voucher={v.voucherReference} /> : <span className="text-slate-500">Sent to you directly</span>}</div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="text-lg font-semibold text-slate-900">History</h2>
        {lines.length === 0 ? (
          <p className="mt-2 rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-500">Nothing yet.</p>
        ) : (
          <div className="mt-2 overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table className="w-full text-sm">
              <thead className="border-b border-slate-200 text-left text-xs text-slate-500">
                <tr>
                  <th className="px-4 py-2 font-semibold">Date</th>
                  <th className="px-4 py-2 font-semibold">Type</th>
                  <th className="px-4 py-2 font-semibold">Details</th>
                  <th className="px-4 py-2 text-right font-semibold">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {lines.map((l) => (
                  <tr key={l.id}>
                    <td className="whitespace-nowrap px-4 py-2 text-slate-600">{day(l.at)}</td>
                    <td className="px-4 py-2 text-slate-700">{KIND_LABEL[l.kind] ?? l.kind}</td>
                    <td className="px-4 py-2 text-slate-700">
                      {/* A voucher's line has no record; its "what" is the note, else just the kind. */}
                      {[l.record, l.what === l.kind ? null : l.what].filter(Boolean).join(" · ") || "—"}
                    </td>
                    <td className={`px-4 py-2 text-right tabular-nums ${l.kind === "released" || l.amount < 0 ? "text-rose-700" : "text-emerald-700"}`}>
                      {l.kind === "released" ? `−${inr(l.amount)}` : l.amount < 0 ? `−${inr(-l.amount)}` : `+${inr(l.amount)}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      </>)}
    </main>
  );
}
