import type { AdminUser, AdminUserListInput, AdminUserPage } from "@rakazo/contracts";
import { ClientError, isMessagingEmail, keysetPage, keysetTake } from "@rakazo/core";
import { runAsSystem, type PrismaClient } from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import type { AccountStatusChange, AccountStatusDeps } from "./account-status.js";
import { setAccountActive } from "./account-status.js";

const PAGE_SIZE = 50;

export interface AdminUserDeps {
  accountStatus: AccountStatusDeps;
  /** The identity provider owns the accounts it provisions; see `setAccountActive`. */
  directoryProvisioning: boolean;
  notify?: AccountStatusChange["notify"];
}

/** One page of every account on the server, newest first. */
export async function listAdminUsers(
  prisma: PrismaClient,
  readerId: string,
  { search, cursor }: AdminUserListInput,
): Promise<AdminUserPage> {
  const match = search ? { contains: search, mode: "insensitive" as const } : undefined;
  const rows = await runAsSystem("list the server's accounts for an admin", () =>
    prisma.user.findMany({
      where: match ? { OR: [{ name: match }, { email: match }] } : {},
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: keysetTake(PAGE_SIZE),
      select: {
        id: true,
        name: true,
        email: true,
        emailVerified: true,
        createdAt: true,
        deactivatedAt: true,
        suspendedUntil: true,
      },
    }),
  );
  const { items, nextCursor } = keysetPage(rows, PAGE_SIZE, (last) => last.id);
  const users = items.map(
    (row): AdminUser => ({
      id: row.id,
      name: row.name,
      email: isMessagingEmail(row.email) ? null : row.email,
      emailVerified: row.emailVerified,
      createdAt: row.createdAt.toISOString(),
      status: !row.deactivatedAt ? "active" : row.suspendedUntil ? "suspended" : "deactivated",
      suspendedUntil: (row.deactivatedAt && row.suspendedUntil?.toISOString()) || null,
      self: row.id === readerId,
    }),
  );
  return { users, nextCursor };
}

/** Turns someone's account off, until `suspendedUntil` when given, or back on. */
export async function changeUserStatus(
  { accountStatus, directoryProvisioning, notify }: AdminUserDeps,
  adminId: string,
  { userId, active, suspendedUntil }: { userId: string; active: boolean; suspendedUntil?: Date },
): Promise<{ finished: boolean }> {
  if (userId === adminId) throw new OwnAccountStatusError();
  if (suspendedUntil && suspendedUntil.getTime() <= Date.now()) throw new SuspensionEndPastError();
  const inPlace = () =>
    runAsSystem("read an account's status", async () => {
      const user = await accountStatus.prisma.user.findUnique({
        where: { id: userId },
        select: { deactivatedAt: true, suspendedUntil: true },
      });
      if (!user) throw new ClientError("NOT_FOUND", "This account no longer exists");
      return (
        active === !user.deactivatedAt &&
        user.suspendedUntil?.getTime() === suspendedUntil?.getTime()
      );
    });
  await inPlace();
  try {
    const outcome = await setAccountActive(accountStatus, userId, active, directoryProvisioning, {
      adminId,
      suspendedUntil,
      notify,
    });
    if (outcome === "directory") throw new DirectoryAccountError();
    return { finished: true };
  } catch (error) {
    // Once the status is stored, sign-in and runs follow it whatever cleanup failed after it.
    if (error instanceof ClientError || !(await inPlace())) throw error;
    getLogger().error("account.status_change.unfinished", error, { "user.id": userId });
    return { finished: false };
  }
}

/** An admin who turned their own account off could not turn it back on. */
class OwnAccountStatusError extends ClientError {
  constructor() {
    super("FORBIDDEN", "You can't change the status of your own account", "OWN_ACCOUNT_STATUS");
    this.name = "OwnAccountStatusError";
  }
}

class SuspensionEndPastError extends ClientError {
  constructor() {
    super("BAD_REQUEST", "Choose an end in the future", "SUSPENSION_END_PAST");
    this.name = "SuspensionEndPastError";
  }
}

class DirectoryAccountError extends ClientError {
  constructor() {
    super(
      "CONFLICT",
      "Your identity provider manages this account. Turn it off or on there.",
      "DIRECTORY_ACCOUNT",
    );
    this.name = "DirectoryAccountError";
  }
}
