import { describe, expect, it } from "vitest";

import { pickProduct, productSkuCandidates, unlinkedWarnings } from "../productLinkRules";

const P = [
  { id: "a", sku: "TKLiEV-61105" },
  { id: "b", sku: "TKLiEV-64105" },
  { id: "c", sku: "BAT-51V-105AH-3W" },
  { id: "d", sku: "X-100-IOT" },
  { id: "e", sku: "X-100" },
];
const link = (model: string, type = "battery") => pickProduct(type, model, P)?.id ?? null;

describe("which product a stock model links to", () => {
  it.each(["TKLiEV-61105-IOT", "tkliev-61105-iot", "TKLiEV-61105-Non IoT", "TKLiEV-61105-NON-IOT", "TKLiEV-61105 IoT", " TKLiEV-61105 "])(
    "%s is TKLiEV-61105",
    (m) => expect(link(m)).toBe("a"),
  );
  it("an exact name wins over the name without its ending", () => {
    expect(link("X-100-IOT")).toBe("d");
    expect(link("X-100-Non IoT")).toBe("e");
  });
  it("never guesses another battery", () => {
    expect(link("TKLiEV-51105-IOT")).toBeNull();
    expect(link("TKLiEV-6110")).toBeNull();
    expect(link("")).toBeNull();
    expect(link("-IOT")).toBeNull();
  });
  it("a charger matches by its full name only", () => {
    expect(link("TKLiEV-61105-IOT", "charger")).toBeNull();
    expect(link("X-100", "charger")).toBe("e");
  });
  it("only a separate IoT ending is dropped", () => {
    expect(productSkuCandidates("battery", "RIOT")).toEqual(["riot"]);
    expect(productSkuCandidates("battery", "A-IOT-2")).toEqual(["a-iot-2"]);
  });
  it("warns once per model, with the count", () => {
    const w = unlinkedWarnings(["A", "B", "A"]);
    expect(w).toHaveLength(2);
    expect(w[0]).toMatch(/^A \(2 items\): no matching product/);
    expect(w[1]).toMatch(/^B \(1 item\):/);
    expect(unlinkedWarnings([])).toEqual([]);
  });
});
