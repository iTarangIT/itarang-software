/**
 * E-264 — admin/NBFC document requests, delivered to and answered on WhatsApp.
 *
 * THE GAP THIS CLOSES.
 *
 * When an admin uses "Request Docs" on the KYC review screen, the route creates
 * one `other_document_requests` row per item, mints a 7-day upload token, and
 * returns an upload link — which nothing then delivers. The route's own header
 * says outreach "is triggered from the dealer dashboard's existing Send Link
 * buttons", and the SM equivalent carries a literal
 * `// TODO: Send via SMS/WhatsApp` where the send should be. So the admin's
 * screen reads "Awaiting upload from dealer / customer…" while the customer has
 * been told nothing at all.
 *
 * For a lead whose documents arrived over WhatsApp in the first place, the fix
 * has to be symmetric: ask on the channel they were already using, and let them
 * answer by doing what they have already done five times — sending a photo.
 *
 * 23 Dec 2026: an item that is information ("Reference Details") can also be
 * TYPED here (see @/lib/kyc/typed-answer), and every prompt repeats what the
 * lender asked for, not just the item's name.
 *
 * So a request produces BOTH affordances:
 *   • the existing web upload link, which needs no session and already works;
 *   • a "Send here" button that parks the chat and ingests the next photo/PDF,
 *     writing exactly the columns the public upload route writes, so the admin
 *     screen cannot tell which route the file came in by.
 */

import { and, desc, eq, isNull, or } from "drizzle-orm";

import { db } from "@/lib/db/index";
import { leads, otherDocumentRequests } from "@/lib/db/schema";
import {
  TYPED_ANSWER_FOLDER,
  TYPED_ANSWER_MAX,
  acceptsTypedAnswer,
  appendTyped,
  askedFor,
  typedAnswerProblem,
} from "@/lib/kyc/typed-answer";
import { stampUploader, whatsappUploaderId } from "@/lib/storage/uploaderStamp";

import type { ActiveDealer } from "./customer-lead";
import {
  docBatchButtons,
  docGotIt,
  isDocDone,
  isDocNext,
} from "./doc-buttons";
import { getAdapter } from "./index";
import { leadActionId } from "./leadActionButton";
import { registerLeadAction } from "./leadActionReply";
import type { Told } from "@/lib/kyc/request-resend-rules";
import { pushToLeadAndInitiator, type LeadMessage, type LeadPushTarget } from "./lead-push";
import { preferTemplate } from "./templates";
import { registerLeadState } from "./lead-states";
import { patchLeadSub, reply, setSession, type SessionRow } from "./session-store";
import { saveMedia } from "./storage";
import type { InboundEvent, ReplyButton } from "./types";
import { oneLine } from "./window";
import { recordWhatsAppKycStep } from "@/lib/kyc/kycWhatsAppLog";

/** Waiting for the customer or dealer to send a requested document. */
export const DC_DOCREQ_WAIT = "DC_DOCREQ_WAIT";

const MAX_LISTED = 6;

export interface DocRequestItem {
  id: string;
  docLabel: string;
  uploadLink: string;
  reason?: string | null;
}

/**
 * Tell whoever is driving this lead on WhatsApp that documents are needed.
 *
 * Best-effort by contract: called with `void … .catch()` from the admin route so
 * a WhatsApp failure can never fail the admin's action or roll back the rows
 * that were just created.
 *
 * 22 Dec 2026 (user): also to the salesperson who sent the file in (an iTarang
 * operator or a Trontek sales executive); their chat takes the Send-here tap.
 * Past 24 hours the itarang_documents_request template names the documents, and
 * their reply replays this message with its button.
 */
