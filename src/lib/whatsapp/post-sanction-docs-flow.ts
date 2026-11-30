/**
 * E-399 (28 Nov 2026) — post-sanction documents over WhatsApp.
 *
 * Replaces the old optional Step-4 "Extra documents (≤10)" offer in the
 * new-lead ladder: documents for the lender are now collected AFTER the NBFC
 * sanctions — battery installation photos, the invoice, and anything else
 * ("other", with a name) — the same table the web Step-5 card writes
 * (lead_post_sanction_docs, src/lib/leads/post-sanction-docs.ts).
 *
 * Reached three ways:
 *   • the sanction push (pushPostSanctionPrompt) to the file's dealer AND the
 *     iTarang salesperson who sent the file, each with a "📎 Upload docs"
 *     button (`ps_start:<leadId>`);
 *   • Save Drafts → "<customer> · Post-sanction docs" (parked at sanction);
 *   • re-tapping the button any time later.
 *
 * Chat: DC_PSD_TYPE (what is it? Installation photo / Invoice / Other) →
 * DC_PSD_LABEL (only for Other: its name) → DC_PSD_WAIT (one file per
 * message; Done ends the batch). One bell + email + WhatsApp notice per batch
 * (announcePostSanctionUpload), never per file.
 */
import { and, eq, inArray } from "drizzle-orm";

import { db } from "@/lib/db/index";
import { leadDealerReviews, users, whatsappOperators } from "@/lib/db/schema";
import {
  POST_SANCTION_DOC_LABELS,
  POST_SANCTION_MAX_BYTES,
  POST_SANCTION_MAX_FILES,
  type PostSanctionDocType,
  type PostSanctionUser,
  PostSanctionError,
  announcePostSanctionUpload,
  listPostSanctionDocs,
  postSanctionFacts,
  recordPostSanctionFiles,
  summarize,
  summaryLine,
} from "@/lib/leads/post-sanction-docs";
import { recordWhatsAppKycStep } from "@/lib/kyc/kycWhatsAppLog";

import { normalizeMobile, type ActiveDealer } from "./customer-lead";
import { docBatchButtons, docGotIt, isDocDone, isDocNext } from "./doc-buttons";
import { getAdapter } from "./index";
import { leadActionId } from "./leadActionButton";
import { registerLeadAction } from "./leadActionReply";
import {
  pushToLeadDealer,
  pushToTarget,
  resolveInitiatorTarget,
  resolveLeadTarget,
  type LeadMessageSpec,
  type LeadPushTarget,
} from "./lead-push";
import { registerLeadState } from "./lead-states";
import {
  type Ctx,
  type SessionRow,
  loadSession,
  mergeContext,
  patchLeadSub,
  reply,
  setSession,
} from "./session-store";
import { saveMedia } from "./storage";
import type { InboundEvent, ReplyButton } from "./types";
import { oneLine } from "./window";

/** "What are you sending?" */
export const DC_PSD_TYPE = "DC_PSD_TYPE";
/** Name of an "other" document. Free text is the payload here. */
export const DC_PSD_LABEL = "DC_PSD_LABEL";
/** Accepting files, one per message. */
export const DC_PSD_WAIT = "DC_PSD_WAIT";

const TYPE_BUTTONS: ReplyButton[] = [
  { id: "psd_photo", title: "📷 Install photos" },
  { id: "psd_invoice", title: "🧾 Invoice" },
  { id: "psd_other", title: "📄 Other document" },
];

const LATER_RE = /^(later|stop|menu|baad mein|baad me|ruko|band|बाद में|रुको|बंद)$/i;

type PsdCtx = NonNullable<NonNullable<Ctx["lead"]>["psd"]>;

function psdCtx(session: SessionRow): { leadId?: string; psd: PsdCtx } {
  const ctx = (session.context ?? {}) as Ctx;
  return { leadId: ctx.lead?.leadId, psd: ctx.lead?.psd ?? {} };
}

function text(event: InboundEvent): string {
  return (event.text ?? "").trim();
}

function acceptsMedia(event: InboundEvent): boolean {
  return event.type === "image" || event.type === "document" || event.type === "video";
}

