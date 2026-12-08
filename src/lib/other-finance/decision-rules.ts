/** Other Finance — pure decision helpers (no I/O). */

export type Decision = "approved" | "approved_with_condition" | "ask_document" | "rejected";

/** The floors a plan must honour after "Approve with a condition" (doc §9.1). */
export interface PlanCondition {
  /** Free text shown to the dealer. */
  text: string;
  /** Minimum down payment as % of the selling price. */
  min_down_pct?: number | null;
  /** Longest tenure allowed, months. */
  max_tenure?: number | null;
  /** Largest loan (price − down payment) allowed, ₹. */
  max_loan?: number | null;
}

export function normalizeCondition(raw: unknown): PlanCondition | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
  const text = typeof r.text === "string" ? r.text.trim() : "";
  const c: PlanCondition = { text, min_down_pct: num(r.min_down_pct), max_tenure: num(r.max_tenure), max_loan: num(r.max_loan) };
  if (!c.text) {
    const parts: string[] = [];
    if (c.min_down_pct) parts.push(`down payment at least ${c.min_down_pct}%`);
    if (c.max_tenure) parts.push(`tenure up to ${c.max_tenure} months`);
    if (c.max_loan) parts.push(`loan up to ₹${Math.round(c.max_loan).toLocaleString("en-IN")}`);
    c.text = parts.join(", ");
  }
  return c.text || c.min_down_pct || c.max_tenure || c.max_loan ? c : null;
}

