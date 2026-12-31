import { requireRole } from "@/lib/auth-utils";
import { PhoneOnly } from "@/components/asm-mobile/PhoneOnly";
import { MobileNotifications } from "@/components/asm-mobile/MobileNotifications";

export const dynamic = "force-dynamic";

// Phone layout only (tab bar / top bar). On a laptop the sidebar and header do this.
export default async function Page() {
    await requireRole(["asm"]);
    return (
        <PhoneOnly>
            <MobileNotifications />
        </PhoneOnly>
    );
}
