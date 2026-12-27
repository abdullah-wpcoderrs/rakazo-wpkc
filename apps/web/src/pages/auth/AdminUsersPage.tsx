import { Trans, useLingui } from "@lingui/react/macro";
import { useTimeout } from "@rakazo/chat-ui/hooks";
import type { AdminUser } from "@rakazo/contracts";
import { ADMIN_USER_SEARCH_MAX_LENGTH } from "@rakazo/contracts";
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  ListSearchInput,
  Spinner,
  toast,
} from "@rakazo/ui-web";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { MoreHorizontal } from "lucide-react";
import { useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ErrorNotice } from "../../components/ErrorNotice";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorDetails } from "../../lib/query/user-error";
import { AdminReviewPage } from "../plugins/AdminPluginsPage";
import { SuspendUserDialog } from "./SuspendUserDialog";

const SEARCH_DELAY_MS = 250;

type StatusChange =
  | { to: "suspended"; user: AdminUser; until: Date }
  | { to: "deactivated" | "active"; user: AdminUser };

export function AdminUsersPage() {
  const { t } = useLingui();
  return (
    <AdminReviewPage title={t`Users`} back="/admin">
      <UsersPanel />
    </AdminReviewPage>
  );
}

function UsersPanel() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [asking, setAsking] = useState<{ to: "suspended" | "deactivated"; user: AdminUser }>();
  useTimeout(
    () => setSearch(query.trim().slice(0, ADMIN_USER_SEARCH_MAX_LENGTH)),
    SEARCH_DELAY_MS,
    query,
  );
  const list = useInfiniteQuery(
    queries.adminUsers.list.infiniteOptions({
      input: (cursor: string | null) => ({
        ...(search ? { search } : {}),
        ...(cursor ? { cursor } : {}),
      }),
      initialPageParam: null as string | null,
      getNextPageParam: (page) => page.nextCursor,
      placeholderData: keepPreviousData,
    }),
  );
  const change = useSave({
    save: (input: StatusChange, rpc) => {
      const userId = input.user.id;
      if (input.to === "suspended")
        return rpc.adminUsers.suspend({ userId, until: input.until.toISOString() });
      return input.to === "deactivated"
        ? rpc.adminUsers.deactivate({ userId })
        : rpc.adminUsers.reactivate({ userId });
    },
    stale: [queries.adminUsers.list.key()],
    failed: t`Couldn't change the account`,
    onSaved: ({ finished }, input) => {
      setAsking(undefined);
      if (finished) {
        toast.success(
          input.to === "suspended"
            ? t`Account suspended`
            : input.to === "deactivated"
              ? t`Account deactivated`
              : t`Account reactivated`,
        );
        return;
      }
      toast.error(t`The status changed, but some cleanup didn't finish`, {
        action: { label: t`Retry`, onClick: () => change.run(input) },
      });
    },
  });
  const users = list.data?.pages.flatMap((page) => page.users) ?? [];

  return (
    <div className="space-y-4">
      <ListSearchInput
        type="search"
        query={query}
        setQuery={setQuery}
        label={t`Search users`}
        placeholder={t`Search by name or email`}
      />
      {list.isError ? (
        <ErrorNotice error={errorDetails(list.error, t`Couldn't load users`)}>
          <Button
            variant="outline"
            size="sm"
            disabled={list.isFetching}
            onClick={() => void list.refetch()}
          >
            <Trans>Retry</Trans>
          </Button>
        </ErrorNotice>
      ) : null}
      {list.isPending ? <Spinner aria-label={t`Loading…`} /> : null}
      {list.isSuccess && !users.length ? (
        <p className="text-body-sm text-muted-foreground">
          <Trans>No matching users</Trans>
        </p>
      ) : null}
      {users.length ? (
        <ul data-testid="admin-users" className="divide-y divide-border">
          {users.map((user) => (
            <UserRow
              key={user.id}
              user={user}
              disabled={change.pending}
              onAsk={(to) => setAsking({ to, user })}
              onReactivate={() => change.run({ to: "active", user })}
            />
          ))}
        </ul>
      ) : null}
      {list.hasNextPage ? (
        <Button
          variant="secondary"
          disabled={list.isFetching}
          onClick={() => void list.fetchNextPage()}
        >
          <Trans>Load more</Trans>
        </Button>
      ) : null}
      {asking?.to === "suspended" ? (
        <SuspendUserDialog
          name={displayName(asking.user)}
          busy={change.pending}
          onCancel={() => setAsking(undefined)}
          onSuspend={(until) => change.run({ to: "suspended", user: asking.user, until })}
        />
      ) : null}
      {asking?.to === "deactivated" ? (
        <ConfirmDialog
          title={t`Deactivate ${displayName(asking.user)}?`}
          description={t`They're signed out, their runs stop, and they can't sign in until you reactivate them. They also leave every shared space and need a new invite to return.`}
          confirmLabel={t`Deactivate`}
          busy={change.pending}
          onCancel={() => setAsking(undefined)}
          onConfirm={() => change.run({ to: "deactivated", user: asking.user })}
        />
      ) : null}
    </div>
  );
}

