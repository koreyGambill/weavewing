import { DownloadIcon, ExternalLinkIcon } from "lucide-react";
import { createContext, use, useState } from "react";
import { parseFeedDestination, type FeedDestination } from "@weave/shared/feedLinkDestination";

import { FeedLinkDialog, openFeedLink } from "../channels/FeedLinkDialog";
import { resolveExternalWebLinkHost } from "../chat/externalLinkContextMenu";
import { Button } from "../ui/button";
import { resolveProtocolRelativeMediaUrl } from "./mediaContent";

/** True under content a stranger wrote, such as a Feed post: web links then ask before opening. */
export const UntrustedMediaContext = createContext(false);

export function OpenMediaLink(props: {
  readonly originalUrl?: string | undefined;
  readonly src?: string | null | undefined;
  readonly fileName?: string | undefined;
  readonly className?: string | undefined;
}) {
  const untrusted = use(UntrustedMediaContext);
  const [prompt, setPrompt] = useState<FeedDestination | null>(null);
  const originalUrl =
    resolveExternalWebLinkHost(props.originalUrl) !== null ? props.originalUrl : undefined;
  const source = originalUrl ?? props.src;
  if (!source) return null;
  const url = resolveProtocolRelativeMediaUrl(source);
  let isBlob = false;
  try {
    const protocol = new URL(url).protocol;
    if (protocol !== "http:" && protocol !== "https:" && protocol !== "blob:") return null;
    isBlob = protocol === "blob:";
  } catch {
    return null;
  }
  const label = originalUrl ? "Open original" : isBlob ? "Download video" : "Open in browser";
  if (untrusted && !isBlob) {
    const destination = parseFeedDestination(url);
    if (!destination) return null;
    // A button with no href: no click, modifier, middle click or drag can open it unasked.
    return (
      <>
        <Button
          size="sm"
          variant="secondary"
          className={props.className}
          onClick={() => setPrompt(destination)}
          onMouseDown={(event) => {
            if (event.button === 1) event.preventDefault();
          }}
          onAuxClick={(event) => {
            if (event.button !== 1) return;
            event.preventDefault();
            setPrompt(destination);
          }}
        >
          <ExternalLinkIcon />
          {label}
        </Button>
        {prompt ? (
          <FeedLinkDialog destination={prompt} close={() => setPrompt(null)} open={openFeedLink} />
        ) : null}
      </>
    );
  }
  return (
    <Button
      size="sm"
      variant="secondary"
      className={props.className}
      render={
        <a
          href={url}
          target={isBlob ? undefined : "_blank"}
          download={isBlob ? props.fileName || true : undefined}
          rel="noopener noreferrer"
        />
      }
    >
      {isBlob ? <DownloadIcon /> : <ExternalLinkIcon />}
      {label}
    </Button>
  );
}
