import * as z from "zod";
import { hasNoNulByte, Id, NO_NUL_MESSAGE } from "../ids.js";

export const ADMIN_USER_SEARCH_MAX_LENGTH = 200;

/** An account as server admins see it. */
const AdminUserSchema = z.object({
  id: Id,
  name: z.string(),
  /** Null for someone who only writes from a messaging app and has no mailbox. */
  email: z.string().nullable(),
  emailVerified: z.boolean(),
  createdAt: z.string(),
  status: z.enum(["active", "suspended", "deactivated"]),
  /** When a suspension lifts by itself; null for the other statuses. */
  suspendedUntil: z.string().nullable(),
  /** The reader's own account, which they cannot turn off. */
  self: z.boolean(),
});
export type AdminUser = z.infer<typeof AdminUserSchema>;

export const AdminUserListInputSchema = z.object({
  /** Part of a name or an email address. */
  search: z
    .string()
    .trim()
    .max(ADMIN_USER_SEARCH_MAX_LENGTH)
    .refine(hasNoNulByte, NO_NUL_MESSAGE)
    .optional(),
  /** The id of the last account on the previous page. */
  cursor: Id.optional(),
});
export type AdminUserListInput = z.infer<typeof AdminUserListInputSchema>;

export const AdminUserPageSchema = z.object({
  users: z.array(AdminUserSchema),
  nextCursor: Id.nullable(),
});
export type AdminUserPage = z.infer<typeof AdminUserPageSchema>;

/**
 * The status is in place once this answers. `finished` is false when ending some of the
 * account's access failed; asking again finishes it.
 */
export const AdminUserStatusChangeSchema = z.object({ finished: z.boolean() });
