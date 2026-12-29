import type { ChannelPostPage, EnvironmentId } from "@weave/contracts";
import { cleanFeedPage } from "@weave/shared/feedPageHtml";
import { useEffect, useState } from "react";

import { uuidv4 } from "../../lib/uuid";
import { useAssetUrlState } from "../../state/assets";
import { type CleanPage, cleanPage, feedPageKey, keepCleanPage } from "./feedPageCache";

/** Never throws: it runs in a timer, where nothing would catch it and the app would end. */
function clean(html: string): CleanPage | null {
  try {
    return cleanFeedPage(html, uuidv4().replaceAll("-", "").toLowerCase());
  } catch {
    return null;
  }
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
  const key = id === undefined ? undefined : feedPageKey(environmentId, id);
  // The cache is no React state, so what this view cleaned itself is kept in some.
  const [own, setOwn] = useState<{ readonly key: string; readonly page: CleanPage | null }>();
  const known = key === undefined ? null : own?.key === key ? own.page : cleanPage(key);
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
    if (key === undefined || url === null) return;
    const request = new AbortController();
    let cleaning: ReturnType<typeof setTimeout> | undefined;
    void fetch(url, { signal: request.signal })
      .then((response) => (response.ok ? response.text() : null))
      .catch(() => null)
      .then((html) => {
        if (request.signal.aborted) return;
        if (html === null) {
          setOwn({ key, page: null });
          return;
        }
        // The text is on screen by then, and a tap in between goes first.
        cleaning = setTimeout(() => {
          const result = clean(html);
          keepCleanPage(key, result);
          setOwn({ key, page: result });
        }, 50);
      });
    return () => {
      request.abort();
      clearTimeout(cleaning);
    };
  }, [key, url]);
  return missing ? null : known;
}