function displayName(user: AdminUser): string {
  return user.name || user.email || "";
}

function UserRow({
  user,
  disabled,
  onAsk,
  onReactivate,
}: {
  user: AdminUser;
  disabled: boolean;
  onAsk: (to: "suspended" | "deactivated") => void;
  onReactivate: () => void;
}) {
  const { t, i18n } = useLingui();
  const name = displayName(user);
  const joined = new Date(user.createdAt).toLocaleDateString(i18n.locale, { dateStyle: "medium" });
  return (
    <li className="flex items-center gap-3 py-3">
      <div className="min-w-0 flex-1">
        <p className="truncate text-body">{name}</p>
        <p className="flex flex-wrap gap-x-3 text-body-sm text-muted-foreground">
          {user.email && user.email !== name ? (
            <span className="min-w-0 break-all">{user.email}</span>
          ) : null}
          {user.email && !user.emailVerified ? (
            <span>
              <Trans>Email not verified</Trans>
            </span>
          ) : null}
          <span>
            <Trans>Signed up {joined}</Trans>
          </span>
        </p>
      </div>
      <UserStatus user={user} />
      {user.self ? (
        <span className="w-8 shrink-0 text-center text-body-sm text-muted-foreground">
          <Trans>You</Trans>
        </span>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={disabled}
            render={<Button variant="ghost" size="icon" aria-label={t`Actions for ${name}`} />}
          >
            <MoreHorizontal />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {user.status === "active" ? null : (
              <DropdownMenuItem onClick={onReactivate}>
                {user.status === "suspended" ? (
                  <Trans>Lift suspension</Trans>
                ) : (
                  <Trans>Reactivate</Trans>
                )}
              </DropdownMenuItem>
            )}
            {user.status === "deactivated" ? null : (
              <>
                <DropdownMenuItem onClick={() => onAsk("suspended")}>
                  {user.status === "suspended" ? (
                    <Trans>Change end date…</Trans>
                  ) : (
                    <Trans>Suspend…</Trans>
                  )}
                </DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onClick={() => onAsk("deactivated")}>
                  <Trans>Deactivate…</Trans>
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </li>
  );
}

function UserStatus({ user }: { user: AdminUser }) {
  const { i18n } = useLingui();
  if (user.status === "active")
    return (
      <span className="shrink-0 text-body-sm text-muted-foreground">
        <Trans>Active</Trans>
      </span>
    );
  if (!user.suspendedUntil)
    return (
      <Badge variant="secondary">
        <Trans>Deactivated</Trans>
      </Badge>
    );
  const until = new Date(user.suspendedUntil).toLocaleString(i18n.locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  return (
    <Badge variant="secondary">
      <Trans>Suspended until {until}</Trans>
    </Badge>
  );
}
