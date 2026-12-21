// E-410 — a Trontek manager or management adds an ASM or sales executive.
//   POST → a manager's new person always joins that manager's own team;
//          management (and iTarang staff) pick the manager.
// Managers, management and logins are set up by iTarang on /admin/trontek.
import { z } from "zod";

import { errorResponse, successResponse, withErrorHandler } from "@/lib/api-utils";
import { requireRole } from "@/lib/auth-utils";
import { normalizeMobile } from "@/lib/leads/dealer-check-settings-rules";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";
import { trontekScopeFor } from "@/lib/trontek/scope";
import { addMember, trontekOrgId } from "@/lib/trontek/team";
import { allowWhatsapp, checkWhatsappNumber } from "@/lib/trontek/whatsappTeam";

export const dynamic = "force-dynamic";

const schema = z.object({
  designation: z.enum(["ASM", "Sales executive"]),
  name: z.string().trim().min(2, "Enter the person's name").max(120),
  employeeId: z.string().trim().min(1, "Enter the employee ID").max(40),
  mobile: z.string().transform((v) => normalizeMobile(v)).refine((v) => v !== null, "Enter a 10-digit mobile number"),
  territory: z.string().trim().max(200).optional(),
  managerId: z.string().uuid("Pick the manager this person reports to").optional(),
  /** E-411: this number may onboard dealers and customers on WhatsApp. */
  whatsapp: z.boolean().default(false),
});

export const POST = withErrorHandler(async (req: Request) => {
  const user = await requireRole([...TRONTEK_PAGE_ROLES]);
  const orgId = await trontekOrgId();
  const scope = await trontekScopeFor(user);
  if (!scope) return errorResponse("Your login is not linked to the Trontek team yet. Please contact iTarang.", 403);
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Check the details", 400);
  // A manager's team comes from their login, never from the request.
  const managerId = scope.kind === "team" ? scope.managerId : parsed.data.managerId;
  const { whatsapp, ...person } = parsed.data;
  const mobile = person.mobile as string;
  // Checked first, so a number that can't be used does not leave a half-added person.
  if (whatsapp) await checkWhatsappNumber(mobile, null);
  const added = await addMember(orgId, user.id, { ...person, kind: "executive", managerId });
  if (whatsapp) await allowWhatsapp({ executiveId: added.id, mobile, by: user.id });
  return successResponse(added, 201);
});
