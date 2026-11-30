/**
 * The CRM-wide notification emitter.
 *
 * ONE call per business event, fanned out to every party that needs to know,
 * with per-recipient copy, deep link and inline actions. It generalises the
 * buyback dispatcher's `writeBell` (src/lib/buyback/dispatch.ts) — the only part
 * of the app that ever got this right — from three hard-coded recipient parties
 * to an audience list any flow can use.
 *
 * THE RULE THAT MAKES THE BELL WORK: EVERY ROW SETS user_id.
 * `/api/notifications` is scoped by user_id. Rows written with only dealer_id
 * (which is how every dealer notification used to be written) are invisible
 * there — that is precisely why the dealer bell was permanently empty. So this
 * module resolves an audience down to actual logins and writes one row per
 * person, which also gives per-person read state. `dealer_id` is still stamped
 * on dealer rows for back-compat with anything reading it.
 *
 * BEST-EFFORT BY CONTRACT. A notification must never be the reason a business
 * action fails. Every audience is resolved and written inside its own try/catch,
 * and `emit()` itself never throws. Callers may still wrap it; they don't have
 * to.
 */
import { and, eq, inArray, isNotNull, sql, type SQL } from "drizzle-orm";

import { db } from "@/lib/db";
import {
  accounts,
  leads,
  nbfcLeadAssignments,
  nbfcTenants,
  nbfcUsers,
  notifications,
  users,
} from "@/lib/db/schema";
import { sendEmail } from "@/lib/email/mailer";
import { CHILD_DEFAULT_NAV, cleanAllowedNav, isNavAllowed, navIdForPath } from "@/lib/nbfc/portal-nav";
import { blockedDashboardsFor } from "@/lib/notifications/access";
import { isEmailLocked, linkFor, resolveEmailChannel } from "@/lib/notifications/catalog";
import { emailOverrideFor } from "@/lib/notifications/email-access";
import { partyRuleFor, resolveFileParties, type FileParties } from "@/lib/notifications/party-routing";
import {
  buildPartyWhatsApp,
  channelsForPerson,
  type TypeRule,
} from "@/lib/notifications/party-routing-rules";
import { getSessionUser } from "@/lib/nbfc/tenant";
import { getEmailTransport } from "@/lib/notifications/resolve-channel";
import {
  buildDealerWhatsAppMessage,
  dealerWhatsAppDedupeKey,
  isDealerWhatsAppType,
} from "@/lib/notifications/whatsapp-dealer";
import {
  ADMIN_PARTY,
  SYSTEM_PARTY,
  type Party,
  provenanceLine,
} from "@/lib/notifications/provenance";

export type { Party };

/**
 * Admin-side roles that receive "goes to iTarang" notifications by default.
 *
 * `partner` is here because that login runs the lead desk at sales_head scope
 * and the buyback desk at admin scope — an audience it is not in is an event it
 * never learns about, and its whole job is the two pipelines these notifications
 * describe. A partner who wants less can mute a type for the Partner dashboard
 * on the Notification Access screen (E-231); silence by omission is not a
 * setting anybody can see or undo.
 */
export const ADMIN_AUDIENCE_ROLES = ["admin", "ceo", "business_head", "sales_head", "partner"];

export type Audience =
  | { kind: "roles"; roles: string[] }
  | { kind: "user"; userId: string }
  /** Every active login whose users.dealer_id matches (accounts.id / dealer code). */
  | { kind: "dealer"; dealerId: string }
  /** Same, but the dealer is resolved from leads.dealer_id. */
  | { kind: "lead_dealer"; leadId: string }
  /** Every seat of one NBFC tenant. */
  | { kind: "nbfc"; tenantId: string }
  /** Every NBFC routed to this lead (nbfc_lead_assignments), optionally minus one. */
  | { kind: "lead_nbfc"; leadId: string; exceptTenantId?: string | null }
  | { kind: "vendor"; email?: string | null; vendorEntityId?: string | null }
  /** [E-292] Every active login of one refurbisher partner (users.refurbisher_id). */
  | { kind: "refurbisher"; refurbisherId: string };

