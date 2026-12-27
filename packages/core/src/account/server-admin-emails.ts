/** RAKAZO_ADMIN_EMAILS, lowercased. */
export function serverAdminEmails(value: string | undefined): string[] {
  return (value ?? "")
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((email) => email.toLowerCase());
}
