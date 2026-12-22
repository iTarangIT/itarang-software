import { describe, expect, it } from "vitest";

import { classifyFile, mayOpenFile, type FileFacts, type FileKind } from "@/lib/storage/fileRules";
import { trontekMayCallApi, trontekMayOpenPage } from "../accessRules";

const viewer = { id: "u1", role: "trontek_manager", dealerCode: null, nbfcTenantIds: [] };
const APP = "00000000-0000-4000-8000-00000000000a";
const papers = [
  { kind: "dealer_onboarding", applicationId: APP },
  { kind: "dealer_agreement", applicationId: APP },
  { kind: "customer_lead", leadId: "lead1", kyc: true },
] as const satisfies readonly FileKind[];

describe("what a Trontek login may open", () => {
  it("opens its own team's dealer and customer papers, and no one else's", () => {
    for (const file of papers) {
      expect(mayOpenFile(viewer, file, { trontekCovers: true })).toBe(true);
      expect(mayOpenFile(viewer, file, { trontekCovers: false })).toBe(false);
      expect(mayOpenFile(viewer, file)).toBe(false);
    }
  });

  it("never opens any other stored file, even when a fact would let another role in", () => {
    const facts: FileFacts = { trontekCovers: true, accountOwnerId: "u1", leadUploaderId: "u1", hasFeatureSeat: true, dealerLeadOwnerIds: ["u1"] };
    const files: Array<[string, string]> = [
      ["documents", "expenses/u1/bill.pdf"],
      ["documents", "quotations/q.pdf"],
      ["dealer-documents", "agreement-template-file/t.pdf"],
      ["call-recordings", "attached/l1/r.mp3"],
      ["nbfc-documents", "agreements/lead1/loan.pdf"],
    ];
    for (const [bucket, key] of files) expect(mayOpenFile(viewer, classifyFile(bucket, key), facts), key).toBe(false);
  });

  it("reaches its view-only screens and their reads, not iTarang's dealer verification", () => {
    expect(trontekMayOpenPage("/trontek/verification")).toBe(true);
    expect(trontekMayOpenPage("/trontek/performance")).toBe(true);
    expect(trontekMayOpenPage("/admin/dealer-verification")).toBe(false);
    for (const p of ["/api/admin/dealer-verifications", "/api/admin/dealer-verifications/x", "/api/admin/dealer-verifications/x/agreement-tracking", "/api/trontek/performance/export", "/api/admin/kyc/l1/case-review", "/api/kyc/l1/timeline", "/api/admin/whatsapp-onboarding/conversations", "/api/admin/whatsapp-onboarding/conversations/a1", "/api/admin/whatsapp-onboarding/customer-leads", "/api/admin/whatsapp-operators", "/api/admin/whatsapp-operators/o1/pipeline", "/api/admin/whatsapp-operators/sessions/s1/messages"]) {
      expect(trontekMayCallApi(p), p).toBe(true);
    }
    for (const p of ["/api/admin/dealer-verifications/x/approve", "/api/admin/dealer-verifications/x/request-correction", "/api/admin/dealer-verifications/x/lead-match", "/api/admin/dealers", "/api/admin/accounts", "/api/admin/trontek/members", "/api/leads", "/api/nbfc-uploads/x", "/api/kyc/l1/send-consent", "/api/kyc/a/b/timeline", "/api/admin/kyc-reviews", "/api/admin/lead/l1/sanction", "/api/admin/nbfc-requests", "/api/admin/whatsapp-operators/o1", "/api/admin/whatsapp-operators/applications/a1/resend-credentials", "/api/admin/dealer-extra-numbers"]) {
      expect(trontekMayCallApi(p), p).toBe(false);
    }
  });
});
