/** @jsxRuntime automatic */
import type { TransactionalEmail, TransactionalEmailProvider } from "@rakazo/adapter-kit";
import { isValidTimeZone } from "@rakazo/contracts";
import { isMessagingEmail } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { Link, Text } from "react-email";
import { emailLocale, emailText, greeting, linkStyle, message, withNodes } from "./email.js";
import { emailCopy, emailCopyAvailable } from "./email-copy/deployment-copy.js";

export type AccountStatusNotice =
  | { status: "suspended"; until: Date }
  | { status: "deactivated" }
  | { status: "reactivated" };

/** A notice about the account itself, not marketing: no unsubscribe link, and no opt-out. */
export function accountStatusEmail(
  user: { email: string; name: string; timezone: string | null },
  notice: AccountStatusNotice,
  appUrl: string,
  locale = "en",
): Promise<TransactionalEmail> {
  const copy = emailCopy(`account-${notice.status}`, locale);
  const intro =
    notice.status === "suspended"
      ? copy("intro", { until: endLabel(notice.until, user.timezone, locale) })
      : copy("intro");
  return message(
    user.email,
    locale,
    copy("subject"),
    <>
      <Text>{greeting(emailText(locale), user.name)}</Text>
      <Text>{intro}</Text>
      <Text>
        {withNodes(copy("effect"), {
          app: (
            <Link href={appUrl} style={linkStyle}>
              {appUrl}
            </Link>
          ),
        })}
      </Text>
      <Text>{copy("help")}</Text>
      <Text style={{ marginTop: "28px" }}>{copy("signature")}</Text>
    </>,
  );
}

/** With its time zone, since the admin who picked the end may be in another one. */
function endLabel(until: Date, timezone: string | null, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
    timeZone: timezone && isValidTimeZone(timezone) ? timezone : "UTC",
  }).format(until);
}

/**
 * Tells a person their account was turned off or back on, where the deployment supplies the
 * wording and the account has a mailbox. Never throws: the change it reports already happened.
 */
export async function sendAccountStatusEmail(
  deps: {
    prisma: PrismaClient;
    email: TransactionalEmailProvider;
    appUrl: string;
    onError: (error: unknown) => void;
  },
  userId: string,
  notice: AccountStatusNotice,
): Promise<void> {
  if (!emailCopyAvailable(`account-${notice.status}`)) return;
  try {
    const user = await deps.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, name: true, locale: true, timezone: true },
    });
    if (!user || isMessagingEmail(user.email)) return;
    const content = await accountStatusEmail(user, notice, deps.appUrl, emailLocale(user.locale));
    // The provider tracks the send, so shutdown drains it; the caller does not wait on delivery.
    void deps.email.send(content).catch(deps.onError);
  } catch (error) {
    deps.onError(error);
  }
}
