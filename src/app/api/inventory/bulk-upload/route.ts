import { inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { inventory, inventoryUploadReports } from "@/lib/db/schema";
import { requireAuth } from "@/lib/auth-utils";
import { successResponse, withErrorHandler, generateId } from "@/lib/api-utils";
import { priceInclusiveGst } from "@/lib/inventory/pricing";
import { loadProductLinks } from "@/lib/inventory/productLink";
import { unlinkedWarnings } from "@/lib/inventory/productLinkRules";
import { inventorySerialKey, stockSerial } from "@/lib/inventory/serial";
import {
  ownDealerCodeOf,
  requireStockDealerAccount,
  requireStockUploader,
} from "@/lib/inventory/stockUploadGuard";
import { stockUploadMode } from "@/lib/inventory/stockUploadRules";
import { recheckAfterStockUpload } from "@/lib/inventory/stockUploadTasks/service";
import { loadProductMasterBatch } from "@/lib/inventory/product-master";
import { legacyMasterKeyOf, resolveLegacyUploadModel } from "@/lib/inventory/legacyUploadModel";

// ID 173: dealerId is optional — a dealer login always uploads to its own
// account (taken from the login); Admin, Inventory Manager and partner pick it.
const bodySchema = z.object({
  dealerId: z.string().trim().optional().nullable(),
  assetType: z.enum(["battery", "charger", "paraphernalia"]),
  rows: z.array(z.record(z.string(), z.any())).min(1, "rows are required"),
});

function toDate(value: unknown): Date | null {
  if (!value) return null;
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d;
}

function toNumberString(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n.toString() : null;
}

function clean(value: unknown): string | null {
  const v = String(value ?? "").trim();
  return v.length ? v : null;
}

function getPgCode(error: unknown): string | null {
  let current: unknown = error;

  while (current && typeof current === "object") {
    const record = current as { code?: string; cause?: unknown };
    if (record.code) return record.code;
    current = record.cause;
  }

  return null;
}

/**
 * ID 173 — what the upload page should offer the caller: a dealer picker
 * ('any'), its own account only ('own', with the account), or a refusal
 * ('none').
 */
export const GET = withErrorHandler(async () => {
  const user = await requireAuth();
  const mode = stockUploadMode(user.role);
  if (mode !== "own") return successResponse({ mode, ownDealer: null });
  const code = await ownDealerCodeOf(user);
  if (!code) return successResponse({ mode, ownDealer: null });
  try {
    const dealer = await requireStockDealerAccount(code);
    return successResponse({ mode, ownDealer: dealer });
  } catch {
    return successResponse({ mode, ownDealer: { id: code, name: null } });
  }
});

export const POST = withErrorHandler(async (req: Request) => {
  const body = bodySchema.parse(await req.json());
  // ID 173: one rule for both stock uploads (stockUploadRules.ts). Refuses
  // anyone but Admin / Inventory Manager / partner (any dealer) and a dealer
  // (own account only); the account must exist, be active and have a login.
  const { user, dealerId } = await requireStockUploader(body.dealerId);
  await requireStockDealerAccount(dealerId);
  const { assetType, rows } = body;

  const results = {
    uploadEventId: await generateId("UPL"),
    totalRows: rows.length,
    imported: 0,
    skipped: 0,
    errors: [] as Array<{
      row: number;
      field: string;
      code: string;
      message: string;
    }>,
    insertedIds: [] as string[],
  };
  const unlinked: string[] = [];

  // ID 173: the model comes from the Product Master by the template's model id
  // column (model_id / item_type_code), same as Admin › Inventory › Bulk Upload.
  const masterKeys = rows
    .map((r) => legacyMasterKeyOf(assetType, r))
    .filter((k): k is string => !!k);
  const masters =
    assetType === "battery"
      ? await loadProductMasterBatch("battery", masterKeys)
      : assetType === "charger"
        ? await loadProductMasterBatch("charger", masterKeys)
        : await loadProductMasterBatch("paraphernalia", masterKeys);

  const productFor = await loadProductLinks(assetType, masterKeys);

  const serialOf = (r: (typeof rows)[number]): string | null =>
    assetType === "battery"
      ? stockSerial(r.battery_id ?? r.serial_number) || null
      : assetType === "charger"
        ? stockSerial(r.serial_number) || null
        : null;

  // Serials already in stock with ANY dealer, whatever letter case they were saved in.
  const incomingSerials = [...new Set(rows.map(serialOf).filter((s): s is string => !!s))];
  const existingSerials = new Set(
    incomingSerials.length
      ? (
          await db
            .select({ serial: inventorySerialKey })
            .from(inventory)
            .where(inArray(inventorySerialKey, incomingSerials))
        ).map((r) => r.serial)
      : [],
  );

  for (let i = 0; i < rows.length; i++) {
    const rowNumber = i + 2;
    const r = rows[i];

    try {
      const inventoryId = await generateId("INV");

      const serial = serialOf(r);

      if ((assetType === "battery" || assetType === "charger") && !serial) {
        results.skipped++;
        results.errors.push({
          row: rowNumber,
          field: assetType === "battery" ? "battery_id" : "serial_number",
          code: "SERIAL_REQUIRED",
          message: "Serial number is required.",
        });
        continue;
      }

      if (serial && existingSerials.has(serial)) {
        results.skipped++;
        results.errors.push({
          row: rowNumber,
          field: assetType === "battery" ? "battery_id" : "serial_number",
          code: "DUPLICATE_SERIAL",
          message: `Serial '${serial}' is already in stock or repeated in this file.`,
        });
        continue;
      }

      const invoiceValue =
        assetType === "paraphernalia"
          ? toNumberString(r.unit_cost ?? r.inventory_amount)
          : toNumberString(r.base_value ?? r.invoice_value ?? r.inventory_amount);

      const invoiceDate =
        assetType === "battery"
          ? toDate(r.sold_date ?? r.invoice_date ?? r.oem_invoice_date)
          : toDate(r.invoice_date ?? r.oem_invoice_date);

      const quantity =
        assetType === "paraphernalia"
          ? Number(r.quantity || 1)
          : 1;

      const masterKey = legacyMasterKeyOf(assetType, r);
      const model = resolveLegacyUploadModel(
        assetType,
        r,
        masterKey ? masters.get(masterKey.toLowerCase()) : null,
      );
      if (!model.ok) {
        results.skipped++;
        results.errors.push({
          row: rowNumber,
          field: model.field,
          code: model.code,
          message: model.message,
        });
        continue;
      }
      const modelType = model.modelType;
      const product = productFor(modelType);
      const assetCategory = model.assetCategory;
      const subCategory = model.subCategory;

      const warrantyDate = toDate(r.oem_warranty_date);
      const warrantyMonths = Number(r.oem_warranty_months || r.warranty_months || 0);

      let warrantyExpiry: Date | null = null;
      if (warrantyDate && warrantyMonths > 0) {
        warrantyExpiry = new Date(warrantyDate);
        warrantyExpiry.setMonth(warrantyExpiry.getMonth() + warrantyMonths);
      }

      const [created] = await db
        .insert(inventory)
        .values({
          id: inventoryId,

          inventory_type:
            assetType === "paraphernalia" ? "paraphernalia_lot" : assetType,

          asset_category: assetCategory,
          asset_type: assetType,
          sub_category: subCategory,
          model_type: modelType,
          product_id: product?.id ?? null,

          serial_number: serial,
          material_code: clean(r.material_code ?? r.hsn_code),
          batch_number: clean(r.batch_reference ?? r.batch_number),

          is_serialized: assetType !== "paraphernalia",
          quantity,

          iot_enabled:
            String(r.iot_enabled ?? "").toLowerCase() === "true" ||
            String(r.iot_enabled ?? "") === "1",
          iot_imei_no: clean(r.imei_id ?? r.iot_imei_no),

          voltage_v: model.voltageV,
          capacity_ah: model.capacityAh,
          output_current_a: model.outputCurrentA,
          // NOT NULL DEFAULT 0 — undefined keeps the default when the master did not decide.
          warranty_months: model.warrantyMonths ?? undefined,
          star_rating: r.star_rating ? Number(r.star_rating) : null,

          oem_name: clean(r.supplier_name ?? r.supplier ?? r.oem_name),
          oem_invoice_number: clean(r.invoice_number ?? r.oem_invoice_number),
          oem_invoice_date: invoiceDate,

          inventory_amount: invoiceValue,
          // GST-inclusive price (Base Value + GST); this legacy route used to store the bare base.
          final_amount: invoiceValue ? priceInclusiveGst(invoiceValue, r.gst_percent).toFixed(2) : null,
          price_inclusive_gst: invoiceValue ? priceInclusiveGst(invoiceValue, r.gst_percent).toFixed(2) : null,

          warehouse_location: clean(r.warehouse_location),
          physical_condition: clean(r.physical_condition)?.toLowerCase(),

          oem_warranty_date: warrantyDate
            ? warrantyDate.toISOString().slice(0, 10)
            : null,
          oem_warranty_months: warrantyMonths || null,
          oem_warranty_expiry: warrantyExpiry
            ? warrantyExpiry.toISOString().slice(0, 10)
            : null,
          oem_warranty_clauses: clean(r.oem_warranty_clauses),

          status: "available",
          dealer_id: dealerId,
          allocated_to_dealer_at: new Date(),

          created_by: user.id,
          upload_event_id: results.uploadEventId,
          created_at: new Date(),
          updated_at: new Date(),
        })
        .returning({ id: inventory.id });

      if (serial) existingSerials.add(serial);
      results.imported++;
      results.insertedIds.push(created.id);
      if (assetType !== "paraphernalia" && !product) unlinked.push(modelType);
    } catch (error: any) {
      const code = getPgCode(error);

      results.skipped++;

      if (code === "23505") {
        results.errors.push({
          row: rowNumber,
          field: "serial_number",
          code: "DUPLICATE_SERIAL_OR_IMEI",
          message:
            "This serial number or IMEI already exists. Please use a unique value.",
        });
      } else {
        results.errors.push({
          row: rowNumber,
          field: "row",
          code: code || "INSERT_FAILED",
          message: error?.message || "Failed to insert this row.",
        });
      }
    }
  }

  // ID 173: one batch record per upload — who uploaded, to which dealer, how
  // many rows went in. Same table Admin › Inventory › Upload reports reads.
  try {
    const skippedRowCount = new Set(results.errors.map((e) => e.row)).size;
    await db.insert(inventoryUploadReports).values({
      id: results.uploadEventId,
      dealer_id: dealerId,
      asset_type: assetType,
      inventory_type: assetType,
      upload_method: "json",
      uploaded_by: user.id,
      uploaded_at: new Date(),
      total_rows: rows.length,
      inserted_rows: results.imported,
      skipped_rows: skippedRowCount,
      rows_imported: results.imported,
      rows_skipped: skippedRowCount,
      errors_json: results.errors,
      inserted_inventory_ids: results.insertedIds,
      source: "inventory_page",
      report_url: `/api/admin/inventory/upload-report/${results.uploadEventId}`,
    });
  } catch (reportError) {
    // The stock is already in; a missing batch row must not undo the upload.
    console.error("[inventory/bulk-upload] batch record failed:", reportError);
  }

  // ID 174: the upload may complete "Stock to upload" tasks for this dealer.
  if (results.imported > 0) await recheckAfterStockUpload(dealerId);

  return successResponse({
    success: true,
    uploadEventId: results.uploadEventId,
    totalRows: results.totalRows,
    imported: results.imported,
    skipped: results.skipped,
    errors: results.errors,
    warnings: unlinkedWarnings(unlinked),
    insertedInventoryIds: results.insertedIds,
  });
});