export async function pushDocRequestToWhatsApp(opts: {
  leadId: string;
  items: DocRequestItem[];
  docFor?: "primary" | "co_borrower";
}): Promise<Told[]> {
  const { leadId, items, docFor = "primary" } = opts;
  if (items.length === 0) return [];

  const listed = items.slice(0, MAX_LISTED);
  const lines = listed.map((i) => {
    const reason = i.reason?.trim();
    return reason ? `• *${i.docLabel}* — ${reason}` : `• *${i.docLabel}*`;
  });
  if (items.length > listed.length) {
    lines.push(`• …and ${items.length - listed.length} more`);
  }

  // One link when there is one item. With several, each row has its OWN token
  // and its own link, so pointing at a single one would silently drop the rest
  // — send them all rather than pretend one covers everything.
  const links =
    listed.length === 1
      ? `\n\nUpload here: ${listed[0].uploadLink}`
      : `\n\n${listed.map((i) => `${i.docLabel}: ${i.uploadLink}`).join("\n")}`;

  const plural = items.length > 1;
  const canType = listed.some((i) => acceptsTypedAnswer({ doc_label: i.docLabel }));

  // The template names the documents on one line (Meta refuses newlines in a parameter).
  const named = items.map((i) => i.docLabel.trim()).filter(Boolean);
  const docList = oneLine(named.length > 4 ? `${named.slice(0, 4).join(", ")} and ${named.length - 4} more` : named.join(", "));

  return (await pushToLeadAndInitiator(leadId, build, build)).told;

  function build(t: LeadPushTarget): LeadMessage {
    // "your document" is right for the customer and wrong for the dealer, who
    // is being asked for somebody else's paperwork.
    const whose =
      t.audience === "dealer"
        ? docFor === "co_borrower"
          ? `${t.customerName}'s co-borrower's`
          : `${t.customerName}'s`
        : docFor === "co_borrower"
          ? "the co-borrower's"
          : "your";

    return {
      prompt: {
        kind: "text",
        body:
          `📄 *Document request*\n\n` +
          `Hi ${t.greetName}, iTarang needs ${whose} document${plural ? "s" : ""} ` +
          `for application ${t.referenceId}:\n\n${lines.join("\n")}` +
          `\n\nTap *Send here* and photograph ${plural ? "them" : "it"} ` +
          `in this chat${canType ? " (details can be typed)" : ""}, ` +
          `or use the link${listed.length > 1 ? "s" : ""} below.` +
          links,
        buttons: [{ id: leadActionId("dr_send", leadId), title: "📎 Send here" }],
      },
      nudge: preferTemplate(
        "docs_request",
        [oneLine(t.greetName), oneLine(t.customerName), oneLine(t.referenceId), docList],
        {
          template: "lead_action",
          params: [
            oneLine(t.greetName),
            oneLine(t.referenceId),
            oneLine(
              items.length === 1
                ? `${items[0].docLabel} is needed`
                : `${items.length} documents are needed`,
            ),
          ],
        },
        // Template button: "Send documents" asks for them one by one.
        [leadActionId("dr_send", leadId)],
      ),
    };
  }
}

/** Open (not-yet-uploaded, unexpired) requests for a lead, oldest first. */
async function openRequests(leadId: string) {
  return await db
    .select({
      id: otherDocumentRequests.id,
      doc_label: otherDocumentRequests.doc_label,
      doc_key: otherDocumentRequests.doc_key,
      doc_for: otherDocumentRequests.doc_for,
      nbfc_request_id: otherDocumentRequests.nbfc_request_id,
      reason: otherDocumentRequests.rejection_reason,
    })
    .from(otherDocumentRequests)
    .where(
      and(
        eq(otherDocumentRequests.lead_id, leadId),
        or(
          eq(otherDocumentRequests.upload_status, "not_uploaded"),
          isNull(otherDocumentRequests.upload_status),
        ),
      ),
    )
    .orderBy(desc(otherDocumentRequests.created_at));
}

type OpenRequest = Awaited<ReturnType<typeof openRequests>>[number];

/** Typed so far for one request, held in the chat until they tap Submit. */
interface TypedDraft {
  requestId: string;
  text: string;
}

const TEXT_SUBMIT_ID = "docs_text_submit";
const TEXT_CLEAR_ID = "docs_text_clear";

function typedButtons(): ReplyButton[] {
  return [
    { id: TEXT_SUBMIT_ID, title: "✅ Submit details" },
    { id: TEXT_CLEAR_ID, title: "✏️ Start again" },
  ];
}

/** "Please send *X*", what was asked for, and how it may be answered. */
function requestPrompt(req: OpenRequest): string {
  const asked = askedFor(req.reason);
  return (
    `Please send *${req.doc_label}* now.` +
    (asked ? `\n\nWhat is needed:\n${asked}` : "") +
    (acceptsTypedAnswer(req)
      ? "\n\nYou can *type the details here*, or send a clear photo or a PDF."
      : "\n\nSend a clear photo or a PDF.")
  );
}

/** `dr_send:<leadId>` — park the chat and start accepting files. */
async function onDocRequestStart(
  session: SessionRow,
  _event: InboundEvent,
  _dealer: ActiveDealer,
  leadId: string,
): Promise<void> {
  const open = await openRequests(leadId);
  if (open.length === 0) {
    await reply(
      session,
      "✅ Nothing is pending on this application right now — everything we asked for has been received.",
    );
    return;
  }

  await patchLeadSub(session.id, "dr", { pending: open.length, typed: null });
  await setSession(session.id, { current_state: DC_DOCREQ_WAIT });
  await reply(
    session,
    requestPrompt(open[0]) +
      (open.length > 1
        ? `\n\n${open.length} documents are pending; send them one at a time and I'll tell you what's left.`
        : ""),
    docBatchButtons(),
  );
}

