"use client";

// E-404 — KYC review › "Other Finance" tab. Dealer-managed instalment files:
// iTarang verifies (documents + credit report) and decides; the dealer lends.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ExternalLink, FileSearch, Landmark, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { api, CreditChip, dmy, Empty, Skeleton, StatusChip, Tile, WalletChip } from "@/components/other-finance/admin-ui";

export interface OfAdminRow {
  id: string;
  file_no: string;
  lead_id: string;
  dealer_code: string;
  dealer_name: string;
  dealer_owner: string | null;
  /** E-410 — a Trontek dealer's customer. */
  trontek?: boolean;
  /** Trontek reviews this customer; this user may only look. */
  view_only?: boolean;
  status: string;
  status_label: string;
  channel: string;
  customer: string;
  phone: string | null;
  city: string | null;
  battery: string | null;
  credit_score: number | null;
  credit_report_status: string | null;
  decision: string | null;
  condition_text: string | null;
  wallet_balance: number;
  waiting_hours: number;
  created_at: string;
  results_ready_at: string | null;
  progress: { paid_count: number; total_count: number; outstanding: number; overdue_count: number } | null;
}

type Counts = { open: number; needs_decision: number; waiting_wallet: number; report_pending: number };

const TABS: Array<{ id: "open" | "decided" | "all"; label: string }> = [
  { id: "open", label: "Open" },
  { id: "decided", label: "Decided" },
  { id: "all", label: "All" },
];

