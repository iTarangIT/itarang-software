import Link from "next/link";
import { ArrowRight, Mail } from "lucide-react";
import { requireRole } from "@/lib/auth-utils";
import { ADOPTION_PRODUCTS } from "@/lib/adoption/products";

export const dynamic = "force-dynamic";

// 7 Dec 2026 — management rule: every product the technology team ships gets
// an adoption report, whatever team it was built for. This is the list.
export default async function AdoptionIndexPage() {
    await requireRole(["admin", "ceo", "sales_head", "business_head"]);

    return (
        <div className="px-6 md:px-8 py-6 space-y-5 max-w-[1100px]">
            <header>
                <h1 className="text-2xl font-semibold tracking-tight text-ink">Adoption reports</h1>
                <p className="mt-1 text-sm text-ink-muted">
                    Is each product actually being used? One report per product: who used it, how much, and who did not.
                </p>
            </header>

            <ul className="grid gap-4 sm:grid-cols-2">
                {ADOPTION_PRODUCTS.map((p) => (
                    <li key={p.id} className="rounded-xl border border-border bg-surface shadow-card p-5 flex flex-col gap-3">
                        <div>
                            <h2 className="text-base font-semibold text-ink">{p.label}</h2>
                            <p className="text-xs text-ink-muted mt-0.5">Built for: {p.team}</p>
                        </div>
                        <p className="text-sm text-ink-muted flex-1">{p.description}</p>
                        <div className="flex items-center gap-4 text-sm">
                            <Link href={p.href} className="inline-flex items-center gap-1 font-medium text-brand hover:underline">
                                Open report <ArrowRight className="h-4 w-4" />
                            </Link>
                            {p.digestHref && (
                                <Link href={p.digestHref} className="inline-flex items-center gap-1 text-ink-muted hover:underline">
                                    <Mail className="h-4 w-4" /> Daily email settings
                                </Link>
                            )}
                        </div>
                    </li>
                ))}
            </ul>
        </div>
    );
}
