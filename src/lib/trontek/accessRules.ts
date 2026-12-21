/**
 * Trontek logins: which roles exist and what they may reach (E-410).
 *
 * Trontek staff work for another company. Middleware's default is permissive
 * (an unlisted page renders for any signed-in role) and it does not role-check
 * /api at all, so blocking pages one by one would leave gaps. These two roles
 * get an ALLOW-list instead: anything not named here is refused.
 *
 * Reaching a path is not permission to read a record. Each API still narrows
 * to the caller's own team (scope.ts).
 *
 * Pure: imported by middleware, no database.
 */
export const TRONTEK_ROLES = ["trontek_management", "trontek_manager"] as const;
export type TrontekRole = (typeof TRONTEK_ROLES)[number];

/** iTarang roles that may open the Trontek pages as well. */
export const TRONTEK_PAGE_ROLES = [...TRONTEK_ROLES, "admin", "sales_head", "ceo"] as const;

export const TRONTEK_HOME = "/trontek";

const PAGES = [TRONTEK_HOME, "/profile", "/change-password", "/logout", "/login", "/reset-password"];
const APIS = [
  "/api/trontek",
  "/api/user/profile",
  "/api/auth",
  "/api/notifications",
  // Dealer verification and the dealers' papers. Each route and file check
  // narrows to the caller's own team (requireDealerVerifier, fileRules).
  "/api/admin/dealer-verifications",
  "/api/files",
  // Customer KYC of Trontek's own dealers (requireAdminAppUserForLead).
  "/api/admin/kyc",
];
/** Single APIs whose neighbours stay closed. */
const EXACT_APIS = [
  // The one customer-file API outside /api/admin/kyc that the review screen reads.
  /^\/api\/kyc\/[^/]+\/timeline$/,
  // The WhatsApp console's reads (whatsappConsoleScope).
  /^\/api\/admin\/whatsapp-onboarding\/(conversations(\/[^/]+)?|customer-leads)$/,
  /^\/api\/admin\/whatsapp-operators(\/[^/]+\/pipeline|\/sessions\/[^/]+\/messages)?$/,
];

export function isTrontekRole(role: string | null | undefined): role is TrontekRole {
  return (TRONTEK_ROLES as readonly string[]).includes((role ?? "").trim().toLowerCase());
}

/**
 * iTarang staff who may read a Trontek dealer's verification, or a customer's
 * KYC, but change nothing on it: Trontek verifies its own. The CEO keeps the actions, and is the
 * second person who decides an agreement upload that could not be verified.
 */
export function trontekDealerViewOnly(role: string | null | undefined): boolean {
  return !isTrontekRole(role) && (role ?? "").trim().toLowerCase() !== "ceo";
}

/** Whole path segments only, so /trontek does not admit /trontek-other. */
const under = (path: string, prefixes: readonly string[]) =>
  prefixes.some((p) => path === p || path.startsWith(`${p}/`));

export function trontekMayOpenPage(path: string): boolean {
  return under(path, PAGES);
}

export function trontekMayCallApi(path: string): boolean {
  return under(path, APIS) || EXACT_APIS.some((re) => re.test(path));
}
