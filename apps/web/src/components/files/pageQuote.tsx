import {
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  type CitedHtmlPage,
  type ScopedThreadRef,
} from "@weave/contracts";
import { htmlPageCitationSource } from "@weave/shared/assistantCitations";
import { type HtmlRenderBox, stripHtmlRenderAnswerText } from "@weave/shared/htmlRender";
import { QuoteIcon } from "lucide-react";
import { use, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { ComposerThreadTarget } from "../../composerDraftStore";
import { PageAnswerComposerInView } from "../chat/pageAnswerComposer";
import { useQuoteIntoThread } from "../chat/quoteIntoThread";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

/** A selection has to stand still this long before the button shows. */
const SETTLE_MS = 150;
/**
 * How long the button must be in sight, and unpressed, before a press on it counts: a page chooses
 * when and where a selection is reported, so it could put the button under a click meant for
 * something else.
 */
const PAGE_QUOTE_ARM_MS = 500;

export interface PageSelection {
  readonly text: string;
  /** In the page's own pixels, with the width the page takes itself to have. */
  readonly box: HtmlRenderBox;
  readonly width: number;
}

interface Offer {
  readonly text: string;
  readonly frame: HTMLIFrameElement;
  readonly box: HtmlRenderBox;
}

/**
 * Offers to quote what the user selected in an agent's HTML page. The page only says what is
 * selected; the button is the app's own, outside the page, shows the text it would quote, and is
 * the only way the text reaches the message box. Report a selection only after real input in the
 * page, and null when it is gone.
 */
export function usePageQuote({
  threadRef,
  draftTarget,
  page,
}: {
  readonly threadRef: ScopedThreadRef | undefined;
  readonly draftTarget?: ComposerThreadTarget | undefined;
  readonly page: CitedHtmlPage | undefined;
}) {
  const quote = useQuoteIntoThread(threadRef ?? null, draftTarget ?? threadRef ?? null);
  const composerInView = use(PageAnswerComposerInView);
  const [offer, setOffer] = useState<Offer | null>(null);
  const pending = useRef<{ readonly text: string; readonly timer: number } | null>(null);
  const cancel = () => {
    if (pending.current !== null) window.clearTimeout(pending.current.timer);
    pending.current = null;
  };
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- drops a selection still settling when its page goes
  useEffect(
    () => () => {
      if (pending.current !== null) window.clearTimeout(pending.current.timer);
    },
    [],
  );
  const close = () => {
    cancel();
    setOffer(null);
  };
  const onSelection = (frame: HTMLIFrameElement, selection: PageSelection | null) => {
    // Shown for this text already: it stays where it is, wherever the page now says the text is.
    if (selection !== null && (offer?.text ?? pending.current?.text) === selection.text) return;
    close();
    if (selection === null || threadRef === undefined || page === undefined) return;
    const { text, width } = selection;
    const timer = window.setTimeout(() => {
      pending.current = null;
      const bounds = frame.getBoundingClientRect();
      const scale = bounds.width / width;
      const within = (value: number, low: number, high: number) =>
        Math.min(Math.max(value, low), Math.max(low, high));
      const x = (value: number) =>
        within(bounds.left + value * scale, bounds.left, Math.min(bounds.right, innerWidth));
      const y = (value: number) =>
        within(
          bounds.top + value * scale,
          Math.max(bounds.top, 0),
          Math.min(bounds.bottom, innerHeight),
        );
      const { left, top, right, bottom } = selection.box;
      setOffer({
        text,
        frame,
        box: { left: x(left), top: y(top), right: x(right), bottom: y(bottom) },
      });
    }, SETTLE_MS);
    pending.current = { text, timer };
  };
  const cite = (text: string) => {
    if (threadRef === undefined || page === undefined) return;
    const { environmentId, threadId } = threadRef;
    const added = quote({
      version: 1,
      environmentId,
      threadId,
      messageId: htmlPageCitationSource(page),
      text,
      start: 0,
      end: text.length,
      prefix: "",
      suffix: "",
    });
    close();
    if (!added || composerInView) return;
    toastManager.add({
      id: `quote:${environmentId}:${threadId}`,
      type: "success",
      title: "Quoted in your message",
      description: "It goes with your next message.",
    });
  };
  return {
    onSelection,
    quoteButton:
      offer === null ? null : (
        <PageQuoteButton
          key={offer.text}
          offer={offer}
          onCite={() => cite(offer.text)}
          onClose={close}
        />
      ),
  };
}

const GAP = 6;
/** Fine enough that nothing the user could press fits between two probes. */
const PROBE_STEP = 8;

/**
 * Where the button lies on the page and nothing else: over the selection, else under it, else
 * wherever in the page is room. Null when there is none, as beside the message box, which covers
 * the page.
 */
function placeOverPage(
  { frame, box }: Offer,
  { width, height }: { readonly width: number; readonly height: number },
): { readonly x: number; readonly y: number } | null {
  const page = frame.getBoundingClientRect();
  const x = Math.max(page.left, Math.min(box.left, page.right - width));
  const free = (y: number) => {
    for (let down = 0; down <= height + PROBE_STEP; down += PROBE_STEP)
      for (let across = 0; across <= width + PROBE_STEP; across += PROBE_STEP) {
        const point = [x + Math.min(across, width - 1), y + Math.min(down, height - 1)] as const;
        if (document.elementFromPoint(...point) !== frame) return false;
      }
    return true;
  };
  const wanted = [box.top - GAP - height, box.bottom + GAP];
  for (let y = page.top; y + height <= page.bottom; y += PROBE_STEP) wanted.push(y);
  const y = wanted.find(free);
  return y === undefined ? null : { x, y };
}

/** Text up to this long shows whole; a longer one shows this much of its start and of its end. */
const PREVIEW_CHARS = 48;

/** The text a click would quote. What does not fit is counted, so a page cannot hide it. */
function PagePreview({ text }: { readonly text: string }) {
  const characters = [...text];
  const line = "px-1.5 text-xs wrap-anywhere";
  if (characters.length <= PREVIEW_CHARS)
    return (
      <p className={`${line} pt-1 text-muted-foreground`} dir="auto">
        {text}
      </p>
    );
  return (
    <>
      <p className={`${line} pt-1 font-medium`}>
        From this page · {characters.length.toLocaleString("en-US")} characters
      </p>
      <p className={`${line} text-muted-foreground`} dir="auto">
        {characters.slice(0, PREVIEW_CHARS).join("")}…
      </p>
      <p className={`${line} text-muted-foreground`} dir="auto">
        …{characters.slice(-PREVIEW_CHARS).join("")}
      </p>
    </>
  );
}

function PageQuoteButton({
  offer,
  onCite,
  onClose,
}: {
  readonly offer: Offer;
  readonly onCite: () => void;
  readonly onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const restingSince = useRef(Number.POSITIVE_INFINITY);
  // Whether the press that a click ends began once the button took any; null without a press.
  const pressCounts = useRef<boolean | null>(null);
  const rested = () => performance.now() - restingSince.current >= PAGE_QUOTE_ARM_MS;
  const press = () => {
    pressCounts.current = rested();
    if (!pressCounts.current) restingSince.current = performance.now();
  };
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- measures the button and places it before paint
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    // Hidden while it looks for a place, and for good when the page has none to spare.
    element.style.visibility = "hidden";
    // A dialog can be the origin of fixed positions, so the button moves from where zero puts it.
    element.style.left = "0px";
    element.style.top = "0px";
    const { left, top, width, height } = element.getBoundingClientRect();
    const place = placeOverPage(offer, { width, height });
    if (place === null) return;
    element.style.left = `${place.x - left}px`;
    element.style.top = `${place.y - top}px`;
    element.style.visibility = "visible";
    restingSince.current = performance.now();
  }, [offer]);
  const close = useEffectEvent(onClose);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- closes the button on a press elsewhere, Escape, or a move of the page under it
  useEffect(() => {
    const onEvent = (event: Event) => {
      if (event.target instanceof Node && ref.current?.contains(event.target)) return;
      if (event instanceof KeyboardEvent && event.key !== "Escape") return;
      close();
    };
    const events = ["pointerdown", "keydown", "scroll", "resize"] as const;
    for (const name of events) window.addEventListener(name, onEvent, true);
    return () => {
      for (const name of events) window.removeEventListener(name, onEvent, true);
    };
  }, []);
  const tooLong = offer.text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH;
  return createPortal(
    <div
      ref={ref}
      role="group"
      aria-label="Selected page text"
      className="fixed top-0 left-0 z-50 flex w-max max-w-56 flex-col gap-0.5 rounded-lg border border-primary/45 bg-popover bg-linear-to-b from-primary/15 to-primary/15 p-0.5 shadow-lg"
      onPointerDownCapture={press}
      onPointerDown={(event) => event.preventDefault()}
      onKeyDownCapture={press}
    >
      <PagePreview text={offer.text} />
      <Button
        type="button"
        size="xs"
        variant="ghost"
        disabled={tooLong}
        aria-label={tooLong ? "Selection is too long to cite" : "Cite page text in composer"}
        onClick={(event) => {
          const counts = pressCounts.current ?? rested();
          pressCounts.current = null;
          if (event.isTrusted && counts) onCite();
        }}
      >
        <QuoteIcon aria-hidden="true" className="size-3.5 text-primary" />
        {tooLong ? "Shorten selection" : "Cite"}
      </Button>
    </div>,
    // A press outside an open dialog would close it, so the button belongs to the dialog.
    offer.frame.closest<HTMLElement>('[role="dialog"]') ?? document.body,
  );
}

