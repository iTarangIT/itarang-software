// E-410 — the Trontek team: managers, management and executives.
//   GET   → everyone, with each executive's code and links.
//   POST  → add one person.   PATCH → move an executive, or switch someone on / off.
import { z } from "zod";

import { errorResponse, successResponse, withErrorHandler } from "@/lib/api-utils";
import { requireRole } from "@/lib/auth-utils";
import { normalizeMobile } from "@/lib/leads/dealer-check-settings-rules";
import { webLink, whatsappLink } from "@/lib/trontek/codes";
import { addMember, changeMember, listTeam, TRONTEK_ADMIN_ROLES, trontekOrgId } from "@/lib/trontek/team";

export const dynamic = "force-dynamic";

const createSchema = z
  .object({
    kind: z.enum(["management", "manager", "executive"]),
    employeeId: z.string().trim().min(1, "Enter the employee ID").max(40),
    name: z.string().trim().min(2, "Enter the person's name").max(120),
    designation: z.string().trim().max(120).optional(),
    email: z.union([z.literal(""), z.string().trim().toLowerCase().email("Enter a valid email")]).optional(),
    mobile: z.string().transform((v) => normalizeMobile(v)).refine((v) => v !== null, "Enter a 10-digit mobile number"),
    territory: z.string().trim().max(200).optional(),
    managerId: z.string().uuid().nullish(),
  })
  .refine((b) => b.kind !== "executive" || !!b.managerId, "Pick the manager this executive reports to")
  .refine((b) => b.kind === "executive" || !!b.email, "Enter the official email. It becomes the login ID");

const patchSchema = z
  .object({
    id: z.string().uuid(),
    managerId: z.string().uuid().optional(),
    active: z.boolean().optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .refine((b) => b.managerId !== undefined || b.active !== undefined, "Nothing to change");

export const GET = withErrorHandler(async () => {
  await requireRole(TRONTEK_ADMIN_ROLES);
  const orgId = await trontekOrgId();
  const base = process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || "https://crm.itarang.com";
  const team = await listTeam(orgId);
  return successResponse({
    dealerHints: team.dealerHints,
    members: team.members.map((m) => ({
      ...m,
      webLink: m.code ? webLink(m.code, base) : null,
      whatsappLink: m.code ? whatsappLink(m.code, process.env.WHATSAPP_ONBOARDING_NUMBER) : null,
    })),
  });
});

export const POST = withErrorHandler(async (req: Request) => {
  const user = await requireRole(TRONTEK_ADMIN_ROLES);
  const orgId = await trontekOrgId();
  const parsed = createSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Check the details", 400);
  return successResponse(await addMember(orgId, user.id, parsed.data), 201);
});

export const PATCH = withErrorHandler(async (req: Request) => {
  const user = await requireRole(TRONTEK_ADMIN_ROLES);
  const orgId = await trontekOrgId();
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Check the details", 400);
  await changeMember(orgId, user.id, parsed.data);
  return successResponse({ id: parsed.data.id });
});
