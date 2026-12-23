import { db } from "@/lib/db";
import {
  accounts,
  inventory,
  inventoryUploadReports,
  paraphernaliaStock,
  users,
} from "@/lib/db/schema";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { requireStockUploader } from "@/lib/inventory/stockUploadGuard";
import { recheckAfterStockUpload } from "@/lib/inventory/stockUploadTasks/service";
import {
  successResponse,
  errorResponse,
  withErrorHandler,
  generateId,
} from "@/lib/api-utils";
import { ASSET_TYPES, AssetType } from "@/lib/inventory/csv-templates";
import { formatZodErrors, getRowSchema, normalizeLegacyKeys } from "@/lib/inventory/validation";
import { inventoryPriceFields } from "@/lib/inventory/pricing";
import { loadProductLinks } from "@/lib/inventory/productLink";
import { unlinkedWarnings } from "@/lib/inventory/productLinkRules";
import { inventorySerialKey, stockSerial } from "@/lib/inventory/serial";
import { notifyInventoryAssigned } from "@/lib/notifications";
import { logInventoryEvent } from "@/lib/inventory/events";
import {
  loadProductMasterBatch,
  type BatteryMaster,
  type ChargerMaster,
  type ParaphernaliaMaster,
} from "@/lib/inventory/product-master";
import { registerIotDevice } from "@/lib/iot/registerDevice";
import {
  baseValueMismatch,
  baseValueMismatchMessage,
  buildBaseValueRefs,
  distinctInvoiceNumbers,
  rowInvoiceNumber,
} from "@/lib/inventory/invoice-rules";

type StructuredError = {
  row: number;
  field: string;
  code: string;
  message: string;
};

function getPgCode(error: unknown): string | null {
  let curr: unknown = error;
  while (curr && typeof curr === "object") {
    const rec = curr as { code?: string; cause?: unknown };
    if (rec.code) return rec.code;
    curr = rec.cause;
  }
  return null;
}

function hasPgCode(error: unknown, code: string): boolean {
  return getPgCode(error) === code;
}

function safeDate(value: unknown): Date | null {
  if (!value) return null;
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d;
}

// Safe wrapper for inArray — Drizzle throws if the array is empty.
async function safeInArrayQuery<T>(
  arr: string[],
  queryFn: (arr: string[]) => Promise<T[]>,
): Promise<T[]> {
  if (!arr.length) return [];
  return queryFn(arr);
}

function makeSavepoint(id: string): string {
  const sanitized = id.replace(/[^a-zA-Z0-9]/g, "_");
  const name = `sp_${sanitized}`;
  return name.slice(0, 63);
}

const bodySchema = z.object({
  dealerId: z.string().min(1, "dealerId required"),
  assetType: z.enum(["battery", "charger", "paraphernalia"]),
  rows: z.array(z.record(z.string(), z.any())).min(1, "rows required"),
});

