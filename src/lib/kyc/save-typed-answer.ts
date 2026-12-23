/**
 * A typed answer sent from the web (public upload link or dealer portal). Checked and
 * stored the way the WhatsApp flow does it: the words, and a PDF of them as the file.
 * Server only.
 */
import { eq } from "drizzle-orm";

import { db } from "@/lib/db";
import { leads } from "@/lib/db/schema";
import { saveMedia } from "@/lib/whatsapp/storage";
import { TYPED_ANSWER_FOLDER, TYPED_ANSWER_MAX, acceptsTypedAnswer, typedAnswerProblem } from "./typed-answer";
import { renderTypedAnswerPdf } from "./typed-answer-pdf";

type Saved = { ok: true; file_url: string; description: string } | { ok: false; problem: string };

export async function saveTypedAnswer(
  leadId: string,
  request: { doc_label: string; doc_key: string | null },
  raw: string,
): Promise<Saved> {
  const text = raw.replace(/\r\n?/g, "\n").trim();
  if (!acceptsTypedAnswer(request)) return { ok: false, problem: "Please upload a file for this document." };
  if (text.length > TYPED_ANSWER_MAX) {
    return { ok: false, problem: `Please keep the details under ${TYPED_ANSWER_MAX} characters, or upload a file.` };
  }
  const problem = typedAnswerProblem(request.doc_label, text);
  // The messages carry WhatsApp's *bold* marks.
  if (problem) return { ok: false, problem: problem.replace(/\*/g, "") };

  const [lead] = await db.select({ ref: leads.reference_id }).from(leads).where(eq(leads.id, leadId)).limit(1);
  const saved = await saveMedia({
    buffer: await renderTypedAnswerPdf({
      docLabel: request.doc_label,
      reference: lead?.ref ?? leadId,
      text,
      on: "the web",
    }),
    mimeType: "application/pdf",
    keyPrefix: `leads/${leadId}/web/${TYPED_ANSWER_FOLDER}`,
    docType: request.doc_key || "requested_doc",
    fileName: "details.pdf",
  });
  return { ok: true, file_url: saved.fileUrl, description: text };
}
