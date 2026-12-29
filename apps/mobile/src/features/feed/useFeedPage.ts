import type { ChannelPostPage, EnvironmentId } from "@weave/contracts";
import { cleanFeedPage } from "@weave/shared/feedPageHtml";
import { useEffect, useState } from "react";

import { useAssetUrlState } from "../../state/assets";

type CleanPage = NonNullable<ReturnType<typeof cleanFeedPage>>;

/** Pages never change once posted, so each is read and cleaned once. Null is one that cannot show. */
const cleaned = new Map<string, CleanPage | null>();
const KEPT_PAGES = 20;

function keep(attachmentId: string, page: CleanPage | null) {
  cleaned.set(attachmentId, page);
  const [oldest] = cleaned.keys();
  if (cleaned.size > KEPT_PAGES && oldest !== undefined) cleaned.delete(oldest);
}

/**
 * A post's page, ready to show: undefined while it loads and is cleaned, null when there is none or
 * it cannot be shown.
 */
export function useFeedPage(
  environmentId: EnvironmentId,
  page: ChannelPostPage | undefined,
): CleanPage | null | undefined {
  const id = page?.attachmentId;
  // The cache is no React state, so what this view cleaned itself is kept in some.
  const [own, setOwn] = useState<{ readonly id: string; readonly page: CleanPage | null }>();
  const known = id === undefined ? null : own?.id === id ? own.page : cleaned.get(id);
  const asset = useAssetUrlState(
    known === undefined ? environmentId : null,
    id === undefined
      ? null
      : { _tag: "attachment", attachmentId: id, mimeType: "text/html", disposition: "inline" },
  );
  const url = known === undefined && asset._tag === "Success" ? asset.url : null;
  const missing = known === undefined && asset._tag === "Failure";
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- reads the page's file from the environment
  useEffect(() => {
    if (id === undefined || url === null) return;
    const request = new AbortController();
    let cleaning: ReturnType<typeof setTimeout> | undefined;
    void fetch(url, { signal: request.signal })
      .then((response) => (response.ok ? response.text() : null))
      .catch(() => null)
      .then((html) => {
        if (request.signal.aborted) return;
        if (html === null) {
          setOwn({ id, page: null });
          return;
        }
        // The text is on screen by then, and a tap in between goes first.
        cleaning = setTimeout(() => {
          const result = cleanFeedPage(html);
          keep(id, result);
          setOwn({ id, page: result });
        }, 50);
      });
    return () => {
      request.abort();
      clearTimeout(cleaning);
    };
  }, [id, url]);
  return missing ? null : known;
}
