import type { JobPublisher } from "@rakazo/adapter-kit";
import { suspensionEndJob, suspensionEndJobKey } from "@rakazo/adapter-kit";
import type { MeetingCalendarService, PushTokenStore } from "@rakazo/adapters";
import type { DirectoryAccountChange } from "@rakazo/auth";
import type { AccountStatusNotice } from "@rakazo/auth/account-status-email";
import { ClientError } from "@rakazo/core";
import type { PrismaClient, SpaceDeparture, ThreadEvents } from "@rakazo/db";
import {
  cancelDeactivatedAccountRuns,
  leaveInvitedSpaces,
  recordSecurityEvent,
  runAsSystem,
} from "@rakazo/db";
import type { DeviceStore } from "../auth/user-devices.js";
import { revokeUserDevices } from "../auth/user-devices.js";

export interface AccountStatusDeps {
  prisma: PrismaClient;
  /**
   * Records each departure's backup jobs for the member's own computers with private bots, and
   * the job that ends a suspension.
   */
  jobs: Pick<JobPublisher, "enqueueIn" | "enqueueManyIn" | "cancelIn">;
  pushTokens: Pick<PushTokenStore, "remove">;
  devices: DeviceStore;
  events: Pick<ThreadEvents, "notify">;
  meetingCalendar?: Pick<MeetingCalendarService, "disconnectUser">;
  /** What follows leaving a Space (as after `afterSpaceDeparture`); never throws. */
  afterDeparture(
    actor: { spaceId: string; userId: string },
    departure: SpaceDeparture,
  ): Promise<void>;
}

/**
 * Finishes a directory change once its SCIM request committed. The account row says what
 * happened: a change in a request that rolled back finds it as before and does nothing.
 */
export async function settleDirectoryChange(
  deps: AccountStatusDeps,
  change: DirectoryAccountChange,
): Promise<void> {
  await runAsSystem("settle a directory account change", async () => {
    const user = await deps.prisma.user.findUnique({
      where: { id: change.userId },
      select: { deactivatedAt: true },
    });
    if (!user || change.active === Boolean(user.deactivatedAt)) return;
    await finishStatusChange(deps, change.userId, change.active, change.changed, "directory");
  });
}

/** Who changed an account by hand, and the change itself when it is a suspension. */
export interface AccountStatusChange {
  /** The server admin who asked; the operator's command has none. */
  adminId?: string;
  /** Turning an account off until then: it comes back on by itself. */
  suspendedUntil?: Date;
  /** Tells the person once the change is in place; must not throw. */
  notify?: (userId: string, notice: AccountStatusNotice) => Promise<void>;
}

/**
 * The operator or a server admin turns an account off or back on. Deactivating an account that
 * already is off still finishes ending its access. While directory provisioning is on, the
 * identity provider owns the accounts it provisions: one it has on is turned off there, and one
 * it turned off or deleted is turned back on there. Either refusal is `"directory"`. With
 * provisioning off, no provider can reach them, so the operator decides.
 */
export async function setAccountActive(
  deps: AccountStatusDeps,
  userId: string,
  active: boolean,
  directoryProvisioning: boolean,
  change: AccountStatusChange = {},
): Promise<"changed" | "unchanged" | "directory"> {
  return runAsSystem("change an account's status", async () => {
    if (directoryProvisioning) {
      const [links, deleted] = await Promise.all([
        deps.prisma.scimUser.findMany({ where: { userId }, select: { active: true } }),
        deps.prisma.scimIdentityTombstone.count({ where: { userId } }),
      ]);
      // The directory has it on, so its next update would undo turning it off here; or the
      // directory turned it off or deleted it (a tombstone) and has not added it back.
      const on = links.some((link) => link.active);
      if (on ? !active : active && links.length + deleted > 0) return "directory";
    }
    const until = active ? null : (change.suspendedUntil ?? null);
    const changed = await writeStatus(deps, userId, active, until);
    await finishStatusChange(
      deps,
      userId,
      active,
      changed,
      change.adminId ? "admin" : "operator",
      until,
      change,
    );
    return changed ? "changed" : "unchanged";
  });
}

