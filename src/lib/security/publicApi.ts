// The API routes that may be reached WITHOUT a signed-in session (tracker ID
// 118). Everything else under /api/* needs a login.
//
// Why a list. Middleware used to let every /api request through, so a route
// that forgot its own check was open to anyone with the URL — dealer names and
// phone numbers, AI calls to dealers, lead writes. Each handler now checks who
// is calling, and this list is the other half: the routes that are public ON
// PURPOSE, each with the reason. Two things read it:
//
//   - middleware (apiGate below): an /api request with no session that is not
//     on this list is refused, or — in report mode — logged;
//   - the contract test (__tests__/api-auth.contract.test.ts): every route file
//     must either check the caller itself or be on this list, so a new
//     unprotected route fails the build instead of shipping.
//
// "Public" here means "no SESSION". Most of these still authenticate the
// caller another way — a cron bearer, a provider signature, a device token, a
// single-use token in the path. The `why` says which. Provider webhooks go
// through src/lib/security/webhookAuth.ts; the contract test fails a webhook
// route that checks nothing.
//
// Pure and dependency-free: middleware imports it.

export type PublicApiRule = { pattern: RegExp; why: string };

export const PUBLIC_API_RULES: readonly PublicApiRule[] = [
  // ── sign-in / password flows: the caller has no session by definition
  { pattern: /^\/api\/auth\/(logout|forgot-password|reset-password)$/, why: "password reset and logout work without a session" },

  // ── scheduled jobs: Bearer CRON_SECRET (checkCronAuth)
  { pattern: /^\/api\/cron\//, why: "cron — Bearer CRON_SECRET" },
  { pattern: /^\/api\/(bolna|elevenlabs)\/call-scheduler$/, why: "cron — Bearer CRON_SECRET" },
  { pattern: /^\/api\/scraper\/cron$/, why: "cron — Bearer CRON_SECRET" },
  { pattern: /^\/api\/nbfc\/dpdpa\/retention\/cron$/, why: "cron — Bearer CRON_SECRET" },
  { pattern: /^\/api\/nbfc\/dual-approval\/cron\/expire$/, why: "cron — Bearer CRON_SECRET" },
  { pattern: /^\/api\/health\/redis$/, why: "Bearer CRON_SECRET" },

  // ── queue workers: Upstash QStash signature
  { pattern: /^\/api\/(bolna|elevenlabs)\/dispatch-call$/, why: "QStash signature" },
  { pattern: /^\/api\/scraper\/(chunk|finalize)$/, why: "QStash signature" },

  // ── provider webhooks and callbacks: the provider calls us
  { pattern: /^\/api\/webhooks\//, why: "provider webhook — Bolna: bearer BOLNA_WEBHOOK_SECRET; Digio: X-Digio-Checksum" },
  { pattern: /^\/api\/(bolna|elevenlabs|neodove|whatsapp)\/webhook$/, why: "provider webhook" },
  { pattern: /^\/api\/elevenlabs\/inbound-init$/, why: "ElevenLabs conversation-initiation webhook — header secret ELEVENLABS_INIT_WEBHOOK_SECRET" },
  { pattern: /^\/api\/sarvam\/webhook$/, why: "Sarvam call-end webhook — ?token= SARVAM_WEBHOOK_TOKEN, checked in the route" },
  { pattern: /^\/api\/assistant\/wa\/webhook$/, why: "Meta WhatsApp webhook — signature / verify token" },
  { pattern: /^\/api\/ceo\/ai-dialer\/webhook\//, why: "Bolna webhook — bearer BOLNA_WEBHOOK_SECRET" },
  { pattern: /^\/api\/bolna\/tools\//, why: "tool calls made by the Bolna voice agent during a call — bearer BOLNA_TOOL_SECRET" },
  { pattern: /^\/api\/payments\/razorpay\/[a-z-]*webhook$/, why: "Razorpay webhook — signature" },
  { pattern: /^\/api\/digio\/webhook\//, why: "Digio webhook — X-Digio-Checksum (DIGIO_WEBHOOK_SECRET)" },
  { pattern: /^\/api\/esign\/[^/]+\/webhook$/, why: "e-sign provider webhook — the provider checksum, keyed with the NBFC account secret" },
  { pattern: /^\/api\/integrations\/ecofy\/events$/, why: "Ecofy → CRM events — HMAC signature" },
  { pattern: /^\/api\/integrations\/online-store\/finance-lead$/, why: "online store → CRM Buy on finance enquiries (Store R-15) — x-store-key, ONLINE_STORE_API_KEY" },
  { pattern: /^\/api\/nbfc\/(agreement|enach|vkyc)\/callback$/, why: "NBFC result callback — X-iTarang-Signature; the Decentro VKYC leg only flags, the result is fetched" },
  { pattern: /^\/api\/kyc\/decentro\/active-video-liveness\/(callback|return)$/, why: "Decentro has no signature here — the callback only flags the row; the result is fetched from Decentro" },
  { pattern: /^\/api\/kyc\/digilocker\/callback(\/|$)/, why: "DigiLocker browser redirect — cannot be signed; the Aadhaar data is fetched from Decentro" },
  { pattern: /^\/api\/leads\/digilocker\/callback\//, why: "DigiLocker browser redirect — cannot be signed; the Aadhaar data is fetched from Decentro" },

  // ── machines: their own key or token
  { pattern: /^\/api\/bot\//, why: "bot API — Bearer BOT_API_KEY (withBotAuth)" },
  { pattern: /^\/api\/iot\/ingest$/, why: "IoT ingestion — device token" },
  { pattern: /^\/api\/iot\/other-finance\/ack$/, why: "Other Finance device ACK — Bearer CRON_SECRET or OTHER_FINANCE_IOT_ACK_TOKEN, checked in the route" },
  { pattern: /^\/api\/admin\/sales-invoices\/drive\/scan$/, why: "scanner — device token, or a signed-in role" },
  { pattern: /^\/api\/operations\/ingest\//, why: "host metrics ingestion — bearer" },
  { pattern: /^\/api\/internal\/security-events$/, why: "middleware → app, x-internal-secret" },
  { pattern: /^\/api\/internal\/log-client-error$/, why: "browser error log; a signed-out page can fail too" },
  { pattern: /^\/api\/admin\/nbfc\/[^/]+\/test-only\//, why: "test bypass header; refuses in production" },

  // ── links sent to people who have no login: the token in the path is the credential
  { pattern: /^\/api\/public\//, why: "public by design — auction window, quotation link, document-upload link" },
  { pattern: /^\/api\/kyc\/pan-link\/[^/]+\/(start|callback|return)$/, why: "PAN through DigiLocker — signed, expiring token; the customer's link and Decentro's answer address are signed as different kinds" },
  { pattern: /^\/api\/coborrowerconsent\//, why: "co-borrower consent link — token" },
  { pattern: /^\/api\/nbfc\/fi\/field-form\//, why: "field-investigation agent form — token" },
  { pattern: /^\/api\/nbfc\/recovery\/agent-form\//, why: "recovery agent form — token" },
  { pattern: /^\/api\/nbfc\/vkyc\/capture\//, why: "customer video-KYC capture — token" },
  { pattern: /^\/api\/onboarding\/correct\//, why: "dealer correction link — token" },

  // ── dealer / vendor onboarding: a prospective dealer has no account yet
  { pattern: /^\/api\/vendor\/register$/, why: "scrap-vendor self-registration" },
  { pattern: /^\/api\/dealer\/onboarding\/(submit|status)$/, why: "pre-login dealer onboarding form" },
  { pattern: /^\/api\/dealer\/onboarding\/resume\/(send-otp|verify-otp)$/, why: "one-time code to continue an existing application without a login — mailed to the owner e-mail on the application (ID 129)" },
  { pattern: /^\/api\/dealer\/onboarding\/file-link$/, why: "a dealer with no login views its own earlier onboarding uploads — the resume token or a live correction token proves the application; the file is matched to it (ID 166 decision 5)" },
  { pattern: /^\/api\/dealer\/onboarding\/existing\/(renew|[^/]+\/doc\/[^/]+)$/, why: "view-only page of an existing onboarding application (27 Nov) — the 15-minute view token AND this browser's httpOnly code + view cookies are checked in the route; documents leave only as page images" },
  { pattern: /^\/api\/dealer-onboarding\/salespeople$/, why: "salesperson dropdown on the pre-login onboarding form — names and roles only, no email or phone (ID 66)" },
  { pattern: /^\/api\/dealer-onboarding\/save$/, why: "autosave of the pre-login onboarding form — a prospective dealer has no account yet (ID 118 log review, 13 Oct)" },
  { pattern: /^\/api\/uploads\/dealer-documents$/, why: "uploads from the pre-login onboarding form and the correction link" },
  { pattern: /^\/api\/files\/dealer-documents\//, why: "the route itself requires a session OR a signed, expiring link (?exp=&sig=) — the pre-login onboarding form previews its uploads that way (ID 119)" },
  { pattern: /^\/api\/files\/open$/, why: "the 'open file' link in downloads and e-mails (ID 166) — the route checks the session itself and sends a logged-out click to /login; refusing it here would show a 401 instead (ID 130)" },

  // ── monitoring
  { pattern: /^\/api\/health$/, why: "uptime probe" },
];

/** True when this API path may be called with no session. */
export function isPublicApiPath(pathname: string): boolean {
  return PUBLIC_API_RULES.some((r) => r.pattern.test(pathname));
}

/**
 * What middleware does with an /api request that has no session and is not on
 * the list:
 *
 *   enforce  refuse it — 401, before any route code runs
 *   report   let it through and log it (the default)
 *   off      do nothing
 *
 * WHY THE DEFAULT IS "report". Every route now checks its own caller, so the
 * holes are closed with or without this gate; the gate is the safety net for
 * the NEXT route somebody forgets. But a wrong list entry in enforce mode
 * turns away a payment webhook or a customer's e-sign callback, and those
 * cannot be replayed. So it ships logging what it WOULD refuse; once the log
 * (`[api-gate] would refuse …`) has been quiet through a normal week, set
 * API_AUTH_GATE=enforce.
 */
export type ApiGateMode = "enforce" | "report" | "off";

export function apiGateMode(raw: string | undefined = process.env.API_AUTH_GATE): ApiGateMode {
  const v = (raw ?? "").trim().toLowerCase();
  return v === "enforce" || v === "off" ? v : "report";
}

export type ApiGateVerdict = "allow" | "report" | "refuse";

/** The gate's decision for one request. Pure. */
export function apiGate(input: {
  pathname: string;
  hasSession: boolean;
  mode?: ApiGateMode;
  /** The request's query string (with or without the leading "?"). */
  search?: string;
}): ApiGateVerdict {
  const mode = input.mode ?? apiGateMode();
  if (mode === "off" || input.hasSession) return "allow";
  if (!input.pathname.startsWith("/api/")) return "allow";
  if (isPublicApiPath(input.pathname)) return "allow";
  if (isSignedFileLink(input.pathname, input.search)) return "allow";
  return mode === "enforce" ? "refuse" : "report";
}

/**
 * ID 118 log review (13 Oct): ~550 no-session opens of
 * /api/files/documents/whatsapp/… in a fortnight — signed links (WhatsApp,
 * e-mail, the onboarding resume). The files route itself checks the HMAC
 * signature, its expiry and the ID 166 rule (src/lib/storage/fileAccess.ts
 * fileLinkValid), so the gate only has to let a link that CARRIES one reach
 * it; a forged or expired signature is refused there. A /api/files request
 * with no session and no signature stays refused here.
 *
 * ID 130: the NBFC store (/api/nbfc-uploads/…, signedNbfcPath) is signed the
 * same way and its route checks the signature and the session the same way.
 */
const FILES_PROXY_PATH = /^\/api\/(files\/(documents|dealer-documents|call-recordings|private-documents)|nbfc-uploads)\/./;

export function isSignedFileLink(pathname: string, search: string | undefined): boolean {
  if (!FILES_PROXY_PATH.test(pathname)) return false;
  const q = new URLSearchParams(search ?? "");
  return Boolean(q.get("exp") && q.get("sig"));
}
