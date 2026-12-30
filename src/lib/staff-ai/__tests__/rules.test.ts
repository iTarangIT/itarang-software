import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { InboundEvent } from "@/lib/whatsapp/types";
import { parseLinkCommand } from "@/lib/wa-assistant/link";
import { entersAssistantChat, isAssistantTap, isHello, isLinkText, routeStaffMessage, type StaffSpot } from "../rules";

vi.mock("@/lib/db", () => ({ db: {} }));

const ev = (type: InboundEvent["type"], text?: string, raw: Record<string, unknown> = { type }): InboundEvent => ({
  providerMessageId: "wamid.1", waPhone: "919800000001", type, text, raw,
});
const typed = (t: string) => ev("text", t);
const tap = (id: string) => ev("interactive", id);
const photo = ev("image");
const voice = ev("audio");
const pin = ev("unsupported", "location", { type: "location" });
const visitForm = ev("interactive", "", { type: "interactive", interactive: { type: "nfm_reply", nfm_reply: { response_json: "{}" } } });

const at = (state: string, over: Partial<StaffSpot> = {}): StaffSpot => ({ state, customerKyc: false, inDealerConsole: false, ...over });
const MENU = at("OP_MENU");
const AI = at("OP_AI");
const OPEN = [at("OP_FILE_ACTIVE"), at("OP_FILE_MENU"), at("OP_FILE_HANDED_OFF"), at("DC_LEAD_DOCS", { customerKyc: true })];

describe("the main rule: AI or onboarding", () => {
  it("a button goes to the feature that sent it, even with a file open", () => {
    for (const spot of [MENU, AI, ...OPEN]) {
      expect(routeStaffMessage(tap("ast:c:1"), spot)).toBe("assistant");
      expect(routeStaffMessage(visitForm, spot)).toBe("assistant");
      expect(routeStaffMessage(tap("op_new_dealer"), spot)).toBe("onboarding");
      expect(routeStaffMessage(tap("opf_continue"), spot)).toBe("onboarding");
    }
  });
  it("a location goes to the AI, even with a file open", () => {
    for (const spot of [MENU, AI, ...OPEN]) expect(routeStaffMessage(pin, spot)).toBe("assistant");
  });
  it("text, photos and voice notes go to the open file", () => {
    for (const spot of OPEN) for (const e of [typed("show my hot leads"), photo, voice]) expect(routeStaffMessage(e, spot)).toBe("onboarding");
  });
  it("with nothing open, questions, photos and voice notes go to the AI", () => {
    for (const spot of [MENU, AI, at("OP_MY_LEADS"), at("OP_PICK_DEALER"), at("OP_LEAD_VIEW")]) {
      for (const e of [typed("show my hot leads"), typed("aaj ka plan"), photo, voice]) expect(routeStaffMessage(e, spot)).toBe("assistant");
    }
  });
  it("a typed answer to the bot's question stays with onboarding", () => {
    for (const s of ["OP_NEW_PHONE", "OP_NEW_NAME", "OP_CUST_DEALER", "OP_CUST_DEALER_PICK"]) {
      expect(routeStaffMessage(typed("9822001100"), at(s))).toBe("onboarding");
      expect(routeStaffMessage(voice, at(s))).toBe("assistant");
    }
  });
  it("menu shortcuts work at the menu but answer the AI inside its chat", () => {
    for (const t of ["1", "new", "KYC", "my leads", "help"]) {
      expect(routeStaffMessage(typed(t), MENU)).toBe("onboarding");
      expect(routeStaffMessage(typed(t), AI)).toBe("assistant");
    }
  });
  it("their own dealer account never mixes with the AI", () => {
    const shop = at("DC_MENU", { inDealerConsole: true });
    expect(routeStaffMessage(typed("stock"), shop)).toBe("onboarding");
    expect(routeStaffMessage(photo, shop)).toBe("onboarding");
  });
  it("a reaction or system notice is not a question", () => {
    expect(routeStaffMessage(ev("unsupported", "reaction", { type: "reaction" }), MENU)).toBe("onboarding");
  });
  it("typed text that looks like a button is not a button", () => {
    expect(isAssistantTap(typed("ast:c:1"))).toBe(false);
    expect(routeStaffMessage(typed("ast:c:1"), OPEN[0])).toBe("onboarding");
  });
});

describe("staying in the AI chat", () => {
  it("a question from the menu enters it; a tap or a pin does not", () => {
    expect(entersAssistantChat(typed("hot leads"), "OP_MENU")).toBe(true);
    expect(entersAssistantChat(tap("ast:lead:1"), "OP_MENU")).toBe(false);
    expect(entersAssistantChat(pin, "OP_MENU")).toBe(false);
    expect(entersAssistantChat(photo, "OP_NEW_PHONE")).toBe(false);
  });
  it("hello and LINK", () => {
    expect(isHello("Hi")).toBe(true);
    expect(isHello("menu")).toBe(false);
    for (const t of ["LINK 123456", " link 123456 ", "LINK 12345", "my LINK 123456", ""]) expect(isLinkText(t)).toBe(parseLinkCommand(t) !== null);
  });
  it("the shortcut list matches onMenuChoice in the operator menu", () => {
    const src = readFileSync("src/lib/whatsapp/operator-orchestrator.ts", "utf8");
    const fn = src.slice(src.indexOf("async function onMenuChoice("), src.indexOf("function helpText("));
    const patterns = [...fn.matchAll(/\/(\^.*?\$)\/\.test\(choice\)/g)].map((m) => m[1]);
    expect(patterns).toEqual(["^(new|1)$", "^(open|drafts?|2)$", "^(customer|kyc)$", "^(my\\s*)?leads?$", "^(help|3)$"]);
  });
});