function typeFromText(t: string): PostSanctionDocType | null {
  const s = t.toLowerCase();
  if (s === "psd_photo" || /photo|install|फोटो/.test(s)) return "installation_photo";
  if (s === "psd_invoice" || /invoice|bill|बिल/.test(s)) return "invoice";
  if (s === "psd_other" || /other|dusra|anya|अन्य/.test(s)) return "other";
  return null;
}

function typeName(t: PostSanctionDocType | undefined, label?: string | null): string {
  if (t === "other" && label) return label;
  return t ? POST_SANCTION_DOC_LABELS[t] : "document";
}

// ---------------------------------------------------------------------------
// Who is uploading (the dealer, or the iTarang salesperson who sent the file)
// ---------------------------------------------------------------------------

async function userRow(id: string): Promise<PostSanctionUser | null> {
  const [u] = await db
    .select({ id: users.id, role: users.role, name: users.name, email: users.email, dealer_id: users.dealer_id })
    .from(users)
    .where(eq(users.id, id))
    .limit(1);
  return u ?? null;
}

async function uploaderFor(session: SessionRow, waPhone: string, dealer: ActiveDealer, leadId: string): Promise<PostSanctionUser> {
  // 1. The salesperson who sent this file in (their own WhatsApp).
  const caller = normalizeMobile(waPhone);
  if (caller) {
    const reviews = await db
      .select({ phone: leadDealerReviews.initiator_wa_phone, userId: leadDealerReviews.initiated_by_user_id })
      .from(leadDealerReviews)
      .where(eq(leadDealerReviews.lead_id, leadId));
    for (const r of reviews) {
      if (!r.userId) continue;
      const phones: (string | null)[] = [r.phone];
      const [u] = await db.select({ phone: users.phone }).from(users).where(eq(users.id, r.userId)).limit(1);
      phones.push(u?.phone ?? null);
      const ops = await db
        .select({ phone: whatsappOperators.wa_phone })
        .from(whatsappOperators)
        .where(and(eq(whatsappOperators.user_id, r.userId), eq(whatsappOperators.is_active, true)));
      phones.push(...ops.map((o) => o.phone));
      if (phones.some((p) => p && normalizeMobile(p) === caller)) {
        const row = await userRow(r.userId);
        if (row) return row;
      }
    }
  }
  // 2. An iTarang operator hub.
  if (session.operator_id) {
    const [op] = await db
      .select({ userId: whatsappOperators.user_id })
      .from(whatsappOperators)
      .where(inArray(whatsappOperators.id, [session.operator_id]))
      .limit(1);
    if (op?.userId) {
      const row = await userRow(op.userId);
      if (row) return row;
    }
  }
  // 3. The dealer's console (the dealer, or one of the dealer's salespersons).
  const base = (await userRow(dealer.uploaderId)) ?? { id: dealer.uploaderId, role: "dealer" };
  const name =
    dealer.actor?.role === "salesperson" && dealer.actor.displayName
      ? `${dealer.actor.displayName} (${dealer.dealerName})`
      : base.name ?? dealer.dealerName;
  return { ...base, name };
}

/**
 * Leave the step. A salesperson's operator hub runs this flow as a "customer
 * flow" turn (operator-orchestrator) — hand it back to the operator menu, not
 * the dealer console's DC_MENU.
 */
async function backToMenu(session: SessionRow): Promise<void> {
  if (session.session_kind === "operator_hub") {
    await mergeContext(session, (ctx) => {
      ctx.flow = undefined;
    });
    await setSession(session.id, { current_state: "OP_MENU" });
    return;
  }
  await setSession(session.id, { current_state: "DC_MENU" });
}

// ---------------------------------------------------------------------------
// Entry: the button / Save Drafts
// ---------------------------------------------------------------------------

async function askType(session: SessionRow, leadId: string, intro?: string): Promise<void> {
  const docs = await listPostSanctionDocs(leadId).catch(() => []);
  const s = summarize(docs);
  const missing = s.missing.map((t) => POST_SANCTION_DOC_LABELS[t]);
  await setSession(session.id, { current_state: DC_PSD_TYPE });
  await reply(
    session,
    (intro ? `${intro}\n\n` : "") +
      `📎 *Post-sanction documents*\n\nUploaded so far: ${summaryLine(docs)}.` +
      (missing.length ? `\nStill needed: *${missing.join("*, *")}*.` : "\nThe required documents are in. ✅") +
      `\n\nWhat are you sending now?`,
    TYPE_BUTTONS,
  );
}

