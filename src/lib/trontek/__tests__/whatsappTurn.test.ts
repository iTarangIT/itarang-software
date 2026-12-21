import { describe, expect, it } from "vitest";

import { isCodeMessage } from "../codes";
import { decideTrontekTurn } from "../whatsappTurn";

const base = { knownCode: true, codeOnly: true, hasApplication: true, finished: false, isTrontek: false, canResume: false };
const turn = (f: Partial<typeof base>) => decideTrontekTurn({ ...base, ...f });

describe("a Trontek code on WhatsApp (E-410)", () => {
  it("starts a new dealer, and keeps the progress of one part-way through", () => {
    expect(turn({})).toBe("start");
    expect(turn({ codeOnly: false })).toBe("start");
    expect(turn({ canResume: true })).toBe("resume");
  });

  it("does not stop a new dealer whose code is wrong, but never moves an application on one", () => {
    expect(turn({ knownCode: false })).toBe("start");
    expect(turn({ knownCode: false, canResume: true })).toBe("ignore");
    expect(turn({ knownCode: false, codeOnly: false })).toBe("ignore");
  });

  it("sends an iTarang dealer the web form, and leaves a Trontek dealer's menu alone", () => {
    expect(turn({ finished: true })).toBe("link");
    expect(turn({ finished: true, isTrontek: true })).toBe("ignore");
    expect(turn({ finished: true, codeOnly: false })).toBe("ignore");
    expect(turn({ finished: true, knownCode: false })).toBe("ignore");
  });

  it("tells a code message from a sentence that holds one", () => {
    for (const t of ["TRN-RS01", "Hi TRN-RS01", " hello, trn rs01 "]) expect(isCodeMessage(t), t).toBe(true);
    for (const t of ["hi", "", null, "TRN-RS01 battery price?", "my code is TRN-RS01"]) expect(isCodeMessage(t), String(t)).toBe(false);
  });
});
