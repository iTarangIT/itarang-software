import { inArray, sql } from "drizzle-orm";

import { db } from "@/lib/db";
import { products } from "@/lib/db/schema";
import { pickProduct, productSkuCandidates, type ProductRef } from "./productLinkRules";

/**
 * The product each model links to, for one upload. Battery and charger only:
 * paraphernalia lots carry no product_id.
 */
export async function loadProductLinks(
  assetType: string,
  models: string[],
): Promise<(model: string) => ProductRef | null> {
  const skus = assetType === "paraphernalia" ? [] : [...new Set(models.flatMap((m) => productSkuCandidates(assetType, m)))];
  const rows = skus.length
    ? await db
        .select({ id: products.id, sku: products.sku })
        .from(products)
        .where(inArray(sql`lower(trim(${products.sku}))`, skus))
    : [];
  return (model) => pickProduct(assetType, model, rows);
}
