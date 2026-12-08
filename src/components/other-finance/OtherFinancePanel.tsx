"use client";

// E-404 — Other Finance panel on the CRM customer file (/admin/kyc-review/[leadId]).
// Renders nothing unless the lead has an Other Finance file. Shows the dealer +
// wallet, the verification (documents, credit score), lets Admin / Sales Head run
// the credit report, re-check, and decide; after approval shows the plan, the
// aged schedule and payments (with Admin reverse).

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, Clock, FileText, Landmark, RefreshCw, RotateCcw, ShieldCheck, Wallet, XCircle } from "lucide-react";
import { toast } from "sonner";
import { api, Btn, dmy, dmyt, Field, inputCls, inr, ScoreRing, StatusChip } from "./admin-ui";

type DocResult = { doc_type: string; label: string; status: "verified" | "ok" | "missing" | "skipped" | "failed" | "pending"; reason?: string | null };
type Blocker = { code: string; message: string };
type Aged = {
  id: string; seq: number; due_date: string; amount: string; amount_paid: string; status: string; paid_at: string | null;
  aged: { status: string; overdue_days: number; remaining: number; label: string }; amount_num: number; paid_num: number;
};
type Payment = { id: string; kind: string; amount: string; mode: string; reference: string | null; paid_on: string; recorded_by_name: string | null; channel: string; recorded_at: string; reversed_at: string | null; reversal_reason: string | null };
type Detail = {
  file: { id: string; file_no: string; status: string; channel: string; customer: string; phone: string | null; access_until: string | null; full_access: boolean; otp_verified: boolean; disbursed_at: string | null };
  plan: {
    id: string; lead_id: string; dealer_code: string; status: string; battery_model: string | null; battery_serial: string | null; selling_price: string | null; down_payment: string | null;
    loan_amount: string | null; interest_pct: string | null; tenure_months: number | null; emi: string | null; first_due_date: string | null; access_until: string | null; disbursed_at: string | null;
    processing_charge_amount: string | null; disbursal_charge_amount: string | null; close_reason: string | null;
  };
  verification: {
    credit_report_mode: string; credit_report_status: string; credit_score: number | null; credit_report_run_at: string | null; credit_report_runs: number; credit_report_error: string | null;
    results_ready_at: string | null; decision: string | null; decision_reason: string | null; requested_doc: string | null; decided_by_name: string | null; decided_at: string | null;
  } | null;
  doc_results: DocResult[];
  schedule: Aged[];
  payments: Payment[];
  prices: { processing_charge: number; disbursal_charge: number; min_credit_score: number; report_rerun_days: number };
  wallet_balance: number;
  blockers: Blocker[];
  condition: { text: string; min_down_pct?: number | null; max_tenure?: number | null; max_loan?: number | null } | null;
  dealer: { code: string; name: string; owner: string | null; phone: string | null; auto_credit_report: boolean; enabled: boolean };
};

const DECIDABLE = new Set(["needs_decision", "report_pending", "document_requested", "checks_pending", "waiting_wallet"]);
const DECISION_LABEL: Record<string, string> = { approved: "Approved", approved_with_condition: "Approved with a condition", ask_document: "Document requested", rejected: "Rejected" };

const DOC_STATUS_LABEL: Record<string, string> = { verified: "verified", ok: "received", missing: "missing", skipped: "skipped", failed: "failed", pending: "received — verification pending" };

const docIcon = (s: DocResult["status"]) =>
  s === "verified" || s === "ok" ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : s === "skipped" ? <Clock className="h-4 w-4 text-gray-400" /> : s === "pending" ? <Clock className="h-4 w-4 text-blue-500" /> : <XCircle className="h-4 w-4 text-red-500" />;

