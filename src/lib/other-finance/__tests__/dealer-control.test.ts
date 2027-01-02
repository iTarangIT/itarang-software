import { describe, expect, it } from "vitest";
import { CHECK_KEYS, checksAfterSwitchOff, checksAtSubmit, DEFAULT_OTHER_FINANCE_PRICES as D, mergePrices, normalizeChecks, planChecks, priceLines, summarize } from "../rules";
import { chargeLabel, fileCharge, paymentPlanSentence } from "../payment-structure";
import { OF_TEMPLATE_BODIES, OF_WA_EVENTS, waEventOn, waTemplateChoice, waTemplateFor } from "../wa-config";
import { WA_TEMPLATES } from "@/lib/whatsapp/templates";

describe("required checks", () => {
  it("not set = every check; an empty list = none", () => {
    expect(normalizeChecks(null)).toEqual([...CHECK_KEYS]);
    expect(normalizeChecks([])).toEqual([]);
    expect(normalizeChecks(["pan", "nonsense"])).toEqual(["pan"]);
  });
  it("only the required checks are priced", () => {
    const p = mergePrices(D, { required_checks: ["pan", "credit_report"] });
    expect(p.step_total).toBe(20 + 20 + 40 + 60);
    expect(p.upfront).toBe(80);
    expect(priceLines(p).map((l) => l.key)).toEqual(["aadhaar", "pan", "credit_report", "disbursal"]);
  });
  it("Aadhaar and PAN are always asked, whatever the dealer's setting", () => {
    expect(mergePrices(D, { required_checks: ["aadhaar", "credit_report"] }).checks).toEqual(["aadhaar", "pan", "credit_report"]);
    expect(mergePrices(D, { required_checks: [] }).checks).toEqual(["aadhaar", "pan"]);
  });
  it("a file submitted without the PAN still needs it, but pays only for what was agreed", () => {
    const p = mergePrices(D, { required_checks: ["pan"] });
    expect(planChecks({ required_checks: ["aadhaar", "credit_report"] }, p)).toEqual(["aadhaar", "pan", "credit_report"]);
    expect(checksAtSubmit({ required_checks: ["aadhaar", "credit_report"] }, p)).toEqual(["aadhaar", "credit_report"]);
    expect(planChecks({ required_checks: null }, p)).toEqual(["aadhaar", "pan"]);
  });
});

describe("checks switched off while a file waits", () => {
  it("drops only what is off, and never adds a check", () => {
    expect(checksAfterSwitchOff({ required_checks: [...CHECK_KEYS] }, ["aadhaar", "credit_report"])).toEqual(["aadhaar", "credit_report"]);
    expect(checksAfterSwitchOff({ required_checks: ["aadhaar", "pan"] }, ["pan", "bank"])).toEqual(["pan"]);
    expect(checksAfterSwitchOff({ required_checks: ["pan"] }, [])).toEqual([]);
  });
  it("nothing to change: same checks, more checks, or not submitted", () => {
    expect(checksAfterSwitchOff({ required_checks: ["pan"] }, ["pan"])).toBeNull();
    expect(checksAfterSwitchOff({ required_checks: ["pan"] }, [...CHECK_KEYS])).toBeNull();
    expect(checksAfterSwitchOff({ required_checks: null }, ["pan"])).toBeNull();
  });
});

describe("recharge amount", () => {
  it("uses the dealer's amount, else the default, never below one file", () => {
    expect(mergePrices(D, null).recharge_amount).toBe(1000);
    expect(mergePrices(D, { recharge_amount: "750" }).recharge_amount).toBe(750);
    expect(mergePrices(D, { charge_mode: "full_file", full_file_charge: 1500 }).recharge_amount).toBe(1500);
  });
  it("blocked when the balance cannot submit one file", () => {
    const p = mergePrices(D, null);
    expect(summarize("D", p.upfront - 1, p, null).blocked).toBe(true);
    expect(summarize("D", p.upfront, p, null).blocked).toBe(false);
  });
});

