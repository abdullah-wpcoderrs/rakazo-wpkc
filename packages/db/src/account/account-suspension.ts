import { getLogger } from "@rakazo/logging";
import type { PrismaClient } from "../database/client.js";
import { runAsSystem } from "../database/row-security.js";
import { recordSecurityEvent } from "./security-events.js";

/** Tells the person their account is back on; must not throw. */
export type SuspensionLifted = (userId: string) => Promise<void>;

/**
 * Turns an account back on once its suspension has ended, and says whether this call did. The
 * end's job, a sign-in after the end and the sweep below can all ask at once: one of them wins,
 * so the change is recorded and the person told once.
 */
export async function liftEndedSuspension(
  prisma: PrismaClient,
  userId: string,
  onLifted?: SuspensionLifted,
): Promise<boolean> {
  return runAsSystem("lift an ended suspension", async () => {
    const lifted = await prisma.$transaction(async (tx) => {
      const { count } = await tx.user.updateMany({
        where: { id: userId, deactivatedAt: { not: null }, suspendedUntil: { lte: new Date() } },
        data: { deactivatedAt: null, suspendedUntil: null },
      });
      if (!count) return false;
      // Whatever slipped in around the suspension must not come back to life. In one transaction,
      // so a sign-in that follows the lift keeps its session.
      await tx.session.deleteMany({ where: { userId } });
      await tx.pageApp.deleteMany({ where: { userId } });
      return true;
    });
    if (!lifted) return false;
    await recordSecurityEvent({
      type: "auth.account.reactivated",
      userId,
      metadata: { by: "suspension_end" },
    });
    await onLifted?.(userId);
    return true;
  });
}

const SWEEP_INTERVAL_MS = 10 * 60_000;
const SWEEP_BATCH = 100;

/** The slow safety net for a suspension whose job was lost; each one normally lifts on time. */
export function createSuspensionSweeper(
  prisma: PrismaClient,
  onLifted?: SuspensionLifted,
): () => Promise<void> {
  let lastRun = Number.NEGATIVE_INFINITY;
  return async () => {
    const now = Date.now();
    if (now - lastRun < SWEEP_INTERVAL_MS) return;
    lastRun = now;
    const ended = await runAsSystem("find ended suspensions", () =>
      prisma.user.findMany({
        where: { deactivatedAt: { not: null }, suspendedUntil: { lte: new Date(now) } },
        select: { id: true },
        take: SWEEP_BATCH,
      }),
    );
    for (const { id } of ended) {
      await liftEndedSuspension(prisma, id, onLifted).catch((error: unknown) =>
        getLogger().error("account.suspension_end.failed", error, { "user.id": id }),
      );
    }
  };
}
