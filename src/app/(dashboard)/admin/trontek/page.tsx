import { requireRole } from "@/lib/auth-utils";
import { TRONTEK_ADMIN_ROLES } from "@/lib/trontek/team";
import TrontekTeam from "./TrontekTeam";

export const dynamic = "force-dynamic";
export const metadata = { title: "Trontek team" };

// E-410 — iTarang sets up Trontek's people here: managers and management (who
// get a login) and sales executives (an ASM login once they have an email).
export default async function TrontekTeamPage() {
  await requireRole(TRONTEK_ADMIN_ROLES);
  return (
    <div className="max-w-[1200px] space-y-5 px-6 py-6 md:px-8">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Trontek team</h1>
        <p className="mt-1 text-sm text-ink-muted">
          Managers and management sign in to the CRM. A sales executive can get an ASM login too: add their email, then Create login.
        </p>
      </header>
      <TrontekTeam />
    </div>
  );
}
