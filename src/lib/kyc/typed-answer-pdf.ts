/**
 * The PDF made from a typed answer (see typed-answer.ts). English text is drawn
 * directly; Hindi and other scripts need a browser font, so they go through
 * Chrome.
 */
import { generateAuditRecordPdf } from "@/lib/nbfc/agreement-audit-pdf";
import { renderPdfFromHtml } from "@/lib/pdf/render-html";

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export async function renderTypedAnswerPdf(opts: {
  docLabel: string;
  reference: string;
  text: string;
  /** Where it was typed. */
  on?: "WhatsApp" | "the web";
}): Promise<Buffer> {
  const { docLabel, reference, text } = opts;
  const note = `Typed on ${opts.on ?? "WhatsApp"} by the person who submitted this file.`;
  const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean);

  if (/^[\x20-\x7E\n]*$/.test(`${docLabel}${reference}${text}`) && lines.length <= 20) {
    return generateAuditRecordPdf({
      title: docLabel,
      intro: [`Application: ${reference}`, note],
      rows: lines.map((value, i) => ({ label: i === 0 ? "Details" : "", value })),
      footerNote: note,
      generatedAt: new Date(),
    });
  }
  return renderPdfFromHtml(
    `<!doctype html><html><head><meta charset="utf-8"><style>
      body{font-family:"Noto Sans","Noto Sans Devanagari","Nirmala UI",Arial,sans-serif;color:#1e293b;padding:24px}
      h1{font-size:20px} p{font-size:12px;color:#64748b} pre{font:inherit;font-size:15px;white-space:pre-wrap;overflow-wrap:anywhere}
    </style></head><body><h1>${esc(docLabel)}</h1><p>Application: ${esc(reference)}<br>${note}</p><pre>${esc(text)}</pre></body></html>`,
  );
}
