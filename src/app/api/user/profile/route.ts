import { after } from 'next/server';
import { requireAuthWithSupabaseUser } from '@/lib/auth-utils';
import { successResponse, withErrorHandler } from '@/lib/api-utils';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { recordLoginEvent } from '@/lib/usage/track';
import { isExecutiveUser } from '@/lib/trontek/executiveUser';
import { hasTrontekTables } from '@/lib/trontek/tables';

/** For the menu only. A failed check must not fail the profile, so it reads as "no". */
async function isTrontekAsm(user: { id: string; role: string | null }): Promise<boolean> {
    if (user.role !== 'asm') return false;
    try {
        return (await hasTrontekTables()) && (await isExecutiveUser(user.id));
    } catch (err) {
        console.error('[profile] could not check for a Trontek executive:', err);
        return false;
    }
}

export const GET = withErrorHandler(async () => {
    // One shared getUser() — requireAuthWithSupabaseUser returns both the RDS
    // profile and the Supabase auth user (with app_metadata) in a single pass.
    const { dbUser, authUser, synthesized } = await requireAuthWithSupabaseUser();

    // CRM usage (E-214). This route is the login tracker because the login flow
    // already awaits it and it cannot be lost to a page navigation — unlike the
    // client-side fetch this replaced, which a browser may silently drop.
    //
    // It also runs on every AuthProvider mount, so being called proves nothing
    // on its own. recordLoginEvent() therefore keys off authUser.last_sign_in_at,
    // which Supabase moves on a password grant and NOT on a token refresh, and
    // writes at most one row per distinct sign-in. See lib/usage/track.ts.
    //
    // after(): a navigation must not wait on analytics, and this route blocks
    // every page's first paint. Errors are swallowed inside recordLoginEvent.
    after(async () => {
        await recordLoginEvent({
            id: dbUser.id,
            role: dbUser.role,
            lastSignInAt: authUser.last_sign_in_at ?? null,
        });
    });

    // Keep app_metadata.role (what the middleware reads) in sync with the RDS
    // role. Runs after the response is sent — the admin API write must not
    // gate the profile fetch that blocks every page's first paint.
    //
    // ONLY when the row is real. When `synthesized` is set the DB had no row
    // for this auth user and `dbUser.role` is the literal placeholder "user".
    // Writing that into app_metadata is not a sync, it is a demotion: the
    // Supabase auth store is shared by database-1 and database-2, whose user
    // tables are almost disjoint, so an account that only exists in the OTHER
    // database would land here every time someone ran the app against this
    // one — and both middleware and getSessionUser() read app_metadata.role
    // before anything else, so the real role became unreachable from then on
    // ("FORBIDDEN: role=user cannot access NBFC routes" for a genuine
    // nbfc_partner). The placeholder is a fact about THIS database's rows,
    // not about the account, and it must not leave this process.
    const currentRole = (authUser.app_metadata as { role?: string } | undefined)?.role;
    if (!synthesized && dbUser.role && currentRole !== dbUser.role) {
        after(async () => {
            try {
                await supabaseAdmin.auth.admin.updateUserById(authUser.id, {
                    app_metadata: { ...(authUser.app_metadata ?? {}), role: dbUser.role },
                });
            } catch (err) {
                console.error('[profile] failed to sync app_metadata role:', err);
            }
        });
    }

    return successResponse((await isTrontekAsm(dbUser)) ? { ...dbUser, trontek_executive: true } : dbUser);
});