/**
 * A one-click action rendered as a button on the notification row.
 *
 * Only for decisions that need NO input — the endpoint is POSTed as-is. Anything
 * requiring a reason, a document label or an upload sets `opensHref` and routes
 * to the page instead; a half-filled form in a dropdown helps nobody.
 *
 * Endpoints are the app's ordinary session-authenticated routes, so this adds no
 * new server surface and no new authorisation path.
 */
export interface NotifAction {
  label: string;
  endpoint: string;
  method?: "POST" | "PATCH" | "PUT";
  body?: Record<string, unknown>;
  /** Shown in a confirm() before firing. */
  confirm?: string;
  variant?: "primary" | "danger" | "neutral";
  /** Navigate to the row's href instead of calling an endpoint. */
  opensHref?: boolean;
  /** Toast/label shown after a successful call. */
  successLabel?: string;
}

export interface Recipient {
  audience: Audience;
  /** Who this copy is addressed to — the "to" half of the provenance line. */
  as: Party;
  /** The exact page this recipient should land on. Strongly recommended. */
  href?: string | null;
  actions?: NotifAction[];
  /** Per-recipient copy overrides; falls back to the event-level title/message. */
  title?: string;
  message?: string;
  /** Force email on/off for this recipient only. */
  email?: boolean;
  /** B15 — this recipient's own subject line (a dealer reads "Loan disbursed
   *  for Ravi — ₹1,20,000", the NBFC reads the event title). */
  emailSubject?: string;
  /** Extra data merged into this recipient's row only. */
  data?: Record<string, unknown>;
}

export interface EmitInput {
  /** `<domain>.<event>` — see src/lib/notifications/catalog.ts. Max 50 chars. */
  type: string;
  title: string;
  message: string;
  leadId?: string | null;
  /** Where in the journey this happened: "Field Investigation", "Step 4"… */
  stage?: string | null;
  /** Who raised it. Use `actingParty()` in a request context. */
  from?: Party;
  /** users.id of the person who did the action. Optional — read from the
   *  session when omitted; only File action alerts use it. */
  actorUserId?: string | null;
  /** Logins that must get no copy of this event (the person who did it). */
  exceptUserIds?: string[];
  to: Recipient[];
  /** Shared payload merged into every row's `data`. */
  data?: Record<string, unknown>;
  /** Overrides the catalog's per-type default for every recipient. */
  email?: boolean;
  emailSubject?: string;
}

interface ResolvedTarget {
  userId: string;
  email: string | null;
  dealerId?: string | null;
  /** Tenant whose SMTP should send this recipient's email, when NBFC-scoped. */
  tenantId?: string | null;
  /**
   * `users.role`, raw. E-231 gates the bell per dashboard, and a dashboard IS a
   * role — but `notifications` has no role column, so the only place that
   * knowledge exists is here, between resolving an audience and writing the row.
   * Compared case-insensitively everywhere; seeded roles are inconsistently
   * cased (see the "roles" case below).
   */
  role?: string | null;
}

function genId(): string {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = Math.random().toString(36).slice(2, 9).toUpperCase();
  return `NOTIF-${ts}-${rand}`;
}

/** `notifications.type` is varchar(50); a longer string would 22001 the INSERT. */
function safeType(type: string): string {
  return type.length <= 50 ? type : type.slice(0, 50);
}

async function usersWhere(where: SQL | undefined) {
  return db
    .select({
      id: users.id,
      email: users.email,
      dealer_id: users.dealer_id,
      // E-231 — the bell gate needs the recipient's dashboard, and the dashboard
      // is the role. Free: same rows, one more column.
      role: users.role,
    })
    .from(users)
    .where(where);
}

