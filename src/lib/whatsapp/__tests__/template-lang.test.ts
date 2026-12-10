import { afterEach, describe, expect, it } from "vitest";

import { WA_TEMPLATES, metaLangFor, pickTemplateLang, resolveTemplate } from "../templates";

describe("template language pick", () => {
  afterEach(() => {
    delete process.env.WA_TEMPLATES_APPROVED;
    delete process.env.WA_FI_VISIT_TEMPLATE_LANG;
  });

  it("maps the CRM setting to Meta codes (Hinglish is Latin script → en)", () => {
    expect(metaLangFor("hindi")).toBe("hi");
    expect(metaLangFor("hinglish")).toBe("en");
    expect(metaLangFor("english")).toBe("en");
  });

  it("never sends a language the template is not registered in", () => {
    // FI + VKYC are Hindi-only on Meta today: an English setting still sends hi.
    expect(pickTemplateLang(WA_TEMPLATES.fi_visit_link, "english")).toBe("hi");
    expect(pickTemplateLang(WA_TEMPLATES.vkyc_link, "hinglish")).toBe("hi");
    // An English-only template stays English when the setting is Hindi.
    expect(pickTemplateLang(WA_TEMPLATES.lead_action, "hindi")).toBe("en");
  });

  it("follows the setting when both languages are registered", () => {
    const both = { ...WA_TEMPLATES.vkyc_link, lang: "en", langs: ["en", "hi"] };
    expect(pickTemplateLang(both, "hindi")).toBe("hi");
    expect(pickTemplateLang(both, "hinglish")).toBe("en");
    expect(pickTemplateLang(both)).toBe("en");
  });

  it("resolves only once approved, and the *_LANG env override wins", () => {
    expect(resolveTemplate("vkyc_link", "hindi")).toBeNull();
    process.env.WA_TEMPLATES_APPROVED = "fi_visit_link,vkyc_link";
    expect(resolveTemplate("vkyc_link")).toEqual({ name: "itarang_vkyc_link", lang: "hi" });
    process.env.WA_FI_VISIT_TEMPLATE_LANG = "en";
    expect(resolveTemplate("fi_visit_link", "hindi")).toEqual({ name: "itarang_fi_visit_link", lang: "en" });
  });
});