describe("payment structure", () => {
  const plan = { id: "p1", file_no: "OF-1", status: "checks_pending", charge_mode: "step", required_checks: ["pan", "credit_report"], verification_charges: { pan: "l1" }, full_file_charge_ledger_id: null, processing_charge_ledger_id: null, disbursal_charge_ledger_id: null };
  it("full payment shows the full amount", () => {
    const p = mergePrices(D, { charge_mode: "full_file", full_file_charge: 300 });
    const c = fileCharge({ ...plan, charge_mode: "full_file", full_file_charge_ledger_id: "f1" }, "Ram", [{ id: "f1", plan_id: "p1", charge_type: "full_file", amount: "-300" }], p);
    expect(c).toMatchObject({ mode: "full_file", paid: 300, total: 300, steps: [{ label: "Full payment", amount: 300, paid: true }] });
    expect(paymentPlanSentence(p)).toContain("₹300");
  });
  it("step payment lists only the file's checks, paid and unpaid", () => {
    const c = fileCharge(plan, "Ram", [{ id: "l1", plan_id: "p1", charge_type: "verification", amount: "-20" }, { id: "x", plan_id: "other", charge_type: "verification", amount: "-20" }], mergePrices(D, null));
    expect(c.paid).toBe(20);
    expect(c.total).toBe(20 + 40 + 60);
    expect(c.steps.map((s) => s.paid)).toEqual([true, false, false]);
  });
  it("a paid price is kept when the price changes later", () => {
    const c = fileCharge(plan, "Ram", [{ id: "l1", plan_id: "p1", charge_type: "verification", amount: "-20" }], mergePrices(D, { verification_prices: { pan: 90 } }));
    expect(c.steps[0].amount).toBe(20);
  });
  it("a stopped file has nothing left to pay", () => {
    const c = fileCharge({ ...plan, status: "cancelled" }, "Ram", [{ id: "l1", plan_id: "p1", charge_type: "verification", amount: "-20" }], mergePrices(D, null));
    expect(c.total).toBe(20);
  });
  it("an unsubmitted file follows the dealer's current plan; a dispatched one owes nothing", () => {
    const p = mergePrices(D, { charge_mode: "full_file", full_file_charge: 300 });
    expect(fileCharge({ ...plan, required_checks: null, verification_charges: {} }, "Ram", [], p)).toMatchObject({ mode: "full_file", paid: 0, total: 300 });
    expect(fileCharge({ ...plan, status: "active" }, "Ram", [{ id: "l1", plan_id: "p1", charge_type: "verification", amount: "-20" }], p)).toMatchObject({ mode: "step", paid: 20, total: 20 });
  });
  it("labels ledger charges", () => {
    expect(chargeLabel({ kind: "charge", charge_type: "full_file" })).toBe("Full payment");
    expect(chargeLabel({ kind: "topup", charge_type: null })).toBeNull();
  });
});

describe("WhatsApp configuration", () => {
  it("not configured = what was sent before; explicit choice wins", () => {
    expect(waEventOn(null, "results")).toBe(true);
    expect(waEventOn(null, "low_balance")).toBe(false);
    expect(waEventOn({ wa_notifications: { results: false } }, "results")).toBe(false);
  });
  it("own template only when chosen AND approved", () => {
    expect(waTemplateFor(null, "results", () => true)).toBe("of_score_ready");
    expect(waTemplateFor(null, "results", () => false)).toBe("lead_action");
    expect(waTemplateFor({ wa_templates: { results: "general" } }, "results", () => true)).toBe("lead_action");
    expect(waTemplateFor(null, "device_requests", () => true)).toBe("lead_action");
    expect(waTemplateChoice({ wa_templates: { due_3d: "general" } }, "due_3d")).toBe("general");
  });
  it("each template text has exactly the parameters the sender passes", () => {
    for (const e of OF_WA_EVENTS) {
      if (!e.dedicated) continue;
      const t = OF_TEMPLATE_BODIES[e.dedicated as keyof typeof OF_TEMPLATE_BODIES];
      const n = new Set(t.body.match(/\{\{\d+\}\}/g)).size;
      expect(n).toBe(WA_TEMPLATES[e.dedicated].params.length);
      expect(t.example).toHaveLength(n);
    }
  });
});
