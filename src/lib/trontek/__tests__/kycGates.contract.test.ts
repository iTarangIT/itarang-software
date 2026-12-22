/**
 * Trontek logins only view their team's customer KYC (22 Dec 2026). Every handler
 * under /api/admin/kyc/[leadId] that changes something must use a gate that
 * refuses them: requireKycReviewerForLead, a role list without Trontek roles, or
 * an explicit isTrontekRole refusal. Reads the source, as the routes import the
 * database.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const ROOT = join(process.cwd(), "src/app/api/admin/kyc/[leadId]");
const routes = readdirSync(ROOT, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith("route.ts"));

it("finds the routes", () => expect(routes.length).toBeGreaterThan(25));

it.each(routes)("%s: every handler but GET refuses a Trontek login", (file) => {
  const handlers = readFileSync(join(ROOT, file), "utf8").split(/(?=export (?:async function|const) (?:GET|POST|PUT|PATCH|DELETE)\b)/).slice(1);
  expect(handlers.length).toBeGreaterThan(0);
  for (const h of handlers.filter((x) => !/^export (?:async function|const) GET\b/.test(x))) {
    expect(h).toMatch(/requireKycReviewerForLead\(|isTrontekRole\(|requireRole\(\[|guardApi\(\[/);
    expect(h).not.toMatch(/TRONTEK_ROLES/);
  }
});
