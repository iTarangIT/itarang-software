"use client";

// E-409 — the Sales Head's complete configuration of ONE dealer, in the order a
// file uses it: checks → payment plan + amounts → wallet recharge → WhatsApp
// messages → customer reminders → alerts and rules. The dealer only sees the
// result. Saved with one button, so a half-changed plan never goes live.

import { useMemo, useState, type ReactNode } from "react";
import { BadgeIndianRupee, BatteryWarning, CheckSquare, MessageCircle, Repeat, Send, SlidersHorizontal, Wallet } from "lucide-react";
import { toast } from "sonner";
import { api, Btn, Field, inputCls, inr, Switch } from "@/components/other-finance/admin-ui";
import { CHECK_KEYS, CHECK_LABELS, isIdentityCheck, mergePrices, normalizeChecks, priceLines, VERIFICATION_TYPES, withIdentity, type ChargeMode, type CheckKey, type OtherFinancePrices } from "@/lib/other-finance/rules";
import { OF_REMINDER_KINDS, OF_WA_EVENTS, waEventOn, waTemplateChoice, type OfWaEvent, type OfWaMessage, type OfWaTemplateChoice } from "@/lib/other-finance/wa-config";
import { PAYMENT_PLAN_LABEL, paymentPlanSentence } from "@/lib/other-finance/payment-structure";
import type { OfTemplateStatus } from "@/lib/other-finance/wa-status";

type Rem = { sms: boolean; whatsapp: boolean; kinds: string[] };
type Alerts = { offline: boolean; out_of_city: boolean; deep_discharge: boolean; over_temp: boolean; health: boolean };
export type DealerConfig = {
  enabled: boolean; auto_credit_report: boolean; auto_approve: boolean; customer_reminders: boolean;
  overdue_days: number | null; processing_charge: string | null; disbursal_charge: string | null; access_months: number | null; min_credit_score: number | null;
  reminder_settings?: Rem | null; alert_prefs?: Alerts | null; charge_mode?: string | null; full_file_charge?: string | null; verification_prices?: Record<string, number> | null;
  required_checks?: unknown; recharge_amount?: string | null; wa_notifications?: unknown; wa_templates?: unknown;
};
export type AutoRecharge = { enabled: boolean; threshold: number | null; amount: number | null; status: string };
export type Templates = { general: { name: string; ready: boolean }; templates: OfTemplateStatus[] };

const ALERT_PREFS: Array<[keyof Alerts, string, string]> = [
  ["offline", "Offline for more than 48 hours", "The battery device has been silent for two days."],
  ["out_of_city", "Out of city", "The battery was seen outside the dealer's city."],
  ["deep_discharge", "Deep discharge", "Charge below 15%."],
  ["over_temp", "Too hot or BMS fault", "Pack above 55 °C, or a BMS fault flag."],
  ["health", "Health drop", "Battery health below 85% or 70%."],
];
const str = (v: unknown) => (v == null ? "" : String(v));
const numOrNull = (v: string) => (v.trim() === "" ? null : Number(v));