/**
 * DC_DOCREQ_WAIT — a file arrived. Attach it to the oldest open request.
 *
 * Deliberately does NOT try to work out which request a photo satisfies. The
 * admin asks for named items in order, the bot asks for them in the same order,
 * and one file answers the one currently being asked for. Guessing from image
 * content would mean silently filing a bank statement against "Passport Size
 * Photo", which is worse than asking.
 */
async function onDocRequestWait(
  session: SessionRow,
  event: InboundEvent,
): Promise<void> {
  const ctx = (session.context ?? {}) as { lead?: { leadId?: string; dr?: { typed?: TypedDraft | null } } };
  const leadId = ctx.lead?.leadId;
  if (!leadId) {
    await reply(
      session,
      "I've lost track of which application this is for. Please send *hi* and start again.",
    );
    return;
  }

  const open = await openRequests(leadId);
  if (open.length === 0) {
    await setSession(session.id, { current_state: "DC_MENU" });
    await reply(
      session,
      "✅ Everything we asked for has already been received — thank you.",
    );
    return;
  }

  // Typed words stay with the request they were typed for, even if a newer
  // request arrives before Submit.
  const draft = ctx.lead?.dr?.typed ?? null;
  const drafted = draft ? open.find((o) => o.id === draft.requestId) : undefined;
  const target = drafted ?? open[0];
  const typed = drafted && draft ? draft.text : "";

  if (event.type !== "image" && event.type !== "document") {
    await onDocRequestText(session, event, leadId, open, target, typed);
    return;
  }

  // One row holds one answer, so a file now would replace the typed words.
  if (typed) {
    await reply(
      session,
      `You have typed details for *${target.doc_label}* that are not submitted yet:\n\n${typed}` +
        "\n\nTap *Submit details* first, then send the file again. To send a file instead, tap *Start again*.",
      typedButtons(),
    );
    return;
  }

  if (!event.mediaProviderId) {
    await reply(session, "That file didn't come through. Please send it again.");
    return;
  }

  // downloadMedia THROWS on a bad media id or an expired Meta URL, and saveMedia
  // throws on a storage failure. Both are recoverable by the customer simply
  // sending the photo again, so catch them here and say so — letting them bubble
  // to the turn's outer handler produces "something went wrong on our side",
  // which reads as "stop trying".
  let saved;
  try {
    const media = await getAdapter().downloadMedia(event.mediaProviderId);
    saved = await saveMedia({
      buffer: media.buffer,
      mimeType: media.mimeType || event.mimeType || "application/octet-stream",
      keyPrefix: `leads/${leadId}/whatsapp/docreq`,
      docType: target.doc_key || "requested_doc",
      fileName: media.fileName ?? event.fileName,
    });
  } catch (err) {
    console.error("[WhatsApp/docreq] media fetch/store failed:", err);
    await reply(
      session,
      "I couldn't save that file — please send it once more.",
    );
    return;
  }

  await completeRequest(session, leadId, open, target, { file_url: saved.fileUrl });
}

/** DC_DOCREQ_WAIT — a tap or typed words. */
async function onDocRequestText(
  session: SessionRow,
  event: InboundEvent,
  leadId: string,
  open: OpenRequest[],
  target: OpenRequest,
  typed: string,
): Promise<void> {
  const raw = event.type === "text" || event.type === "interactive" ? (event.text ?? "").trim() : "";
  const text = raw.toLowerCase();

  if (/^(later|stop|baad mein|baad me|ruko|band|बाद में|रुको|बंद)$/.test(text) || (isDocDone(text) && !typed)) {
    await patchLeadSub(session.id, "dr", { typed: null });
    await setSession(session.id, { current_state: "DC_MENU" });
    await reply(
      session,
      "No problem — the upload link stays valid for 7 days. Send *hi* whenever you're ready.",
    );
    return;
  }

  if (text === TEXT_CLEAR_ID) {
    await patchLeadSub(session.id, "dr", { typed: null });
    await reply(session, requestPrompt(target), docBatchButtons());
    return;
  }

  if (text === TEXT_SUBMIT_ID || isDocDone(text)) {
    if (!typed) {
      await reply(session, requestPrompt(target), docBatchButtons());
      return;
    }
    const problem = typedAnswerProblem(target.doc_label, typed);
    if (problem) {
      await reply(session, `${problem}\n\nSo far:\n${typed}`, typedButtons());
      return;
    }
    await submitTyped(session, leadId, open, target, typed);
    return;
  }

  // Greetings re-render this step (rerenderOnGreeting); neither they nor a bare
  // "ok" are an answer.
  const chatter =
    !raw || /^(hi+|hey+|hello+|helo|namaste|start|menu|onboard(ing)?|begin|restart|ok(ay)?|yes|no|haan?|ji|thanks?|thank you)[.! ]*$/.test(text);
  if (isDocNext(text) || chatter || event.type !== "text" || !acceptsTypedAnswer(target)) {
    if (typed) {
      await reply(session, `*${target.doc_label}* so far:\n\n${typed}`, typedButtons());
      return;
    }
    await reply(session, `${requestPrompt(target)}\n\nType *later* to do it another time.`, docBatchButtons());
    return;
  }

  const next = appendTyped(typed, raw);
  if (!next) {
    await reply(
      session,
      `That is too long to type here (limit ${TYPED_ANSWER_MAX} characters). Please shorten it, or send it as a photo or a PDF.`,
      typed ? typedButtons() : docBatchButtons(),
    );
    return;
  }
  await patchLeadSub(session.id, "dr", { typed: { requestId: target.id, text: next } satisfies TypedDraft });
  await reply(
    session,
    `*${target.doc_label}* — please check:\n\n${next}\n\nTap *Submit details* if this is right, or type more to add to it.`,
    typedButtons(),
  );
}

