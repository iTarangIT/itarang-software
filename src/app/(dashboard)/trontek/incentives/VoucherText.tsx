"use client";

// A voucher's coupon code (with Copy) or link (opens in a new tab). Shared by the
// incentives ledger and the executive's own "My incentives" page.
import { toast } from "sonner";

import { isVoucherLink } from "@/lib/trontek/incentiveRules";

export default function VoucherText({ voucher, hidden }: { voucher: string | null; hidden?: boolean }) {
  if (hidden) return <span className="text-slate-500">Code sent to the executive</span>;
  if (!voucher) return null;
  if (isVoucherLink(voucher)) {
    return (
      <a href={voucher} target="_blank" rel="noopener noreferrer" className="break-all font-semibold text-[#0047AB] hover:underline">
        Open voucher link
      </a>
    );
  }
  const copy = () =>
    navigator.clipboard.writeText(voucher).then(
      () => toast.success("Code copied."),
      () => toast.error("Could not copy. Select the code and copy it by hand."),
    );
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <code className="select-all rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-900">{voucher}</code>
      <button type="button" onClick={() => void copy()} className="text-xs font-semibold text-[#0047AB] hover:underline">
        Copy
      </button>
    </span>
  );
}
