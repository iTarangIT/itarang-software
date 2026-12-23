/**
 * Which `products` row a stock model belongs to (`inventory.product_id`). Pure.
 *
 * WhatsApp's product step, and other lists that join on product_id, show only linked
 * stock. The catalogue has one row per battery ("TKLiEV-61105"), while Product Master
 * names the IoT and non-IoT versions separately ("TKLiEV-61105-IOT"). An exact name
 * match missed those, and the stock was saved with no link (23 Dec 2026).
 */

export interface ProductRef {
  id: string;
  sku: string;
}

/** Names to look for, best first: the model itself, then a battery without its IoT ending. */
export function productSkuCandidates(assetType: string, model: string): string[] {
  const name = model.trim().toLowerCase();
  if (!name) return [];
  if (assetType !== "battery") return [name];
  const base = name.replace(/[\s_-]+(?:non[\s_-]*)?iot$/, "");
  return base && base !== name ? [name, base] : [name];
}

export function pickProduct(assetType: string, model: string, products: readonly ProductRef[]): ProductRef | null {
  for (const sku of productSkuCandidates(assetType, model)) {
    const hit = products.find((p) => p.sku.trim().toLowerCase() === sku);
    if (hit) return hit;
  }
  return null;
}

/** One line per model that has no product, for the person adding the stock. */
export function unlinkedWarnings(models: readonly string[]): string[] {
  const count = new Map<string, number>();
  for (const m of models) count.set(m, (count.get(m) ?? 0) + 1);
  return [...count].map(
    ([model, n]) =>
      `${model} (${n} item${n === 1 ? "" : "s"}): no matching product. The stock can be added, but it will not show ` +
      `when choosing a product on WhatsApp. Please tell the iTarang CRM team.`,
  );
}
