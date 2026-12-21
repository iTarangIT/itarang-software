import { describe, expect, it } from "vitest";

import { codeInitials, findCodeInText, nextCode, normalizeCode, webLink, whatsappLink } from "../codes";

describe("Trontek executive codes", () => {
  it("reads a code however the dealer types it", () => {
    for (const t of ["TRN-HD01", "trn-hd01", " trn hd 01 ", "TRNHD01"]) expect(normalizeCode(t), t).toBe("TRN-HD01");
    for (const t of ["Hi TRN-HD01", "hello, my code is trn hd01."]) expect(findCodeInText(t), t).toBe("TRN-HD01");
  });

  it("leaves ordinary messages alone, so the iTarang bot never reacts to them", () => {
    for (const t of ["", null, undefined, "Hi", "hello 01", "electrn hd01", "TRN", "TRN-H1", "intrnhd01", "TRN-HD01234"]) {
      expect(findCodeInText(t), String(t)).toBeNull();
    }
    expect(normalizeCode("Hi TRN-HD01")).toBeNull();
  });

  it("never reuses a code", () => {
    expect(nextCode("Hansen D'Souza", [])).toBe("TRN-HD01");
    expect(nextCode("Hari Das", ["TRN-HD01", "trn-hd02"])).toBe("TRN-HD03");
    expect(codeInitials("Negi")).toBe("NE");
    expect(codeInitials("राम")).toBe("XX");
  });

  it("generates codes it can read back", () => {
    for (const name of ["Hansen D'Souza", "Negi", "राम"]) {
      const code = nextCode(name, []);
      const message = new URL(whatsappLink(code, "+91 90000 00000")!).searchParams.get("text");
      expect(findCodeInText(message)).toBe(code);
      expect(new URL(webLink(code, "https://example.com/")).searchParams.get("ref")).toBe(code);
    }
    expect(whatsappLink("TRN-HD01", "")).toBeNull();
  });
});
