"use client";

import { toast } from "sonner";

export default function CopyLink({ url, label }: { url: string; label: string }) {
  return (
    <button
      type="button"
      onClick={() => navigator.clipboard.writeText(url).then(() => toast.success("Link copied"), () => toast.error("Could not copy the link"))}
      className="mr-3 text-xs font-medium text-[#0047AB] hover:underline"
    >
      {label}
    </button>
  );
}
