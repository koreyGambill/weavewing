import type { ChannelPostPage as Page, EnvironmentId } from "@weave/contracts";
import {
  HTML_RENDER_COLUMN_WIDTH,
  HTML_RENDER_MAX_FIT_HEIGHT,
  htmlRenderFrameHeight,
} from "@weave/shared/htmlRender";
import { useEffect, useEffectEvent, useState } from "react";

import { useLongLivedAssetUrl } from "../../assets/longLivedAssetUrls";
import { observeIntersection } from "../../lib/observeIntersection";
import { observeResize } from "../../lib/observeResize";
import { Button } from "../ui/button";
import type { FollowEvent } from "./FeedLinkDialog";
import { FeedPageFrame } from "./FeedPageFrame";

const COLLAPSED_HEIGHT = 360;
/** Up to here a page is always whole: "Show all" would cover most of what it cuts. */
const NEVER_CUT_HEIGHT = 180;
const CUT_EDGE = "linear-gradient(to top, transparent 1rem, black 4rem)";

/**
 * A post's HTML page. Its height is reserved before it loads, and a tall page never grows by itself,
 * so it pushes no messages away; only the reader's own expand does.
 */
export function ChannelPostPage({
  environmentId,
  page,
  title,
  onFailed,
  onOpenLink,
}: {
  environmentId: EnvironmentId;
  page: Page;
  title: string;
  onFailed: () => void;
  onOpenLink: (url: string, event: FollowEvent) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [near, setNear] = useState(false);
  const [html, setHtml] = useState<string | null>(null);
  const [width, setWidth] = useState(HTML_RENDER_COLUMN_WIDTH);
  const [contentHeight, setContentHeight] = useState<number>();
  const assetUrl = useLongLivedAssetUrl(near && html === null ? environmentId : null, {
    _tag: "attachment",
    attachmentId: page.attachmentId,
    mimeType: "text/html",
    disposition: "inline",
  });
  const url = assetUrl._tag === "Success" ? assetUrl.url : null;
  const missing = near && html === null && assetUrl._tag === "Failure";
  const reportMissing = useEffectEvent(onFailed);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- fetches the page's file from the environment once the post comes near
  useEffect(() => {
    if (missing) reportMissing();
    if (url === null) return;
    const request = new AbortController();
    void fetch(url, { signal: request.signal })
      .then((response) => (response.ok ? response.text() : null))
      .catch(() => null)
      .then((text) => {
        if (request.signal.aborted) return;
        if (text === null) reportMissing();
        else setHtml(text);
      });
    return () => request.abort();
  }, [missing, url]);
  const pageHeight = htmlRenderFrameHeight({ ...page, title }, width);
  const reserved = pageHeight < COLLAPSED_HEIGHT ? pageHeight : COLLAPSED_HEIGHT;
  // Shorter than a page on its own may be, so that one line of HTML takes one line's room.
  const fullHeight =
    contentHeight === undefined ? pageHeight : Math.min(contentHeight, HTML_RENDER_MAX_FIT_HEIGHT);
  const cut =
    contentHeight !== undefined && fullHeight > NEVER_CUT_HEIGHT && fullHeight > reserved + 24;
  const height = expanded || (contentHeight !== undefined && !cut) ? fullHeight : reserved;
  const observe = (node: HTMLDivElement) => {
    const stopResize = observeResize(node, ([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    const stopNear = observeIntersection(
      node,
      (entry) => {
        if (entry.isIntersecting) setNear(true);
      },
      { rootMargin: "800px" },
    );
    return () => {
      stopResize();
      stopNear();
    };
  };
  return (
    <div className="mt-2">
      <div
        ref={observe}
        className="channel-page-box relative box-content overflow-hidden rounded-lg border border-border/70 bg-secondary dark:border-transparent dark:bg-input/32"
        style={{ height }}
      >
        {html === null ? null : (
          <div
            className="h-full overflow-hidden"
            // Fades the page itself, since the box's colour lets the panel shine through.
            style={{ maskImage: cut && !expanded ? CUT_EDGE : undefined }}
          >
            <div style={{ height: fullHeight }}>
              <FeedPageFrame
                html={html}
                title={title}
                onHeight={setContentHeight}
                onOpenLink={onOpenLink}
              />
            </div>
          </div>
        )}
        {cut && !expanded ? (
          // Laid over the page, since a row that appears once the page loads would move the feed.
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center pb-2 *:pointer-events-auto">
            <Button size="xs" variant="outline" onClick={() => setExpanded(true)}>
              Show all
            </Button>
          </div>
        ) : null}
      </div>
      {expanded ? (
        <div className="-ms-2 mt-1">
          <Button size="xs" variant="ghost" onClick={() => setExpanded(false)}>
            Show less
          </Button>
        </div>
      ) : null}
    </div>
  );
}
