import { describe, expect, it, vi } from "vitest";
import { MetaWhatsAppAdapter } from "@/lib/whatsapp/meta";
import { movedNotice, onboardingAssistantEnv, toAssistantMessage } from "../run";

vi.mock("@/lib/db", () => ({ db: {} }));

const env = {
  WA_ASSIST_PHONE_NUMBER_ID: "222222222222222", WA_ASSIST_ACCESS_TOKEN: "a".repeat(30), WA_ASSIST_APP_SECRET: "s".repeat(20), WA_ASSIST_VERIFY_TOKEN: "verify-token",
  META_WA_PHONE_NUMBER_ID: "111111111111111", META_WA_ACCESS_TOKEN: "m".repeat(30),
} as unknown as NodeJS.ProcessEnv;

const viaOnboarding = (msg: Record<string, unknown>) =>
  new MetaWhatsAppAdapter().parseInbound(JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{ changes: [{ value: { metadata: { phone_number_id: "111111111111111" }, messages: [{ id: "wamid.x", from: "919800000001", ...msg }] } }] }],
  }))[0];

describe("bridge to the Assistant", () => {
  it("replies with the Onboarding number's id and token, keeps the Assistant's LINK secret", () => {
    const e = onboardingAssistantEnv(env)!;
    expect(e.WA_ASSIST_PHONE_NUMBER_ID).toBe("111111111111111");
    expect(e.WA_ASSIST_ACCESS_TOKEN).toBe("m".repeat(30));
    expect(e.WA_ASSIST_APP_SECRET).toBe("s".repeat(20));
    expect(onboardingAssistantEnv({ ...env, META_WA_ACCESS_TOKEN: "" })).toBeNull();
    expect(onboardingAssistantEnv({ ...env, WA_ASSIST_APP_SECRET: "" })).toBeNull();
  });
  it("recovers what the Onboarding parser drops: locations and the visit photo form", () => {
    const loc = toAssistantMessage(viaOnboarding({ type: "location", location: { latitude: 28.6, longitude: 77.2 } }), "1111111")!;
    expect(loc).toMatchObject({ type: "location", waPhone: "+919800000001", location: { lat: 28.6, lng: 77.2 } });
    const form = toAssistantMessage(viaOnboarding({ type: "interactive", interactive: { type: "nfm_reply", nfm_reply: { response_json: JSON.stringify({ flow_token: "t", p: [{ id: "m1" }] }) } } }), "1111111")!;
    expect(form.flowReply).toMatchObject({ token: "t", photos: [{ id: "m1" }] });
  });
  it("keeps taps as taps and typed text as text", () => {
    expect(toAssistantMessage(viaOnboarding({ type: "interactive", interactive: { type: "button_reply", button_reply: { id: "ast:c:1", title: "Confirm" } } }), "1")!.replyId).toBe("ast:c:1");
    expect(toAssistantMessage(viaOnboarding({ type: "text", text: { body: "ast:c:1" } }), "1")).toMatchObject({ type: "text", replyId: null });
  });
  it("an event with no original message is refused", () => {
    expect(toAssistantMessage({ providerMessageId: "x", waPhone: "91", type: "text", text: "hi", raw: {} }, "1")).toBeNull();
  });
  it("'We have moved' only when switched on", () => {
    expect(movedNotice({} as NodeJS.ProcessEnv)).toBeNull();
    expect(movedNotice({ WA_ASSIST_MOVED: "true" } as unknown as NodeJS.ProcessEnv)).toContain("We have moved. Please use this number: +91");
  });
});