/** Store the typed words, and a PDF of them for every screen that opens a file. */
async function submitTyped(
  session: SessionRow,
  leadId: string,
  open: OpenRequest[],
  target: OpenRequest,
  typed: string,
): Promise<void> {
  let saved;
  try {
    const [lead] = await db
      .select({ ref: leads.reference_id })
      .from(leads)
      .where(eq(leads.id, leadId))
      .limit(1);
    const { renderTypedAnswerPdf } = await import("@/lib/kyc/typed-answer-pdf");
    saved = await saveMedia({
      buffer: await renderTypedAnswerPdf({
        docLabel: target.doc_label,
        reference: lead?.ref ?? leadId,
        text: typed,
      }),
      mimeType: "application/pdf",
      keyPrefix: `leads/${leadId}/whatsapp/${TYPED_ANSWER_FOLDER}`,
      docType: target.doc_key || "requested_doc",
      fileName: "details.pdf",
    });
  } catch (err) {
    console.error("[WhatsApp/docreq] typed answer save failed:", err);
    await reply(
      session,
      "I couldn't save those details. Please tap *Submit details* once more, or tap *Start again* and send a photo.",
      typedButtons(),
    );
    return;
  }
  await completeRequest(session, leadId, open, target, { file_url: saved.fileUrl, description: typed });
}

/** Mark one request answered, tell the admins, and ask for the next one. */
async function completeRequest(
  session: SessionRow,
  leadId: string,
  open: OpenRequest[],
  target: OpenRequest,
  answer: { file_url: string; description?: string },
): Promise<void> {
  // The same three columns the public upload route writes, so the admin screen
  // cannot tell which channel the file arrived on.
  await db
    .update(otherDocumentRequests)
    .set({
      ...answer,
      upload_status: "uploaded",
      uploaded_at: new Date(),
    })
    .where(eq(otherDocumentRequests.id, target.id));
  // ID 166: sent on the dealer's own WhatsApp console, so the dealer uploaded it.
  await stampUploader(
    "other_document_requests",
    { id: target.id },
    { userId: await whatsappUploaderId(session.application_id), source: "whatsapp" },
  );
  // ID 201: every WhatsApp KYC step goes in the file's KYC history.
  await recordWhatsAppKycStep({ session, leadId, action: `Requested document uploaded: ${target.doc_label}`, notify: true });

  // E-200 — an NBFC-originated child re-projects its wrapper and notifies the
  // admins, exactly as the web upload does. Best-effort: a notification failure
  // must not lose the file we have already stored.
  if (target.nbfc_request_id) {
    try {
      const { recomputeWrapperStatus } = await import("@/lib/nbfc/doc-requests");
      await recomputeWrapperStatus(target.nbfc_request_id);
    } catch (err) {
      console.error("[WhatsApp/docreq] wrapper reproject failed:", err);
    }
  }

  const rest = open.filter((o) => o.id !== target.id);
  const remaining = rest.length;
  if (remaining > 0) {
    await patchLeadSub(session.id, "dr", { pending: remaining, typed: null });
    await reply(
      session,
      `${docGotIt(open.length - remaining)} *${target.doc_label}*\n\n*Next:* ${requestPrompt(rest[0])}`,
      docBatchButtons(),
    );
    return;
  }

  await patchLeadSub(session.id, "dr", { pending: 0, typed: null });
  await setSession(session.id, { current_state: "DC_MENU" });
  await reply(
    session,
    `✅ Got *${target.doc_label}*. That's everything — iTarang will review it and come back to you.`,
  );
}

registerLeadAction("dr_send", onDocRequestStart);
// A greeting re-renders the prompt; onDocRequestText never takes one as an answer.
registerLeadState(DC_DOCREQ_WAIT, onDocRequestWait, { rerenderOnGreeting: true });
