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
  // The papers of their own team's dealers and customer files, to view
  // (fileRules: trontekCovers).
  "/api/files",
  // Customer KYC files credited to their team, to view: requireAdminAppUserForLead
  // lets them read; requireKycReviewerForLead (every action) refuses them.
  "/api/admin/kyc",
];
/** Single APIs whose neighbours stay closed. */
const EXACT_APIS = [
  // The one customer-file API outside /api/admin/kyc that the review screen reads.
  /^\/api\/kyc\/[^/]+\/timeline$/,
  // Dealer validation, view only (22 Dec 2026): the queue, one dealer, and that
  // dealer's agreement / duplicate / audit reads. requireDealerValidationReader
  // narrows to the caller's team; the action subpaths stay closed here, and the
  // PATCH on one dealer is requireSalesHead().
  /^\/api\/admin\/dealer-verifications(\/[^/]+)?$/,
  /^\/api\/admin\/dealer-verifications\/[^/]+\/(agreement-tracking|agreement-documents(\/[^/]+)?|duplicate-check|audit-trail|download-signed-agreement)$/,
  // The WhatsApp console's reads (whatsappConsoleScope).
  /^\/api\/admin\/whatsapp-onboarding\/(conversations(\/[^/]+)?|customer-leads)$/,
  /^\/api\/admin\/whatsapp-operators(\/[^/]+\/pipeline|\/sessions\/[^/]+\/messages)?$/,
];

export function isTrontekRole(role: string | null | undefined): role is TrontekRole {
  return (TRONTEK_ROLES as readonly string[]).includes((role ?? "").trim().toLowerCase());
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
