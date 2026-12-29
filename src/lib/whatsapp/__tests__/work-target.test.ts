import { describe, expect, it } from "vitest";
import { primaryAlsoHears, workTarget, type Addressee } from "../work-target";

const customer: Addressee = { audience: "customer", session: null, waPhone: "911" };
const customerChat: Addressee = { audience: "customer", session: { id: "c" }, waPhone: "911" };
const dealer: Addressee = { audience: "dealer", session: { id: "d" }, waPhone: "922" };
const sales: Addressee = { audience: "dealer", session: { id: "hub" }, waPhone: "933" };

describe("who hears about work on a file", () => {
  it("a file kept with iTarang House: the salesperson only, never the customer", () => {
    expect(primaryAlsoHears(customer, sales)).toBe(false);
    expect(primaryAlsoHears(customerChat, sales)).toBe(false);
    expect(workTarget(customer, sales)).toBe(sales);
  });
  it("a dealer's file: the dealer still hears", () => {
    expect(primaryAlsoHears(dealer, sales)).toBe(true);
    expect(workTarget(dealer, sales)).toBe(dealer);
  });
  it("the same chat is told once", () => {
    expect(primaryAlsoHears({ ...sales }, sales)).toBe(false);
    expect(primaryAlsoHears({ ...dealer, session: null, waPhone: "933" }, sales)).toBe(false);
  });
  it("a customer who applied on their own, with no salesperson, still hears", () => {
    expect(primaryAlsoHears(customerChat, null)).toBe(true);
    expect(workTarget(customerChat, null)).toBe(customerChat);
    expect(workTarget(null, null)).toBeNull();
  });
});
