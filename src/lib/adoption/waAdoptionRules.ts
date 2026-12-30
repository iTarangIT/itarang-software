/**
 * WhatsApp adoption report — the rules (7 Dec 2026, "WhatsApp Assistant –
 * Adoption Report", owner Rushikesh). PURE: no I/O, so every rule here is
 * unit-tested in __tests__/waAdoptionRules.test.ts.
 *
 * The management question is "are employees actually using the WhatsApp
 * assistant, or just opening it?" — answered per employee, per IST day, for
 * BOTH features, whichever company WhatsApp number carried the message (since
 * 30 Dec 2026 the AI Assistant can also run on the Onboarding number):
 *
 *   assistant   — the AI Assistant number (assistant_wa_messages, E-309):
 *                 ASMs / ISRs linked by Supabase user id.
 *   onboarding  — the dealer Onboarding number (whatsapp_messages, E-167):
 *                 the onboarding team (whatsapp_operators, E-214) files dealer
 *                 applications from their own phones; dealers write there too.
 *
 * DEFINITIONS (what the numbers in the report mean)
 *   Session        a run of messages with no gap longer than SESSION_GAP_MIN
 *                  between consecutive messages (either direction). A run with
 *                  no inbound message is NOT a session — the CRM pushed
 *                  something (a reminder, a digest) and the person never
 *                  replied; it is counted as "pushed" instead.
 *   Duration       first message → last message of each session, at least
 *                  MIN_SESSION_MIN per session (one quick question is not
 *                  "0 minutes" of use).
 *   Question       an inbound TEXT or VOICE NOTE with words in it — what the
 *                  employee actually typed or said. Button taps, images,
 *                  documents, locations and LINK codes are counted separately.
 *   Engagement     per employee-day:
 *                    active  — asked ≥ ACTIVE_MIN_QUESTIONS questions, or any
 *                              tool call / confirmed action / upload, or
 *                              ≥ ACTIVE_MIN_TAPS button taps (a dealer file
 *                              on the onboarding number is mostly taps)
 *                    opened  — replied at least once but did none of that
 *                    pushed  — only received messages, never replied
 *                    none    — nothing at all
 *
 * Text shown in the report is MASKED: any run of 6+ digits (phone numbers,
 * Aadhaar, OTP / LINK codes, account numbers) keeps its last 4 digits only.
 */

export type WaChannel = "assistant" | "onboarding";
export const WA_CHANNELS: WaChannel[] = ["assistant", "onboarding"];
export const CHANNEL_LABEL: Record<WaChannel, string> = {
  assistant: "AI Assistant",
  onboarding: "Onboarding",
};

export type ActorKind = "employee" | "dealer" | "unknown";
export type EventKind = "text" | "voice" | "tap" | "media" | "location" | "template" | "other";

/** One message, from either number, already attributed to a person. */
export type WaEvent = {
  channel: WaChannel;
  /** "u:<users.id>" when the person has a CRM login, else "p:<wa phone>". */
  actorKey: string;
  actorName: string;
  actorRole: string | null;
  actorKind: ActorKind;
  direction: "in" | "out";
  kind: EventKind;
  text: string | null;
  /** ISO instant. */
  at: string;
  /** assistant_wa_messages.handling — tells a LINK code from a question. */
  handling?: string | null;
};

export type Question = { at: string; text: string; kind: "text" | "voice" };

export type WaSession = {
  start: string;
  end: string;
  inbound: number;
  outbound: number;
  questions: Question[];
  taps: number;
  voice: number;
  media: number;
  /** Minutes, floored at MIN_SESSION_MIN when the person wrote at least once. */
  minutes: number;
};

export type Engagement = "active" | "opened" | "pushed" | "none";
export const ENGAGEMENT_LABEL: Record<Engagement, string> = {
  active: "Actively using",
  opened: "Opened only",
  pushed: "Received messages, no reply",
  none: "No usage",
};

export type EmployeeDay = {
  actorKey: string;
  personKey: string;
  name: string;
  role: string | null;
  actorKind: ActorKind;
  channel: WaChannel;
  /** "YYYY-MM-DD", IST. */
  day: string;
  sessions: number;
  minutes: number;
  inbound: number;
  outbound: number;
  questions: Question[];
  taps: number;
  voice: number;
  media: number;
  toolCalls: number;
  actions: number;
  engagement: Engagement;
  sessionList: WaSession[];
};

