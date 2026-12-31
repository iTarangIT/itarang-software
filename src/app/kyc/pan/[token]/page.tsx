import type { Metadata } from "next";

import { panLinkDone } from "@/lib/kyc/pan-link";
import { readPanLinkToken } from "@/lib/kyc/pan-link-token";
import { ContinueButton } from "./ContinueButton";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Share your PAN | iTarang", robots: { index: false }, referrer: "no-referrer" };

/** The customer's PAN link. Opening it starts nothing (link previews open it too): only the button does. */
export default async function PanLinkPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ back?: string }> }) {
  const [{ token }, { back }] = await Promise.all([params, searchParams]);
  const link = readPanLinkToken("open", token);
  const done = link ? await panLinkDone(link) : false;
  const [title, body] = !link
    ? ["This link has expired", "Please ask iTarang or your dealer for a new link."]
    : done
      ? ["PAN received", "Thank you. You can close this page."]
      : back === "nopan"
        ? ["No PAN card in your DigiLocker", "Open the DigiLocker app or website, search for \"PAN Verification Record\" from the Income Tax Department and add it. Then try again below."]
        : back === "retry"
          ? ["We did not get your PAN", "Please try again below: log in to DigiLocker and tap Allow. If it still does not work, tell iTarang or your dealer."]
      : back
        ? ["Thank you", "If you shared your PAN, you can close this page. We are reading it now. If you did not finish, try again below."]
        : ["Share your PAN card", "For your battery purchase, iTarang needs your PAN card from DigiLocker. Log in with your Aadhaar number and OTP, then tap Allow."];
  return (
    <main className="flex min-h-screen items-center justify-center bg-gray-50 px-4">
      <div className={`w-full max-w-md space-y-4 rounded-xl p-8 text-center shadow-md ${done ? "bg-green-700" : "bg-white"}`}>
        {done && (
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-white">
            <svg aria-hidden="true" className="h-8 w-8 text-green-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
            </svg>
          </div>
        )}
        <h1 className={`text-xl font-semibold ${done ? "text-white" : "text-gray-900"}`}>{title}</h1>
        <p className={`text-sm ${done ? "text-white" : "text-gray-600"}`}>{body}</p>
        {link && !done && <ContinueButton token={token} again={!!back} />}
      </div>
    </main>
  );
}
