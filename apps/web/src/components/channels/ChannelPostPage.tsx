import type { ChannelPostPage as Page, EnvironmentId } from "@weave/contracts";
import { HTML_RENDER_COLUMN_WIDTH, htmlRenderFrameHeight } from "@weave/shared/htmlRender";
import { useState } from "react";

import { observeResize } from "../../lib/observeResize";
import { HtmlRenderFrame } from "../chat/HtmlRenderFrame";
import { Button } from "../ui/button";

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
  onOpenLink: (url: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [size, setSize] = useState({ width: HTML_RENDER_COLUMN_WIDTH, height: 0 });
  const htmlRender = { ...page, title };
  const pageHeight = htmlRenderFrameHeight(htmlRender, size.width);
  const reserved = pageHeight < COLLAPSED_HEIGHT ? pageHeight : COLLAPSED_HEIGHT;
  const cut = size.height > reserved + 24;
  const observe = (node: HTMLDivElement) =>
    observeResize(node, ([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      setSize((current) =>
        current.width === width && current.height === height ? current : { width, height },
      );
    });
  return (
    <div className="mt-2">
      <div
        className="relative overflow-hidden rounded-lg border bg-background"
        style={{ height: expanded ? undefined : reserved }}
      >
        <div ref={observe}>
          <HtmlRenderFrame
            environmentId={environmentId}
            htmlRender={htmlRender}
            threadRef={undefined}
            onOpenLink={onOpenLink}
            onLoadState={(state) => {
              if (state === "failed") onFailed();
            }}
          />
        </div>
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