export const SESSION_GAP_MIN = 30;
export const MIN_SESSION_MIN = 1;
export const ACTIVE_MIN_QUESTIONS = 2;
export const ACTIVE_MIN_TAPS = 5;

const IST = "Asia/Kolkata";

/** The IST calendar day of an instant, "YYYY-MM-DD". */
export function istDayOf(at: string | Date): string {
  const d = typeof at === "string" ? new Date(at) : at;
  return d.toLocaleDateString("en-CA", { timeZone: IST });
}

/** "HH:MM" IST. */
export function istTimeOf(at: string | Date): string {
  const d = typeof at === "string" ? new Date(at) : at;
  return d.toLocaleTimeString("en-GB", { timeZone: IST, hour: "2-digit", minute: "2-digit" });
}

/** Every IST day from `from` to `to` inclusive ("YYYY-MM-DD" both). */
export function istDaysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  const a = new Date(`${from}T00:00:00Z`);
  const b = new Date(`${to}T00:00:00Z`);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime()) || a > b) return out;
  for (let t = a.getTime(); t <= b.getTime(); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/**
 * Runs of 6+ digits keep their last 4 (8+ digits) or nothing (6–7 digits);
 * an e-mail address keeps its first two letters and its domain.
 */
export function redactDigits(text: string): string {
  return text
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (m) => {
      const [local, domain] = m.split("@");
      return `${local.slice(0, 2)}${"•".repeat(Math.max(1, local.length - 2))}@${domain}`;
    })
    .replace(/\d{6,}/g, (m) => (m.length >= 8 ? `${"•".repeat(m.length - 4)}${m.slice(-4)}` : "•".repeat(m.length)));
}

/** The LINK / verification steps are not questions, whatever was typed. */
const NOT_A_QUESTION_HANDLING = /^(link|unlinked|verify|otp)/i;

export function isQuestion(e: WaEvent): boolean {
  if (e.direction !== "in") return false;
  if (e.kind !== "text" && e.kind !== "voice") return false;
  if (!e.text || !e.text.trim()) return false;
  if (e.handling && NOT_A_QUESTION_HANDLING.test(e.handling)) return false;
  return true;
}

/** `assistant_wa_messages.type` / `whatsapp_messages.message_type` → EventKind. */
export function eventKindOf(type: string | null | undefined, direction: "in" | "out"): EventKind {
  const t = (type ?? "").toLowerCase();
  if (t === "text") return "text";
  if (t === "audio" || t === "voice") return "voice";
  if (t === "interactive" || t === "button" || t === "buttons" || t === "list" || t === "flow") return direction === "in" ? "tap" : "other";
  if (t === "image" || t === "document" || t === "video" || t === "sticker") return "media";
  if (t === "location" || t === "location_request") return "location";
  if (t === "template") return "template";
  return "other";
}

function minutesBetween(a: string, b: string): number {
  return Math.max(0, (new Date(b).getTime() - new Date(a).getTime()) / 60_000);
}

/**
 * Split one person's messages of one day into sessions. Events may arrive in
 * any order. A run with no inbound message is returned too (inbound = 0) so
 * the caller can count it as "pushed"; it is not a session.
 */
export function sessionize(events: WaEvent[], gapMin: number = SESSION_GAP_MIN): WaSession[] {
  const sorted = [...events].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
  const out: WaSession[] = [];
  let cur: WaSession | null = null;
  for (const e of sorted) {
    if (!cur || minutesBetween(cur.end, e.at) > gapMin) {
      cur = { start: e.at, end: e.at, inbound: 0, outbound: 0, questions: [], taps: 0, voice: 0, media: 0, minutes: 0 };
      out.push(cur);
    }
    cur.end = e.at;
    if (e.direction === "in") {
      cur.inbound += 1;
      if (e.kind === "tap") cur.taps += 1;
      if (e.kind === "voice") cur.voice += 1;
      if (e.kind === "media") cur.media += 1;
      if (isQuestion(e)) cur.questions.push({ at: e.at, text: redactDigits(e.text!.trim()), kind: e.kind === "voice" ? "voice" : "text" });
    } else {
      cur.outbound += 1;
    }
  }
  for (const s of out) {
    s.minutes = s.inbound > 0 ? Math.max(MIN_SESSION_MIN, Math.round(minutesBetween(s.start, s.end))) : 0;
  }
  return out;
}

