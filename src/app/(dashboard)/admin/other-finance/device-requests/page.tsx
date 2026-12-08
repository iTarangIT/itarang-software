"use client";

// E-405 Phase 2 — Sales Head / Admin queue: battery switch-off / switch-on
// requests from dealers (doc §9.4). Approve + notify · Reject · manual ACK.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Check, Clock, Power, PowerOff, RefreshCw, X } from "lucide-react";
import { toast } from "sonner";
import { api, Btn, dmyt, Empty, inputCls, inr, Skeleton, Tile } from "@/components/other-finance/admin-ui";

type Evidence = { overdue_days: number; outstanding: number; oldest_due: { seq: number; due_date: string; remaining: number } | null; last_payment: { amount: number; paid_on: string; mode: string } | null; last_note: string | null; device: { last_seen: string | null; freshness: string; soc_pct: number | null; soh_pct: number | null; location: { lat: number; lng: number } | null; immobiliser: string } | null; access_until: string | null };
type Row = { id: string; plan_id: string; lead_id: string; file_no: string; customer: string; dealer_name: string; dealer_code: string; battery_serial: string | null; device_id: string | null; type: "off" | "on"; reason: string; reason_label: string; note: string | null; evidence: Evidence | null; notice_text: string | null; status: string; status_label: string; expires_at: string; expiry_label: string | null; created_at: string; raised_via: string; decided_at: string | null; decided_by_name: string | null; decision_reason: string | null; notice_sent_at: string | null; notice_channels: { sms: string; whatsapp: string } | null; command_sent_at: string | null; command_ref: string | null; command_adapter: string | null; acked_at: string | null; failed_reason: string | null };
type Data = { tab: string; counts: { pending: number; awaiting_sh: number; done: number; rejected: number }; rows: Row[]; adapter: string };
const TABS = [["pending", "Pending"], ["done", "Done"], ["rejected", "Rejected / expired"]] as const;
const TONE: Record<string, string> = { raised: "bg-amber-50 text-amber-700", approved: "bg-blue-50 text-blue-700", notice_sent: "bg-blue-50 text-blue-700", command_sent: "bg-indigo-50 text-indigo-700", acked: "bg-emerald-50 text-emerald-700", rejected: "bg-rose-50 text-rose-700", failed: "bg-rose-50 text-rose-700", expired: "bg-gray-100 text-gray-600", cancelled: "bg-gray-100 text-gray-600" };

