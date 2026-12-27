-- A suspended account is a deactivated one with an end, so the previous release refuses it too.
ALTER TABLE "user" ADD COLUMN "suspendedUntil" TIMESTAMP(3);