/** Reports selections in a page that runs no scripts, read from outside as its sandbox allows. */
export function watchPageSelection(
  frame: HTMLIFrameElement,
  onSelection: (selection: PageSelection | null) => void,
): () => void {
  const page = frame.contentDocument;
  const view = page?.defaultView;
  if (!page || !view) return () => undefined;
  const read = (event: Event) => {
    if (!event.isTrusted) return;
    const selection = page.getSelection();
    const text = selection === null ? "" : stripHtmlRenderAnswerText(selection.toString());
    if (selection === null || selection.isCollapsed || selection.rangeCount === 0 || text === "") {
      onSelection(null);
      return;
    }
    const { left, top, right, bottom } = selection.getRangeAt(0).getBoundingClientRect();
    onSelection({ text, box: { left, top, right, bottom }, width: view.innerWidth });
  };
  const clear = (event: Event) => {
    if (event.isTrusted) onSelection(null);
  };
  // A press on selected text clears it only after its release. The timer is the app's own: a page
  // without scripts runs none.
  const readLater = (event: Event) => void window.setTimeout(() => read(event), 0);
  page.addEventListener("mousedown", clear);
  for (const name of ["mouseup", "touchend", "keyup"]) page.addEventListener(name, readLater);
  return () => {
    page.removeEventListener("mousedown", clear);
    for (const name of ["mouseup", "touchend", "keyup"]) page.removeEventListener(name, readLater);
  };
}
