/** Which company a dealer is onboarding with. Pure; shared by the form and the routes. */
/** The company's name as people read it, e.g. "Trontek Signatory 1". */
export const companyName = (company: OnboardingCompany | null | undefined) =>
  company === "trontek" ? "Trontek" : "iTarang";

export type OnboardingCompany = "itarang" | "trontek";

export type CompanyChoice = { company: OnboardingCompany; code: string | null };

/** Null when the request does not say (an older open tab): the caller keeps what is on file. */
export function readCompanyChoice(body: Record<string, unknown>): CompanyChoice | null {
  if (body.onboardingCompany === "itarang") return { company: "itarang", code: null };
  if (body.onboardingCompany !== "trontek") return null;
  const code = typeof body.executiveCode === "string" ? body.executiveCode.trim().slice(0, 40) : "";
  return { company: "trontek", code: code || null };
}

/**
 * Is this application Trontek's? The dealer decides while it is a draft. Once
 * submitted, what is on file stands and only staff can correct it.
 */
export function decidePartner(input: {
  choice: CompanyChoice | null;
  /** onboarding_status of the application, null for a new one. */
  status: string | null;
  tagged: boolean;
}): { partner: boolean; mayChange: boolean } {
  const isDraft = input.status === null || input.status === "draft";
  if (!isDraft || !input.choice) return { partner: input.tagged, mayChange: false };
  return { partner: input.choice.company === "trontek", mayChange: true };
}