/** Turn one audience into the concrete logins that should receive a row. */
async function resolve(audience: Audience): Promise<ResolvedTarget[]> {
  switch (audience.kind) {
    case "roles": {
      const roles = audience.roles.map((r) => r.toLowerCase()).filter(Boolean);
      if (roles.length === 0) return [];
      // LOWER(role), not role: seeded rows are inconsistently cased and a
      // case-sensitive match silently returns nobody — the same trap that broke
      // the users-by-email lookups.
      const rows = await usersWhere(
        and(sql`LOWER(${users.role}) IN ${roles}`, eq(users.is_active, true)),
      );
      return rows.map((r) => ({ userId: r.id, email: r.email ?? null, role: r.role }));
    }

    case "user": {
      if (!audience.userId) return [];
      const rows = await usersWhere(eq(users.id, audience.userId));
      return rows.map((r) => ({
        userId: r.id,
        email: r.email ?? null,
        dealerId: r.dealer_id,
        role: r.role,
      }));
    }

    case "dealer": {
      if (!audience.dealerId) return [];
      const rows = await usersWhere(
        and(eq(users.dealer_id, audience.dealerId), eq(users.is_active, true)),
      );
      return rows.map((r) => ({
        userId: r.id,
        email: r.email ?? null,
        dealerId: audience.dealerId,
        role: r.role,
      }));
    }

    case "lead_dealer": {
      if (!audience.leadId) return [];
      const [lead] = await db
        .select({ dealer_id: leads.dealer_id })
        .from(leads)
        .where(eq(leads.id, audience.leadId))
        .limit(1);
      if (!lead?.dealer_id) return [];
      return resolve({ kind: "dealer", dealerId: lead.dealer_id });
    }

    case "nbfc": {
      if (!audience.tenantId) return [];
      const rows = await db
        // users.role, not nbfcUsers.role: E-231 governs the CRM dashboard, and
        // every NBFC seat is users.role = 'nbfc_partner'. The finer NBFC role
        // lives on nbfcUsers and is deliberately not what the gate reads.
        .select({ id: users.id, email: users.email, role: users.role })
        .from(nbfcUsers)
        .innerJoin(users, eq(users.id, nbfcUsers.user_id))
        .where(and(eq(nbfcUsers.tenant_id, audience.tenantId), eq(users.is_active, true)));
      return rows.map((r) => ({
        userId: r.id,
        email: r.email ?? null,
        tenantId: audience.tenantId,
        role: r.role,
      }));
    }

    case "lead_nbfc": {
      if (!audience.leadId) return [];
      const assigned = await db
        .select({ tenant_id: nbfcLeadAssignments.tenant_id })
        .from(nbfcLeadAssignments)
        .where(eq(nbfcLeadAssignments.lead_id, audience.leadId));
      const tenantIds = [...new Set(assigned.map((a) => a.tenant_id))].filter(
        (t) => t && t !== audience.exceptTenantId,
      );
      const out: ResolvedTarget[] = [];
      for (const tenantId of tenantIds) {
        out.push(...(await resolve({ kind: "nbfc", tenantId })));
      }
      return out;
    }

    case "vendor": {
      if (audience.vendorEntityId) {
        const rows = await usersWhere(
          and(eq(users.vendor_entity_id, audience.vendorEntityId), eq(users.is_active, true)),
        );
        if (rows.length > 0)
          return rows.map((r) => ({ userId: r.id, email: r.email ?? null, role: r.role }));
      }
      if (audience.email) {
        // Scoped to the vendor role so a shared address can never notify a dealer.
        const rows = await db
          .select({ id: users.id, email: users.email, role: users.role })
          .from(users)
          .where(
            and(
              eq(users.role, "scrap_vendor"),
              eq(users.is_active, true),
              isNotNull(users.email),
            ),
          );
        const wanted = audience.email.toLowerCase();
        return rows
          .filter((r) => (r.email ?? "").toLowerCase() === wanted)
          .map((r) => ({ userId: r.id, email: r.email ?? null, role: r.role }));
      }
      return [];
    }

    case "refurbisher": {
      if (!audience.refurbisherId) return [];
      const rows = await usersWhere(
        and(eq(users.refurbisher_id, audience.refurbisherId), eq(users.is_active, true)),
      );
      return rows.map((r) => ({ userId: r.id, email: r.email ?? null, role: r.role }));
    }

    default:
      return [];
  }
}

