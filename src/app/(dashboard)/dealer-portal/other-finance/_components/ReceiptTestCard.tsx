"use client";

/** Sends a sample of the customer's EMI receipt, marked TEST, and says whether it went. */
import { useEffect, useRef, useState } from "react";
import { MailCheck } from "lucide-react";
import { api, Btn, Field, inputCls } from "@/components/other-finance/admin-ui";

type Channel = "whatsapp" | "email";
type Outcome = { status: "sent" | "skipped" | "failed"; error: string | null; messageId?: string | null; viaTemplate?: boolean };
type Note = { tone: "ok" | "wait" | "bad"; text: string };

const TONE: Record<Note["tone"], string> = { ok: "text-emerald-700", wait: "text-amber-700", bad: "text-red-700" };
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

const url = "/api/dealer/other-finance/receipt-test";

export function ReceiptTestCard() {
  const [to, setTo] = useState<Record<Channel, string>>({ whatsapp: "", email: "" });
  const [busy, setBusy] = useState<Channel | null>(null);
  const [note, setNote] = useState<Partial<Record<Channel, Note>>>({});
  const latest = useRef(0);

  useEffect(() => {
    let live = true;
    void api<{ whatsapp: string | null; email: string | null }>(url).then((r) => {
      if (live && r.ok) setTo((t) => ({ whatsapp: t.whatsapp || r.data.whatsapp || "", email: t.email || r.data.email || "" }));
    });
    return () => { live = false; latest.current = -1; };
  }, []);

  const send = async (channel: Channel) => {
    const say = (n: Note) => setNote((x) => ({ ...x, [channel]: n }));
    setBusy(channel);
    setNote((x) => ({ ...x, [channel]: undefined }));
    const r = await api<Outcome>(url, { method: "POST", body: JSON.stringify({ channel, to: to[channel] }) });
    setBusy(null);
    if (!r.ok) return say({ tone: "bad", text: r.message });
    const extra = r.data.error ? ` (${r.data.error})` : "";
    if (r.data.status !== "sent") return say({ tone: "bad", text: `Not sent: ${r.data.error ?? r.data.status}` });
    if (channel === "email") return say({ tone: "ok", text: `Accepted by the mail server${extra}. Check the inbox and the spam folder.` });

    const how = r.data.viaTemplate ? " Sent as a short template, because this number has not written to iTarang in the last 24 hours." : "";
    say({ tone: "wait", text: `Accepted by WhatsApp${extra}. Waiting for delivery…${how}` });
    const id = r.data.messageId;
    const run = (latest.current = Date.now());
    for (let i = 0; id && i < 10; i++) {
      await pause(3000);
      if (latest.current !== run) return;
      const s = await api<{ status: string | null }>(`${url}?message=${encodeURIComponent(id)}`);
      if (latest.current !== run) return;
      const status = s.ok ? s.data.status : null;
      if (status === "delivered" || status === "read") return say({ tone: "ok", text: `${status === "read" ? "Delivered and read" : "Delivered to the phone"}${extra}.${how}` });
      if (status === "failed") return say({ tone: "bad", text: "WhatsApp could not deliver it to this number." });
    }
    say({ tone: "wait", text: `Accepted by WhatsApp${extra}, but delivery is not confirmed yet. The phone may be off or offline.${how}` });
  };

  const row = (channel: Channel, label: string, button: string) => (
    <div>
      <div className="flex items-end gap-3">
        <div className="min-w-0 flex-1">
          <Field label={label}>
            <input
              type={channel === "email" ? "email" : "tel"}
              value={to[channel]}
              onChange={(e) => setTo({ ...to, [channel]: channel === "whatsapp" ? e.target.value.replace(/\D/g, "").slice(0, 12) : e.target.value })}
              placeholder={channel === "email" ? "name@example.com" : "10-digit mobile"}
              className={inputCls}
            />
          </Field>
        </div>
        <Btn busy={busy === channel} disabled={busy !== null || to[channel].trim().length < 5} onClick={() => void send(channel)}>{button}</Btn>
      </div>
      <p role="status" className={`mt-1.5 text-xs empty:hidden ${TONE[note[channel]?.tone ?? "ok"]}`}>{note[channel]?.text}</p>
    </div>
  );

  return (
    <section className="rounded-2xl border border-gray-100 bg-white p-5 shadow-sm">
      <h2 className="flex items-center gap-2 text-sm font-bold text-gray-900"><MailCheck className="h-4 w-4 text-[#0047AB]" /> Test customer EMI receipt</h2>
      <p className="mt-0.5 text-xs text-gray-500">When you record an EMI payment, the customer automatically gets this receipt on WhatsApp, from your shop. Test it here: a sample with your shop name, address and contact goes to the number or email below, marked TEST. No payment is recorded.</p>
      <div className="mt-3 grid gap-4 md:grid-cols-2 md:gap-6">
        {row("whatsapp", "WhatsApp number", "Test WhatsApp")}
        {row("email", "Email", "Test email")}
      </div>
    </section>
  );
}