export const POST = withErrorHandler(async (req: Request) => {
  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await req.json());
  } catch (err) {
    return errorResponse("Invalid request body: " + String(err), 400);
  }

  // ID 173: the stock-upload rule (stockUploadRules.ts), not the Admin ›
  // Inventory view list — Sales Head and Ops are refused, partner admitted,
  // a dealer only for its own account.
  const { user, dealerId } = await requireStockUploader(body.dealerId);

  const { assetType, rows: rawBodyRows } = body as {
    assetType: AssetType;
    rows: Record<string, unknown>[];
  };
  // Accept files exported from the pre-rename template (invoice_value → base_value).
  const rows = rawBodyRows.map((r) => normalizeLegacyKeys(r));

  if (!ASSET_TYPES.includes(assetType)) {
    return errorResponse("Invalid assetType", 400);
  }

  const [dealer] = await db
    .select({
      id: accounts.id,
      status: accounts.status,
      name: accounts.business_entity_name,
    })
    .from(accounts)
    .where(eq(accounts.id, dealerId))
    .limit(1);

  if (!dealer || dealer.status !== "active") {
    return errorResponse(`Dealer '${dealerId}' not found or inactive`, 400);
  }

  // Inventory allocated to an account with no login user (users.dealer_id =
  // accounts.id) is invisible in every dealer portal. Reject rather than strand it.
  const [{ n: loginCount }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(users)
    .where(eq(users.dealer_id, dealerId));
  if (!loginCount) {
    return errorResponse(
      `Dealer '${dealer.name || dealerId}' has no dealer login — inventory would be invisible in the dealer portal. Link a login user before allocating stock.`,
      400,
    );
  }

  const incomingSerials =
    assetType === "battery"
      ? rows.map((r) => stockSerial(r.battery_id)).filter(Boolean)
      : assetType === "charger"
        ? rows.map((r) => stockSerial(r.serial_number)).filter(Boolean)
        : [];

  const incomingImeis =
    assetType === "battery"
      ? rows.map((r) => String(r.imei_id || "").trim()).filter(Boolean)
      : [];

  const existingSerialRows = await safeInArrayQuery(
    incomingSerials,
    (arr) =>
      db
        .select({ serial_number: inventorySerialKey })
        .from(inventory)
        .where(inArray(inventorySerialKey, arr)),
  );

  const existingSerialSet = new Set(
    existingSerialRows
      .map((r) => r.serial_number)
      .filter((s): s is string => !!s),
  );

  const existingImeiRows = await safeInArrayQuery(
    incomingImeis,
    (arr) =>
      db
        .select({ iot_imei_no: inventory.iot_imei_no })
        .from(inventory)
        .where(inArray(inventory.iot_imei_no, arr)),
  );

  const existingImeiSet = new Set(
    existingImeiRows.map((r) => r.iot_imei_no).filter((s): s is string => !!s),
  );

  const schema = getRowSchema(assetType);

  // ── Bulk-load referenced Product Master rows once ────────────────────────
  const masterKeys =
    assetType === "paraphernalia"
      ? rows.map((r) => String(r.item_type_code || "").trim()).filter(Boolean)
      : rows.map((r) => String(r.model_id || "").trim()).filter(Boolean);

  const batteryMaster =
    assetType === "battery"
      ? await loadProductMasterBatch("battery", masterKeys)
      : new Map<string, BatteryMaster>();
  const chargerMaster =
    assetType === "charger"
      ? await loadProductMasterBatch("charger", masterKeys)
      : new Map<string, ChargerMaster>();
  const paraMaster =
    assetType === "paraphernalia"
      ? await loadProductMasterBatch("paraphernalia", masterKeys)
      : new Map<string, ParaphernaliaMaster>();

  // The product link that lead → product selection filters on (productLinkRules.ts).
  const productFor = await loadProductLinks(assetType, masterKeys);

  // ── Invoice consistency + per-asset-type uniqueness ──────────────────────
  // A file may carry several invoice_numbers. Battery/charger: rows sharing an
  // invoice_number AND model_id must share a base_value. Each invoice_number
  // must not already exist for the SAME asset type. One supplier invoice can
  // span a battery upload AND a charger upload. Defence-in-depth — the Step 4
  // preview enforces the same.
  const baseValueRefs = buildBaseValueRefs(rows, assetType);
  const inventoryTypeForAsset =
    assetType === "paraphernalia" ? "paraphernalia_lot" : assetType;
  const usedInvoiceNumbers = new Set(
    (
      await safeInArrayQuery(distinctInvoiceNumbers(rows), (arr) =>
        db
          .selectDistinct({ n: inventory.oem_invoice_number })
          .from(inventory)
          .where(
            and(
              inArray(inventory.oem_invoice_number, arr),
              eq(inventory.inventory_type, inventoryTypeForAsset),
            ),
          ),
      )
    ).map((r) => r.n),
  );

  const errors: StructuredError[] = [];
  const seenSerials = new Set<string>();
  const seenImeis = new Set<string>();

  type ValidatedPayload = {
    rowNumber: number;
    r: Record<string, unknown>;
    serial: string;
    imei: string;
    inventoryId: string;
    masterKey: string;
    category: string;
    productId: string | null;
    batteryMaster: BatteryMaster | null;
    chargerMaster: ChargerMaster | null;
    paraMaster: ParaphernaliaMaster | null;
  };
  const toInsert: ValidatedPayload[] = [];

  for (let i = 0; i < rows.length; i++) {
    const rowNumber = i + 2;
    const parsed = schema.safeParse(rows[i]);

    if (!parsed.success) {
      for (const msg of formatZodErrors(parsed.error)) {
        const [field, rest] = msg.split(":");
        errors.push({
          row: rowNumber,
          field: field || "row",
          code: "VALIDATION_ERROR",
          message: rest ? rest.trim() : msg,
        });
      }
      continue;
    }

    const r = parsed.data as Record<string, unknown>;

    // Invoice — each invoice_number must be brand-new for this asset type.
    const invoiceNumber = rowInvoiceNumber(r);
    if (invoiceNumber && usedInvoiceNumbers.has(invoiceNumber)) {
      errors.push({
        row: rowNumber,
        field: "invoice_number",
        code: "DUPLICATE_INVOICE",
        message: `invoice_number '${invoiceNumber}' was already used by a previous ${assetType} upload — use a new invoice number for this asset type.`,
      });
      continue;
    }
    const baseValueRef = baseValueMismatch(rows[i], assetType, baseValueRefs);
    if (baseValueRef) {
      errors.push({
        row: rowNumber,
        field: "base_value",
        code: "INVOICE_VALUE_MISMATCH",
        message: `base_value ${baseValueMismatchMessage(baseValueRef)}.`,
      });
      continue;
    }

    const serial =
      assetType === "battery"
        ? stockSerial(r.battery_id)
        : assetType === "charger"
          ? stockSerial(r.serial_number)
          : "";

    if (serial) {
      if (existingSerialSet.has(serial)) {
        errors.push({
          row: rowNumber,
          field: assetType === "battery" ? "battery_id" : "serial_number",
          code: "DUPLICATE_SERIAL",
          message: `Serial '${serial}' already exists in the system.`,
        });
        continue;
      }
      if (seenSerials.has(serial)) {
        errors.push({
          row: rowNumber,
          field: assetType === "battery" ? "battery_id" : "serial_number",
          code: "DUPLICATE_SERIAL_IN_FILE",
          message: `Serial '${serial}' appears more than once in this file.`,
        });
        continue;
      }
      seenSerials.add(serial);
    }

    const imei = assetType === "battery" ? String(r.imei_id || "").trim() : "";

    if (imei) {
      if (existingImeiSet.has(imei)) {
        errors.push({
          row: rowNumber,
          field: "imei_id",
          code: "IMEI_ALREADY_EXISTS",
          message: `IMEI '${imei}' is already assigned to another battery.`,
        });
        continue;
      }
      if (seenImeis.has(imei)) {
        errors.push({
          row: rowNumber,
          field: "imei_id",
          code: "IMEI_DUPLICATE_IN_FILE",
          message: `IMEI '${imei}' appears more than once in this file.`,
        });
        continue;
      }
      seenImeis.add(imei);
    }

    // ── Product Master lookup + cross-checks (BRD §5.0) ──────────────────
    const masterKey =
      assetType === "paraphernalia"
        ? String(r.item_type_code || "").trim()
        : String(r.model_id || "").trim();
    const lookup = masterKey.toLowerCase();
    const category = String(r.category || "").trim();

    let bMaster: BatteryMaster | null = null;
    let cMaster: ChargerMaster | null = null;
    let pMaster: ParaphernaliaMaster | null = null;

    if (assetType === "battery") {
      bMaster = batteryMaster.get(lookup) ?? null;
      if (!bMaster) {
        errors.push({
          row: rowNumber,
          field: "model_id",
          code: "MODEL_NOT_FOUND",
          message: `Model ID '${masterKey}' not found or inactive in battery Product Master.`,
        });
        continue;
      }
      if (
        bMaster.compatibleCategories.length &&
        !bMaster.compatibleCategories.some((c) => c.toLowerCase() === category.toLowerCase())
      ) {
        errors.push({
          row: rowNumber,
          field: "category",
          code: "CATEGORY_NOT_COMPATIBLE",
          message: `Category '${category}' is not compatible with ${bMaster.modelId}. Compatible: ${bMaster.compatibleCategories.join(", ")}.`,
        });
        continue;
      }
      if (r.iot_enabled === true && !bMaster.iotCompatible) {
        errors.push({
          row: rowNumber,
          field: "iot_enabled",
          code: "IOT_NOT_SUPPORTED",
          message: `Model '${bMaster.modelId}' is not IoT-compatible; iot_enabled cannot be Yes.`,
        });
        continue;
      }
      const batteryOemWm = Number(r.oem_warranty_months);
      if (bMaster.warrantyMonths > 0 && batteryOemWm !== bMaster.warrantyMonths) {
        errors.push({
          row: rowNumber,
          field: "oem_warranty_months",
          code: "WARRANTY_MISMATCH",
          message: `oem_warranty_months '${batteryOemWm}' must match the Product Master warranty (${bMaster.warrantyMonths} months) for model '${bMaster.modelId}'.`,
        });
        continue;
      }
    } else if (assetType === "charger") {
      cMaster = chargerMaster.get(lookup) ?? null;
      if (!cMaster) {
        errors.push({
          row: rowNumber,
          field: "model_id",
          code: "MODEL_NOT_FOUND",
          message: `Model ID '${masterKey}' not found or inactive in charger Product Master.`,
        });
        continue;
      }
      const chargerOemWm = Number(r.oem_warranty_months);
      if (cMaster.warrantyMonths > 0 && chargerOemWm !== cMaster.warrantyMonths) {
        errors.push({
          row: rowNumber,
          field: "oem_warranty_months",
          code: "WARRANTY_MISMATCH",
          message: `oem_warranty_months '${chargerOemWm}' must match the Product Master warranty (${cMaster.warrantyMonths} months) for model '${cMaster.modelId}'.`,
        });
        continue;
      }
    } else {
      pMaster = paraMaster.get(lookup) ?? null;
      if (!pMaster) {
        errors.push({
          row: rowNumber,
          field: "item_type_code",
          code: "ITEM_NOT_FOUND",
          message: `Item Type Code '${masterKey}' not found or inactive in paraphernalia Product Master.`,
        });
        continue;
      }
      if (
        pMaster.compatibleCategories.length &&
        !pMaster.compatibleCategories.some((c) => c.toLowerCase() === category.toLowerCase())
      ) {
        errors.push({
          row: rowNumber,
          field: "category",
          code: "CATEGORY_NOT_COMPATIBLE",
          message: `Category '${category}' is not compatible with ${pMaster.itemTypeCode}. Compatible: ${pMaster.compatibleCategories.join(", ")}.`,
        });
        continue;
      }
      const paraQty = Number(r.quantity);
      if (pMaster.maxQtyPerLead > 0 && paraQty > pMaster.maxQtyPerLead) {
        errors.push({
          row: rowNumber,
          field: "quantity",
          code: "QUANTITY_EXCEEDS_MAX",
          message: `Quantity ${paraQty} exceeds the Product Master max quantity per lead (${pMaster.maxQtyPerLead}) for item '${pMaster.itemTypeCode}'.`,
        });
        continue;
      }
    }

    const productId = productFor(masterKey)?.id ?? null;

    toInsert.push({
      rowNumber,
      r,
      serial,
      imei,
      inventoryId: await generateId("INV"),
      masterKey,
      category,
      productId,
      batteryMaster: bMaster,
      chargerMaster: cMaster,
      paraMaster: pMaster,
    });
  }

  const insertedIds: string[] = [];

  const response = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT 1`);

    for (const payload of toInsert) {
      const {
        rowNumber,
        r,
        serial,
        imei,
        inventoryId,
        masterKey,
        category,
        productId,
        batteryMaster: bMaster,
        chargerMaster: cMaster,
        paraMaster: pMaster,
      } = payload;
      const savepointName = makeSavepoint(inventoryId);
      const now = new Date();

      await tx.execute(sql.raw(`SAVEPOINT ${savepointName}`));

      try {
        if (assetType === "battery" && bMaster) {
          const soldDate = safeDate(r.sold_date) ?? now;
          const warrantyDate = safeDate(r.oem_warranty_date) ?? soldDate;
          const oemWarrantyMonths = Number(r.oem_warranty_months || 0);
          const expiry = new Date(warrantyDate);
          expiry.setMonth(expiry.getMonth() + oemWarrantyMonths);

          const value = Number(r.base_value || 0);
          const { gstPercent, gstAmount, priceInclusiveGst } = inventoryPriceFields(
            value,
            r.gst_percent != null ? Number(r.gst_percent) : 0,
          );
          const finalAmount = priceInclusiveGst;

          const subCategory = bMaster.compatibleSubCategories[0] ?? "";
          const voltageV = bMaster.voltageV ?? "";
          const capacityAh = bMaster.capacityAh ?? "";
          const customerWarrantyMonths = bMaster.warrantyMonths;
          const iotEnabled =
            bMaster.iotCompatible &&
            (r.iot_enabled === true ||
              String(r.iot_enabled || "").toLowerCase() === "true");
          const iotImei = iotEnabled ? imei || null : null;

          await tx.insert(inventory).values({
            id: inventoryId,
            inventory_type: "battery",
            serial_number: serial,
            iot_imei_no: iotImei,
            iot_enabled: iotEnabled,
            material_code: String(r.material_code || ""),
            asset_category: category,
            asset_type: "battery",
            sub_category: subCategory,
            model_type: bMaster.modelId,
            product_id: productId,
            voltage_v: voltageV ? String(voltageV) : null,
            capacity_ah: capacityAh ? String(capacityAh) : null,
            star_rating: r.star_rating ? Number(r.star_rating) : null,
            hsn_code: r.hsn_code ? String(r.hsn_code).trim().slice(0, 8) : null,
            warranty_months: customerWarrantyMonths,
            gst_percent: gstPercent ? gstPercent.toFixed(2) : null,
            gst_amount: gstPercent ? gstAmount.toFixed(2) : null,
            oem_invoice_number: String(r.invoice_number || ""),
            oem_invoice_date: soldDate,
            inventory_amount: value.toString(),
            final_amount: finalAmount.toFixed(2),
            price_inclusive_gst: priceInclusiveGst.toFixed(2),
            oem_name: String(r.supplier_name || ""),
            oem_warranty_date: warrantyDate.toISOString().slice(0, 10),
            oem_warranty_months: oemWarrantyMonths,
            oem_warranty_expiry: expiry.toISOString().slice(0, 10),
            oem_warranty_clauses: r.oem_warranty_clauses
              ? String(r.oem_warranty_clauses)
              : null,
            batch_number: r.batch_reference ? String(r.batch_reference) : null,
            physical_condition: String(r.physical_condition || "").toLowerCase(),
            warehouse_location: r.warehouse_location
              ? String(r.warehouse_location)
              : null,
            is_serialized: true,
            status: "available",
            dealer_id: dealerId,
            allocated_to_dealer_at: now,
            created_by: user.id,
            upload_event_id: null,
            created_at: now,
            updated_at: now,
          });

          // BRD §6.2.2 — auto-register the IoT device. Best-effort: per-row
          // failure is logged to the upload report but does not abort the row.
          if (iotEnabled && iotImei) {
            try {
              await registerIotDevice(
                {
                  serialNumber: serial,
                  imeiId: iotImei,
                  dealerId,
                  model: bMaster.modelName,
                  category,
                },
                tx,
              );
            } catch (e) {
              console.warn("[inventory/bulk-upload] iot register failed", {
                serial,
                imei: iotImei,
                err: e instanceof Error ? e.message : String(e),
              });
            }
          }
        } else if (assetType === "charger" && cMaster) {
          const soldDate = safeDate(r.sold_date) ?? now;
          const warrantyDate = safeDate(r.oem_warranty_date) ?? soldDate;
          const oemWarrantyMonths = Number(r.oem_warranty_months || 0);
          const expiry = new Date(warrantyDate);
          expiry.setMonth(expiry.getMonth() + oemWarrantyMonths);
          const value = Number(r.base_value || 0);
          const { gstPercent, gstAmount, priceInclusiveGst } = inventoryPriceFields(
            value,
            r.gst_percent != null ? Number(r.gst_percent) : 0,
          );
          const finalAmount = priceInclusiveGst;

          const outputVoltage = cMaster.outputVoltageV ?? "";
          const outputCurrent = cMaster.outputCurrentA ?? "";
          const compatibleBatteries = cMaster.compatibleBatteryModels;
          const customerWarrantyMonths = cMaster.warrantyMonths;

          await tx.insert(inventory).values({
            id: inventoryId,
            inventory_type: "charger",
            serial_number: serial,
            iot_enabled: false,
            asset_category: category,
            asset_type: "charger",
            sub_category: cMaster.modelName,
            model_type: cMaster.modelId,
            compatible_models: compatibleBatteries,
            output_current_a: outputCurrent ? String(outputCurrent) : null,
            voltage_v: outputVoltage ? String(outputVoltage) : null,
            product_id: productId,
            hsn_code: r.hsn_code ? String(r.hsn_code).trim().slice(0, 8) : null,
            warranty_months: customerWarrantyMonths,
            gst_percent: gstPercent ? gstPercent.toFixed(2) : null,
            gst_amount: gstPercent ? gstAmount.toFixed(2) : null,
            oem_invoice_number: String(r.invoice_number || ""),
            oem_invoice_date: soldDate,
            oem_warranty_date: warrantyDate.toISOString().slice(0, 10),
            oem_warranty_months: oemWarrantyMonths,
            oem_warranty_expiry: expiry.toISOString().slice(0, 10),
            oem_warranty_clauses: r.oem_warranty_clauses
              ? String(r.oem_warranty_clauses)
              : null,
            batch_number: r.batch_reference ? String(r.batch_reference) : null,
            inventory_amount: value.toString(),
            final_amount: finalAmount.toFixed(2),
            price_inclusive_gst: priceInclusiveGst.toFixed(2),
            oem_name: String(r.supplier_name || ""),
            physical_condition: String(r.physical_condition || "").toLowerCase(),
            warehouse_location: r.warehouse_location
              ? String(r.warehouse_location)
              : null,
            is_serialized: true,
            status: "available",
            dealer_id: dealerId,
            allocated_to_dealer_at: now,
            created_by: user.id,
            upload_event_id: null,
            created_at: now,
            updated_at: now,
          });
        } else if (assetType === "paraphernalia" && pMaster) {
          const invoiceDate = safeDate(r.invoice_date) ?? now;
          const value = Number(r.unit_cost || 0);
          const qty = Number(r.quantity || 1);
          const { gstPercent, gstAmount, priceInclusiveGst } = inventoryPriceFields(
            value,
            r.gst_percent != null ? Number(r.gst_percent) : 0,
          );
          const finalAmount = priceInclusiveGst;
          const itemType = pMaster.itemTypeCode;
          const compatible = pMaster.compatibleCategories;
          const label = pMaster.displayLabel;

          await tx.insert(inventory).values({
            id: inventoryId,
            inventory_type: "paraphernalia_lot",
            serial_number: null,
            iot_enabled: false,
            asset_category: category,
            asset_type: itemType,
            sub_category: category,
            model_type: label,
            quantity: qty,
            gst_percent: gstPercent ? gstPercent.toFixed(2) : null,
            gst_amount: gstPercent ? gstAmount.toFixed(2) : null,
            oem_invoice_number: String(r.invoice_number || ""),
            oem_invoice_date: invoiceDate,
            inventory_amount: value.toString(),
            final_amount: finalAmount.toFixed(2),
            price_inclusive_gst: priceInclusiveGst.toFixed(2),
            oem_name: r.supplier ? String(r.supplier) : null,
            warehouse_location: r.warehouse_location
              ? String(r.warehouse_location)
              : null,
            is_serialized: false,
            status: "available",
            dealer_id: dealerId,
            allocated_to_dealer_at: now,
            created_by: user.id,
            upload_event_id: null,
            created_at: now,
            updated_at: now,
          });

          const stockSavepoint = makeSavepoint(`stock_${inventoryId}`);
          await tx.execute(sql.raw(`SAVEPOINT ${stockSavepoint}`));
          try {
            const [existing] = await tx
              .select()
              .from(paraphernaliaStock)
              .where(
                and(
                  eq(paraphernaliaStock.dealer_id, dealerId),
                  eq(paraphernaliaStock.item_type, itemType),
                ),
              )
              .limit(1);

            if (existing) {
              await tx
                .update(paraphernaliaStock)
                .set({
                  available_qty: existing.available_qty + qty,
                  unit_cost: value.toString(),
                  compatible_categories: compatible,
                  item_label: label,
                  last_upload_at: now,
                  updated_at: now,
                })
                .where(eq(paraphernaliaStock.id, existing.id));
            } else {
              await tx.insert(paraphernaliaStock).values({
                id: await generateId("PARA"),
                dealer_id: dealerId,
                item_type: itemType,
                item_label: label,
                compatible_categories: compatible,
                available_qty: qty,
                reserved_qty: 0,
                sold_qty: 0,
                unit_cost: value.toString(),
                last_upload_at: now,
                created_at: now,
                updated_at: now,
              });
            }
            await tx.execute(sql.raw(`RELEASE SAVEPOINT ${stockSavepoint}`));
          } catch (stockError) {
            try {
              await tx.execute(sql.raw(`ROLLBACK TO SAVEPOINT ${stockSavepoint}`));
              await tx.execute(sql.raw(`RELEASE SAVEPOINT ${stockSavepoint}`));
            } catch {
              // ignore cleanup errors
            }
            if (
              !hasPgCode(stockError, "42P01") &&
              !hasPgCode(stockError, "42703")
            ) {
              throw stockError;
            }
            console.warn(
              "[bulk-upload] paraphernalia_stock update skipped:",
              getPgCode(stockError),
            );
          }
        }

        insertedIds.push(inventoryId);

        const logSavepoint = makeSavepoint(`log_${inventoryId}`);
        await tx.execute(sql.raw(`SAVEPOINT ${logSavepoint}`));
        try {
          await logInventoryEvent({
            tx,
            serialNumber: serial || `${assetType}:${inventoryId}`,
            inventoryId,
            eventType: "uploaded",
            fromStatus: null,
            toStatus: "available",
            performedBy: user.id,
            notes: `Bulk upload row ${rowNumber}`,
            metadata: { dealerId, assetType, modelId: masterKey, row: rowNumber },
            performedAt: now,
          });
          await tx.execute(sql.raw(`RELEASE SAVEPOINT ${logSavepoint}`));
        } catch (logError) {
          try {
            await tx.execute(sql.raw(`ROLLBACK TO SAVEPOINT ${logSavepoint}`));
            await tx.execute(sql.raw(`RELEASE SAVEPOINT ${logSavepoint}`));
          } catch {
            // ignore cleanup errors
          }
          if (
            !hasPgCode(logError, "42P01") &&
            !hasPgCode(logError, "42703")
          ) {
            throw logError;
          }
          console.warn("[bulk-upload] event log skipped:", getPgCode(logError));
        }

        await tx.execute(sql.raw(`RELEASE SAVEPOINT ${savepointName}`));
      } catch (rowError: unknown) {
        try {
          await tx.execute(sql.raw(`ROLLBACK TO SAVEPOINT ${savepointName}`));
          await tx.execute(sql.raw(`RELEASE SAVEPOINT ${savepointName}`));
        } catch {
          throw rowError;
        }

        const code = getPgCode(rowError);
        errors.push({
          row: rowNumber,
          field: "row",
          code: code || "INSERT_FAILED",
          message:
            code === "22001"
              ? "One field value is longer than the database column allows. Check material_code, serial_number, model_id, or batch_reference."
              : (rowError as Error)?.message || "Failed to insert this row.",
        });
      }
    }

    const reportId = await generateId("UPL");
    const reportUrl = `/api/admin/inventory/upload-report/${reportId}`;
    const skippedRowCount = new Set(errors.map((e) => e.row)).size;

    const reportSavepoint = makeSavepoint(`report_${reportId}`);
    await tx.execute(sql.raw(`SAVEPOINT ${reportSavepoint}`));

    try {
      await tx.insert(inventoryUploadReports).values({
        id: reportId,
        dealer_id: dealerId,
        asset_type: assetType,
        inventory_type: assetType,
        upload_method: "csv",
        uploaded_by: user.id,
        uploaded_at: new Date(),
        total_rows: rows.length,
        inserted_rows: insertedIds.length,
        skipped_rows: skippedRowCount,
        rows_imported: insertedIds.length,
        rows_skipped: skippedRowCount,
        errors_json: errors,
        inserted_inventory_ids: insertedIds,
        source: "bulk",
        report_url: reportUrl,
      });
      await tx.execute(sql.raw(`RELEASE SAVEPOINT ${reportSavepoint}`));
    } catch (reportError) {
      await tx.execute(sql.raw(`ROLLBACK TO SAVEPOINT ${reportSavepoint}`));

      if (
        !hasPgCode(reportError, "42P01") &&
        !hasPgCode(reportError, "42703")
      ) {
        throw reportError;
      }

      try {
        await tx.execute(sql`
          insert into inventory_upload_reports
            (id, dealer_id, asset_type, uploaded_by, uploaded_at, total_rows, inserted_rows,
             skipped_rows, errors_json, inserted_inventory_ids, source)
          values
            (${reportId}, ${dealerId}, ${assetType}, ${user.id}, ${new Date()}, ${rows.length},
             ${insertedIds.length}, ${skippedRowCount}, ${JSON.stringify(errors)}::jsonb,
             ${JSON.stringify(insertedIds)}::jsonb, ${"bulk"})
        `);
      } catch (fallbackError) {
        if (
          !hasPgCode(fallbackError, "42P01") &&
          !hasPgCode(fallbackError, "42703")
        ) {
          throw fallbackError;
        }
      }
    }

    if (insertedIds.length) {
      try {
        await tx
          .update(inventory)
          .set({ upload_event_id: reportId, updated_at: new Date() })
          .where(inArray(inventory.id, insertedIds));
      } catch (updateError) {
        if (!hasPgCode(updateError, "42703")) throw updateError;
      }
    }

    if (insertedIds.length > 0) {
      await notifyInventoryAssigned({
        dealerId,
        assetType,
        count: insertedIds.length,
        reportId,
      });
    }

    return successResponse({
      success: true,
      uploadEventId: reportId,
      totalRows: rows.length,
      imported: insertedIds.length,
      skipped: skippedRowCount,
      errors,
      warnings:
        assetType === "paraphernalia"
          ? []
          : unlinkedWarnings(
              toInsert.filter((p) => !p.productId && insertedIds.includes(p.inventoryId)).map((p) => p.masterKey),
            ),
      reportUrl,
    });
  });

  // ID 174: the upload may complete "Stock to upload" tasks for this dealer
  // (after the transaction, so the check sees the new stock). Never throws.
  await recheckAfterStockUpload(dealerId);

  return response;
});
