/** Other/Self Finance — the customer's Aadhaar / PAN links the dealer sends (31 Dec 2026). PURE. */

/** Each link is a new Decentro session. */
export const NEW_LINK_WAIT_MS = 60_000;
export const MAX_LINKS_PER_DAY = 10;
/** The customer has just tapped Allow: the result is being read, a new link would lose it. */
export const READING_MS = 2 * 60_000;

/** Why the dealer cannot send a new link right now; null = they can. */
export function newLinkBlocked(sent: Array<Date | string>, open: { status: string; updated_at: Date | string } | null, now: Date): string | null {
  const age = (d: Date | string) => now.getTime() - new Date(d).getTime();
  if (open?.status === "consent_given" && age(open.updated_at) < READING_MS) return "The customer has just allowed DigiLocker. The result is being read, please wait 2 minutes.";
  if (sent.some((d) => age(d) < NEW_LINK_WAIT_MS)) return "A link was sent just now. Please wait a minute before sending another.";
  if (sent.filter((d) => age(d) < 86_400_000).length >= MAX_LINKS_PER_DAY) return `${MAX_LINKS_PER_DAY} links were sent for this customer in the last 24 hours. Please try again tomorrow.`;
  return null;
}

export type LinkDocs = "Aadhaar" | "PAN" | "Aadhaar and PAN";

/** The full message, for a chat that is open. */
export function linkMessage(m: { name: string; docs: LinkDocs; url: string; until: string }): string {
  return (
    `Namaste ${m.name}, please complete your ${m.docs} verification for your battery purchase.\n` +
    `1. Open this link: ${m.url}\n2. Log in to DigiLocker with your Aadhaar number and OTP.\n3. Tap "Allow" to share your ${m.docs}.\n` +
    `The link is valid until ${m.until}. — iTarang`
  );
}
