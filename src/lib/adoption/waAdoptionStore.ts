/**
 * WhatsApp adoption report — the data (7 Dec 2026). SERVER ONLY.
 *
 * Reads the two message tables, attributes every message to a person, and
 * folds them with the pure rules in waAdoptionRules.ts. No table of its own:
 * everything is derived from what the two numbers already log.
 *
 * WHO IS AN EMPLOYEE
 *   assistant_wa_messages.user_id       → users (the LINK binding, E-309);
 *                                          an unlinked number is "unknown".
 *   whatsapp_onboarding_sessions.wa_phone matching
 *     whatsapp_operators.wa_phone (E-214, active or not — a deactivated
 *     operator's past usage is still theirs) or users.phone (last 10 digits)
 *                                        → employee; anyone else → dealer.
 *
 * WHO IS EXPECTED TO USE IT (the adoption denominator)
 *   assistant: every active LINK binding; onboarding: every active operator.
 *
 * Both created_at columns are timestamptz → istRangeTz.
 */

import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { istRangeTz } from "@/lib/digests/window";
import {
  buildEmployeeDays,
  dayKey,
  eventKindOf,
  istDaysBetween,
  redactDigits,
  summarizePeople,
  WA_CHANNELS,
  type EmployeeDay,
  type ExpectedActor,
  type PersonSummary,
  type WaChannel,
  type WaEvent,
} from "./waAdoptionRules";

export type WaAdoptionFilters = {
  /** "YYYY-MM-DD" IST, inclusive. */
  from: string;
  to: string;
  channel: WaChannel | "all";
  /** employees = staff (and unlinked numbers on the assistant); all = dealers too. */
  who: "employees" | "all";
};

export const MAX_RANGE_DAYS = 92;

export type ChannelTotals = { people: number; sessions: number; minutes: number; questions: number; taps: number; media: number };

export type WaAdoptionReport = {
  range: { from: string; to: string; days: number };
  filters: WaAdoptionFilters;
  generatedAt: string;
  people: PersonSummary[];
  /** One row per person × number × IST day with any message. Newest first. */
  days: EmployeeDay[];
  totals: {
    peopleUsed: number;
    peopleExpected: number;
    expectedUsed: number;
    sessions: number;
    minutes: number;
    questions: number;
    taps: number;
    media: number;
    toolCalls: number;
    actions: number;
    activeDays: number;
    openedDays: number;
    pushedDays: number;
  };
  byChannel: Record<WaChannel, ChannelTotals>;
};

