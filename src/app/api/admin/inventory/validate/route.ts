import { db } from "@/lib/db";
import { inventory } from "@/lib/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import { requireInventoryAdmin } from "@/lib/auth-utils";
import { successResponse, errorResponse, withErrorHandler } from "@/lib/api-utils";
import Papa from "papaparse";
import * as XLSX from "xlsx";
import {
  ASSET_TYPES,
  AssetType,
  DATE_FIELDS_BY_TYPE,
  unwrapCsvCell,
} from "@/lib/inventory/csv-templates";
import { normalizeDateCell } from "@/lib/inventory/date-normalize";
import { formatZodErrors, getRowSchema, normalizeLegacyKeys, ValidatedRow } from "@/lib/inventory/validation";
import { loadProductMasterBatch } from "@/lib/inventory/product-master";
import { loadProductLinks } from "@/lib/inventory/productLink";
import { unlinkedWarnings } from "@/lib/inventory/productLinkRules";
import { inventorySerialKey, stockSerial } from "@/lib/inventory/serial";
import {
  baseValueMismatch,
  baseValueMismatchMessage,
  buildBaseValueRefs,
  distinctInvoiceNumbers,
  rowInvoiceNumber,
} from "@/lib/inventory/invoice-rules";

const MAX_ROWS = 500;
const MAX_BYTES = 5 * 1024 * 1024;