export default function OtherFinancePanel({ leadId, className = "" }: { leadId: string; className?: string }) {
  const [planId, setPlanId] = useState<string | null | undefined>(undefined);
  const [d, setD] = useState<Detail | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [mode, setMode] = useState<"none" | "condition" | "document" | "reject">("none");
  const [cond, setCond] = useState({ text: "", min_down_pct: "", max_tenure: "", max_loan: "" });
  const [reason, setReason] = useState("");
  const [docAsk, setDocAsk] = useState("");
  const [rerunReason, setRerunReason] = useState("");
  const [reverse, setReverse] = useState<{ id: string; amount: string } | null>(null);
  const [reverseReason, setReverseReason] = useState("");

  const load = useCallback(async (pid: string) => {
    const r = await api<Detail>(`/api/admin/other-finance/files/${pid}`);
    if (r.ok) setD(r.data);
    else toast.error(r.message);
  }, []);

  useEffect(() => {
    let alive = true;
    api<{ plan: { id: string } | null }>(`/api/admin/other-finance/by-lead/${leadId}`).then((r) => {
      if (!alive) return;
      if (!r.ok || !r.data.plan) return setPlanId(null);
      setPlanId(r.data.plan.id);
      void load(r.data.plan.id);
    });
    return () => {
      alive = false;
    };
  }, [leadId, load]);

  if (planId === undefined || planId === null) return null;

  const act = async (key: string, url: string, body?: unknown, okMsg?: string) => {
    if (!planId) return;
    setBusy(key);
    const r = await api(url, { method: "POST", body: JSON.stringify(body ?? {}) });
    setBusy(null);
    if (!r.ok) return toast.error(r.message);
    if (okMsg) toast.success(okMsg);
    setMode("none");
    setReason("");
    setDocAsk("");
    setRerunReason("");
    setReverse(null);
    setReverseReason("");
    void load(planId);
  };

  const decide = (decision: string) => {
    const body: Record<string, unknown> = { decision };
    if (decision === "approved_with_condition") {
      body.condition = {
        text: cond.text,
        min_down_pct: cond.min_down_pct ? Number(cond.min_down_pct) : null,
        max_tenure: cond.max_tenure ? Number(cond.max_tenure) : null,
        max_loan: cond.max_loan ? Number(cond.max_loan) : null,
      };
    }
    if (decision === "rejected") body.reason = reason;
    if (decision === "ask_document") body.requested_doc = docAsk;
    void act("decide", `/api/admin/other-finance/files/${planId}/decision`, body, `Decision saved — ${DECISION_LABEL[decision] ?? decision}`);
  };

  if (!d) {
    return (
      <div className={`rounded-[20px] border border-blue-100 bg-blue-50/40 p-5 ${className}`}>
        <div className="h-5 w-64 animate-pulse rounded bg-blue-100" />
      </div>
    );
  }

  const v = d.verification;
  const rerunBlocker = d.blockers.find((b) => b.code === "rerun_window");
  const hardBlockers = d.blockers.filter((b) => b.code !== "rerun_window");
  const canRun = hardBlockers.length === 0 && (!rerunBlocker || rerunReason.trim().length >= 3);
  const runTitle = hardBlockers[0]?.message ?? (rerunBlocker && !rerunReason.trim() ? rerunBlocker.message : undefined);
  const showPlan = ["approved", "active", "closed"].includes(d.plan.status) && d.plan.selling_price;

  return (
    <section id="other-finance" className={`rounded-[20px] border border-blue-100 bg-white shadow-sm ${className}`}>
      {/* Banner */}
      <div className="flex flex-wrap items-center gap-3 rounded-t-[20px] bg-gradient-to-r from-[#0047AB] to-[#1D4ED8] px-5 py-3 text-white">
        <Landmark className="h-5 w-5" />
        <p className="text-sm font-bold">Other/Self Finance · dealer-managed instalments</p>
        <span className="text-sm text-blue-100">· {d.dealer.name}</span>
        <Link href={`/admin/other-finance/dealers/${encodeURIComponent(d.dealer.code)}`} className="inline-flex items-center gap-1 rounded-full bg-white/15 px-2.5 py-0.5 text-xs font-bold hover:bg-white/25">
          <Wallet className="h-3.5 w-3.5" /> wallet {inr(d.wallet_balance)}
        </Link>
        <div className="flex-1" />
        <span className="font-mono text-xs font-bold text-blue-100">{d.file.file_no}</span>
        <StatusChip status={d.plan.status} />
        <span className="text-[11px] text-blue-100">{d.file.channel === "whatsapp" ? "WhatsApp" : "Web"}</span>
      </div>

      <div className="grid gap-5 p-5 lg:grid-cols-[1fr_1fr]">
        {/* Verification */}
        <div className="rounded-xl border border-gray-100 p-4">
          <div className="mb-3 flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[#0047AB]" />
            <h3 className="text-sm font-bold text-gray-900">Verification</h3>
            <span className="ml-auto text-[11px] text-gray-400">credit report: {v?.credit_report_mode === "auto" ? "automatic" : "manual"}</span>
          </div>
          <div className="flex items-start gap-4">
            <ScoreRing score={v?.credit_score ?? null} />
            <div className="min-w-0 flex-1 text-xs text-gray-600">
              <p>
                Status: <strong className="text-gray-900">{(v?.credit_report_status ?? "not_run").replace(/_/g, " ")}</strong>
                {v?.credit_report_runs ? ` · ${v.credit_report_runs} run${v.credit_report_runs === 1 ? "" : "s"}` : ""}
              </p>
              {v?.credit_report_run_at && <p>Last run {dmyt(v.credit_report_run_at)}</p>}
              {v?.credit_report_error && <p className="mt-1 rounded-lg bg-red-50 px-2 py-1 text-red-700">{v.credit_report_error}</p>}
              <p className="mt-1 text-gray-400">Minimum score {d.prices.min_credit_score} · processing charge {inr(d.prices.processing_charge)} on a successful pull</p>
              {v?.results_ready_at && <p className="text-gray-400">Results ready {dmyt(v.results_ready_at)}</p>}
              {v?.credit_report_status === "done" && <a href={`/api/admin/other-finance/files/${planId}/credit-report`} className="mt-1 inline-block font-semibold text-blue-700 hover:underline">Download credit report (PDF)</a>}
            </div>
          </div>

          <ul className="mt-4 space-y-1.5">
            {d.doc_results.length === 0 && <li className="text-xs text-gray-400">Documents not checked yet.</li>}
            {d.doc_results.map((doc) => (
              <li key={doc.doc_type} className="flex items-start gap-2 text-xs">
                {docIcon(doc.status)}
                <span className="font-semibold text-gray-800">{doc.label}</span>
                <span className={doc.status === "verified" ? "text-emerald-700" : doc.status === "ok" ? "text-emerald-600" : doc.status === "missing" || doc.status === "failed" ? "text-red-600" : "text-gray-400"}>{DOC_STATUS_LABEL[doc.status] ?? doc.status}{doc.reason ? ` — ${doc.reason}` : ""}</span>
              </li>
            ))}
          </ul>

          {d.blockers.length > 0 && !["approved", "rejected", "active", "closed", "cancelled"].includes(d.plan.status) && (
            <ul className="mt-3 space-y-1 rounded-lg bg-amber-50 px-3 py-2">
              {d.blockers.map((b) => (
                <li key={b.code} className="flex items-center gap-1.5 text-xs text-amber-800">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" /> {b.message}
                </li>
              ))}
            </ul>
          )}

          {DECIDABLE.has(d.plan.status) && (
            <div className="mt-4 space-y-2">
              {rerunBlocker && (
                <Field label="Reason for running the report again" hint={rerunBlocker.message}>
                  <input value={rerunReason} onChange={(e) => setRerunReason(e.target.value)} className={inputCls} placeholder="e.g. customer paid off an old loan" />
                </Field>
              )}
              <div className="flex flex-wrap gap-2">
                <Btn tone="primary" small busy={busy === "run"} disabled={!canRun} title={runTitle} onClick={() => act("run", `/api/admin/other-finance/files/${planId}/run-credit-report`, { reason: rerunReason || null }, "Credit report run")}>
                  <FileText className="h-3.5 w-3.5" /> Run credit report
                </Btn>
                <Btn tone="ghost" small busy={busy === "recheck"} onClick={() => act("recheck", `/api/admin/other-finance/files/${planId}/recheck`, {}, "Checks re-run")}>
                  <RefreshCw className="h-3.5 w-3.5" /> Re-check
                </Btn>
              </div>
            </div>
          )}
        </div>

        {/* Decision */}
        <div className="rounded-xl border border-gray-100 p-4">
          <h3 className="mb-3 text-sm font-bold text-gray-900">Decision</h3>
          {v?.decision ? (
            <div className={`rounded-xl px-4 py-3 ${v.decision === "rejected" ? "bg-red-50" : v.decision === "ask_document" ? "bg-orange-50" : "bg-emerald-50"}`}>
              <p className="text-sm font-bold text-gray-900">{DECISION_LABEL[v.decision] ?? v.decision}</p>
              <p className="text-xs text-gray-500">by {v.decided_by_name ?? "iTarang"} · {dmyt(v.decided_at)}</p>
              {d.condition?.text && <p className="mt-2 text-xs text-gray-700"><strong>Condition:</strong> {d.condition.text}</p>}
              {(d.condition?.min_down_pct || d.condition?.max_tenure || d.condition?.max_loan) && (
                <p className="text-xs text-gray-600">
                  {d.condition.min_down_pct ? `Min down ${d.condition.min_down_pct}% · ` : ""}
                  {d.condition.max_tenure ? `Max ${d.condition.max_tenure} months · ` : ""}
                  {d.condition.max_loan ? `Max loan ${inr(d.condition.max_loan)}` : ""}
                </p>
              )}
              {v.requested_doc && <p className="mt-2 text-xs text-gray-700"><strong>Document asked:</strong> {v.requested_doc}</p>}
              {v.decision_reason && <p className="mt-2 text-xs text-gray-700"><strong>Reason:</strong> {v.decision_reason}</p>}
            </div>
          ) : (
            <p className="text-xs text-gray-400">{d.plan.status === "needs_decision" ? "Results are in — a document or the score needs a human look. Clean files approve automatically." : "No decision yet."}</p>
          )}

          {DECIDABLE.has(d.plan.status) && (
            <div className="mt-4 space-y-3">
              {d.plan.status !== "needs_decision" && (
                <p className="rounded-lg bg-gray-50 px-3 py-2 text-[11px] text-gray-500">The file is still {(d.plan.status).replace(/_/g, " ")}. You can decide now anyway.</p>
              )}
              <div className="grid grid-cols-2 gap-2">
                <Btn tone="green" small busy={busy === "decide" && mode === "none"} onClick={() => decide("approved")}>
                  <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                </Btn>
                <Btn tone={mode === "condition" ? "primary" : "ghost"} small onClick={() => setMode(mode === "condition" ? "none" : "condition")}>
                  Approve with condition
                </Btn>
                <Btn tone={mode === "document" ? "primary" : "ghost"} small onClick={() => setMode(mode === "document" ? "none" : "document")}>
                  Ask for a document
                </Btn>
                <Btn tone={mode === "reject" ? "red" : "ghost"} small onClick={() => setMode(mode === "reject" ? "none" : "reject")}>
                  <XCircle className="h-3.5 w-3.5" /> Reject
                </Btn>
              </div>

              {mode === "condition" && (
                <div className="space-y-2 rounded-xl bg-blue-50/50 p-3">
                  <Field label="Condition (shown to the dealer)">
                    <input value={cond.text} onChange={(e) => setCond({ ...cond, text: e.target.value })} className={inputCls} placeholder="e.g. At least 30% down payment" />
                  </Field>
                  <div className="grid grid-cols-3 gap-2">
                    <Field label="Min down %">
                      <input type="number" min={0} max={100} value={cond.min_down_pct} onChange={(e) => setCond({ ...cond, min_down_pct: e.target.value })} className={inputCls} />
                    </Field>
                    <Field label="Max tenure">
                      <select value={cond.max_tenure} onChange={(e) => setCond({ ...cond, max_tenure: e.target.value })} className={inputCls}>
                        <option value="">Any</option>
                        {[6, 9, 12, 18, 24].map((m) => <option key={m} value={m}>{m} months</option>)}
                      </select>
                    </Field>
                    <Field label="Max loan ₹">
                      <input type="number" min={0} value={cond.max_loan} onChange={(e) => setCond({ ...cond, max_loan: e.target.value })} className={inputCls} />
                    </Field>
                  </div>
                  <Btn tone="green" small busy={busy === "decide"} disabled={!cond.text.trim() && !cond.min_down_pct && !cond.max_tenure && !cond.max_loan} onClick={() => decide("approved_with_condition")}>
                    Approve with this condition
                  </Btn>
                </div>
              )}
              {mode === "document" && (
                <div className="space-y-2 rounded-xl bg-orange-50/60 p-3">
                  <Field label="Which document do you need?">
                    <input value={docAsk} onChange={(e) => setDocAsk(e.target.value)} className={inputCls} placeholder="e.g. Last 3 months' bank statement" />
                  </Field>
                  <Btn tone="amber" small busy={busy === "decide"} disabled={docAsk.trim().length < 3} onClick={() => decide("ask_document")}>Send request to the dealer</Btn>
                </div>
              )}
              {mode === "reject" && (
                <div className="space-y-2 rounded-xl bg-red-50/60 p-3">
                  <Field label="Reason (the dealer sees this)">
                    <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} className={`${inputCls} h-auto py-2`} placeholder="e.g. Credit score below the minimum" />
                  </Field>
                  <Btn tone="red" small busy={busy === "decide"} disabled={reason.trim().length < 3} onClick={() => decide("rejected")}>Reject this file</Btn>
                </div>
              )}
            </div>
          )}

          {d.plan.status === "rejected" && d.plan.close_reason && <p className="mt-3 text-xs text-gray-500">{d.plan.close_reason}</p>}
          {(d.plan.processing_charge_amount || d.plan.disbursal_charge_amount) && (
            <p className="mt-3 text-[11px] text-gray-400">
              Charged to the dealer wallet: {d.plan.processing_charge_amount ? `processing ${inr(d.plan.processing_charge_amount)}` : ""}
              {d.plan.processing_charge_amount && d.plan.disbursal_charge_amount ? " · " : ""}
              {d.plan.disbursal_charge_amount ? `disbursal ${inr(d.plan.disbursal_charge_amount)}` : ""}
            </p>
          )}
        </div>
      </div>

      {showPlan && (
        <div className="border-t border-gray-100 p-5">
          <h3 className="mb-3 text-sm font-bold text-gray-900">Plan</h3>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
            {[
              ["Battery", d.plan.battery_model ?? d.plan.battery_serial ?? "—"],
              ["Price", inr(d.plan.selling_price)],
              ["Down payment", inr(d.plan.down_payment)],
              ["Loan", inr(d.plan.loan_amount)],
              ["EMI", `${inr(d.plan.emi)} × ${d.plan.tenure_months ?? "—"}`],
              ["Interest", `${Number(d.plan.interest_pct ?? 0)}% p.a.`],
              ["First due", dmy(d.plan.first_due_date)],
              ["Access until", dmy(d.plan.access_until)],
            ].map(([k, val]) => (
              <div key={k} className="rounded-xl bg-gray-50 px-3 py-2">
                <p className="text-[10px] font-bold uppercase tracking-wide text-gray-400">{k}</p>
                <p className="truncate text-sm font-bold text-gray-900">{val}</p>
              </div>
            ))}
          </div>

          {d.schedule.length > 0 && (
            <div className="mt-4 grid gap-4 lg:grid-cols-[3fr_2fr]">
              <div className="overflow-x-auto rounded-xl border border-gray-100">
                <table className="min-w-full text-xs">
                  <thead className="bg-gray-50 text-left text-[10px] font-bold uppercase tracking-wide text-gray-500">
                    <tr><th className="px-3 py-2">#</th><th className="px-3 py-2">Due</th><th className="px-3 py-2 text-right">EMI</th><th className="px-3 py-2 text-right">Paid</th><th className="px-3 py-2 text-right">Remaining</th><th className="px-3 py-2">Status</th></tr>
                  </thead>
                  <tbody>
                    {d.schedule.map((r) => (
                      <tr key={r.id} className="border-t border-gray-50">
                        <td className="px-3 py-1.5 font-bold text-gray-600">{r.seq}</td>
                        <td className="px-3 py-1.5">{dmy(r.due_date)}</td>
                        <td className="px-3 py-1.5 text-right">{inr(r.amount_num)}</td>
                        <td className="px-3 py-1.5 text-right text-emerald-700">{inr(r.paid_num)}</td>
                        <td className="px-3 py-1.5 text-right">{inr(r.aged.remaining)}</td>
                        <td className="px-3 py-1.5">
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${r.aged.status.startsWith("paid") ? "bg-emerald-50 text-emerald-700" : r.aged.overdue_days > 0 ? "bg-red-50 text-red-700" : r.aged.status === "partial" ? "bg-amber-50 text-amber-700" : "bg-gray-100 text-gray-600"}`}>{r.aged.label}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="rounded-xl border border-gray-100 p-3">
                <p className="mb-2 text-[10px] font-bold uppercase tracking-wide text-gray-500">Payments recorded by the dealer</p>
                {d.payments.length === 0 && <p className="text-xs text-gray-400">None yet.</p>}
                <ul className="space-y-2">
                  {d.payments.map((p) => (
                    <li key={p.id} className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs ${p.reversed_at ? "bg-gray-50 text-gray-400 line-through" : "bg-white"}`}>
                      <span className="font-bold text-gray-900">{inr(p.amount)}</span>
                      <span className="text-gray-500">{p.mode.replace("_", " ")}{p.reference ? ` · ${p.reference}` : ""}</span>
                      <span className="ml-auto text-gray-400">{dmy(p.paid_on)}</span>
                      {!p.reversed_at && (
                        <button onClick={() => setReverse({ id: p.id, amount: p.amount })} className="inline-flex items-center gap-1 rounded-md border border-gray-200 px-1.5 py-0.5 text-[10px] font-bold text-gray-600 hover:bg-red-50 hover:text-red-700" title="Admin: reverse this payment">
                          <RotateCcw className="h-3 w-3" /> Reverse
                        </button>
                      )}
                      {p.reversed_at && <span className="text-[10px] no-underline">reversed</span>}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </div>
      )}

      {reverse && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setReverse(null)}>
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <h4 className="text-base font-bold text-gray-900">Reverse payment of {inr(reverse.amount)}?</h4>
            <p className="mt-1 text-xs text-gray-500">The instalments it paid go back to due. The dealer is told. Say why.</p>
            <textarea value={reverseReason} onChange={(e) => setReverseReason(e.target.value)} rows={3} className={`${inputCls} mt-3 h-auto py-2`} placeholder="Reason" />
            <div className="mt-4 flex justify-end gap-2">
              <Btn tone="ghost" small onClick={() => setReverse(null)}>Cancel</Btn>
              <Btn tone="red" small busy={busy === "reverse"} disabled={reverseReason.trim().length < 3} onClick={() => act("reverse", `/api/admin/other-finance/payments/${reverse.id}/reverse`, { plan_id: planId, reason: reverseReason }, "Payment reversed")}>
                Reverse
              </Btn>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
