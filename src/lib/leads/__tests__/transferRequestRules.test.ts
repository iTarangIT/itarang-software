// E-402 — who may raise, decide and withdraw a lead transfer request.
import { describe, expect, it } from "vitest";
import { approvalReason, canAsk, canCancel, canDecide, deciderKind, requestRefusal } from "../transferRequestRules";
// reassign.ts imports the DB, so its REASSIGN_REASON_MIN (20) is restated here.
const REASSIGN_REASON_MIN = 20;

const req = (over: Partial<Parameters<typeof canDecide>[1]> = {}) => ({ requested_by: "asm-1", from_owner_id: "isr-1", status: "pending" as const, ...over });

describe("deciderKind / canDecide", () => {
    it("the current owner, a management role, or the owner's manager — nobody else", () => {
        expect(deciderKind({ id: "isr-1", role: "inside_sales_rep" }, req())).toBe("owner");
        for (const role of ["sales_head", "partner", "ceo", "admin", "Sales_Head"]) expect(deciderKind({ id: "x", role }, req())).toBe("role");
        expect(deciderKind({ id: "mgr-1", role: "sales_manager" }, req(), ["isr-1", "isr-2"])).toBe("manager");
        expect(deciderKind({ id: "asm-2", role: "asm" }, req())).toBeNull();
        expect(deciderKind({ id: "asm-1", role: "asm" }, req())).toBeNull(); // the requester cannot approve himself
        expect(deciderKind({ id: "mgr-1", role: "sales_manager" }, req({ from_owner_id: null }), ["isr-1"])).toBeNull();
    });

    it("only an open request can be decided or withdrawn", () => {
        expect(canDecide({ id: "isr-1", role: "inside_sales_rep" }, req())).toBe(true);
        expect(canDecide({ id: "isr-1", role: "inside_sales_rep" }, req({ status: "approved" }))).toBe(false);
        expect(canCancel({ id: "asm-1", role: "asm" }, req())).toBe(true);
        expect(canCancel({ id: "asm-1", role: "asm" }, req({ status: "declined" }))).toBe(false);
        expect(canCancel({ id: "isr-1", role: "inside_sales_rep" }, req())).toBe(false);
    });
});

describe("requestRefusal", () => {
    const lead = { current_owner_id: "isr-1", asm_id: null, lead_status: "Qualified", is_active: true };
    it("someone else's open lead can be asked for; own / linked / unowned / closed cannot", () => {
        expect(requestRefusal(lead, "asm-1")).toBeNull();
        expect(requestRefusal({ ...lead, current_owner_id: "asm-1" }, "asm-1")).toMatch(/already yours/);
        expect(requestRefusal({ ...lead, asm_id: "asm-1" }, "asm-1")).toMatch(/field ASM/);
        expect(requestRefusal({ ...lead, current_owner_id: null }, "asm-1")).toMatch(/claim it/);
        expect(requestRefusal({ ...lead, lead_status: "Lost" }, "asm-1")).toMatch(/closed/);
        expect(requestRefusal({ ...lead, is_active: false }, "asm-1")).toMatch(/inactive/);
        expect(requestRefusal(null, "asm-1")).toMatch(/not found/);
    });
});

describe("approvalReason", () => {
    it("is long enough for reassignLead and names who approved and how", () => {
        const r = approvalReason({ deciderName: "Rahul", deciderKind: "role", requesterNote: "Dealer is on my Tuesday route", source: "pjp" });
        expect(r.length).toBeGreaterThanOrEqual(REASSIGN_REASON_MIN);
        expect(r).toContain("Rahul");
        expect(r).toContain("management");
        expect(r).toContain("PJP");
        expect(r).toContain("Tuesday route");
        expect(approvalReason({ deciderName: "", deciderKind: "owner" })).toContain("the approver as the lead's owner");
    });
    it("asking is for ASMs and ISRs", () => {
        expect(canAsk({ id: "a", role: "asm" })).toBe(true);
        expect(canAsk({ id: "a", role: "inside_sales_rep" })).toBe(true);
        expect(canAsk({ id: "a", role: "sales_head" })).toBe(false);
    });
});
