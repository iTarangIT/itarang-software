import { describe, expect, it } from "vitest";
import { aadhaarFather, FATHER_FIELD, withPhotoFather } from "../pan-father";

const PAN = "ABCDE1234F";
const saved = (over: object = {}) => ({
  message: "PAN verified",
  data: { crossMatchFields: [{ field: "Name", leadValue: "Asha", panValue: "ASHA", matchScore: 100, pass: true }, { field: FATHER_FIELD, leadValue: "Ram Kumar Lal", panValue: null, aadhaarValue: "S/O: Ram Lal", matchScore: null, pass: true, ...over }] },
});
const photo = (over: object = {}) => [{ type: "pan_card", ocr: { pan: PAN, father_name: "RAM KUMAR LAL", ...over } }];
const father = (r: unknown) => (r as ReturnType<typeof saved>).data.crossMatchFields.find((f) => f.field === FATHER_FIELD);

describe("father's name from the PAN card photo", () => {
  it("fills the empty cell and matches, also when the Aadhaar leaves out a middle name", () => {
    expect(father(withPhotoFather(saved(), PAN, photo(), null))).toMatchObject({ panValue: "RAM KUMAR LAL", matchScore: 100, pass: true });
  });
  it("is a mismatch when the lead or the Aadhaar names another father", () => {
    expect(father(withPhotoFather(saved({ leadValue: "Mohan Das" }), PAN, photo(), null))).toMatchObject({ matchScore: 0, pass: false });
    expect(father(withPhotoFather(saved({ aadhaarValue: "S/O: Mohan Das" }), PAN, photo(), null))).toMatchObject({ matchScore: 0, pass: false });
  });
  it("does not use a photo of another PAN, or replace what the PAN service gave", () => {
    const s = saved();
    expect(withPhotoFather(s, PAN, photo({ pan: "ZZZZZ9999Z" }), null)).toBe(s);
    expect(withPhotoFather(s, PAN, photo({ father_name: "" }), null)).toBe(s);
    const given = saved({ panValue: "RAM LAL" });
    expect(withPhotoFather(given, PAN, photo(), null)).toBe(given);
    expect(withPhotoFather(null, PAN, photo(), null)).toBe(null);
  });
  it("adds the row when the check had none", () => {
    const s = { data: { crossMatchFields: [{ field: "Name" }] } };
    expect(father(withPhotoFather(s, PAN, photo(), "Ram Kumar Lal"))).toMatchObject({ leadValue: "Ram Kumar Lal", matchScore: 100 });
  });
  it("takes only a father from the Aadhaar", () => {
    expect(aadhaarFather("D/O Ram Lal, House 4")).toBe("Ram Lal");
    expect(aadhaarFather("W/O: Ram Lal")).toBe(null);
    expect(aadhaarFather("C/O: Ram Lal")).toBe(null);
  });
});