export function engagementOf(d: {
  inbound: number;
  outbound: number;
  questions: number;
  taps: number;
  media: number;
  toolCalls: number;
  actions: number;
}): Engagement {
  if (d.inbound === 0) return d.outbound > 0 ? "pushed" : "none";
  if (d.questions >= ACTIVE_MIN_QUESTIONS || d.toolCalls >= 1 || d.actions >= 1 || d.media >= 1 || d.taps >= ACTIVE_MIN_TAPS) return "active";
  return "opened";
}

/** Key of the per-(person, number, day) extras maps. */
export const dayKey = (actorKey: string, channel: WaChannel, day: string) => `${actorKey}|${channel}|${day}`;

/** A login id merges a person across both numbers; otherwise the name does. */
export function personKeyOf(actorKey: string, name: string): string {
  if (actorKey.startsWith("u:")) return actorKey;
  const n = name.trim().toLowerCase().replace(/\s+/g, " ");
  return n ? `n:${n}` : actorKey;
}

const nameKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * A person who is an operator by PHONE on the onboarding number and a linked
 * LOGIN on the assistant would otherwise be two people. When exactly one login
 * carries that name, the phone-keyed rows take the login's key.
 */
export function loginKeyByName(keys: Array<{ actorKey: string; name: string }>): Map<string, string> {
  const seen = new Map<string, Set<string>>();
  for (const k of keys) {
    if (!k.actorKey.startsWith("u:")) continue;
    const n = nameKey(k.name);
    if (!n) continue;
    (seen.get(n) ?? seen.set(n, new Set()).get(n)!).add(k.actorKey);
  }
  const out = new Map<string, string>();
  for (const [n, ids] of seen) if (ids.size === 1) out.set(n, [...ids][0]);
  return out;
}

export function unifiedPersonKey(actorKey: string, name: string, byName: Map<string, string>): string {
  if (actorKey.startsWith("u:")) return actorKey;
  return byName.get(nameKey(name)) ?? personKeyOf(actorKey, name);
}

/**
 * Fold attributed messages into employee-day rows. `toolCalls` / `actions`
 * are counts keyed by dayKey() (assistant number only; the onboarding number
 * has neither).
 */
export function buildEmployeeDays(
  events: WaEvent[],
  extras: { toolCalls?: Map<string, number>; actions?: Map<string, number> } = {},
): EmployeeDay[] {
  const groups = new Map<string, WaEvent[]>();
  for (const e of events) {
    const k = dayKey(e.actorKey, e.channel, istDayOf(e.at));
    const g = groups.get(k);
    if (g) g.push(e);
    else groups.set(k, [e]);
  }
  const byName = loginKeyByName(events.map((e) => ({ actorKey: e.actorKey, name: e.actorName })));
  const rows: EmployeeDay[] = [];
  for (const [k, g] of groups) {
    const first = g[0];
    const day = k.split("|")[2];
    const sessionList = sessionize(g);
    const real = sessionList.filter((s) => s.inbound > 0);
    const questions = real.flatMap((s) => s.questions).sort((a, b) => a.at.localeCompare(b.at));
    const sum = (f: (s: WaSession) => number) => sessionList.reduce((t, s) => t + f(s), 0);
    const toolCalls = extras.toolCalls?.get(k) ?? 0;
    const actions = extras.actions?.get(k) ?? 0;
    const inbound = sum((s) => s.inbound);
    const outbound = sum((s) => s.outbound);
    const taps = sum((s) => s.taps);
    const media = sum((s) => s.media);
    rows.push({
      actorKey: first.actorKey,
      personKey: unifiedPersonKey(first.actorKey, first.actorName, byName),
      name: first.actorName,
      role: first.actorRole,
      actorKind: first.actorKind,
      channel: first.channel,
      day,
      sessions: real.length,
      minutes: real.reduce((t, s) => t + s.minutes, 0),
      inbound,
      outbound,
      questions,
      taps,
      voice: sum((s) => s.voice),
      media,
      toolCalls,
      actions,
      engagement: engagementOf({ inbound, outbound, questions: questions.length, taps, media, toolCalls, actions }),
      sessionList,
    });
  }
  return rows.sort((a, b) => b.day.localeCompare(a.day) || a.name.localeCompare(b.name) || a.channel.localeCompare(b.channel));
}

