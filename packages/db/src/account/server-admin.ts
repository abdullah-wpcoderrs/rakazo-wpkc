import type { Prisma } from "../database/client.js";

export const adminSelect = {
  email: true,
  emailVerified: true,
  serverAdmin: true,
  deactivatedAt: true,
  accountTeardownStarted: true,
} as const;
type AdminAccount = Prisma.UserGetPayload<{ select: typeof adminSelect }>;

export function isVerifiedAdmin(admins: readonly string[], user: AdminAccount | null): boolean {
  return Boolean(
    user?.emailVerified &&
      !user.deactivatedAt &&
      !user.accountTeardownStarted &&
      (user.serverAdmin || admins.includes(user.email.toLowerCase())),
  );
}
