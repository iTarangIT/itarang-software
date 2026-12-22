// E-410 — a Trontek manager or management adds someone.
//   POST → a sales executive: a manager's new person always joins that
//          manager's own team; management (and iTarang staff) pick the manager.
//          { kind: "manager" } → a sales manager with their login, management
//          (and iTarang staff) only. The temporary password is answered ONCE.
// Management logins are set up by iTarang on /admin/trontek.
import { z } from "zod";

import { errorResponse, successResponse, withErrorHandler } from "@/lib/api-utils";
import { requireRole } from "@/lib/auth-utils";
import { normalizeMobile } from "@/lib/leads/dealer-check-settings-rules";
import { TRONTEK_PAGE_ROLES } from "@/lib/trontek/accessRules";
import { trontekScopeFor } from "@/lib/trontek/scope";
import { createTrontekLogin } from "@/lib/trontek/logins";
import { addMember, dropNewMember, trontekOrgId } from "@/lib/trontek/team";
import { allowWhatsapp, checkWhatsappNumber } from "@/lib/trontek/whatsappTeam";

export const dynamic = "force-dynamic";

const person = z.object({
  name: z.string().trim().min(2, "Enter the person's name").max(120),
  employeeId: z.string().trim().min(1, "Enter the employee ID").max(40),
  mobile: z.string().transform((v) => normalizeMobile(v)).refine((v) => v !== null, "Enter a 10-digit mobile number"),
  territory: z.string().trim().max(200).optional(),
});
const managerSchema = person.extend({
  email: z.string().trim().toLowerCase().max(150).email("Enter a valid email. It becomes the login ID"),
});
const schema = person.extend({
  designation: z.literal("Sales executive").default("Sales executive"),
  /** Optional: needed only when they are given a login. */
  email: z
    .union([z.literal(""), z.string().trim().toLowerCase().max(150).email("Enter a valid email")])
    .optional()
    .transform((v) => v || undefined),
  managerId: z.string().uuid("Pick the manager this person reports to").optional(),
  /** E-411: this number may onboard dealers and customers on WhatsApp. */
  whatsapp: z.boolean().default(false),
});

export const POST = withErrorHandler(async (req: Request) => {
  const user = await requireRole([...TRONTEK_PAGE_ROLES]);
  const orgId = await trontekOrgId();
  const scope = await trontekScopeFor(user);
  if (!scope) return errorResponse("Your login is not linked to the Trontek team yet. Please contact iTarang.", 403);
  const body = await req.json().catch(() => null);

  if (body?.kind === "manager") {
    if (scope.kind !== "all") return errorResponse("Only Trontek management can add a sales manager.", 403);
    const m = managerSchema.safeParse(body);
    if (!m.success) return errorResponse(m.error.issues[0]?.message ?? "Check the details", 400);
    const added = await addMember(orgId, user.id, { ...m.data, kind: "manager", designation: "Sales manager" });
    try {
      const login = await createTrontekLogin({ orgId, memberId: added.id, by: user.id, managersOnly: true });
      return successResponse({ id: added.id, login }, 201);
    } catch (err) {
      // All or nothing, so a wrong email can be corrected and sent again.
      await dropNewMember(added.id);
      throw err;
    }
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) return errorResponse(parsed.error.issues[0]?.message ?? "Check the details", 400);
  // A manager's team comes from their login, never from the request.
  const managerId = scope.kind === "team" ? scope.managerId : parsed.data.managerId;
  const { whatsapp, ...details } = parsed.data;
  const mobile = details.mobile as string;
  // Checked first, so a number that can't be used does not leave a half-added person.
  if (whatsapp) await checkWhatsappNumber(mobile, null);
  const added = await addMember(orgId, user.id, { ...details, kind: "executive", managerId });
  if (whatsapp) await allowWhatsapp({ executiveId: added.id, mobile, by: user.id });
  return successResponse(added, 201);
});
