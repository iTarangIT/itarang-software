/**
 * What the PAN card says about DigiLocker (30 Dec 2026). The customer gives the
 * PAN on the SAME link as the Aadhaar, so this reads that link's state.
 */
export type PanLink = "none" | "waiting" | "aadhaar_only" | "reading" | "from_digilocker" | "not_in_digilocker";

const LIVE = ["initiated", "link_sent", "link_opened", "consent_given"];

export function panLinkState(
  link: { status: string; expiresAt?: string | null } | null | undefined,
  /** The link asked for the PAN too (true), was refused for it (false), or is an older one (undefined). */
  withPan: unknown,
  pan: { status: string; provider?: string | null; failedReason?: string | null } | null | undefined,
  now: Date,
): PanLink {
  const viaDigilocker = pan?.provider === "decentro_digilocker";
  if (pan?.status === "in_progress") return "reading";
  if (viaDigilocker && pan?.status === "success") return "from_digilocker";
  const live = !!link && LIVE.includes(link.status) && (!link.expiresAt || new Date(link.expiresAt) > now);
  if (live && pan?.status !== "success") return withPan === true ? "waiting" : "aadhaar_only";
  if (viaDigilocker && pan?.failedReason && pan.status !== "failed") return "not_in_digilocker";
  if (viaDigilocker && pan?.status === "failed") return "from_digilocker";
  return "none";
}

/** The co-borrower's link has no transaction row: it lives on their Aadhaar check. */
export function coBorrowerLink(aadhaar: { status: string; apiResponse?: Record<string, unknown> | null } | null | undefined): {
  link: { status: string; expiresAt: string | null } | null;
  withPan: unknown;
} {
  const d = (aadhaar?.apiResponse?.data ?? {}) as Record<string, unknown>;
  if (typeof d.digilocker_url !== "string" || !d.digilocker_url) return { link: null, withPan: undefined };
  const refused = d.consent_status === "denied" && typeof d.consent_given_at !== "string";
  const started = typeof d.initiated_at === "string" ? new Date(d.initiated_at).getTime() : NaN;
  return {
    link: {
      status: aadhaar?.status === "success" ? "document_fetched" : refused ? "failed" : "link_sent",
      expiresAt: Number.isNaN(started) ? null : new Date(started + 24 * 60 * 60_000).toISOString(),
    },
    withPan: d.with_pan,
  };
}

export function panLinkText(state: Exclude<PanLink, "from_digilocker">, who: "customer" | "co-borrower"): string {
  return PAN_LINK_TEXT[state].replace(/customer/g, who);
}

const PAN_LINK_TEXT: Record<Exclude<PanLink, "from_digilocker">, string> = {
  none: "Send the DigiLocker link from the Aadhaar card. The customer gives Aadhaar and PAN on the same link.",
  waiting: "Waiting for the customer. The DigiLocker link on the Aadhaar card asks for the PAN too, and the result comes here on its own.",
  aadhaar_only: "The present DigiLocker link asks only for the Aadhaar. Make a new link on the Aadhaar card to get the PAN too, or check the PAN by its number below.",
  reading: "Reading the PAN from the customer's DigiLocker…",
  not_in_digilocker: "The customer's DigiLocker gave no PAN card. Check the PAN by its number below.",
};
