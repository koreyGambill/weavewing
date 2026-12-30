import type { ChannelPostPage as Page, EnvironmentId } from "@weave/contracts";
import { HTML_RENDER_COLUMN_WIDTH, htmlRenderFrameHeight } from "@weave/shared/htmlRender";
import { useEffect, useEffectEvent, useState } from "react";

import { useLongLivedAssetUrl } from "../../assets/longLivedAssetUrls";
import { observeIntersection } from "../../lib/observeIntersection";
import { observeResize } from "../../lib/observeResize";
import { Button } from "../ui/button";
import type { FollowEvent } from "./FeedLinkDialog";
import { FeedPageFrame } from "./FeedPageFrame";

const COLLAPSED_HEIGHT = 360;

/**
 * A post's HTML page. Its height is reserved before it loads and stays put afterwards, so a page
 * never moves the posts around it; only the reader's own expand does.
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
  const fullHeight = htmlRenderFrameHeight({ ...page, title }, width, contentHeight);
  const cut = contentHeight !== undefined && fullHeight > reserved + 24;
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
        className="relative overflow-hidden rounded-lg border bg-background"
        style={{ height: expanded ? fullHeight : reserved }}
      >
        {html === null ? null : (
          <div style={{ height: fullHeight }}>
            <FeedPageFrame
              html={html}
              title={title}
              onHeight={setContentHeight}
              onOpenLink={onOpenLink}
            />
          </div>
        )}
        {cut && !expanded ? (
          // Laid over the page, since a row that appears once the page loads would move the feed.
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center bg-linear-to-t from-background from-30% to-transparent pt-10 pb-2 *:pointer-events-auto">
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
