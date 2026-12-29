/**
 * 29 Dec 2026 (user) — the Sales Head sends an open co-borrower or document
 * request again. Same request, same message: no new row, no status change.
 * Upload links are given another 7 days, so the resent link works.
 */
import crypto from "crypto";
import { and, asc, desc, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";

import { db } from "@/lib/db";
import { auditLogs, coBorrowerRequests, coBorrowers, otherDocumentRequests } from "@/lib/db/schema";
import { recordKycEvent } from "./kycEventLog";
import { RESEND_LINE, RESEND_WAIT_MS, resendSummary, type ResendKind, type Told } from "./request-resend-rules";

export class ResendError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function resendKycRequest(
  leadId: string,
  kind: ResendKind,
  actor: { id: string; name: string | null; role: string | null },
): Promise<{ ok: boolean; message: string }> {
  const [recent] = await db
    .select({ id: auditLogs.id })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.entity_type, "kyc_event"),
        eq(auditLogs.entity_id, leadId),
        eq(auditLogs.action, RESEND_LINE[kind]),
        gte(auditLogs.timestamp, new Date(Date.now() - RESEND_WAIT_MS)),
      ),
    )
    .limit(1);
  if (recent) throw new ResendError("This was sent less than a minute ago. Please wait a moment.", 429);

  const send = kind === "coborrower" ? await coBorrowerSender(leadId) : await docsSender(leadId);

  // Logged first: a second click while this one is sending is refused.
  await recordKycEvent({ leadId, action: RESEND_LINE[kind], actor, notify: false });
  return resendSummary(await send());
}

async function coBorrowerSender(leadId: string): Promise<() => Promise<Told[]>> {
  const [[request], [cob]] = await Promise.all([
    db
      .select({ reason: coBorrowerRequests.reason })
      .from(coBorrowerRequests)
      .where(and(eq(coBorrowerRequests.lead_id, leadId), eq(coBorrowerRequests.status, "open")))
      .orderBy(desc(coBorrowerRequests.attempt_number))
      .limit(1),
    db.select({ submitted: coBorrowers.verification_submitted_at }).from(coBorrowers).where(eq(coBorrowers.lead_id, leadId)).limit(1),
  ]);
  if (!request || cob?.submitted) throw new ResendError("There is no co-borrower request waiting on this file.", 409);
  return async () => {
    const { pushCoBorrowerRequest } = await import("@/lib/whatsapp/coborrower-flow");
    return await pushCoBorrowerRequest(leadId, request.reason);
  };
}

async function docsSender(leadId: string): Promise<() => Promise<Told[]>> {
  const open = await db
    .select()
    .from(otherDocumentRequests)
    .where(
      and(
        eq(otherDocumentRequests.lead_id, leadId),
        or(eq(otherDocumentRequests.upload_status, "not_uploaded"), isNull(otherDocumentRequests.upload_status)),
      ),
    )
    .orderBy(asc(otherDocumentRequests.created_at));
  if (open.length === 0) throw new ResendError("There is no document request waiting on this file.", 409);

  return async () => {
    const now = new Date();
    await db
      .update(otherDocumentRequests)
      .set({
        token_expires_at: new Date(now.getTime() + 7 * 24 * 3600_000),
        upload_token: sql`coalesce(${otherDocumentRequests.upload_token}, ${crypto.randomBytes(32).toString("hex")} || ${otherDocumentRequests.id})`,
        updated_at: now,
      })
      .where(inArray(otherDocumentRequests.id, open.map((r) => r.id)));
    const tokens = new Map(
      (
        await db
          .select({ id: otherDocumentRequests.id, token: otherDocumentRequests.upload_token })
          .from(otherDocumentRequests)
          .where(inArray(otherDocumentRequests.id, open.map((r) => r.id)))
      ).map((r) => [r.id, r.token]),
    );

    const { pushDocRequestToWhatsApp } = await import("@/lib/whatsapp/doc-request-flow");
    const base = process.env.NEXT_PUBLIC_APP_URL ?? "";
    const told: Told[] = [];
    for (const docFor of ["primary", "co_borrower"] as const) {
      const items = open
        .filter((r) => (r.doc_for === "co_borrower") === (docFor === "co_borrower"))
        .map((r) => ({ id: r.id, docLabel: r.doc_label, uploadLink: `${base}/upload-docs/${leadId}/${r.id}/${tokens.get(r.id)}`, reason: r.rejection_reason }));
      for (const t of await pushDocRequestToWhatsApp({ leadId, docFor, items })) {
        if (!told.some((x) => x.name === t.name && x.state === t.state)) told.push(t);
      }
    }
    return told;
  };
}
