import type { EnvironmentId } from "@weave/contracts";
import type { cleanFeedPage } from "@weave/shared/feedPageHtml";

export type CleanPage = NonNullable<ReturnType<typeof cleanFeedPage>>;

/**
 * Pages never change once posted, so each is read and cleaned once. Null is one that cannot show.
 * They are kept by environment and attachment, because two environments can use the same ID.
 */
const cleaned = new Map<string, CleanPage | null>();
const KEPT_PAGES = 100;
/** One page can hold eight million characters with its pictures. */
const KEPT_LENGTH = 16_000_000;

export function keepCleanPage(key: string, page: CleanPage | null) {
  cleaned.set(key, page);
  let length = 0;
  for (const kept of cleaned.values()) length += kept?.html.length ?? 0;
  for (const [oldest, kept] of cleaned) {
    if (cleaned.size <= KEPT_PAGES && length <= KEPT_LENGTH) return;
    cleaned.delete(oldest);
    length -= kept?.html.length ?? 0;
  }
}

export const feedPageKey = (environmentId: EnvironmentId, attachmentId: string) =>
  `${environmentId}/${attachmentId}`;

/** Undefined for a page that has not been cleaned yet. */
export const cleanPage = (key: string) => cleaned.get(key);

/** Drops a computer's pages, once it is removed or its saved data deleted. */
export function clearFeedPagesForEnvironment(environmentId: EnvironmentId) {
  for (const key of cleaned.keys())
    if (key.startsWith(feedPageKey(environmentId, ""))) cleaned.delete(key);
}
