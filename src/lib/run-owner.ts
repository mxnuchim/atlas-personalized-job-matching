/**
 * Which users the pipeline works for.
 *
 * With `NOTIFY_EMAIL_TO` set, only the account with that address: every other profile is
 * skipped for ingest relevance, scoring, drafting and email. Their account and data are
 * untouched. Unset, every profile owner is included.
 *
 * An address that matches nobody throws rather than falling back to everyone, which would
 * quietly spend the model budget on the users this exists to leave out.
 */
export function limitToOwner<T extends { email: string }>(owners: T[], only?: string): T[] {
  const wanted = only?.trim().toLowerCase();
  if (!wanted || owners.length === 0) return owners;

  const matched = owners.filter((o) => o.email.trim().toLowerCase() === wanted);
  if (matched.length === 0) {
    throw new Error(
      "NOTIFY_EMAIL_TO does not match any account with a profile. Set it to your Atlas sign-in email.",
    );
  }
  return matched;
}
