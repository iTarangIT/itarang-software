"use client";

// E-410 — first question of dealer onboarding: iTarang or Trontek. iTarang is
// preselected and changes nothing. Trontek asks for the sales executive's code.
import { useEffect, useState } from "react";
import { useOnboardingStore } from "@/store/onboardingStore";
import type { OnboardingCompany } from "@/lib/trontek/companyChoice";

const OPTIONS: Array<{ value: OnboardingCompany; label: string; hint: string }> = [
  { value: "itarang", label: "iTarang", hint: "Verified by the iTarang team" },
  { value: "trontek", label: "Trontek", hint: "Verified by your Trontek sales manager" },
];

async function lookUp(code: string, signal: AbortSignal) {
  const res = await fetch(`/api/dealer-onboarding/partner-code?code=${encodeURIComponent(code)}`, { cache: "no-store", signal });
  const json = await res.json();
  if (!json?.success) throw new Error("lookup failed");
  return json as { available: boolean; executiveName: string | null };
}

export default function CompanyChoice() {
  const company = useOnboardingStore((s) => s.company.onboardingCompany);
  const code = useOnboardingStore((s) => s.company.executiveCode);
  const executiveName = useOnboardingStore((s) => s.company.executiveName);
  const status = useOnboardingStore((s) => s.status);
  const setField = useOnboardingStore((s) => s.setField);
  const chooseCompany = useOnboardingStore((s) => s.chooseCompany);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [check, setCheck] = useState<"idle" | "checking" | "unknown" | "failed">("idle");

  // Also looks the code up again when a saved draft or a personal link fills it in.
  useEffect(() => {
    const abort = new AbortController();
    const wanted = company === "trontek" ? code.trim() : "";
    const timer = setTimeout(
      async () => {
        if (wanted) setCheck("checking");
        try {
          const found = await lookUp(wanted, abort.signal);
          setAvailable(found.available);
          setCheck(wanted && !found.executiveName ? "unknown" : "idle");
          if (company === "trontek" && useOnboardingStore.getState().company.executiveName !== (found.executiveName ?? "")) {
            setField("company", "executiveName", found.executiveName ?? "");
          }
        } catch {
          if (abort.signal.aborted) return;
          setAvailable((v) => v ?? false);
          setCheck(wanted ? "failed" : "idle");
        }
      },
      wanted ? 400 : 0,
    );
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [company, code, setField]);

  const trontek = company === "trontek";
  // Dealers on the live site should not see an option that cannot be used yet.
  if (!trontek && (available === null || (!available && process.env.NODE_ENV === "production"))) return null;
  // After submission only staff can change the company.
  const locked = !["draft", "in_progress"].includes(status);

  return (
    <div className="mb-8">
      <p id="onboardingCompany" className="mb-2 block text-sm font-semibold text-[#173F63]">
        Which company are you onboarding with?<span className="ml-0.5 text-red-500">*</span>
      </p>
      <div role="group" aria-labelledby="onboardingCompany" className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {OPTIONS.map((o) => {
          const selected = company === o.value;
          const closed = o.value === "trontek" && available === false;
          return (
            <button
              key={o.value}
              type="button"
              disabled={locked || closed}
              onClick={() => chooseCompany(o.value)}
              aria-pressed={selected}
              className={`rounded-2xl border px-4 py-4 text-left transition disabled:cursor-not-allowed disabled:opacity-60 ${
                selected
                  ? "border-[#1F5C8F] bg-[#F4F8FC] ring-2 ring-blue-100"
                  : "border-[#E3E8EF] bg-white hover:border-[#1F5C8F]/60"
              }`}
            >
              <span className="block text-sm font-semibold text-[#173F63]">{o.label}</span>
              <span className="mt-1 block text-xs text-slate-500">{closed ? "Not open yet" : o.hint}</span>
            </button>
          );
        })}
      </div>

      {trontek && (
        <div className="mt-4">
          <label htmlFor="executiveCode" className="mb-2 block text-sm font-semibold text-[#173F63]">
            Trontek sales executive code
          </label>
          <input
            id="executiveCode"
            value={code}
            disabled={locked}
            maxLength={40}
            autoComplete="off"
            aria-describedby="executiveCodeHelp"
            onChange={(e) => {
              setField("company", "executiveName", "");
              setField("company", "executiveCode", e.target.value.toUpperCase());
            }}
            placeholder="e.g. TRN-RS01"
            className="w-full rounded-2xl border border-[#E3E8EF] bg-white px-4 py-3.5 focus:border-[#1F5C8F] focus:outline-none focus:ring-2 focus:ring-blue-100"
          />
          <p id="executiveCodeHelp" role="status" className="mt-2 text-sm text-slate-500">
            {available === false ? (
              <span className="text-red-600">Trontek onboarding is not open yet.</span>
            ) : executiveName ? (
              <span className="text-emerald-700">Sales executive: {executiveName}</span>
            ) : check === "checking" ? (
              "Checking the code…"
            ) : check === "unknown" ? (
              <span className="text-amber-700">We do not recognise this code. Check it, or continue and Trontek will assign an executive.</span>
            ) : check === "failed" ? (
              "The code could not be checked. You can continue."
            ) : (
              "Ask your Trontek sales executive for this code. You can continue without it."
            )}
          </p>
        </div>
      )}
    </div>
  );
}