export default function DeviceRequestsQueuePage() {
  const [tab, setTab] = useState<string>("pending");
  const [data, setData] = useState<Data | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [reject, setReject] = useState<{ id: string; reason: string } | null>(null);
  const load = useCallback(async () => {
    const r = await api<Data>(`/api/admin/other-finance/device-requests?tab=${tab}`);
    if (!r.ok) return toast.error(r.message);
    setData(r.data);
  }, [tab]);
  useEffect(() => { const t = setTimeout(() => void load(), 0); return () => clearTimeout(t); }, [load]);

  const decide = async (id: string, approve: boolean, reason?: string) => {
    setBusy(id);
    const r = await api<{ request: Row; status_label: string }>(`/api/admin/other-finance/device-requests/${id}/decision`, { method: "POST", body: JSON.stringify({ approve, reason: reason ?? null }) });
    setBusy(null);
    if (!r.ok) return toast.error(r.message);
    toast.success(approve ? `Approved — ${r.data.status_label}` : "Rejected; the dealer has been told");
    setReject(null);
    void load();
  };
  const ack = async (id: string, ok: boolean) => {
    const message = ok ? null : prompt("What did the device report?") ?? null;
    if (!ok && message === null) return;
    setBusy(id);
    const r = await api(`/api/admin/other-finance/device-requests/${id}/ack`, { method: "POST", body: JSON.stringify({ ok, message }) });
    setBusy(null);
    if (!r.ok) return toast.error(r.message);
    toast.success(ok ? "Marked as done; customer and dealer informed" : "Marked as failed");
    void load();
  };

  return (
    <div className="px-6 md:px-8 py-6 space-y-6 max-w-[1300px]">
      <header className="flex flex-wrap items-start gap-3">
        <div>
          <Link href="/admin/other-finance" className="inline-flex items-center gap-1 text-xs font-semibold text-gray-500 hover:text-gray-800"><ArrowLeft className="h-3.5 w-3.5" /> Other/Self Finance</Link>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-gray-900 flex items-center gap-2"><PowerOff className="h-6 w-6 text-[#0047AB]" /> Battery switch-off / switch-on requests</h1>
          <p className="mt-1 text-sm text-gray-500">Dealers ask; you decide. On approve the customer is told first, then the command goes to the device. Requests expire after 24 h if nobody acts.{data?.adapter === "stub" && <> <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800">Device link: stub — mark done by hand once the device team confirms</span></>}</p>
        </div>
        <div className="ml-auto flex gap-2"><Btn tone="ghost" onClick={() => void load()}><RefreshCw className="h-4 w-4" /> Refresh</Btn><Link href="/sales-head/approvals/nbfc" className="inline-flex items-center gap-1.5 rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm font-bold text-gray-700 hover:bg-gray-50">NBFC immobilisation</Link></div>
      </header>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Tile label="Awaiting your decision" value={data ? data.counts.awaiting_sh : "—"} tone="amber" />
        <Tile label="In progress" value={data ? data.counts.pending - data.counts.awaiting_sh : "—"} tone="blue" hint="notified / command sent" />
        <Tile label="Done" value={data ? data.counts.done : "—"} tone="green" />
        <Tile label="Rejected / expired" value={data ? data.counts.rejected : "—"} tone="gray" />
      </div>

      <div className="flex gap-1 border-b border-gray-200">
        {TABS.map(([k, l]) => <button key={k} onClick={() => setTab(k)} className={`border-b-2 px-4 py-2.5 text-sm font-semibold ${tab === k ? "border-[#0047AB] text-[#0047AB]" : "border-transparent text-gray-500 hover:text-gray-800"}`}>{l}</button>)}
      </div>

      {!data ? <Skeleton rows={4} /> : data.rows.length === 0 ? <Empty title="Nothing here" hint={tab === "pending" ? "No dealer has asked for a switch-off or switch-on." : undefined} /> : (
        <div className="space-y-4">
          {data.rows.map((r) => {
            const ev = r.evidence;
            return (
              <section key={r.id} className="rounded-[20px] border border-gray-100 bg-white p-5 shadow-sm">
                <div className="flex flex-wrap items-start gap-3">
                  <div className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${r.type === "off" ? "bg-rose-100 text-rose-700" : "bg-emerald-100 text-emerald-700"}`}>{r.type === "off" ? <PowerOff className="h-5 w-5" /> : <Power className="h-5 w-5" />}</div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-bold text-gray-900">Switch-{r.type} · {r.customer}</h2>
                      <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${TONE[r.status] ?? "bg-gray-100 text-gray-600"}`}>{r.status_label}</span>
                      {r.status === "raised" && r.expiry_label && <span className="inline-flex items-center gap-1 text-xs text-amber-700"><Clock className="h-3.5 w-3.5" /> {r.expiry_label}</span>}
                    </div>
                    <p className="text-sm text-gray-600">{r.dealer_name} <span className="text-gray-400">({r.dealer_code})</span> · <Link href={`/admin/kyc-review/${r.lead_id}`} className="font-mono text-xs text-[#0047AB] hover:underline">{r.file_no}</Link> · battery {r.battery_serial ?? "—"}{r.device_id ? ` · device ${r.device_id}` : " · no device linked"}</p>
                    <p className="mt-1 text-sm text-gray-800"><b>{r.reason_label}</b>{r.note ? ` — “${r.note}”` : ""} <span className="text-xs text-gray-400">raised {dmyt(r.created_at)} via {r.raised_via}</span></p>
                  </div>
                  {r.status === "raised" && (
                    <div className="flex flex-wrap gap-2">
                      <Btn onClick={() => decide(r.id, true)} disabled={busy === r.id}><Check className="h-4 w-4" /> Approve + notify</Btn>
                      <Btn tone="red" onClick={() => setReject({ id: r.id, reason: "" })} disabled={busy === r.id}><X className="h-4 w-4" /> Reject</Btn>
                    </div>
                  )}
                  {["command_sent", "notice_sent", "approved"].includes(r.status) && (
                    <div className="flex flex-wrap gap-2">
                      <Btn onClick={() => ack(r.id, true)} disabled={busy === r.id}><Check className="h-4 w-4" /> Device confirmed</Btn>
                      <Btn tone="ghost" onClick={() => ack(r.id, false)} disabled={busy === r.id}>Mark failed</Btn>
                    </div>
                  )}
                </div>

                {ev && (
                  <div className="mt-4 grid gap-3 md:grid-cols-3">
                    <div className="rounded-2xl bg-gray-50 p-3">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">EMI evidence (from the CRM)</p>
                      <dl className="mt-1.5 space-y-1 text-sm">
                        <div className="flex justify-between"><dt className="text-gray-500">Overdue</dt><dd className={`font-semibold ${ev.overdue_days > 0 ? "text-rose-600" : "text-gray-900"}`}>{ev.overdue_days > 0 ? `${ev.overdue_days} days` : "not overdue"}</dd></div>
                        <div className="flex justify-between"><dt className="text-gray-500">Outstanding</dt><dd className="font-semibold">{inr(ev.outstanding)}</dd></div>
                        <div className="flex justify-between"><dt className="text-gray-500">Oldest due</dt><dd className="font-semibold">{ev.oldest_due ? `EMI ${ev.oldest_due.seq} · ${inr(ev.oldest_due.remaining)} · ${new Date(ev.oldest_due.due_date).toLocaleDateString("en-IN")}` : "—"}</dd></div>
                        <div className="flex justify-between"><dt className="text-gray-500">Last payment</dt><dd className="font-semibold">{ev.last_payment ? `${inr(ev.last_payment.amount)} · ${new Date(ev.last_payment.paid_on).toLocaleDateString("en-IN")}` : "none"}</dd></div>
                      </dl>
                      {ev.last_note && <p className="mt-1.5 truncate text-xs text-gray-500">Note: “{ev.last_note}”</p>}
                    </div>
                    <div className="rounded-2xl bg-gray-50 p-3">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">Device at the time</p>
                      {ev.device ? (
                        <dl className="mt-1.5 space-y-1 text-sm">
                          <div className="flex justify-between"><dt className="text-gray-500">Last seen</dt><dd className="font-semibold">{ev.device.freshness}</dd></div>
                          <div className="flex justify-between"><dt className="text-gray-500">Charge / health</dt><dd className="font-semibold">{ev.device.soc_pct != null ? `${Math.round(ev.device.soc_pct)}%` : "—"} / {ev.device.soh_pct != null ? `${Math.round(ev.device.soh_pct)}%` : "—"}</dd></div>
                          <div className="flex justify-between"><dt className="text-gray-500">Power</dt><dd className="font-semibold">{ev.device.immobiliser}</dd></div>
                          <div className="flex justify-between"><dt className="text-gray-500">Position</dt><dd className="font-semibold">{ev.device.location ? <a className="text-[#0047AB] hover:underline" target="_blank" rel="noreferrer" href={`https://maps.google.com/?q=${ev.device.location.lat},${ev.device.location.lng}`}>Map</a> : "—"}</dd></div>
                        </dl>
                      ) : <p className="mt-1.5 text-sm text-gray-500">No telemetry snapshot.</p>}
                    </div>
                    <div className="rounded-2xl border border-blue-100 bg-blue-50 p-3">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-[#0047AB]">Customer notice {r.notice_sent_at ? `· sent ${dmyt(r.notice_sent_at)}` : "· goes out on approve"}</p>
                      <p className="mt-1.5 text-sm text-gray-800">{r.notice_text}</p>
                      {r.notice_channels && <p className="mt-1.5 text-[11px] text-gray-500">SMS {r.notice_channels.sms} · WhatsApp {r.notice_channels.whatsapp}</p>}
                    </div>
                  </div>
                )}

                {(r.decided_at || r.command_sent_at || r.acked_at || r.failed_reason) && (
                  <p className="mt-3 text-xs text-gray-500">
                    {r.decided_at && <>{r.status === "rejected" ? "Rejected" : "Approved"} by {r.decided_by_name ?? "—"} {dmyt(r.decided_at)}{r.decision_reason ? ` — ${r.decision_reason}` : ""}. </>}
                    {r.command_sent_at && <>Command sent {dmyt(r.command_sent_at)} via {r.command_adapter}{r.command_ref ? ` (${r.command_ref})` : ""}. </>}
                    {r.acked_at && <>Device confirmed {dmyt(r.acked_at)}. </>}
                    {r.failed_reason && <span className="text-rose-600">Failed: {r.failed_reason}</span>}
                  </p>
                )}

                {reject?.id === r.id && (
                  <div className="mt-3 flex flex-wrap items-center gap-2 rounded-2xl border border-rose-200 bg-rose-50 p-3">
                    <input className={`${inputCls} flex-1 min-w-[240px]`} placeholder="Reason the dealer will see (required)" value={reject.reason} onChange={(e) => setReject({ id: r.id, reason: e.target.value })} autoFocus />
                    <Btn tone="red" onClick={() => decide(r.id, false, reject.reason)} disabled={reject.reason.trim().length < 3 || busy === r.id}>Reject</Btn>
                    <Btn tone="ghost" onClick={() => setReject(null)}>Cancel</Btn>
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