/**
 * E-388 — an NBFC login only hears about pages its NBFC admin opened for it.
 * When this copy deep-links into an NBFC portal menu (/nbfc/acquire/...,
 * /nbfc/risk, ...), seats whose allowed_nav does not include that menu are
 * dropped — a Credit Verifier with only "Acquire" gets the Acquire file
 * events, not Risk Alerts or Recovery. Ticking the menu in Settings -> Users
 * turns those notifications on from the next event. Rows with no href, or an
 * href outside the NBFC menus, are not filtered. Non-NBFC logins pass through.
 */
async function filterByNbfcMenus(targets: ResolvedTarget[], href: string | null | undefined): Promise<ResolvedTarget[]> {
  if (!href || !href.startsWith("/nbfc/") || targets.length === 0) return targets;
  const navId = navIdForPath(href.split(/[?#]/)[0]);
  if (!navId) return targets;
  const rows = await db
    .select({
      user_id: nbfcUsers.user_id,
      tenant_id: nbfcUsers.tenant_id,
      parent: nbfcUsers.parent_user_id,
      nav: nbfcUsers.allowed_nav,
    })
    .from(nbfcUsers)
    .where(inArray(nbfcUsers.user_id, targets.map((t) => t.userId)));
  if (rows.length === 0) return targets;
  return targets.filter((t) => {
    const mine = rows.filter((r) => r.user_id === t.userId);
    if (mine.length === 0) return true; // not an NBFC seat
    const m = (t.tenantId && mine.find((r) => r.tenant_id === t.tenantId)) || mine[0];
    const allowed = cleanAllowedNav(m.nav ?? null) ?? (m.parent ? [...CHILD_DEFAULT_NAV] : null);
    return isNavAllowed(allowed, navId);
  });
}

/** De-dupe rows for the same person across overlapping audiences. */
function dedupe(targets: ResolvedTarget[]): ResolvedTarget[] {
  const seen = new Set<string>();
  return targets.filter((t) => {
    if (!t.userId || seen.has(t.userId)) return false;
    seen.add(t.userId);
    return true;
  });
}

/**
 * Write one notification per (recipient audience × login), plus the matching
 * emails. Never throws.
 */
export async function emit(input: EmitInput): Promise<void> {
  const from = input.from ?? SYSTEM_PARTY;
  const type = safeType(input.type);
  // E-284 — the admin's saved answer for this type, fetched ONCE for the whole
  // fan-out (like `blocked` below) so every recipient of one event is judged
  // consistently even if the 60s cache would have expired midway through.
  // `undefined` — the common case — means nobody has overridden the code, and
  // resolveEmailChannel() falls through to emailWorthy() as it always did.
  const emailOverride = await emailOverrideFor(type);

  // Everyone already written to in THIS emit, so a person who is both (say) an
  // admin role and the lead's dealer gets the first, most specific copy only.
  const alreadyNotified = new Set<string>((input.exceptUserIds ?? []).filter(Boolean));

  // E-231 — dashboards that have muted this type in their bell. One lookup for
  // the whole fan-out, so every recipient of one event gets a consistent answer.
  // Empty (the common case) makes the filter below a no-op.
  const blocked = new Set(await blockedDashboardsFor(type));

  // 27 Nov — Sales Head "File action alerts". When this type has a saved rule,
  // the six parties of the file (action person, dealer, salesperson, Sales
  // Head, NBFC partner, NBFC child) get exactly the ticked channels; everyone
  // else keeps the built-in behaviour. No rule (the default) = no change.
  const party = await loadPartyContext(type, input.leadId, input.actorUserId);
  const bellDone = new Set<string>();
  const mailDone = new Set<string>();
  const memberChannels = (userId: string) => {
    const m = party?.parties.members.get(userId);
    return m && party ? channelsForPerson(party.rule, m.parties) : null;
  };

  for (const recipient of input.to) {
    try {
      const targets = await filterByNbfcMenus(
        dedupe(await resolve(recipient.audience)).filter((t) => !alreadyNotified.has(t.userId)),
        recipient.href,
      );
      if (targets.length === 0) continue;
      // Marked BEFORE the E-231 filter, deliberately, and on the full list. A
      // person holds one role, so a muted user would be muted by any later
      // audience too — but they would be re-resolved and EMAILED a second time,
      // because email follows `targets`, not `bellTargets`.
      targets.forEach((t) => alreadyNotified.add(t.userId));

      const title = recipient.title ?? input.title;
      const message = recipient.message ?? input.message;
      const data = {
        ...(input.data ?? {}),
        ...(recipient.data ?? {}),
        from,
        to: recipient.as,
        stage: input.stage ?? null,
        href: recipient.href ?? null,
        actions: recipient.actions ?? null,
        leadId: input.leadId ?? null,
      };

      // The E-231 gate is BELL-ONLY. A muted person stays in `targets` (so their
      // email still goes) and drops out of `bellTargets` (so no row is written).
      // Filtering `targets` instead would silence the email too, which is not
      // what "silent in the bell" means — and would let an admin stop an
      // agreement link from a settings screen.
      const bellTargets = targets.filter((t) => {
        const ch = memberChannels(t.userId);
        if (ch) return ch.bell; // a party of the file: the Sales Head's tick decides
        return !blocked.has((t.role ?? "").trim().toLowerCase());
      });
      bellTargets.forEach((t) => bellDone.add(t.userId));

      if (bellTargets.length > 0) {
        await db.insert(notifications).values(
          bellTargets.map((t) => ({
            id: genId(),
            user_id: t.userId,
            // Kept in step with user_id so anything still reading dealer_id sees
            // the row too; the feed's scope prefers user_id.
            dealer_id: t.dealerId ?? null,
            lead_id: input.leadId ?? null,
            type,
            title,
            message,
            data,
            read: false,
          })),
        );
      }

      // Locked > admin override (E-284) > per-recipient flag > code default.
      // The rule itself lives in catalog.ts, shared with the settings screen's
      // own resolver, so the two can never drift; see it for why the saved row
      // beats the `email: false` three audiences in events.ts pass.
      const sendMail = resolveEmailChannel(
        type,
        emailOverride,
        recipient.email ?? input.email,
      );
      // A party of the file is emailed only when ticked — except on the
      // EMAIL_LOCKED types (agreement / consent / sanction links).
      const mailTargets = targets.filter((t) => {
        const ch = memberChannels(t.userId);
        return !ch || ch.email || isEmailLocked(type);
      });
      if (sendMail && mailTargets.length > 0) {
        mailTargets.forEach((t) => mailDone.add(t.userId));
        await emailTargets(mailTargets, {
          subject: recipient.emailSubject ?? input.emailSubject ?? `[iTarang] ${title}`,
          title,
          message,
          provenance: provenanceLine(from, recipient.as, input.stage),
          href: recipient.href ?? null,
        });
      }
    } catch (error) {
      // Swallowed on purpose — see the module doc-block. One failed audience
      // must not stop the others, and none of them may fail the caller.
      console.error(`[notify] emit(${input.type}) failed for an audience:`, error);
    }
  }

  if (party) {
    // Custom rule: the parties' bell / email / WhatsApp come from the ticks,
    // so the two built-in WhatsApp pushes below are replaced, not doubled.
    try {
      await deliverToParties(type, input, from, party, bellDone, mailDone, alreadyNotified);
    } catch (err) {
      console.error(`[notify] party routing for ${type} failed:`, err);
    }
    return;
  }

  // Pile B items 9–10 — the dealer also hears about NBFC status changes on
  // WhatsApp. Fire-and-forget: never awaited, never throws into the caller.
  void pushDealerWhatsApp(type, input).catch((err) =>
    console.error(`[notify] WhatsApp dealer push for ${type} failed:`, err),
  );
  // 23 Nov 2026 — and the iTarang salesperson who sent the file hears the
  // important milestones on WhatsApp too (src/lib/notifications/initiator-whatsapp.ts).
  void import("./initiator-whatsapp")
    .then((m) => m.pushInitiatorWhatsApp({ type, title: input.title, message: input.message, leadId: input.leadId }))
    .catch((err) => console.error(`[notify] initiator WhatsApp for ${type} failed:`, err));
}

interface PartyContext {
  rule: TypeRule;
  parties: FileParties;
  leadId: string;
}

async function loadPartyContext(
  type: string,
  leadId: string | null | undefined,
  actorUserId?: string | null,
): Promise<PartyContext | null> {
  if (!leadId) return null;
  try {
    const rule = await partyRuleFor(type);
    if (!rule) return null;
    let actorId: string | null = actorUserId ?? null;
    if (!actorId) {
      try {
        actorId = (await getSessionUser())?.id ?? null;
      } catch {
        actorId = null; // cron / webhook — no action person
      }
    }
    const parties = await resolveFileParties(leadId, actorId);
    return parties ? { rule, parties, leadId } : null;
  } catch (err) {
    console.error(`[notify] party routing lookup for ${type} failed — built-in behaviour:`, err);
    return null;
  }
}

/** party-routing de-dupe: type|lead|phone → time, so a retried callback doesn't re-send. */
const recentPartyWa = new Map<string, number>();

async function deliverToParties(
  type: string,
  input: EmitInput,
  from: Party,
  ctx: PartyContext,
  bellDone: Set<string>,
  mailDone: Set<string>,
  alreadyNotified: Set<string>,
): Promise<void> {
  const { rule, parties, leadId } = ctx;
  const title = input.title;
  const message = input.message;
  const waPhones: { phone: string; isDealer: boolean }[] = [];

  for (const m of parties.members.values()) {
    if (input.exceptUserIds?.includes(m.userId)) continue;
    const ch = channelsForPerson(rule, m.parties);
    const portal: "dealer" | "nbfc" | "admin" =
      (m.role ?? "").toLowerCase() === "dealer" ? "dealer" : m.tenantId ? "nbfc" : "admin";
    const href = linkFor(portal, type, null, leadId);

    // Bell — only for people the built-in fan-out did not already write to.
    if (ch.bell && !bellDone.has(m.userId) && !alreadyNotified.has(m.userId)) {
      await db.insert(notifications).values({
        id: genId(),
        user_id: m.userId,
        dealer_id: portal === "dealer" ? m.dealerId : null,
        lead_id: leadId,
        type,
        title,
        message,
        data: {
          ...(input.data ?? {}),
          from,
          to: { party: portal === "nbfc" ? "nbfc" : portal, label: m.name ?? "" },
          stage: input.stage ?? null,
          href,
          actions: null,
          leadId,
          routedBy: "file_action_alerts",
        },
        read: false,
      });
      bellDone.add(m.userId);
    }

    if (ch.email && !mailDone.has(m.userId) && m.email) {
      await emailTargets([{ userId: m.userId, email: m.email, tenantId: m.tenantId }], {
        subject: input.emailSubject ?? `[iTarang] ${title}`,
        title,
        message,
        provenance: provenanceLine(from, { party: portal === "nbfc" ? "nbfc" : portal, label: m.name ?? "" }, input.stage),
        href,
      });
      mailDone.add(m.userId);
    }

    if (ch.whatsapp && m.phone) waPhones.push({ phone: m.phone, isDealer: m.parties.has("dealer") });
  }

  for (const p of parties.phones) {
    if (rule[p.party].whatsapp) waPhones.push({ phone: p.phone, isDealer: p.party === "dealer" });
  }

  const body = buildPartyWhatsApp({
    title,
    message,
    customer: parties.customer,
    reference: parties.reference,
    actor: from.actor ?? parties.actorName,
  });
  const { sendStaffWhatsApp } = await import("@/lib/whatsapp/staff-notify");
  const sent = new Set<string>();
  let dealerResult: boolean | null = null;
  const now = Date.now();
  for (const p of waPhones) {
    const ten = p.phone.replace(/\D/g, "").slice(-10);
    if (ten.length !== 10 || sent.has(ten)) continue;
    sent.add(ten);
    const key = `${type}|${leadId}|${ten}|${title}`;
    const last = recentPartyWa.get(key);
    if (last && now - last < DEALER_PUSH_DEDUPE_MS) continue;
    recentPartyWa.set(key, now);
    const res = await sendStaffWhatsApp(ten, body, {
      customer: parties.customer,
      ref: parties.reference,
      what: title,
    });
    if (p.isDealer) dealerResult = (dealerResult ?? false) || res.ok;
  }
  if (recentPartyWa.size > 500) {
    for (const [k, t] of recentPartyWa) if (now - t >= DEALER_PUSH_DEDUPE_MS) recentPartyWa.delete(k);
  }

  // Same History-card line the built-in dealer push writes.
  if (dealerResult !== null && parties.dealerId) {
    try {
      const { recordLeadFlowEvent } = await import("@/lib/whatsapp/lead-events");
      await recordLeadFlowEvent({
        leadId,
        dealerCode: parties.dealerId,
        actorKind: "system",
        actorLabel: "iTarang",
        action: "notify",
        note: `${title}${dealerResult ? "" : " (WhatsApp not delivered)"}`.slice(0, 200),
      });
    } catch (err) {
      console.error(`[notify] flow-event for ${type} lead=${leadId} failed:`, err);
    }
  }
}

/** type|lead|entity → last push time, so a retried callback doesn't re-push. */
const recentDealerPushes = new Map<string, number>();
const DEALER_PUSH_DEDUPE_MS = 10 * 60 * 1000;

async function pushDealerWhatsApp(type: string, input: EmitInput): Promise<void> {
  const leadId = input.leadId;
  if (!leadId || !isDealerWhatsAppType(type)) return;
  // Only when the event is addressed to the lead's dealer — WhatsApp mirrors
  // the bell, it never widens the audience (admin stays the single gate).
  const toDealer = input.to.some(
    (r) => r.audience.kind === "lead_dealer" || r.audience.kind === "dealer",
  );
  if (!toDealer) return;

  const key = dealerWhatsAppDedupeKey(type, leadId, input.data);
  const now = Date.now();
  const last = recentDealerPushes.get(key);
  if (last && now - last < DEALER_PUSH_DEDUPE_MS) return;
  recentDealerPushes.set(key, now);
  if (recentDealerPushes.size > 500) {
    for (const [k, t] of recentDealerPushes) {
      if (now - t >= DEALER_PUSH_DEDUPE_MS) recentDealerPushes.delete(k);
    }
  }

  // Lazy: the WhatsApp stack is heavy and emit() is imported everywhere.
  const { pushToLead, resolveLeadTarget } = await import("@/lib/whatsapp/lead-push");
  const target = await resolveLeadTarget(leadId);
  // No dealer chat (a self-serve customer lead): the copy is dealer-worded,
  // so don't send it to the customer instead.
  if (!target || target.audience !== "dealer") return;

  const result = await pushToLead(leadId, (t) => {
    const built = buildDealerWhatsAppMessage(type, {
      greetName: t.greetName,
      customerName: t.customerName,
      referenceId: t.referenceId,
      data: input.data ?? null,
    })!;
    return {
      prompt: { kind: "text", body: built.body },
      nudge: {
        template: "lead_action",
        params: [t.greetName, t.referenceId, built.whatIsNeeded],
      },
    };
  });
  // "session" means sent OR parked behind a nudge — not proof of delivery.
  console.log(`[notify] WhatsApp dealer push ${type} lead=${leadId}: ${result}`);

  // B14 — the stage shows up in the dealer's WhatsApp *History* card too.
  // Recorded even when the push came back "none": the stage happened whether
  // or not the message landed, and history is about the file, not the phone.
  try {
    const [row] = await db
      .select({ dealer_id: leads.dealer_id })
      .from(leads)
      .where(eq(leads.id, leadId))
      .limit(1);
    if (row?.dealer_id) {
      const { recordLeadFlowEvent } = await import("@/lib/whatsapp/lead-events");
      await recordLeadFlowEvent({
        leadId,
        dealerCode: row.dealer_id,
        actorKind: "system",
        actorLabel: "iTarang",
        action: "notify",
        note: `${input.title}${result === "none" ? " (WhatsApp not delivered)" : ""}`.slice(0, 200),
      });
    }
  } catch (err) {
    console.error(`[notify] flow-event for ${type} lead=${leadId} failed:`, err);
  }
}

const APP_URL = () =>
  process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || "https://app.itarang.com";

async function emailTargets(
  targets: ResolvedTarget[],
  mail: { subject: string; title: string; message: string; provenance: string | null; href: string | null },
): Promise<void> {
  const to = targets.map((t) => t.email).filter((e): e is string => !!e);
  if (to.length === 0) return;

  const link = mail.href ? `${APP_URL().replace(/\/+$/, "")}${mail.href}` : null;
  const html = [
    `<p><strong>${escapeHtml(mail.title)}</strong></p>`,
    `<p>${escapeHtml(mail.message)}</p>`,
    mail.provenance ? `<p style="color:#64748b;font-size:12px">${escapeHtml(mail.provenance)}</p>` : "",
    link ? `<p><a href="${link}">Open in iTarang →</a></p>` : "",
  ].join("");
  const text = [mail.title, "", mail.message, mail.provenance ?? "", link ?? ""]
    .filter(Boolean)
    .join("\n");

  // An NBFC recipient's mail goes through that tenant's own gateway when it has
  // configured one (§15.5); everyone else uses the platform-global transport.
  const tenantId = targets.find((t) => t.tenantId)?.tenantId ?? null;
  try {
    if (tenantId) {
      const { transporter, from } = await getEmailTransport(tenantId);
      await transporter.sendMail({ from, to, subject: mail.subject, text, html });
      return;
    }
    await sendEmail({ to, subject: mail.subject, text, html });
  } catch (error) {
    console.error("[notify] email send failed:", error);
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/* ------------------------------------------------------------------ *
 * Convenience audience builders — keep call sites at one line each.
 * ------------------------------------------------------------------ */

export const toAdmins = (
  opts: { href?: string | null; actions?: NotifAction[]; title?: string; message?: string; email?: boolean } = {},
): Recipient => ({
  audience: { kind: "roles", roles: ADMIN_AUDIENCE_ROLES },
  as: ADMIN_PARTY,
  ...opts,
});

export const toLeadDealer = (
  leadId: string,
  opts: {
    href?: string | null;
    actions?: NotifAction[];
    title?: string;
    message?: string;
    email?: boolean;
    emailSubject?: string;
  } = {},
): Recipient => ({
  audience: { kind: "lead_dealer", leadId },
  as: { party: "dealer", label: "Dealer" },
  href: opts.href ?? `/dealer-portal/leads/${leadId}`,
  ...opts,
});

export const toNbfc = (
  tenantId: string,
  label: string,
  opts: { href?: string | null; actions?: NotifAction[]; title?: string; message?: string; email?: boolean } = {},
): Recipient => ({
  audience: { kind: "nbfc", tenantId },
  as: { party: "nbfc", label },
  ...opts,
});

export const toLeadNbfcs = (
  leadId: string,
  opts: {
    href?: string | null;
    actions?: NotifAction[];
    title?: string;
    message?: string;
    email?: boolean;
    exceptTenantId?: string | null;
  } = {},
): Recipient => ({
  audience: { kind: "lead_nbfc", leadId, exceptTenantId: opts.exceptTenantId ?? null },
  as: { party: "nbfc", label: "NBFC partner" },
  href: opts.href ?? `/nbfc/acquire/${leadId}`,
  ...opts,
});

/** Display name of the NBFC tenant, for the "to" label. Best-effort. */
export async function tenantDisplayName(tenantId: string): Promise<string> {
  try {
    const [row] = await db
      .select({ name: nbfcTenants.display_name })
      .from(nbfcTenants)
      .where(eq(nbfcTenants.id, tenantId))
      .limit(1);
    return row?.name || "NBFC partner";
  } catch {
    return "NBFC partner";
  }
}

/** Business name for a dealer account id, for the "to" label. Best-effort. */
export async function dealerDisplayName(dealerId: string | null | undefined): Promise<string> {
  if (!dealerId) return "Dealer";
  try {
    const [row] = await db
      .select({ name: accounts.business_entity_name })
      .from(accounts)
      .where(eq(accounts.id, dealerId))
      .limit(1);
    return row?.name || dealerId;
  } catch {
    return dealerId;
  }
}