export function OfFilesTable({ rows, showDealer = true, onOpen }: { rows: OfAdminRow[]; showDealer?: boolean; onOpen?: (r: OfAdminRow) => void }) {
  const router = useRouter();
  const open = (r: OfAdminRow) => (onOpen ? onOpen(r) : router.push(`/admin/kyc-review/${r.lead_id}`));
  return (
    <div className="overflow-x-auto rounded-[20px] border border-gray-100 bg-white shadow-sm">
      <table className="min-w-full text-sm">
        <thead>
          <tr className="border-b border-gray-100 text-left text-[10px] font-bold uppercase tracking-wide text-gray-500">
            {showDealer && <th className="px-4 py-3">Dealer</th>}
            <th className="px-4 py-3">Customer</th>
            <th className="px-4 py-3">File</th>
            <th className="px-4 py-3">Submitted</th>
            <th className="px-4 py-3">Credit report</th>
            <th className="px-4 py-3">Wallet</th>
            <th className="px-4 py-3">Status</th>
            <th className="px-4 py-3 text-right">Actions</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const late = r.status === "needs_decision" && r.waiting_hours > 24;
            return (
              <tr key={r.id} onClick={() => open(r)} className="cursor-pointer border-b border-gray-50 last:border-0 hover:bg-blue-50/40">
                {showDealer && (
                  <td className="px-4 py-3">
                    <p className="font-bold text-gray-900">{r.dealer_name}{r.trontek && <span className="ml-2 rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">Trontek</span>}</p>
                    <p className="text-[11px] text-gray-400">{r.dealer_code}</p>
                  </td>
                )}
                <td className="px-4 py-3">
                  <p className="font-bold text-gray-900">{r.customer}</p>
                  <p className="text-[11px] text-gray-400">{r.phone ?? "—"}{r.city ? ` · ${r.city}` : ""}</p>
                </td>
                <td className="px-4 py-3">
                  <p className="font-mono text-xs font-bold text-gray-700">{r.file_no}</p>
                  <p className="text-[11px] text-gray-400">{r.channel === "whatsapp" ? "WhatsApp" : "Web"}{r.battery ? ` · ${r.battery}` : ""}</p>
                </td>
                <td className="px-4 py-3">
                  <p className="text-gray-700">{dmy(r.created_at)}</p>
                  <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold ${late ? "bg-red-50 text-red-700" : "bg-gray-100 text-gray-500"}`}>{r.waiting_hours} h</span>
                </td>
                <td className="px-4 py-3">
                  <CreditChip status={r.credit_report_status} score={r.credit_score} />
                </td>
                <td className="px-4 py-3">
                  <WalletChip balance={r.wallet_balance} />
                </td>
                <td className="px-4 py-3">
                  <StatusChip status={r.status} />
                  {r.progress && r.status === "active" && (
                    <p className="mt-1 text-[10px] text-gray-400">
                      {r.progress.paid_count}/{r.progress.total_count} paid{r.progress.overdue_count ? ` · ${r.progress.overdue_count} overdue` : ""}
                    </p>
                  )}
                </td>
                <td className="px-4 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                  <div className="flex items-center justify-end gap-2">
                    <Link href={`/admin/kyc-review/${r.lead_id}`} className="inline-flex items-center gap-1 rounded-lg border border-gray-200 px-2.5 py-1 text-xs font-bold text-gray-700 hover:bg-gray-50">
                      <ExternalLink className="h-3.5 w-3.5" /> {r.view_only ? "View" : "Open"}
                    </Link>
                    {r.status === "needs_decision" && !r.view_only && (
                      <Link href={`/admin/kyc-review/${r.lead_id}#other-finance`} className="rounded-lg bg-[#0047AB] px-2.5 py-1 text-xs font-bold text-white hover:bg-[#003a8c]">
                        Decide
                      </Link>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default function OtherFinanceTab() {
  const [tab, setTab] = useState<"open" | "decided" | "all">("open");
  const [rows, setRows] = useState<OfAdminRow[] | null>(null);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [notSetUp, setNotSetUp] = useState(false);

  const load = useCallback(async () => {
    setRows(null);
    const r = await api<{ files: OfAdminRow[]; counts: Counts }>(`/api/admin/other-finance/files?status=${tab}`);
    if (!r.ok) {
      if (r.status === 503) setNotSetUp(true);
      else toast.error(r.message);
      setRows([]);
      return;
    }
    setRows(r.data.files);
    setCounts(r.data.counts);
  }, [tab]);
  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Tile label="Open files" value={counts?.open ?? "—"} tone="blue" />
        <Tile label="Needs decision" value={counts?.needs_decision ?? "—"} tone="violet" />
        <Tile label="Waiting for recharge" value={counts?.waiting_wallet ?? "—"} tone="amber" />
        <Tile label="Credit report pending" value={counts?.report_pending ?? "—"} tone="gray" />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {TABS.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} className={`rounded-full px-4 py-1.5 text-xs font-bold ${tab === t.id ? "bg-[#0047AB] text-white" : "bg-white text-gray-600 border border-gray-200 hover:bg-gray-50"}`}>
            {t.label}
          </button>
        ))}
        <div className="flex-1" />
        <Link href="/admin/other-finance" className="inline-flex items-center gap-1.5 rounded-xl border border-gray-200 bg-white px-3 py-1.5 text-xs font-bold text-gray-700 hover:bg-gray-50">
          <Landmark className="h-3.5 w-3.5" /> Dealer wallets
        </Link>
        <button onClick={() => void load()} className="inline-flex items-center gap-1.5 rounded-xl border border-gray-200 bg-white px-3 py-1.5 text-xs font-bold text-gray-700 hover:bg-gray-50">
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      {notSetUp ? (
        <Empty title="Other/Self Finance is not set up on this database" hint="Migration E-404 has not been applied here." icon={<FileSearch className="h-12 w-12" />} />
      ) : rows === null ? (
        <Skeleton rows={6} />
      ) : rows.length === 0 ? (
        <Empty title={tab === "open" ? "No open Other/Self Finance files" : "Nothing here yet"} hint="Files appear once a dealer's customer completes consent on an Other/Self Finance lead." icon={<FileSearch className="h-12 w-12" />} />
      ) : (
        <OfFilesTable rows={rows} />
      )}
    </div>
  );
}
