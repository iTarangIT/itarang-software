import { panLinkLive, panLinkOf, panLinkOpen } from "@/lib/kyc/pan-link-rules";

/**
 * What the PAN card says about DigiLocker (30 Dec 2026). The PAN comes on its own
 * link (own_…), or on the same link as the Aadhaar (the other states).
 */
export type PanLink = "own_waiting" | "own_expired" | "none" | "waiting" | "aadhaar_only" | "refused" | "reading" | "from_digilocker" | "not_in_digilocker";

const LIVE = ["initiated", "link_sent", "link_opened", "consent_given"];

export function panLinkState(
  link: { status: string; expiresAt?: string | null } | null | undefined,
  /** The link asked for the PAN too (true), was refused for it (false), or is an older one (undefined). */
  withPan: unknown,
  pan: { status: string; provider?: string | null; failedReason?: string | null; adminAction?: string | null; apiRequest?: unknown; apiResponse?: unknown } | null | undefined,
  now: Date,
): PanLink {
  const viaDigilocker = pan?.provider === "decentro_digilocker";
  if (pan?.status === "in_progress") return "reading";
  if (viaDigilocker && pan?.status === "success") return "from_digilocker";
  const own = panLinkOpen(pan) ? panLinkOf(pan?.apiRequest) : null;
  if (panLinkLive(own, now)) return "own_waiting";
  const live = !!link && LIVE.includes(link.status) && (!link.expiresAt || new Date(link.expiresAt) > now);
  if (live && pan?.status !== "success") return withPan === true ? "waiting" : withPan === false ? "refused" : "aadhaar_only";
  if (own) return "own_expired";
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

/**
 * Is a failed check by number only noise here? Yes when the PAN service sent back
 * nothing about the PAN, or when the customer is being asked through DigiLocker now.
 */
export function oldNumberCheckHidden(
  link: PanLink | undefined,
  fields: Array<{ panValue?: string | null; apiValue?: string | null }>,
): boolean {
  if (!link || link === "from_digilocker") return false;
  return link === "own_waiting" || link === "waiting" || link === "reading" || fields.every((f) => !(f.panValue ?? f.apiValue));
}

/** wa.me link with the message for the customer or co-borrower. */
export function panShareHref(phone: string | null | undefined, name: string, url: string): string {
  const d = (phone ?? "").replace(/\D/g, "");
  const text =
    `Namaste ${name}, please share your PAN card for verification for your battery purchase.\n` +
    `1. Open this link: ${url}\n2. Press Continue and log in to DigiLocker with your Aadhaar number and OTP.\n3. Tap "Allow" to share your PAN card.\n— iTarang`;
  return `https://wa.me/${d.length === 10 ? `91${d}` : d}?text=${encodeURIComponent(text)}`;
}

export function panLinkText(state: Exclude<PanLink, "from_digilocker">, who: "customer" | "co-borrower"): string {
  return PAN_LINK_TEXT[state].replace(/customer/g, who);
}

const PAN_LINK_TEXT: Record<Exclude<PanLink, "from_digilocker">, string> = {
  own_waiting: "Waiting for the customer. They open the link, log in to DigiLocker and allow the PAN. The result comes here on its own.",
  own_expired: "The PAN link has expired and the customer did not share the PAN. Send a new one.",
  none: "The customer gives the PAN from their DigiLocker. Send them a link for it.",
  waiting: "Waiting for the customer. The link on the Aadhaar card asks for the PAN too: they open it, log in to DigiLocker and allow Aadhaar and PAN. The result comes here on its own.",
  aadhaar_only: "The link sent earlier asks only for the Aadhaar. Send a separate link for the PAN.",
  refused: "Decentro did not allow the PAN on the Aadhaar link. Send a separate link for the PAN.",
  reading: "Reading the PAN from the customer's DigiLocker…",
  not_in_digilocker: "The customer's DigiLocker gave no PAN card. The customer can add the PAN in the DigiLocker app and open a new link, or check the PAN by its number.",
};