type Row = Record<string, unknown>;
const rowsOf = async (q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as Row[];
const str = (v: unknown): string | null => (v == null ? null : String(v));
const iso = (v: unknown): string => (v instanceof Date ? v : new Date(String(v))).toISOString();
const last4 = (phone: string | null) => (phone ? phone.slice(-4) : "????");

const DEALER_PLACEHOLDER = /^whatsapp onboarding \(pending\)$/i;

function channels(f: WaAdoptionFilters): WaChannel[] {
  return f.channel === "all" ? WA_CHANNELS : [f.channel];
}

/** Every message on the AI Assistant number in the range, attributed. */
async function assistantEvents(f: WaAdoptionFilters): Promise<WaEvent[]> {
  const rows = await rowsOf(sql`
    SELECT m.direction, m.type, m.handling, m.text, m.created_at, m.user_id::text AS user_id, m.wa_phone,
           u.name AS u_name, u.role AS u_role,
           p.id::text AS p_id, p.name AS p_name, p.role AS p_role
      FROM assistant_wa_messages m
      LEFT JOIN users u ON u.id = m.user_id
      LEFT JOIN LATERAL (
        SELECT x.id, x.name, x.role FROM users x
         WHERE m.user_id IS NULL AND x.phone IS NOT NULL
           AND right(regexp_replace(x.phone, '[^0-9]', '', 'g'), 10) = right(m.wa_phone, 10)
         ORDER BY x.is_active DESC NULLS LAST LIMIT 1
      ) p ON TRUE
     WHERE ${istRangeTz(sql`m.created_at`, f.from, f.to)}
     ORDER BY m.created_at
  `);
  return rows.map((r) => {
    const direction = str(r.direction) === "out" ? "out" : "in";
    const uid = str(r.user_id) ?? str(r.p_id);
    const name = str(r.u_name) ?? str(r.p_name);
    const known = Boolean(uid);
    return {
      channel: "assistant",
      actorKey: known ? `u:${uid}` : `p:${str(r.wa_phone) ?? "unknown"}`,
      actorName: name?.trim() || (known ? `User ${uid!.slice(0, 8)}` : `Unlinked number …${last4(str(r.wa_phone))}`),
      actorRole: str(r.u_role) ?? str(r.p_role),
      actorKind: known ? "employee" : "unknown",
      direction,
      kind: eventKindOf(str(r.type), direction),
      text: str(r.text),
      at: iso(r.created_at),
      handling: str(r.handling),
    };
  });
}

/** Every message on the Onboarding number in the range, attributed. */
async function onboardingEvents(f: WaAdoptionFilters): Promise<WaEvent[]> {
  const rows = await rowsOf(sql`
    SELECT m.direction, m.message_type AS type, m.text_body AS text, m.created_at,
           s.wa_phone, s.wa_contact_name, a.company_name,
           o.display_name AS op_name,
           COALESCE(ou.id, u.id)::text AS u_id, COALESCE(ou.name, u.name) AS u_name, COALESCE(ou.role, u.role) AS u_role
      FROM whatsapp_messages m
      JOIN whatsapp_onboarding_sessions s ON s.id = m.session_id
      LEFT JOIN dealer_onboarding_applications a ON a.id = s.application_id
      LEFT JOIN LATERAL (
        SELECT o.display_name, o.user_id FROM whatsapp_operators o
         WHERE o.wa_phone = s.wa_phone
         ORDER BY o.is_active DESC, o.created_at LIMIT 1
      ) o ON TRUE
      LEFT JOIN users ou ON ou.id = o.user_id
      LEFT JOIN LATERAL (
        SELECT x.id, x.name, x.role FROM users x
         WHERE x.phone IS NOT NULL
           AND right(regexp_replace(x.phone, '[^0-9]', '', 'g'), 10) = right(s.wa_phone, 10)
         ORDER BY x.is_active DESC NULLS LAST LIMIT 1
      ) u ON TRUE
     WHERE ${istRangeTz(sql`m.created_at`, f.from, f.to)}
       -- A message the AI Assistant took on this number is counted as the Assistant's.
       AND NOT EXISTS (SELECT 1 FROM assistant_wa_messages am WHERE am.provider_message_id = m.provider_message_id)
     ORDER BY m.created_at
  `);
  return rows.map((r) => {
    const direction = /^out/i.test(str(r.direction) ?? "") ? "out" : "in";
    const phone = str(r.wa_phone) ?? "unknown";
    const uid = str(r.u_id);
    const opName = str(r.op_name);
    const employee = Boolean(uid || opName);
    let name: string;
    if (employee) {
      name = (str(r.u_name) ?? opName ?? "").trim() || `Operator …${last4(phone)}`;
    } else {
      const company = str(r.company_name)?.trim();
      const contact = str(r.wa_contact_name)?.trim();
      name = (company && !DEALER_PLACEHOLDER.test(company) ? company : contact) || `Dealer …${last4(phone)}`;
    }
    return {
      channel: "onboarding",
      actorKey: uid ? `u:${uid}` : `p:${phone}`,
      actorName: name,
      actorRole: str(r.u_role) ?? (employee ? "onboarding_operator" : null),
      actorKind: employee ? "employee" : "dealer",
      direction,
      kind: eventKindOf(str(r.type), direction),
      text: str(r.text),
      at: iso(r.created_at),
      handling: null,
    };
  });
}

/** Tool calls and confirmed actions per user-day on the assistant number. */
async function assistantExtras(f: WaAdoptionFilters): Promise<{ toolCalls: Map<string, number>; actions: Map<string, number> }> {
  const [tc, ac] = await Promise.all([
    rowsOf(sql`
      SELECT user_id::text AS user_id, to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS d, COUNT(*)::int AS n
        FROM assistant_tool_calls
       WHERE ${istRangeTz(sql`created_at`, f.from, f.to)}
       GROUP BY 1, 2
    `),
    rowsOf(sql`
      SELECT user_id::text AS user_id, to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS d, COUNT(*)::int AS n
        FROM assistant_actions
       WHERE status = 'confirmed' AND ${istRangeTz(sql`created_at`, f.from, f.to)}
       GROUP BY 1, 2
    `),
  ]);
  const fold = (rows: Row[]) => {
    const m = new Map<string, number>();
    for (const r of rows) if (r.user_id) m.set(dayKey(`u:${str(r.user_id)}`, "assistant", String(r.d)), Number(r.n) || 0);
    return m;
  };
  return { toolCalls: fold(tc), actions: fold(ac) };
}

/** Who is set up to use each number right now. */
export async function expectedActors(which: WaChannel[]): Promise<ExpectedActor[]> {
  const out: ExpectedActor[] = [];
  if (which.includes("assistant")) {
    const rows = await rowsOf(sql`
      SELECT DISTINCT u.id::text AS id, u.name, u.role
        FROM assistant_wa_bindings b JOIN users u ON u.id = b.user_id
       WHERE b.status = 'active'
    `);
    for (const r of rows) out.push({ actorKey: `u:${str(r.id)}`, name: (str(r.name) ?? "").trim() || `User ${String(r.id).slice(0, 8)}`, role: str(r.role), channel: "assistant" });
  }
  if (which.includes("onboarding")) {
    const rows = await rowsOf(sql`
      SELECT o.wa_phone, o.display_name, o.user_id::text AS user_id, u.name AS u_name, u.role AS u_role
        FROM whatsapp_operators o LEFT JOIN users u ON u.id = o.user_id
       WHERE o.is_active = TRUE
    `);
    for (const r of rows) {
      const uid = str(r.user_id);
      out.push({
        actorKey: uid ? `u:${uid}` : `p:${str(r.wa_phone)}`,
        name: (str(r.u_name) ?? str(r.display_name) ?? "").trim() || `Operator …${last4(str(r.wa_phone))}`,
        role: str(r.u_role) ?? "onboarding_operator",
        channel: "onboarding",
      });
    }
  }
  return out;
}

export function normalizeFilters(raw: Partial<WaAdoptionFilters>, today: string): WaAdoptionFilters {
  const ISO = /^\d{4}-\d{2}-\d{2}$/;
  let to = raw.to && ISO.test(raw.to) ? raw.to : today;
  let from = raw.from && ISO.test(raw.from) ? raw.from : istDaysBetween(addDays(today, -6), today)[0];
  if (from > to) [from, to] = [to, from];
  if (istDaysBetween(from, to).length > MAX_RANGE_DAYS) from = addDays(to, -(MAX_RANGE_DAYS - 1));
  const channel = raw.channel === "assistant" || raw.channel === "onboarding" ? raw.channel : "all";
  const who = raw.who === "all" ? "all" : "employees";
  return { from, to, channel, who };
}

function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const emptyTotals = (): ChannelTotals => ({ people: 0, sessions: 0, minutes: 0, questions: 0, taps: 0, media: 0 });

/** The whole report for a range. Throws on a DB error — callers decide how to degrade. */
export async function loadWaAdoptionReport(f: WaAdoptionFilters): Promise<WaAdoptionReport> {
  const which = channels(f);
  const [a, o, extras, expected] = await Promise.all([
    which.includes("assistant") ? assistantEvents(f) : Promise.resolve([] as WaEvent[]),
    which.includes("onboarding") ? onboardingEvents(f) : Promise.resolve([] as WaEvent[]),
    which.includes("assistant") ? assistantExtras(f) : Promise.resolve({ toolCalls: new Map<string, number>(), actions: new Map<string, number>() }),
    expectedActors(which),
  ]);
  const events = [...a, ...o].filter((e) => f.who === "all" || e.actorKind !== "dealer");
  const days = buildEmployeeDays(events, extras);
  const people = summarizePeople(days, expected);

  const byChannel: Record<WaChannel, ChannelTotals> = { assistant: emptyTotals(), onboarding: emptyTotals() };
  const peopleByChannel: Record<WaChannel, Set<string>> = { assistant: new Set(), onboarding: new Set() };
  const totals = { peopleUsed: 0, peopleExpected: 0, expectedUsed: 0, sessions: 0, minutes: 0, questions: 0, taps: 0, media: 0, toolCalls: 0, actions: 0, activeDays: 0, openedDays: 0, pushedDays: 0 };
  for (const d of days) {
    const c = byChannel[d.channel];
    c.sessions += d.sessions;
    c.minutes += d.minutes;
    c.questions += d.questions.length;
    c.taps += d.taps;
    c.media += d.media;
    if (d.inbound > 0) peopleByChannel[d.channel].add(d.personKey);
    totals.sessions += d.sessions;
    totals.minutes += d.minutes;
    totals.questions += d.questions.length;
    totals.taps += d.taps;
    totals.media += d.media;
    totals.toolCalls += d.toolCalls;
    totals.actions += d.actions;
    if (d.engagement === "active") totals.activeDays += 1;
    else if (d.engagement === "opened") totals.openedDays += 1;
    else if (d.engagement === "pushed") totals.pushedDays += 1;
  }
  for (const ch of WA_CHANNELS) byChannel[ch].people = peopleByChannel[ch].size;
  totals.peopleUsed = people.filter((p) => p.daysUsed > 0).length;
  totals.peopleExpected = people.filter((p) => p.expected).length;
  totals.expectedUsed = people.filter((p) => p.expected && p.daysUsed > 0).length;

  return {
    range: { from: f.from, to: f.to, days: istDaysBetween(f.from, f.to).length },
    filters: f,
    generatedAt: new Date().toISOString(),
    people,
    days,
    totals,
    byChannel,
  };
}

/** The full thread of one person on one number on one IST day, masked. */
export async function loadThread(p: { actorKey: string; channel: WaChannel; day: string }): Promise<WaEvent[]> {
  const f: WaAdoptionFilters = { from: p.day, to: p.day, channel: p.channel, who: "all" };
  const events = p.channel === "assistant" ? await assistantEvents(f) : await onboardingEvents(f);
  return events
    .filter((e) => e.actorKey === p.actorKey)
    .map((e) => ({ ...e, text: e.text ? redactDigits(e.text) : e.text }));
}
