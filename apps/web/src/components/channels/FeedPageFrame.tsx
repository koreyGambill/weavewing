import { artifactHtmlDocument } from "@weave/contracts";
import { FEED_PAGE_BODY_CSS, htmlRenderStylesheet } from "@weave/shared/htmlRender";
import { FEED_PAGE_SANDBOX } from "@weave/shared/weavewingOutbound";
import DOMPurify from "dompurify";
import { useEffect, useRef, useState } from "react";

import { useHtmlRenderTheme } from "../../hooks/useHtmlRenderTheme";
import { htmlRenderFontFace } from "../../lib/htmlRenderFont";
import { observeResize } from "../../lib/observeResize";
import { documentMarkupPolicy } from "../files/DocumentPages";
import type { FollowEvent } from "./FeedLinkDialog";

/** An unstyled page reads like the message it stands in. A page's own styles come later and win. */
const MESSAGE_PAGE_CSS =
  "html{background:transparent;padding:10px 12px;line-height:1.375}body>:first-child{margin-top:0}body>:last-child{margin-bottom:0}";
const MIN_PAGE_ZOOM = 0.6;
const PAGE_GUTTER = 16;
const LINK_ATTRIBUTE = "data-weave-href";
const XLINK = "http://www.w3.org/1999/xlink";

/**
 * A feed page's markup without anything that runs, submits or loads by itself. A web link keeps its
 * address only as data, so nothing but the app can follow it, and only once the reader agrees.
 */
function feedPageMarkup(source: string): string {
  const markup = DOMPurify.sanitize(source, {
    ...documentMarkupPolicy,
    FORBID_TAGS: documentMarkupPolicy.FORBID_TAGS.filter((tag) => tag !== "a"),
    // Only the loop below may say where a link goes.
    FORBID_ATTR: [LINK_ATTRIBUTE],
  });
  // A parsed document is inert. In the app's own document, media in the markup would load.
  const { body } = new DOMParser().parseFromString(`<body>${markup}`, "text/html");
  for (const link of body.querySelectorAll("a")) {
    const address = link.getAttribute("href") ?? link.getAttributeNS(XLINK, "href") ?? "";
    for (const name of link.getAttributeNames()) {
      if (!/^(?:class|style|id|title|aria-.*)$/.test(name)) link.removeAttribute(name);
    }
    if (!/^https?:\/\//i.test(address)) continue;
    link.setAttribute(LINK_ATTRIBUTE, address);
    link.setAttribute("role", "link");
    link.setAttribute("tabindex", "0");
  }
  for (const media of body.querySelectorAll("img, image, video, audio, source, track")) {
    const address = media.getAttribute("src") ?? media.getAttribute("href") ?? "";
    if (!/^data:image\//i.test(address)) media.remove();
    media.removeAttribute("srcset");
  }
  return body.innerHTML;
}

/** Follows the page from outside, since it runs no script of its own. */
function watchPage(
  frame: HTMLIFrameElement,
  onHeight: (height: number) => void,
  onOpenLink: (url: string, event: FollowEvent) => void,
) {
  const page = frame.contentDocument;
  if (!page) return () => undefined;
  const root = page.documentElement;
  const measure = () => {
    // A page drawn for more room shrinks to fit, since a cut-off figure would read as a whole one.
    root.style.zoom = "1";
    const overflows = root.scrollWidth > root.clientWidth;
    const fit = root.clientWidth / (root.scrollWidth + PAGE_GUTTER);
    root.style.zoom = overflows ? String(Math.max(MIN_PAGE_ZOOM, fit)) : "1";
    onHeight(
      Math.ceil(
        root.scrollHeight > root.clientHeight
          ? root.scrollHeight
          : root.getBoundingClientRect().height,
      ),
    );
  };
  const openLink = (event: MouseEvent | KeyboardEvent) => {
    const address = (event.target as Element | null)
      ?.closest?.(`[${LINK_ATTRIBUTE}]`)
      ?.getAttribute(LINK_ATTRIBUTE);
    if (!event.isTrusted || !address) return;
    event.preventDefault();
    onOpenLink(address, event);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter") {
      openLink(event);
      return;
    }
    // The focused frame takes the app's shortcuts, so it hands them back.
    if (!event.metaKey && !event.ctrlKey) return;
    const { key, code, metaKey, ctrlKey, shiftKey, altKey, repeat } = event;
    const forwarded = new KeyboardEvent("keydown", {
      key,
      code,
      metaKey,
      ctrlKey,
      shiftKey,
      altKey,
      repeat,
      bubbles: true,
      cancelable: true,
    });
    if (!frame.dispatchEvent(forwarded)) event.preventDefault();
  };
  const openMiddle = (event: MouseEvent) => {
    if (event.button === 1) openLink(event);
  };
  page.addEventListener("click", openLink);
  page.addEventListener("auxclick", openMiddle);
  page.addEventListener("keydown", onKeyDown);
  const stop = observeResize(root, measure);
  measure();
  return () => {
    stop();
    page.removeEventListener("click", openLink);
    page.removeEventListener("auxclick", openMiddle);
    page.removeEventListener("keydown", onKeyDown);
  };
}

/** Shows a feed page's HTML in a frame that can run no script and load nothing. */
export function FeedPageFrame({
  html,
  title,
  onHeight,
  onOpenLink,
}: {
  html: string;
  title: string;
  onHeight: (height: number) => void;
  onOpenLink: (url: string, event: FollowEvent) => void;
}) {
  const theme = useHtmlRenderTheme();
  const [fontFace, setFontFace] = useState<string | null>(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- reads the bundled font file once the frame needs it
  useEffect(() => {
    let current = true;
    void htmlRenderFontFace().then((css) => {
      if (current) setFontFace(css);
    });
    return () => {
      current = false;
    };
  }, []);
  const stopWatching = useRef<(() => void) | null>(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- stops following the frame's document when it goes
  useEffect(() => () => stopWatching.current?.(), []);
  if (fontFace === null) return null;
  return (
    <iframe
      title={title}
      srcDoc={artifactHtmlDocument(feedPageMarkup(html), theme.appearance, {
        stylesheet: `${fontFace}${htmlRenderStylesheet(theme)}${FEED_PAGE_BODY_CSS}${MESSAGE_PAGE_CSS}`,
      })}
      sandbox={FEED_PAGE_SANDBOX}
      // A frame with another colour scheme than its page is painted opaque.
      style={{ colorScheme: theme.appearance }}
      className="block size-full border-0"
      onLoad={(event) => {
        stopWatching.current?.();
        stopWatching.current = watchPage(event.currentTarget, onHeight, onOpenLink);
      }}
    />
  );
}
