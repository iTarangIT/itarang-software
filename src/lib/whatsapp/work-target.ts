/**
 * 29 Dec 2026 (user) — who hears about WORK on a file: a co-borrower or document
 * request, an offer, a lender's answer. The dealer and/or the iTarang
 * salesperson who started the file. The customer hears only when the file has
 * neither. PURE.
 *
 * Not for messages that are the customer's own (sanction, disbursal, delivery,
 * OTPs): those keep using pushToLead / pushToLeadCustomer.
 */
export interface Addressee {
  audience: "dealer" | "customer";
  session: { id: string } | null;
  waPhone: string | null;
}

/** Same conversation, or the same Meta address with no conversation yet. */
export function sameChannel(a: Addressee, b: Addressee): boolean {
  if (a.session && b.session) return a.session.id === b.session.id;
  // One has a chat and the other does not; if they are the same number the cold
  // template would land in that same chat.
  return Boolean(a.waPhone) && a.waPhone === b.waPhone;
}

/** Does the usual addressee (`primary`) hear as well as the salesperson? */
export function primaryAlsoHears(primary: Addressee | null, salesperson: Addressee | null): boolean {
  if (!primary) return false;
  if (!salesperson) return true;
  return primary.audience === "dealer" && !sameChannel(primary, salesperson);
}

/** The one person a work update goes to. */
export function workTarget<T extends Addressee>(primary: T | null, salesperson: T | null): T | null {
  return primary?.audience === "dealer" ? primary : (salesperson ?? primary);
}
