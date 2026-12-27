import type { BackgroundJob, BackgroundJobPayloads } from "../background-jobs.js";

/** A few tries ride out a database or queue blip; a send that was claimed is never repeated. */
const LIFECYCLE_EMAIL_MAX_ATTEMPTS = 5;

/**
 * One lifecycle mail for one owner of one organization, due at `availableAt`. Keyed by kind,
 * person and organization, so scheduling it again moves the one job, and a person's mails share
 * a queue, so two that are due together run one after the other.
 */
export function lifecycleEmailJob(
  payload: BackgroundJobPayloads["email.lifecycle"],
  availableAt: Date,
): BackgroundJob {
  return {
    name: "email.lifecycle",
    payload,
    availableAt,
    replaceKey: `email.lifecycle:${payload.kind}:${payload.userId}:${payload.organizationId}`,
    queueName: `email.lifecycle:${payload.userId}`,
    maxAttempts: LIFECYCLE_EMAIL_MAX_ATTEMPTS,
  };
}

export function suspensionEndJobKey(userId: string): string {
  return `account.suspension-end:${userId}`;
}

/** Keyed by account, so a new end moves the one job. */
export function suspensionEndJob(userId: string, endsAt: Date): BackgroundJob {
  return {
    name: "account.suspension-end",
    payload: { userId },
    // A second late, so a worker whose clock is slightly behind the database's sees it ended.
    availableAt: new Date(endsAt.getTime() + 1_000),
    replaceKey: suspensionEndJobKey(userId),
  };
}
