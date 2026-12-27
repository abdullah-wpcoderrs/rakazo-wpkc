import type { AccountStatusNotice } from "@rakazo/auth/account-status-email";
import { sendAccountStatusEmail } from "@rakazo/auth/account-status-email";
import type { RouterDeps } from "../router.js";
import { emailErrorLogger } from "./email.js";

/** Tells people their account was turned off or back on; undefined without account mail. */
export function accountStatusNotifier({
  prisma,
  email,
  env,
}: Pick<RouterDeps, "prisma" | "email"> & { env: Pick<RouterDeps["env"], "webOrigin"> }) {
  if (!email) return undefined;
  const deps = {
    prisma,
    email,
    appUrl: env.webOrigin,
    onError: emailErrorLogger("account status email delivery failed"),
  };
  return (userId: string, notice: AccountStatusNotice) =>
    sendAccountStatusEmail(deps, userId, notice);
}