/** Commits the status with the job that ends a suspension, so neither exists without the other. */
function writeStatus(
  deps: AccountStatusDeps,
  userId: string,
  active: boolean,
  until: Date | null,
): Promise<boolean> {
  return deps.prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "user" WHERE id = ${userId} FOR UPDATE`;
    const account = await tx.user.findUnique({
      where: { id: userId },
      select: { deactivatedAt: true, suspendedUntil: true },
    });
    if (!account) return false;
    if (until && account.deactivatedAt && !account.suspendedUntil)
      throw new AccountAlreadyDeactivatedError();
    const same = active
      ? !account.deactivatedAt
      : account.deactivatedAt && account.suspendedUntil?.getTime() === until?.getTime();
    if (same) return false;
    await tx.user.update({
      where: { id: userId },
      data: { deactivatedAt: active ? null : new Date(), suspendedUntil: until },
    });
    if (until) await deps.jobs.enqueueIn(tx, suspensionEndJob(userId, until));
    else if (account.suspendedUntil) await deps.jobs.cancelIn(tx, suspensionEndJobKey(userId));
    return true;
  });
}

/** A suspension would turn a deactivated account back on by itself. */
class AccountAlreadyDeactivatedError extends ClientError {
  constructor() {
    super("CONFLICT", "This account is already deactivated", "ACCOUNT_DEACTIVATED");
    this.name = "AccountAlreadyDeactivatedError";
  }
}

/**
 * Records a real change first, so a failed cleanup can be retried as no change. Ending a
 * deactivated account's access is repeatable. No sign-in is admitted while an account is off,
 * so any session left at reactivation slipped in around the deactivation; it goes rather than
 * come back to life.
 */
async function finishStatusChange(
  deps: AccountStatusDeps,
  userId: string,
  active: boolean,
  changed: boolean,
  by: "admin" | "directory" | "operator",
  until: Date | null = null,
  { adminId, notify }: AccountStatusChange = {},
) {
  if (changed) {
    await recordSecurityEvent({
      type: active
        ? "auth.account.reactivated"
        : until
          ? "auth.account.suspended"
          : "auth.account.deactivated",
      userId,
      adminId,
      metadata: { by, until: until?.toISOString() },
    });
    await notify?.(
      userId,
      active
        ? { status: "reactivated" }
        : until
          ? { status: "suspended", until }
          : { status: "deactivated" },
    );
  }
  if (!active) await endDeactivatedAccess(deps, userId, { keepSpaces: Boolean(until) });
  else if (changed) {
    await deps.prisma.session.deleteMany({ where: { userId } });
    await revokeUserPageApps(deps.prisma, userId);
  }
}

/** Page apps are system rows: their tokens are looked up before any member context exists. */
function revokeUserPageApps(prisma: AccountStatusDeps["prisma"], userId: string) {
  return runAsSystem("revoke a deactivated account's page apps", () =>
    prisma.pageApp.deleteMany({ where: { userId } }),
  );
}

/**
 * Ends what a deactivated account had going: sign-ins, paired computers, notification
 * registrations, views of its bots' screens, runs, and membership of other people's Spaces. Its
 * own bots, chats, memory, files and connections stay. Sign-in and new runs are refused separately for as long as the account
 * stays deactivated. Every step is tried even when an earlier one fails, and running it again
 * is safe; the operator's `account-status.js deactivate` does.
 *
 * A suspension keeps the memberships (`keepSpaces`): it ends by itself, and leaving would need a
 * new invite to every shared Space.
 */
export async function endDeactivatedAccess(
  deps: AccountStatusDeps,
  userId: string,
  { keepSpaces = false }: { keepSpaces?: boolean } = {},
) {
  const { prisma } = deps;
  const steps: Array<() => Promise<unknown>> = [
    () => prisma.session.deleteMany({ where: { userId } }),
    () => revokeUserDevices(deps.devices, userId),
    () => deps.pushTokens.remove(userId),
    async () => deps.meetingCalendar?.disconnectUser(userId),
    () => prisma.desktopPushDevice.deleteMany({ where: { userId } }),
    () => prisma.callPushDevice.deleteMany({ where: { userId } }),
    // A pending code would otherwise link a chat app to the account after this.
    () => prisma.messagingLinkCode.deleteMany({ where: { userId } }),
    // Installed page apps hold their own tokens, which a reactivation must not bring back.
    () => revokeUserPageApps(prisma, userId),
    // Screen links issued before now stop working; people still allowed get new ones.
    () =>
      prisma.bot.updateMany({ where: { userId }, data: { screenGeneration: { increment: 1 } } }),
    // Other people's Spaces keep what the account made there, handed to each Space's owner;
    // Spaces it owns stay its own.
    // Before the account-wide cancel, so each departure stops its own runs there and starts
    // the teammates' follow-ups that waited behind them.
    async () =>
      keepSpaces ||
      leaveInvitedSpaces(
        deps,
        userId,
        (departure) => deps.afterDeparture({ spaceId: departure.spaceId, userId }, departure),
        { deactivated: true },
      ),
    () => cancelDeactivatedAccountRuns(prisma, deps.events, userId),
  ];
  const failures: unknown[] = [];
  for (const step of steps)
    await (async () => step())().catch((error: unknown) => failures.push(error));
  if (failures.length)
    throw new AggregateError(failures, "Could not finish ending a deactivated account's access");
}
