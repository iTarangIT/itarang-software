// PATCH  /api/admin/whatsapp-operators/[operatorId]
//   Activate / deactivate an internal onboarding operator, or edit their
//   details (name, WhatsApp number, email, notes, linked sales person).
// DELETE /api/admin/whatsapp-operators/[operatorId]
//   Remove a number that has no dealer files.
//
// Someone WITH files can only be deactivated: dealer_onboarding_applications
// .onboarding_operator_id points here, and that attribution has to survive (the
// approve route overwrites dealer_user_id, so this is the only record of who
// onboarded a dealer). A deactivated number simply falls through the operator
// gate and gets the ordinary dealer greeting again.

import { and, eq } from "drizzle-orm";

import { db } from "@/lib/db/index";
import { users, whatsappOperators } from "@/lib/db/schema";
import { isStaffRole } from "@/lib/users/staff-options";
import { requireRole } from "@/lib/auth-utils";
import {
  errorResponse,
  successResponse,
  withErrorHandler,
} from "@/lib/api-utils";
import { resolveWhatsAppDealer } from "@/lib/whatsapp/dealer-identity";
import {
  deleteOperator,
  moveOperatorNumber,
  trontekOperatorIds,
} from "@/lib/whatsapp/operator-admin";
import { hasStaffAiTable, setStaffAi } from "@/lib/staff-ai/access";
import { toWaPhone } from "@/lib/whatsapp/operator-identity";

const WRITE_ROLES = ["admin", "sales_head"];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TRONTEK_REFUSAL =
  "This is a Trontek salesperson. Their Trontek manager edits them on the Trontek team page.";

export const PATCH = withErrorHandler(
  async (req: Request, ctx: { params: Promise<{ operatorId: string }> }) => {
    const actor = await requireRole(WRITE_ROLES);
    const { operatorId } = await ctx.params;
    if (!UUID.test(operatorId)) return errorResponse("Operator not found", 404);

    const body = await req.json().catch(() => ({}));
    const editsDetails = ["displayName", "waPhone", "email", "notes"].some(
      (k) => typeof body?.[k] === "string",
    );
    if (editsDetails && (await trontekOperatorIds()).has(operatorId)) {
      return errorResponse(TRONTEK_REFUSAL, 409);
    }
    // AI Assistant on the Onboarding number: this person's switch, sent on its own.
    if (typeof body?.aiEnabled === "boolean") {
      if (!(await hasStaffAiTable())) return errorResponse("The AI switch is not set up yet (migration E-415).", 409);
      if ((await trontekOperatorIds()).has(operatorId)) {
        return errorResponse("The AI Assistant is for iTarang's ISR and ASM team only.", 409);
      }
      const [op] = await db
        .select({ id: whatsappOperators.id })
        .from(whatsappOperators)
        .where(eq(whatsappOperators.id, operatorId))
        .limit(1);
      if (!op) return errorResponse("Operator not found", 404);
      await setStaffAi(operatorId, body.aiEnabled, actor.id);
      return successResponse({ id: operatorId, aiEnabled: body.aiEnabled });
    }
    const patch: Record<string, unknown> = { updated_at: new Date() };

    if (typeof body?.displayName === "string") {
      const name = body.displayName.trim();
      if (!name) return errorResponse("Name cannot be empty", 400);
      patch.display_name = name;
    }
    if (typeof body?.email === "string") {
      const email = body.email.trim();
      if (email && (!EMAIL.test(email) || email.length > 150)) {
        return errorResponse("Enter a valid email", 400);
      }
      patch.email = email || null;
    }
    let waPhone: string | null = null;
    if (typeof body?.waPhone === "string") {
      waPhone = toWaPhone(body.waPhone);
      if (!waPhone) return errorResponse("Enter a valid WhatsApp number", 400);
      const [current] = await db
        .select({ waPhone: whatsappOperators.wa_phone })
        .from(whatsappOperators)
        .where(eq(whatsappOperators.id, operatorId))
        .limit(1);
      if (!current) return errorResponse("Operator not found", 404);
      if (current.waPhone === waPhone) waPhone = null;
    }
    // Same deliberate confirmation as adding a dealer's number (POST).
    if (waPhone && body?.allowDealerNumber !== true) {
      const asDealer = await resolveWhatsAppDealer(waPhone).catch(() => null);
      if (asDealer) {
        return errorResponse(
          `That number already belongs to dealer ${asDealer.dealerName ?? asDealer.dealerCode}. ` +
            "Confirm to use it anyway — they'll reach their dealer console from the operator menu.",
          409,
        );
      }
    }
    if (typeof body?.notes === "string") {
      patch.notes = body.notes.trim() || null;
    }
    // E-390 — link the number to the iTarang sales person who uses it (null =
    // unlink). Customer KYC then lists the dealers that person owns.
    if (body?.userId === null) {
      patch.user_id = null;
    } else if (typeof body?.userId === "string" && body.userId) {
      const [u] = await db
        .select({ id: users.id, role: users.role })
        .from(users)
        .where(and(eq(users.id, body.userId), eq(users.is_active, true)))
        .limit(1);
      if (!u || !isStaffRole(u.role)) return errorResponse("Pick an active iTarang team member.", 400);
      patch.user_id = u.id;
    }
    if (typeof body?.isActive === "boolean") {
      patch.is_active = body.isActive;
      patch.deactivated_at = body.isActive ? null : new Date();
      patch.deactivated_by = body.isActive ? null : actor.id;
    }

    const [updated] = await db.transaction(async (tx) => {
      if (waPhone) await moveOperatorNumber(tx, operatorId, waPhone);
      return tx
        .update(whatsappOperators)
        .set(patch as never)
        .where(eq(whatsappOperators.id, operatorId))
        .returning();
    });

    if (!updated) return errorResponse("Operator not found", 404);
    return successResponse({ operator: updated });
  },
);

export const DELETE = withErrorHandler(
  async (_req: Request, ctx: { params: Promise<{ operatorId: string }> }) => {
    const actor = await requireRole(WRITE_ROLES);
    const { operatorId } = await ctx.params;
    if (!UUID.test(operatorId)) return errorResponse("Operator not found", 404);
    if ((await trontekOperatorIds()).has(operatorId)) return errorResponse(TRONTEK_REFUSAL, 409);
    const { name } = await deleteOperator(operatorId);
    console.log(`[whatsapp-operators] ${actor.id} deleted operator ${operatorId}`);
    return successResponse({ id: operatorId, name });
  },
);