export const POST = withErrorHandler(async (req: Request) => {
  await requireInventoryAdmin();

  const formData = await req.formData();
  const file = formData.get("file") as File | null;
  const assetType = (formData.get("assetType") || "") as AssetType;

  if (!file) return errorResponse("No file uploaded", 400);
  if (!ASSET_TYPES.includes(assetType))
    return errorResponse("assetType must be battery|charger|paraphernalia", 400);

  const fileName = file.name.toLowerCase();
  if (!fileName.endsWith(".csv") && !fileName.endsWith(".xlsx")) {
    return errorResponse("Please upload a CSV or Excel file", 400);
  }
  if (file.size > MAX_BYTES) {
    return errorResponse("File exceeds 5 MB limit. Please reduce or split the file.", 400);
  }

  const buffer = await file.arrayBuffer();
  let rawRows: Record<string, unknown>[] = [];
  if (fileName.endsWith(".csv")) {
    const text = new TextDecoder().decode(buffer);
    const parsed = Papa.parse<Record<string, unknown>>(text, {
      header: true,
      skipEmptyLines: true,
    });
    rawRows = parsed.data;
  } else {
    // cellDates + dateNF + raw=false makes the xlsx lib emit YYYY-MM-DD strings
    // for any cell Excel still treats as a date type, so the normalization pass
    // below only has to clean up text cells.
    const wb = XLSX.read(buffer, { cellDates: true });
    rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(
      wb.Sheets[wb.SheetNames[0]],
      { raw: false, dateNF: "yyyy-mm-dd", defval: "" },
    );
  }

  // Strip Excel-friendly text-formula wrappers (="2026-01-15" → 2026-01-15)
  // that the CSV template emits for date columns. Applied to every cell so
  // any column the user accidentally text-wrapped also normalizes cleanly.
  rawRows = rawRows.map((row) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) out[k] = unwrapCsvCell(v);
    return normalizeLegacyKeys(out);
  });

  // Normalize date columns to YYYY-MM-DD. Excel rewrites dates to the system
  // locale on Save-As-CSV (en-IN: DD-MM-YYYY), and the strict regex in
  // validation.ts would otherwise reject perfectly valid input.
  const dateFields = DATE_FIELDS_BY_TYPE[assetType] ?? [];
  if (dateFields.length) {
    rawRows = rawRows.map((row) => {
      const out: Record<string, unknown> = { ...row };
      for (const f of dateFields) {
        if (f in out) out[f] = normalizeDateCell(out[f]);
      }
      return out;
    });
  }

  if (rawRows.length === 0) return errorResponse("File contains no data rows", 400);
  if (rawRows.length > MAX_ROWS)
    return errorResponse(`Maximum ${MAX_ROWS} rows per upload`, 400);

  const schema = getRowSchema(assetType);

  const serials =
    assetType === "battery"
      ? rawRows.map((r) => stockSerial(r.battery_id)).filter(Boolean)
      : rawRows.map((r) => stockSerial(r.serial_number)).filter(Boolean);
  const imeis =
    assetType === "battery"
      ? rawRows.map((r) => String(r.imei_id || "").trim()).filter(Boolean)
      : [];

  const existingSerials = serials.length
    ? await db
        .select({ serial_number: inventorySerialKey })
        .from(inventory)
        .where(inArray(inventorySerialKey, serials))
    : [];
  const existingSerialSet = new Set(
    existingSerials.map((r) => r.serial_number).filter((s): s is string => !!s),
  );

  const existingImeis = imeis.length
    ? await db
        .select({ iot_imei_no: inventory.iot_imei_no })
        .from(inventory)
        .where(inArray(inventory.iot_imei_no, imeis))
    : [];
  const existingImeiSet = new Set(
    existingImeis.map((r) => r.iot_imei_no).filter((s): s is string => !!s),
  );

  // ── Pre-load Product Master rows referenced by this file ─────────────────
  const masterKeys =
    assetType === "paraphernalia"
      ? rawRows.map((r) => String(r.item_type_code || "").trim()).filter(Boolean)
      : rawRows.map((r) => String(r.model_id || "").trim()).filter(Boolean);

  // Single typed branch per asset — keeps the union narrow downstream.
  const batteryMaster =
    assetType === "battery" ? await loadProductMasterBatch("battery", masterKeys) : null;
  const chargerMaster =
    assetType === "charger" ? await loadProductMasterBatch("charger", masterKeys) : null;
  const paraMaster =
    assetType === "paraphernalia"
      ? await loadProductMasterBatch("paraphernalia", masterKeys)
      : null;

  // ── Invoice consistency + per-asset-type uniqueness ──────────────────────
  // A file may carry several invoice_numbers. Battery/charger: rows sharing an
  // invoice_number AND model_id must share a base_value. Each invoice_number
  // must not already exist for the SAME asset type — one supplier invoice can
  // span a battery upload AND a charger upload, but the same asset type can't
  // reuse it.
  const baseValueRefs = buildBaseValueRefs(rawRows, assetType);
  const inventoryTypeForAsset =
    assetType === "paraphernalia" ? "paraphernalia_lot" : assetType;
  const fileInvoiceNumbers = distinctInvoiceNumbers(rawRows);
  const usedInvoiceRows = fileInvoiceNumbers.length
    ? await db
        .selectDistinct({ n: inventory.oem_invoice_number })
        .from(inventory)
        .where(
          and(
            inArray(inventory.oem_invoice_number, fileInvoiceNumbers),
            eq(inventory.inventory_type, inventoryTypeForAsset),
          ),
        )
    : [];
  const usedInvoiceNumbers = new Set(usedInvoiceRows.map((r) => r.n));

  const seenSerialsInBatch = new Set<string>();
  const seenImeisInBatch = new Set<string>();
  const validated: ValidatedRow[] = [];
  let validCount = 0;
  const productFor = await loadProductLinks(assetType, masterKeys);
  const unlinked: string[] = [];

  for (let i = 0; i < rawRows.length; i++) {
    const rowNumber = i + 2;
    const errors: string[] = [];
    let data: Record<string, unknown> | null = null;

    const parsed = schema.safeParse(rawRows[i]);
    if (!parsed.success) {
      errors.push(...formatZodErrors(parsed.error));
    } else {
      data = parsed.data as Record<string, unknown>;

      const serial =
        assetType === "battery"
          ? stockSerial(data.battery_id)
          : assetType === "charger"
            ? stockSerial(data.serial_number)
            : "";
      if (serial) {
        if (existingSerialSet.has(serial)) {
          errors.push(`serial: ${serial} already exists in the system`);
        }
        if (seenSerialsInBatch.has(serial)) {
          errors.push(`serial: ${serial} duplicated within this upload`);
        }
        seenSerialsInBatch.add(serial);
      }
    }

    // model_id / item_type_code Product Master check — runs on the RAW row
    // even when the row failed Zod validation, so a model that is out of
    // Product Master is always surfaced and never hidden behind other errors.
    const masterKey =
      assetType === "paraphernalia"
        ? String(rawRows[i].item_type_code || "").trim()
        : String(rawRows[i].model_id || "").trim();
    const lookup = masterKey.toLowerCase();

    if (masterKey) {
      if (assetType === "battery") {
        const master = batteryMaster?.get(lookup);
        if (!master) {
          errors.push(`model_id: '${masterKey}' is not in active battery Product Master`);
        } else if (data) {
          const oemWm = Number(data.oem_warranty_months);
          if (master.warrantyMonths > 0 && oemWm !== master.warrantyMonths) {
            errors.push(
              `oem_warranty_months: ${oemWm} must match the Product Master warranty (${master.warrantyMonths} months) for ${master.modelId}`,
            );
          }
          const cat = String(data.category || "");
          if (
            master.compatibleCategories.length &&
            !master.compatibleCategories.some((c) => c.toLowerCase() === cat.toLowerCase())
          ) {
            errors.push(
              `category: '${cat}' is not compatible with ${master.modelId}. Compatible: ${master.compatibleCategories.join(", ")}`,
            );
          }
          const imei = String(data.imei_id || "").trim();
          if (imei) {
            if (existingImeiSet.has(imei)) errors.push(`imei_id: ${imei} already assigned`);
            if (seenImeisInBatch.has(imei)) errors.push(`imei_id: ${imei} duplicated within this upload`);
            seenImeisInBatch.add(imei);
          }
          if (data.iot_enabled === true && !master.iotCompatible) {
            errors.push(
              `iot_enabled: model '${master.modelId}' is not IoT-compatible; cannot set iot_enabled=Yes`,
            );
          }
        }
      } else if (assetType === "charger") {
        const master = chargerMaster?.get(lookup);
        if (!master) {
          errors.push(`model_id: '${masterKey}' is not in active charger Product Master`);
        } else if (data) {
          const oemWm = Number(data.oem_warranty_months);
          if (master.warrantyMonths > 0 && oemWm !== master.warrantyMonths) {
            errors.push(
              `oem_warranty_months: ${oemWm} must match the Product Master warranty (${master.warrantyMonths} months) for ${master.modelId}`,
            );
          }
        }
      } else {
        const master = paraMaster?.get(lookup);
        if (!master) {
          errors.push(
            `item_type_code: '${masterKey}' is not in active paraphernalia Product Master`,
          );
        } else if (data) {
          const cat = String(data.category || "");
          if (
            master.compatibleCategories.length &&
            !master.compatibleCategories.some((c) => c.toLowerCase() === cat.toLowerCase())
          ) {
            errors.push(
              `category: '${cat}' is not compatible with ${master.itemTypeCode}. Compatible: ${master.compatibleCategories.join(", ")}`,
            );
          }
          const qty = Number(data.quantity);
          if (master.maxQtyPerLead > 0 && qty > master.maxQtyPerLead) {
            errors.push(
              `quantity: ${qty} exceeds the Product Master max quantity per lead (${master.maxQtyPerLead}) for ${master.itemTypeCode}`,
            );
          }
        }
      }
    }

    // Invoice — each invoice_number must be brand-new for this asset type.
    const invoiceNumber = rowInvoiceNumber(rawRows[i]);
    if (invoiceNumber && usedInvoiceNumbers.has(invoiceNumber)) {
      errors.push(
        `invoice_number: '${invoiceNumber}' was already used by a previous ${assetType} upload — use a new invoice number for this asset type`,
      );
    }
    const baseValueRef = baseValueMismatch(rawRows[i], assetType, baseValueRefs);
    if (baseValueRef) {
      errors.push(`base_value: ${baseValueMismatchMessage(baseValueRef)}`);
    }

    const status: "valid" | "error" = errors.length === 0 ? "valid" : "error";
    if (status === "valid") {
      validCount++;
      if (assetType !== "paraphernalia" && !productFor(masterKey)) unlinked.push(masterKey);
    }
    validated.push({ rowIndex: rowNumber, status, data, errors });
  }

  return successResponse({
    assetType,
    previewRows: rawRows.slice(0, 10),
    summary: {
      total: validated.length,
      valid: validCount,
      errors: validated.length - validCount,
    },
    warnings: unlinkedWarnings(unlinked),
    rows: validated,
  });
});