/** `ps_start:<leadId>` — open the upload for this lead. */
async function onPostSanctionStart(
  session: SessionRow,
  event: InboundEvent,
  dealer: ActiveDealer,
  leadId: string,
): Promise<void> {
  const facts = await postSanctionFacts(leadId);
  if (!facts) {
    await reply(session, "I couldn't find that application. Send *menu* to continue.");
    return;
  }
  if (!facts.sanctioned) {
    await reply(
      session,
      `The loan for *${facts.customer}* is not sanctioned yet — post-sanction documents open after the lender sanctions.`,
    );
    return;
  }
  const uploader = await uploaderFor(session, event.waPhone, dealer, leadId);
  await mergeContext(session, (ctx) => {
    if (ctx.parked) delete ctx.parked[leadId];
    ctx.lead = { ...(ctx.lead ?? {}), leadId, customerName: facts.customer };
  });
  await patchLeadSub(session.id, "psd", {
    uploaderId: uploader.id,
    uploaderRole: uploader.role ?? null,
    uploaderName: uploader.name ?? null,
    docType: null,
    label: null,
    batchIds: [],
  });
  try {
    await askType(await loadSession(session.id), leadId, `👤 Customer: *${facts.customer}* · Ref ${facts.reference}`);
  } catch (err) {
    if (err instanceof PostSanctionError) {
      await backToMenu(session);
      await reply(session, err.message);
      return;
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// DC_PSD_TYPE
// ---------------------------------------------------------------------------

async function onTypeChoice(session: SessionRow, event: InboundEvent, dealer: ActiveDealer): Promise<void> {
  const { leadId } = psdCtx(session);
  if (!leadId) return await lostTrack(session);
  const t = text(event);
  if (LATER_RE.test(t) || isDocDone(t)) return await finishBatch(session, dealer, leadId);
  if (acceptsMedia(event)) {
    await reply(session, "First tell me what this file is, then send it again:", TYPE_BUTTONS);
    return;
  }
  const docType = typeFromText(t);
  if (!docType) {
    await reply(session, "Tap what you are sending — *Install photos*, *Invoice* or *Other document*.", TYPE_BUTTONS);
    return;
  }
  await patchLeadSub(session.id, "psd", { docType, label: null });
  if (docType === "other") {
    await setSession(session.id, { current_state: DC_PSD_LABEL });
    await reply(session, "What is the document called? (e.g. *Delivery challan*, *Physical inspection report*)");
    return;
  }
  await setSession(session.id, { current_state: DC_PSD_WAIT });
  await reply(
    session,
    `Send the *${typeName(docType)}* now — photo or PDF, one per message (up to 50 MB each). Tap *Done* when finished.`,
    docBatchButtons(),
  );
}

async function onLabel(session: SessionRow, event: InboundEvent, dealer: ActiveDealer): Promise<void> {
  const { leadId } = psdCtx(session);
  if (!leadId) return await lostTrack(session);
  const t = text(event);
  if (LATER_RE.test(t)) return await finishBatch(session, dealer, leadId);
  if (!t || acceptsMedia(event) || t.length < 2) {
    await reply(session, "Please type the document's name first (e.g. *Delivery challan*).");
    return;
  }
  const label = t.slice(0, 120);
  await patchLeadSub(session.id, "psd", { label });
  await setSession(session.id, { current_state: DC_PSD_WAIT });
  await reply(session, `Send *${label}* now — photo or PDF, one per message. Tap *Done* when finished.`, docBatchButtons());
}

// ---------------------------------------------------------------------------
// DC_PSD_WAIT — one file per message
// ---------------------------------------------------------------------------

async function onFile(session: SessionRow, event: InboundEvent, dealer: ActiveDealer): Promise<void> {
  const { leadId, psd } = psdCtx(session);
  if (!leadId) return await lostTrack(session);
  const docType = (psd.docType ?? null) as PostSanctionDocType | null;
  if (!docType) return await askType(session, leadId);

  if (!acceptsMedia(event)) {
    const t = text(event);
    if (isDocDone(t) || LATER_RE.test(t)) return await finishBatch(session, dealer, leadId);
    if (isDocNext(t)) {
      await reply(session, `Send the next *${typeName(docType, psd.label)}* file now.`, docBatchButtons());
      return;
    }
    const other = typeFromText(t);
    if (other) return await onTypeChoice(session, event, dealer);
    await reply(
      session,
      `Please send the *${typeName(docType, psd.label)}* as a photo or PDF, or tap *Done*.`,
      docBatchButtons(),
    );
    return;
  }
  if (!event.mediaProviderId) {
    await reply(session, "That file didn't come through. Please send it again.");
    return;
  }

  const facts = await postSanctionFacts(leadId);
  if (!facts?.sanctioned) {
    await backToMenu(session);
    await reply(session, "This application is not sanctioned, so the file was not saved.");
    return;
  }

  let stored: { url: string; name: string; mime: string; size: number };
  try {
    const media = await getAdapter().downloadMedia(event.mediaProviderId);
    if (media.buffer.length > POST_SANCTION_MAX_BYTES) {
      await reply(session, "⚠️ That file is over 50 MB, so it wasn't saved. Please send a smaller file.");
      return;
    }
    const mimeType = media.mimeType || event.mimeType || "application/octet-stream";
    const saved = await saveMedia({
      buffer: media.buffer,
      mimeType,
      keyPrefix: `leads/${leadId}/post-sanction`,
      docType,
      fileName: media.fileName ?? event.fileName,
    });
    stored = { url: saved.fileUrl, name: saved.fileName, mime: saved.mimeType, size: saved.fileSize };
  } catch (err) {
    console.error("[WhatsApp/post-sanction] media fetch/store failed:", err);
    await reply(session, "I couldn't save that file — please send it once more.");
    return;
  }

  const user: PostSanctionUser = psd.uploaderId
    ? { id: psd.uploaderId, role: psd.uploaderRole ?? null, name: psd.uploaderName ?? null }
    : await uploaderFor(session, event.waPhone, dealer, leadId);
  let count = 0;
  try {
    const existing = await listPostSanctionDocs(leadId);
    if (existing.length >= POST_SANCTION_MAX_FILES) {
      await reply(session, `This application already has ${POST_SANCTION_MAX_FILES} post-sanction files — that's the limit.`);
      return await finishBatch(session, dealer, leadId);
    }
    const [row] = await recordPostSanctionFiles({
      facts,
      user,
      docType,
      label: psd.label ?? null,
      stored: [stored],
      channel: "whatsapp",
    });
    await patchLeadSub(session.id, "psd", { batchIds: [...(psd.batchIds ?? []), row.id] });
    count = (psd.batchIds?.length ?? 0) + 1;
  } catch (err) {
    if (err instanceof PostSanctionError) {
      await reply(session, err.message);
      return;
    }
    throw err;
  }
  await recordWhatsAppKycStep({
    session,
    dealer,
    leadId,
    action: `Post-sanction document uploaded: ${typeName(docType, psd.label)} (${stored.name})`,
  });
  await reply(
    session,
    `${docGotIt(count)} *${typeName(docType, psd.label)}*.\n\nSend another, tap *Done*, or type *invoice* / *photo* / *other* to switch.`,
    docBatchButtons(),
  );
}

// ---------------------------------------------------------------------------
// Ending a batch
// ---------------------------------------------------------------------------

async function finishBatch(session: SessionRow, _dealer: ActiveDealer | null, leadId: string): Promise<void> {
  const fresh = await loadSession(session.id);
  const { psd } = psdCtx(fresh);
  const ids = psd.batchIds ?? [];
  await patchLeadSub(session.id, "psd", { batchIds: [], docType: null, label: null });
  await backToMenu(fresh);

  let docs: Awaited<ReturnType<typeof listPostSanctionDocs>> = [];
  try {
    docs = await listPostSanctionDocs(leadId);
  } catch {
    /* E-399 missing: nothing was saved either */
  }
  if (ids.length > 0) {
    const facts = await postSanctionFacts(leadId);
    const batch = docs.filter((d) => ids.includes(d.id));
    if (facts && batch.length > 0) {
      await announcePostSanctionUpload({
        facts,
        user: { id: psd.uploaderId ?? "", role: psd.uploaderRole ?? null, name: psd.uploaderName ?? null },
        docs: batch,
        channel: "whatsapp",
        fromWaPhone: fresh.wa_phone,
      });
    }
  }
  const s = summarize(docs);
  const missing = s.missing.map((t) => POST_SANCTION_DOC_LABELS[t]);
  await reply(
    fresh,
    (ids.length ? `✅ ${ids.length} file${ids.length === 1 ? "" : "s"} sent to iTarang and the lender.\n\n` : "") +
      `Post-sanction documents: ${summaryLine(docs)}.` +
      (missing.length ? `\nStill needed: *${missing.join("*, *")}*.` : "\nAll required documents are in. ✅") +
      `\n\nSend *menu* to continue.`,
    [{ id: leadActionId("ps_start", leadId), title: "📎 Upload more" }],
  );
}

async function lostTrack(session: SessionRow): Promise<void> {
  await backToMenu(session);
  await reply(session, "I've lost track of which application this is for. Please send *hi* and start again.");
}

async function resumePostSanction(session: SessionRow): Promise<void> {
  const { leadId } = psdCtx(session);
  if (!leadId) return await lostTrack(session);
  await askType(session, leadId);
}

// ---------------------------------------------------------------------------
// Pushes
// ---------------------------------------------------------------------------

/** Reach the file's dealer (never the customer) and, separately, the salesperson. */
async function fanOut(
  leadId: string,
  dealerMsg: LeadMessageSpec | null,
  initiatorMsg: LeadMessageSpec | null,
  opts: { exceptWaPhone?: string | null } = {},
): Promise<{ dealer: string; initiator: string; dealerTarget: LeadPushTarget | null }> {
  const except = opts.exceptWaPhone ? normalizeMobile(opts.exceptWaPhone) : null;
  const isExcept = (t: LeadPushTarget | null) =>
    !!except && !!t && [t.waPhone, t.session?.wa_phone].some((p) => p && normalizeMobile(p) === except);
  let initiator: LeadPushTarget | null = null;
  try {
    initiator = await resolveInitiatorTarget(leadId);
  } catch (err) {
    console.error(`[WhatsApp/post-sanction] initiator lookup for ${leadId} failed:`, err);
  }
  let dealerTarget: LeadPushTarget | null = null;
  try {
    const t = await resolveLeadTarget(leadId);
    dealerTarget = t && t.audience === "dealer" ? t : null;
  } catch (err) {
    console.error(`[WhatsApp/post-sanction] lead target for ${leadId} failed:`, err);
  }
  const same =
    !!dealerTarget &&
    !!initiator &&
    ((dealerTarget.session && initiator.session && dealerTarget.session.id === initiator.session.id) ||
      (!!dealerTarget.waPhone && dealerTarget.waPhone === initiator.waPhone));

  let dealerRes = "none";
  if (dealerMsg && !(same && initiatorMsg)) {
    if (dealerTarget) {
      if (!isExcept(dealerTarget)) dealerRes = await pushToTarget(dealerTarget, dealerMsg);
    } else {
      // A customer-run (self-serve) chat: tell the dealer on their own number.
      dealerRes = await pushToLeadDealer(leadId, dealerMsg);
    }
  }
  let initRes = "none";
  if (initiatorMsg && initiator && !isExcept(initiator)) {
    initRes = await pushToTarget(initiator, initiatorMsg);
  }
  return { dealer: dealerRes, initiator: initRes, dealerTarget };
}

/**
 * The NBFC sanctioned: ask the dealer and the salesperson who sent the file
 * for the installation photos + invoice, each with an upload button. The
 * dealer's chat also gets the lead parked in Save Drafts. Best-effort.
 */
export async function pushPostSanctionPrompt(leadId: string, lenderName: string): Promise<void> {
  const facts = await postSanctionFacts(leadId);
  if (!facts) return;
  const button = [{ id: leadActionId("ps_start", leadId), title: "📎 Upload docs" }];
  const body = (greet: string, whose: string) =>
    `📎 *Post-sanction documents needed*\n\n` +
    `Hi ${greet}, ${lenderName} has sanctioned the loan for ${whose}.\n\n` +
    `👤 Customer: ${facts.customer}\n🧾 Ref: ${facts.reference}\n\n` +
    `Please send:\n• *Battery installation photos*\n• *Invoice*\n• any other document the lender needs\n\n` +
    `Tap *Upload docs* to send them here, or upload on the dealer portal (Step 5).`;
  const nudge = (t: LeadPushTarget) => ({
    template: "lead_action" as const,
    params: [oneLine(t.greetName), oneLine(t.referenceId), oneLine("Upload installation photos and invoice")],
  });
  const res = await fanOut(
    leadId,
    (t) => ({ prompt: { kind: "text", body: body(t.greetName, `${t.customerName}'s application`), buttons: button }, nudge: nudge(t) }),
    (t) => ({
      prompt: {
        kind: "text",
        body: body(t.greetName, `${t.customerName} (a file you sent)`).replace(
          "or upload on the dealer portal (Step 5)",
          "or upload in the CRM (Leads › Post-sanction docs)",
        ),
        buttons: button,
      },
      nudge: nudge(t),
    }),
  );
  console.log(`[WhatsApp/post-sanction] prompt lead=${leadId} dealer=${res.dealer} initiator=${res.initiator}`);

  // Save Drafts: "<customer> · Post-sanction docs" in the dealer's chat.
  const session = res.dealerTarget?.session;
  if (!session) return;
  try {
    const ctx = (session.context ?? {}) as Ctx;
    if (ctx.lead?.leadId === leadId && session.current_state.startsWith("DC_PSD_")) return;
    await mergeContext(session, (c) => {
      c.parked = {
        ...(c.parked ?? {}),
        [leadId]: {
          state: DC_PSD_TYPE,
          lead: { leadId, customerName: facts.customer, psd: {} },
          at: new Date().toISOString(),
        },
      };
    });
  } catch (err) {
    console.error("[WhatsApp/post-sanction] park for Save Drafts failed:", err);
  }
}

/** After an upload batch: a WhatsApp line to the side that did NOT upload. */
export async function pushPostSanctionUploadNotice(p: {
  leadId: string;
  by: string;
  count: number;
  docLabel: string;
  summary: string;
  missing: string[];
  skipDealer: boolean;
  skipInitiator: boolean;
  fromWaPhone: string | null;
}): Promise<void> {
  const button = [{ id: leadActionId("ps_start", p.leadId), title: "📎 View / upload" }];
  const msg: LeadMessageSpec = (t) => ({
    prompt: {
      kind: "text",
      body:
        `📎 *Post-sanction documents uploaded*\n\n` +
        `${p.by} uploaded ${p.count} file${p.count === 1 ? "" : "s"} (${p.docLabel}) for ${t.customerName} · Ref ${t.referenceId}.\n\n` +
        `Now: ${p.summary}.` +
        (p.missing.length ? `\nStill needed: *${p.missing.join("*, *")}*.` : "\nAll required documents are in. ✅"),
      buttons: button,
    },
    nudge: {
      template: "lead_action" as const,
      params: [oneLine(t.greetName), oneLine(t.referenceId), oneLine(`${p.count} post-sanction file(s) uploaded`)],
    },
  });
  try {
    await fanOut(p.leadId, p.skipDealer ? null : msg, p.skipInitiator ? null : msg, { exceptWaPhone: p.fromWaPhone });
  } catch (err) {
    console.error(`[WhatsApp/post-sanction] upload notice for ${p.leadId} failed:`, err);
  }
}

// ---------------------------------------------------------------------------

registerLeadAction("ps_start", onPostSanctionStart);
registerLeadState(DC_PSD_TYPE, onTypeChoice, { rerenderOnGreeting: true, resume: resumePostSanction });
// Free text IS the payload at DC_PSD_LABEL — no greeting re-render.
registerLeadState(DC_PSD_LABEL, onLabel, { resume: resumePostSanction });
registerLeadState(DC_PSD_WAIT, onFile, { rerenderOnGreeting: true, resume: resumePostSanction });
