import { requireRole } from "@/lib/auth-utils";
import OtherFinanceSettingsForm from "./OtherFinanceSettingsForm";

export const dynamic = "force-dynamic";

// E-404 — Settings › Other Finance: the global prices and rules for dealer-managed
// instalment files. A dealer page can override any of them for one dealer.
export default async function OtherFinanceSettingsPage() {
  await requireRole(["admin", "sales_head"]);
  return (
    <div className="px-6 md:px-8 py-6 space-y-5 max-w-[1000px]">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Other/Self Finance</h1>
        <p className="mt-1 text-sm text-ink-muted">
          When a dealer finances the customer themselves, iTarang verifies the customer and keeps the EMI book, and is paid from the
          dealer&rsquo;s <strong>prepaid wallet</strong>: one charge when the credit report runs, one at dispatch. These are the defaults for
          every dealer; a dealer&rsquo;s own page can override any of them.
        </p>
      </header>
      <OtherFinanceSettingsForm />
    </div>
  );
}
