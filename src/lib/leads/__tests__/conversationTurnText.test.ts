import { describe, expect, it } from "vitest";
import { conversationTurnText } from "../conversationTurnText";

describe("conversationTurnText", () => {
  it("reads Bolna and ElevenLabs turn shapes", () => {
    expect(conversationTurnText({ role: "assistant", content: " Hello " })).toBe("Hello");
    expect(conversationTurnText({ role: "agent", message: "Namaste" })).toBe("Namaste");
    expect(conversationTurnText({ text: "hi" })).toBe("hi");
    expect(conversationTurnText({ transcript: "yes" })).toBe("yes");
  });

  // The bug: Sarvam turns carry en_text / indic_text, so every turn read as ""
  // and the drawer filtered the whole conversation away ("no transcript").
  it("reads Sarvam turns, preferring the English text", () => {
    expect(
      conversationTurnText({
        role: "agent",
        en_text: "Hello sir, am I speaking with Aditya Batteries?",
        indic_text: "नमस्ते सर, क्या मेरी बात Aditya Battaries से हो रही है?",
      }),
    ).toBe("Hello sir, am I speaking with Aditya Batteries?");
  });

  it("falls back to the Indic text when the English is empty", () => {
    expect(conversationTurnText({ role: "user", en_text: " ", indic_text: "हाँ हो रही है।" })).toBe(
      "हाँ हो रही है।",
    );
  });

  it("returns an empty string for a turn with no text", () => {
    expect(conversationTurnText({ role: "user" })).toBe("");
  });
});
