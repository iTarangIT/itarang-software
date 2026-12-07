/**
 * Adoption reports — the catalogue (7 Dec 2026).
 *
 * Management rule: every product the technology team ships gets an adoption
 * report, whatever team it was built for. This list is the one place those
 * reports are registered; /admin/adoption renders it. Adding a product = one
 * entry here + its page under /admin/adoption/<id>.
 */

export type AdoptionProduct = {
  id: string;
  label: string;
  /** Who it was built for. */
  team: string;
  description: string;
  href: string;
  /** The scheduled mail that carries the same numbers, if any. */
  digestHref?: string;
  since: string;
};

export const ADOPTION_PRODUCTS: AdoptionProduct[] = [
  {
    id: "whatsapp",
    label: "WhatsApp Assistant & Onboarding number",
    team: "Sales (ASMs), Inside Sales, Onboarding team",
    description:
      "Who used the two company WhatsApp numbers, how many sessions, for how long, what they asked — per employee, per day.",
    href: "/admin/adoption/whatsapp",
    digestHref: "/admin/settings/wa-adoption",
    since: "2026-12-07",
  },
];
