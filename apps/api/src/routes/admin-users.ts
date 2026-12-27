import { changeUserStatus, listAdminUsers } from "../account/admin-users.js";
import { requireAdmin } from "../auth/admins.js";
import { accountStatusNotifier } from "../email/account-status-email.js";
import type { RouterContext } from "./context.js";

export function adminUsersRoutes({ deps, authed }: RouterContext) {
  async function change(
    adminId: string,
    input: { userId: string; active: boolean; suspendedUntil?: Date },
  ) {
    await requireAdmin(deps, adminId);
    if (!deps.adminUsers) throw new Error("Account status changes are not wired up");
    return changeUserStatus(
      { ...deps.adminUsers, notify: accountStatusNotifier(deps) },
      adminId,
      input,
    );
  }

  return {
    adminUsers: {
      list: authed.adminUsers.list.handler(async ({ context, input }) => {
        await requireAdmin(deps, context.actor.userId);
        return listAdminUsers(deps.prisma, context.actor.userId, input);
      }),
      suspend: authed.adminUsers.suspend.handler(({ context, input }) =>
        change(context.actor.userId, {
          userId: input.userId,
          active: false,
          suspendedUntil: new Date(input.until),
        }),
      ),
      deactivate: authed.adminUsers.deactivate.handler(({ context, input }) =>
        change(context.actor.userId, { userId: input.userId, active: false }),
      ),
      reactivate: authed.adminUsers.reactivate.handler(({ context, input }) =>
        change(context.actor.userId, { userId: input.userId, active: true }),
      ),
    },
  };
}