/** "2 h 05 min", "45 min", "< 1 min". */
export function minutesText(min: number): string {
  if (min <= 0) return "0 min";
  if (min < 1) return "< 1 min";
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return h ? `${h} h ${String(m).padStart(2, "0")} min` : `${m} min`;
}

export type PersonSummary = {
  personKey: string;
  name: string;
  role: string | null;
  actorKind: ActorKind;
  channels: WaChannel[];
  /** Listed as a user of the number (linked login / active operator). */
  expected: boolean;
  daysUsed: number;
  daysActive: number;
  sessions: number;
  minutes: number;
  questions: number;
  taps: number;
  media: number;
  toolCalls: number;
  actions: number;
  lastUsed: string | null;
};

export type ExpectedActor = { actorKey: string; name: string; role: string | null; channel: WaChannel };

/** Per-person totals over the range, with the expected-but-silent people added at zero. */
export function summarizePeople(days: EmployeeDay[], expected: ExpectedActor[] = []): PersonSummary[] {
  const map = new Map<string, PersonSummary>();
  const usedDays = new Map<string, Set<string>>();
  const activeDays = new Map<string, Set<string>>();
  for (const d of days) {
    let p = map.get(d.personKey);
    if (!p) {
      p = { personKey: d.personKey, name: d.name, role: d.role, actorKind: d.actorKind, channels: [], expected: false, daysUsed: 0, daysActive: 0, sessions: 0, minutes: 0, questions: 0, taps: 0, media: 0, toolCalls: 0, actions: 0, lastUsed: null };
      map.set(d.personKey, p);
    }
    if (!p.channels.includes(d.channel)) p.channels.push(d.channel);
    // The login's role beats the "onboarding_operator" placeholder of a phone-keyed row.
    if (d.actorKey.startsWith("u:") && d.role) p.role = d.role;
    if (d.inbound > 0) {
      (usedDays.get(d.personKey) ?? usedDays.set(d.personKey, new Set()).get(d.personKey)!).add(d.day);
      if (!p.lastUsed || d.day > p.lastUsed) p.lastUsed = d.day;
    }
    if (d.engagement === "active") (activeDays.get(d.personKey) ?? activeDays.set(d.personKey, new Set()).get(d.personKey)!).add(d.day);
    p.sessions += d.sessions;
    p.minutes += d.minutes;
    p.questions += d.questions.length;
    p.taps += d.taps;
    p.media += d.media;
    p.toolCalls += d.toolCalls;
    p.actions += d.actions;
  }
  const byName = loginKeyByName([...days.map((d) => ({ actorKey: d.actorKey, name: d.name })), ...expected]);
  for (const x of expected) {
    const pk = unifiedPersonKey(x.actorKey, x.name, byName);
    let p = map.get(pk);
    if (!p) {
      p = { personKey: pk, name: x.name, role: x.role, actorKind: "employee", channels: [], expected: true, daysUsed: 0, daysActive: 0, sessions: 0, minutes: 0, questions: 0, taps: 0, media: 0, toolCalls: 0, actions: 0, lastUsed: null };
      map.set(pk, p);
    }
    p.expected = true;
    if (!p.channels.includes(x.channel)) p.channels.push(x.channel);
  }
  for (const p of map.values()) {
    p.daysUsed = usedDays.get(p.personKey)?.size ?? 0;
    p.daysActive = activeDays.get(p.personKey)?.size ?? 0;
    p.channels.sort();
  }
  return [...map.values()].sort((a, b) => b.sessions - a.sessions || b.minutes - a.minutes || a.name.localeCompare(b.name));
}