function Section({ icon, title, note, children }: { icon: ReactNode; title: string; note: string; children: ReactNode }) {
  return (
    <section className="rounded-[20px] border border-gray-100 bg-white p-5 shadow-sm">
      <h2 className="flex items-center gap-2 text-sm font-bold text-gray-900"><span className="text-[#0047AB]">{icon}</span>{title}</h2>
      <p className="mt-0.5 text-xs text-gray-500">{note}</p>
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Row({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
      <div className="min-w-[180px] flex-1"><p className="text-sm font-semibold text-gray-800">{label}</p><p className="text-xs text-gray-500">{hint}</p></div>
      {children}
    </li>
  );
}

export function DealerConfigForm({ code, config: c, defaults, autoRecharge, templates, onSaved }: {
  code: string; config: DealerConfig; defaults: OtherFinancePrices; autoRecharge: AutoRecharge; templates: Templates | null; onSaved: () => void;
}) {
  const [sw, setSw] = useState({ enabled: c.enabled, auto_credit_report: c.auto_credit_report, customer_reminders: c.customer_reminders });
  const [checks, setChecks] = useState<CheckKey[]>(() => withIdentity(normalizeChecks(c.required_checks)));
  const [mode, setMode] = useState<ChargeMode | "">((c.charge_mode as ChargeMode | null) ?? "");
  const [f, setF] = useState<Record<string, string>>(() => ({
    full_file_charge: str(c.full_file_charge), processing_charge: str(c.processing_charge), disbursal_charge: str(c.disbursal_charge),
    access_months: str(c.access_months), overdue_days: str(c.overdue_days), min_credit_score: str(c.min_credit_score), recharge_amount: str(c.recharge_amount),
    ...Object.fromEntries(VERIFICATION_TYPES.map((k) => [`vp_${k}`, str(c.verification_prices?.[k])])),
  }));
  const [auto, setAuto] = useState({ enabled: autoRecharge.enabled, threshold: str(autoRecharge.threshold) });
  const [events, setEvents] = useState<Record<OfWaEvent, boolean>>(() => Object.fromEntries(OF_WA_EVENTS.map((e) => [e.key, waEventOn(c, e.key)])) as Record<OfWaEvent, boolean>);
  const [tpl, setTpl] = useState<Partial<Record<OfWaMessage, OfWaTemplateChoice>>>(() => {
    const all: OfWaMessage[] = [...OF_WA_EVENTS.map((e) => e.key), ...OF_REMINDER_KINDS.map((r) => r.key)];
    return Object.fromEntries(all.map((k) => [k, waTemplateChoice(c, k)]));
  });
  const [rem, setRem] = useState<Rem>(c.reminder_settings ?? { sms: true, whatsapp: true, kinds: OF_REMINDER_KINDS.map((k) => k.key) });
  const [alerts, setAlerts] = useState<Alerts>(c.alert_prefs ?? { offline: true, out_of_city: true, deep_discharge: false, over_temp: false, health: false });
  const [saving, setSaving] = useState(false);
  const [testPhone, setTestPhone] = useState("");
  const [testing, setTesting] = useState<OfWaMessage | null>(null);

  const draft = useMemo(() => {
    const vp = Object.fromEntries(VERIFICATION_TYPES.filter((k) => f[`vp_${k}`].trim() !== "").map((k) => [k, Number(f[`vp_${k}`])]));
    return {
      charge_mode: mode || null,
      full_file_charge: numOrNull(f.full_file_charge), processing_charge: numOrNull(f.processing_charge), disbursal_charge: numOrNull(f.disbursal_charge),
      access_months: numOrNull(f.access_months), overdue_days: numOrNull(f.overdue_days), min_credit_score: numOrNull(f.min_credit_score),
      recharge_amount: numOrNull(f.recharge_amount),
      verification_prices: Object.keys(vp).length ? vp : null,
      required_checks: checks.length === CHECK_KEYS.length ? null : CHECK_KEYS.filter((k) => checks.includes(k)),
    };
  }, [f, mode, checks]);
  // The same function the server charges with, so the preview cannot disagree with the wallet.
  const p = useMemo(() => mergePrices(defaults, draft), [defaults, draft]);
  const rechargeTooSmall = draft.recharge_amount != null && draft.recharge_amount < p.per_file;
  const statusOf = new Map((templates?.templates ?? []).map((t) => [t.message, t]));

  const save = async () => {
    setSaving(true);
    const general = Object.fromEntries(Object.entries(tpl).filter(([, v]) => v === "general"));
    const autoChanged = auto.enabled !== autoRecharge.enabled || numOrNull(auto.threshold) !== autoRecharge.threshold || (auto.enabled && autoRecharge.amount !== p.recharge_amount);
    const r = await api<{ files_released?: number }>(`/api/admin/other-finance/dealers/${encodeURIComponent(code)}`, {
      method: "PUT",
      body: JSON.stringify({
        ...sw, ...draft,
        reminder_settings: rem, alert_prefs: alerts,
        wa_notifications: events,
        wa_templates: Object.keys(general).length ? general : null,
        ...(autoChanged ? { auto_recharge: { enabled: auto.enabled, threshold: numOrNull(auto.threshold) } } : {}),
      }),
    });
    setSaving(false);
    if (!r.ok) return toast.error(r.message);
    const released = r.data.files_released ?? 0;
    toast.success(released ? `Configuration saved. ${released} waiting file${released === 1 ? "" : "s"} released to the dealer.` : "Configuration saved.");
    onSaved();
  };

  const test = async (message: OfWaMessage) => {
    setTesting(message);
    const r = await api<{ status: string; error: string | null }>("/api/admin/other-finance/wa-templates", { method: "POST", body: JSON.stringify({ message, phone: testPhone }) });
    setTesting(null);
    if (!r.ok) return toast.error(r.message);
    if (r.data.status === "sent") toast.success("Test message sent");
    else toast.error(`Not sent: ${r.data.error ?? r.data.status}`);
  };

  const money = (key: string, label: string, dflt: number, hint: string, off = false) => (
    <Field label={label} hint={off ? "This check is not required" : hint}>
      <input type="number" min={0} disabled={off} value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })} placeholder={`default ${dflt}`} className={`${inputCls} disabled:bg-gray-50 disabled:text-gray-400`} />
    </Field>
  );

  const templatePicker = (message: OfWaMessage, disabled: boolean) => {
    const t = statusOf.get(message);
    if (!t?.name) return <span className="w-full text-xs text-gray-500 sm:w-[250px]">General alert</span>;
    return (
      <div className="w-full sm:w-[250px]">
        <div className="flex gap-2">
          <select aria-label={`Template for ${message}`} disabled={disabled} value={tpl[message]} onChange={(e) => setTpl({ ...tpl, [message]: e.target.value as OfWaTemplateChoice })} className={`${inputCls} disabled:opacity-60`}>
            <option value="dedicated">{t.name}</option>
            <option value="general">General alert</option>
          </select>
          <button type="button" aria-label={`Send a test of ${t.name}`} title={testPhone.length < 10 ? "Type a test number below first" : !t.ready ? "Not approved yet" : "Send a test"} disabled={!t.ready || testPhone.length < 10 || !!testing} onClick={() => void test(message)} className="shrink-0 rounded-xl border border-gray-200 px-3 text-gray-600 hover:bg-gray-50 disabled:opacity-40"><Send className="h-4 w-4" /></button>
        </div>
        {tpl[message] === "dedicated" && !t.ready && <p className="mt-1 text-xs text-amber-700">Not approved yet. The general alert is used until it is.</p>}
      </div>
    );
  };

  const eventRow = (e: (typeof OF_WA_EVENTS)[number]) => (
    <Row key={e.key} label={e.label} hint={e.hint}>
      {templatePicker(e.key, !events[e.key])}
      <Switch checked={events[e.key]} onChange={(v) => setEvents({ ...events, [e.key]: v })} label={e.label} />
    </Row>
  );

  return (
    <div className="space-y-5">
      <Section icon={<SlidersHorizontal className="h-4 w-4" />} title="Other/Self Finance" note="Only Sales and Admin can change anything on this page. The dealer sees the plan and the prices, nothing to edit.">
        <ul className="divide-y divide-gray-50">
          <Row label="Enabled for this dealer" hint="The dealer can choose Other/Self Finance as a payment method."><Switch checked={sw.enabled} onChange={(v) => setSw({ ...sw, enabled: v })} label="Enabled" /></Row>
        </ul>
      </Section>

      <Section icon={<CheckSquare className="h-4 w-4" />} title="1. Checks on each file" note="Only these run, and only these are charged. Aadhaar and PAN are always on: the dealer enters the plan only after both are verified. Switch another one off and the dealer moves to Step 4 without it, on waiting files too. Switching one on applies to new files.">
        <ul className="divide-y divide-gray-50">
          {CHECK_KEYS.map((k) => (
            <Row key={k} label={CHECK_LABELS[k]} hint={isIdentityCheck(k) ? "Always on. The customer opens the DigiLocker link sent on WhatsApp and SMS." : k === "credit_report" ? "Gives the credit score. Without it the dealer gets no score." : "Runs from the number the dealer entered."}>
              {isIdentityCheck(k)
                ? <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700">Always on</span>
                : <Switch checked={checks.includes(k)} onChange={(v) => setChecks(v ? [...checks, k] : checks.filter((x) => x !== k))} label={CHECK_LABELS[k]} />}
            </Row>
          ))}
          {checks.includes("credit_report") && (
            <Row label="Run the credit report automatically" hint="When consent and documents are in. Off: an admin presses Run."><Switch checked={sw.auto_credit_report} onChange={(v) => setSw({ ...sw, auto_credit_report: v })} label="Automatic credit report" /></Row>
          )}
        </ul>
      </Section>

      <Section icon={<BadgeIndianRupee className="h-4 w-4" />} title="2. Payment plan and amounts" note="Leave an amount blank to use the Settings default.">
        <div role="radiogroup" aria-label="Payment plan" className="grid gap-2 sm:grid-cols-3">
          {([["", "Settings default", PAYMENT_PLAN_LABEL[defaults.default_charge_mode]], ["full_file", PAYMENT_PLAN_LABEL.full_file, "One amount at KYC Submit"], ["step", PAYMENT_PLAN_LABEL.step, "Each check as it succeeds"]] as const).map(([v, l, h]) => (
            <button key={v} type="button" role="radio" aria-checked={mode === v} onClick={() => setMode(v)} className={`rounded-2xl border-2 p-3 text-left ${mode === v ? "border-[#0047AB] bg-[#0047AB]/5" : "border-gray-100 hover:border-gray-200"}`}>
              <p className="text-sm font-bold text-gray-900">{l}</p><p className="text-xs text-gray-500">{h}</p>
            </button>
          ))}
        </div>
        <div className="mt-4 grid grid-cols-2 gap-3">
          {p.charge_mode === "full_file" ? (
            <div className="col-span-2">{money("full_file_charge", "Full amount per file ₹", defaults.full_file_charge, "Covers every check, the credit report and dispatch")}</div>
          ) : (
            <>
              {VERIFICATION_TYPES.map((k) => <div key={k}>{money(`vp_${k}`, `${CHECK_LABELS[k]} ₹`, defaults.verification_prices[k], "Once, when it succeeds", !checks.includes(k))}</div>)}
              {money("processing_charge", "Credit report ₹", defaults.processing_charge, "When the report comes back", !checks.includes("credit_report"))}
              {money("disbursal_charge", "Dispatch ₹", defaults.disbursal_charge, "When the battery goes out")}
            </>
          )}
        </div>
        <div className="mt-4 rounded-2xl bg-[#0047AB]/5 p-4">
          <p className="text-sm text-gray-700">One file costs <strong className="text-lg text-gray-900">{inr(p.per_file)}</strong> · {PAYMENT_PLAN_LABEL[p.charge_mode]}</p>
          {p.charge_mode === "full_file" ? <p className="mt-1 text-xs text-gray-600">{paymentPlanSentence(p)}</p> : (
            <ul className="mt-2 space-y-0.5 text-xs text-gray-600">{priceLines(p).map((l) => <li key={l.key} className="flex justify-between gap-3"><span>{l.label} · {l.when}</span><b>{inr(l.amount)}</b></li>)}</ul>
          )}
        </div>
      </Section>

      <Section icon={<Wallet className="h-4 w-4" />} title="3. Wallet recharge" note="The dealer pays exactly this amount each time. He cannot type another one.">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Recharge amount ₹" hint={`Covers ${p.per_file > 0 ? Math.floor(p.recharge_amount / p.per_file) : "any number of"} files`}>
            <input type="number" min={1} value={f.recharge_amount} onChange={(e) => setF({ ...f, recharge_amount: e.target.value })} placeholder={`default ${mergePrices(defaults, { ...draft, recharge_amount: null }).recharge_amount}`} className={inputCls} />
          </Field>
          <Field label="Auto-recharge below ₹" hint="Debits the recharge amount from the dealer's bank mandate">
            <div className="flex items-center gap-3">
              <input type="number" min={0} disabled={!auto.enabled} value={auto.threshold} onChange={(e) => setAuto({ ...auto, threshold: e.target.value })} className={`${inputCls} disabled:bg-gray-50`} />
              <Switch checked={auto.enabled} onChange={(v) => setAuto({ ...auto, enabled: v })} label="Auto-recharge" />
            </div>
          </Field>
        </div>
        {rechargeTooSmall && <p className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-xs text-red-700">{inr(draft.recharge_amount)} does not cover one file ({inr(p.per_file)}).</p>}
        {auto.enabled && autoRecharge.status !== "registered" && <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800"><Repeat className="mr-1 inline h-3.5 w-3.5" />Nothing is debited until the dealer approves the bank mandate on the wallet page.</p>}
      </Section>

      <Section icon={<MessageCircle className="h-4 w-4" />} title="4. WhatsApp messages to the dealer" note="The bell in the CRM always rings. The template is used when the dealer has not written in the last 24 hours.">
        <ul className="divide-y divide-gray-50">
          {OF_WA_EVENTS.filter((e) => !e.audience).map(eventRow)}
        </ul>
        {templates && !templates.general.ready && <p className="mt-2 rounded-xl bg-red-50 px-3 py-2 text-xs text-red-700">The general alert ({templates.general.name}) is not approved on this server. Messages wait until the person writes first.</p>}
      </Section>

      <Section icon={<Send className="h-4 w-4" />} title="5. Messages to the customer" note="Reminders are sent between 9 am and 9 pm in the dealer's name. Texts come from Settings › EMI messages.">
        <ul className="divide-y divide-gray-50">
          {OF_WA_EVENTS.filter((e) => e.audience === "customer").map(eventRow)}
          <Row label="Reminders" hint="Switches all of the messages below on or off."><Switch checked={sw.customer_reminders} onChange={(v) => setSw({ ...sw, customer_reminders: v })} label="Reminders" /></Row>
          {sw.customer_reminders && (
            <>
              <Row label="Send by WhatsApp" hint="With the template chosen for each message."><Switch checked={rem.whatsapp} onChange={(v) => setRem({ ...rem, whatsapp: v })} label="WhatsApp" /></Row>
              <Row label="Send by SMS" hint="Needs the approved DLT template id."><Switch checked={rem.sms} onChange={(v) => setRem({ ...rem, sms: v })} label="SMS" /></Row>
              {OF_REMINDER_KINDS.map((k) => {
                const on = rem.kinds.includes(k.key);
                return (
                  <Row key={k.key} label={k.label} hint={statusOf.get(k.key)?.text ?? ""}>
                    {rem.whatsapp && templatePicker(k.key, !on)}
                    <Switch checked={on} onChange={(v) => setRem({ ...rem, kinds: v ? [...rem.kinds, k.key] : rem.kinds.filter((x) => x !== k.key) })} label={k.label} />
                  </Row>
                );
              })}
            </>
          )}
        </ul>
        <div className="mt-3 max-w-xs"><Field label="Number for template tests" hint="The send button next to a template sends it here with sample values."><input inputMode="numeric" value={testPhone} onChange={(e) => setTestPhone(e.target.value.replace(/\D/g, "").slice(0, 12))} placeholder="10-digit mobile" className={inputCls} /></Field></div>
      </Section>

      <Section icon={<BatteryWarning className="h-4 w-4" />} title="6. Battery alerts" note="Once a day per battery and kind. Admin is told too when the file is also overdue.">
        <ul className="divide-y divide-gray-50">
          {ALERT_PREFS.map(([k, l, h]) => <Row key={k} label={l} hint={h}><Switch checked={alerts[k]} onChange={(v) => setAlerts({ ...alerts, [k]: v })} label={l} /></Row>)}
        </ul>
      </Section>

      <Section icon={<SlidersHorizontal className="h-4 w-4" />} title="7. Other rules" note="Leave blank to use the Settings default.">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {money("access_months", "Access months", defaults.access_months, "Full access per dispatched file")}
          {money("overdue_days", "Overdue after days", defaults.overdue_days, "Days past the due date")}
          {money("min_credit_score", "Minimum credit score", defaults.min_credit_score, "Below it a file is never auto-approved")}
        </div>
      </Section>

      <div className="sticky bottom-4 flex items-center justify-between gap-3 rounded-2xl border border-gray-200 bg-white/95 px-5 py-3 shadow-lg backdrop-blur">
        <p className="text-xs text-gray-600"><b className="text-gray-900">{inr(p.per_file)}</b> a file · {PAYMENT_PLAN_LABEL[p.charge_mode]} · recharge {inr(p.recharge_amount)} · {checks.length} of {CHECK_KEYS.length} checks</p>
        <Btn busy={saving} disabled={rechargeTooSmall} onClick={save}>Save configuration</Btn>
      </div>
    </div>
  );
}
