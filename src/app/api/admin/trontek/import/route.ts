// E-410 — upload the filled master-data sheet.
//   POST multipart { file }              → check only: counts and row errors, nothing saved.
//   POST multipart { file, save: "yes" } → check again, then save everything or nothing.
import { errorResponse, successResponse, withErrorHandler } from "@/lib/api-utils";
import { requireRole } from "@/lib/auth-utils";
import { checkMaster } from "@/lib/trontek/masterData";
import { readWorkbook, WorkbookError } from "@/lib/trontek/masterWorkbook";
import { importMaster, knownMembers, TRONTEK_ADMIN_ROLES, trontekOrgId } from "@/lib/trontek/team";

export const dynamic = "force-dynamic";

const MAX_BYTES = 5 * 1024 * 1024;

export const POST = withErrorHandler(async (req: Request) => {
  const user = await requireRole(TRONTEK_ADMIN_ROLES);
  const orgId = await trontekOrgId();
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return errorResponse("Choose the filled .xlsx file.", 400);
  if (file.size > MAX_BYTES) return errorResponse("The file is larger than 5 MB.", 413);

  let raw;
  try {
    raw = await readWorkbook(await file.arrayBuffer());
  } catch (e) {
    if (e instanceof WorkbookError) return errorResponse(e.message, 400);
    throw e;
  }
  const { data, errors } = checkMaster(raw, await knownMembers(orgId));
  const counts = { managers: data.managers.length, executives: data.executives.length, dealers: data.dealers.length };
  const empty = counts.managers + counts.executives + counts.dealers === 0;

  if (form?.get("save") !== "yes") return successResponse({ counts, errors, empty });
  if (errors.length) return errorResponse(`Fix ${errors.length} problem(s) in the file first. Nothing was saved.`, 422);
  if (empty) return errorResponse("The file has no rows to save.", 422);
  return successResponse({ counts, result: await importMaster(orgId, user.id, data) });
});
