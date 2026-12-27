/** @jsxRuntime automatic */
import type { TransactionalEmail } from "@rakazo/adapter-kit";
import { Link, Text } from "react-email";
import { emailText, greeting, linkStyle, message, withNodes } from "./email.js";
import { emailCopy } from "./email-copy/deployment-copy.js";

const stepStyle = { margin: "20px 0 4px" };

export function welcomeEmail(
  user: { email: string; name: string },
  links: { appUrl: string; unsubscribeUrl: string },
  locale = "en",
): Promise<TransactionalEmail> {
  const say = emailText(locale);
  const copy = emailCopy("welcome", locale);
  return message(
    user.email,
    locale,
    copy("subject"),
    <>
      <Text>{greeting(say, user.name)}</Text>
      <Text>{copy("intro")}</Text>
      <Text style={stepStyle}>
        <strong>1. {copy("openTitle")}</strong>
      </Text>
      <Text style={{ marginTop: 0 }}>
        {withNodes(copy("open"), {
          app: (
            <Link href={links.appUrl} style={linkStyle}>
              {links.appUrl}
            </Link>
          ),
        })}
      </Text>
      <Text style={stepStyle}>
        <strong>2. {copy("spacesTitle")}</strong>
      </Text>
      <Text style={{ marginTop: 0 }}>{copy("spaces")}</Text>
      <Text style={stepStyle}>
        <strong>3. {copy("helpTitle")}</strong>
      </Text>
      <Text style={{ marginTop: 0 }}>{copy("help")}</Text>
      <Text style={{ marginTop: "28px" }}>{copy("signature")}</Text>
    </>,
    links.unsubscribeUrl,
  );
}
