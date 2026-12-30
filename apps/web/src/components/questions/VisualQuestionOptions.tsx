import {
  type DesignOptionView,
  designOptions,
  designToggledPick,
} from "@weave/client-runtime/design-groups";
import type { ScopedThreadRef, ThreadQuestion } from "@weave/contracts";
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, Maximize2Icon } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type MouseEvent, type RefObject } from "react";

import { useHtmlRenderTheme } from "~/hooks/useHtmlRenderTheme";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { HtmlRenderFrame } from "../chat/HtmlRenderFrame";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { useOptionTextClick } from "./optionClicks";
import type { QuestionOptionsSlot } from "./ThreadQuestionCard";

// A mock reports its own height once loaded; this is what it takes until then.
const MOCK_INITIAL_HEIGHT = 360;
// Expanded, a mock lays out at least this wide and scales to fill the dialog, so it reads as its
// tile does, only larger, instead of reflowing into a thin strip; a tall one shrinks to fit.
const EXPANDED_MOCK_LAYOUT_WIDTH = 360;
const LEGACY_TILE_HEIGHT = 144;
const TILE_MOCK_MAX_HEIGHT = 320;
const MIN_TILE_HEIGHT_SCALE = 0.6;

/** A mock's height laid out, and the width its page reports drawing at. */
interface MockSize {
  readonly height?: number;
  readonly width?: number;
}

/**
 * A mock that fits its tile shows at true size, so the reader can judge what it draws; one drawn
 * wider than the tile lays out at its own width and shrinks to fit, never clipping a side.
 */
function tileMockLayout(tileWidth: number, size: MockSize | undefined) {
  // The frame reports whole CSS pixels, while ResizeObserver gives the tile's fractional width.
  const width =
    size?.width !== undefined && size.width > Math.ceil(tileWidth) ? size.width : tileWidth;
  const widthScale = tileWidth > 0 ? tileWidth / width : 1;
  const measured = size?.width !== undefined && size.height !== undefined;
  const naturalHeight = size?.height ?? 0;
  const height = naturalHeight * widthScale;
  const fitScale =
    measured && height > TILE_MOCK_MAX_HEIGHT ? TILE_MOCK_MAX_HEIGHT / naturalHeight : widthScale;
  const scale = Math.max(fitScale, Math.min(widthScale, MIN_TILE_HEIGHT_SCALE));
  return {
    width,
    scale,
    height: Math.min(measured ? TILE_MOCK_MAX_HEIGHT : LEGACY_TILE_HEIGHT, height),
    measured,
    fade: scale > fitScale,
  };
}

/** The quiet note on a picture that is not at true size, or null when it is. */
function mockScaleNote(scale: number) {
  const percent = Math.round(scale * 100);
  return percent === 100 ? null : `Shown at ${percent}%`;
}
const EXPANDED_MOCK_MAX_VIEWPORT_SHARE = 0.65;

/**
 * A visual question's options as picture tiles: each option's mock with its title and one line
 * under it. A click on the picture opens the mocks large, one at a time; a click on the part under
 * it picks the option. Cost and reasoning sit folded under the tiles.
 */
export function VisualQuestionOptions({
  question,
  threadRef,
  chosenOptionIds,
  disabled,
  onChoose,
}: QuestionOptionsSlot & {
  readonly question: ThreadQuestion;
  readonly threadRef: ScopedThreadRef;
}) {
  const options = designOptions(question);
  const [expanded, setExpanded] = useState<number | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const { variables } = useHtmlRenderTheme();
  // Tiles share one column width; every tile's picture is as tall as the tallest mock shown.
  const [tileWidth, setTileWidth] = useState(0);
  const [mockSizes, setMockSizes] = useState<Readonly<Record<string, MockSize>>>({});
  const reportMockSize = (optionId: string, size: MockSize) =>
    setMockSizes((sizes) => {
      const previous = sizes[optionId];
      const next = { ...previous, ...size };
      return previous?.height === next.height && previous?.width === next.width
        ? sizes
        : { ...sizes, [optionId]: next };
    });
  const layouts = options.map((option) => tileMockLayout(tileWidth, mockSizes[option.id]));
  const tallestMock = Math.max(0, ...layouts.map((layout) => layout.height));
  const measured = layouts.some((layout) => layout.measured);
  const pictureHeight =
    tileWidth > 0 && tallestMock > 0 ? tallestMock + Number(measured) : LEGACY_TILE_HEIGHT;
  const pick = (optionId: string) =>
    onChoose(designToggledPick(chosenOptionIds, optionId, question.multiSelect));
  const endedSelection = useOptionTextClick(chosenOptionIds, onChoose);
  const reasoned = options.filter((option) => option.cost !== null || option.why !== null);
  return (
    <div className="min-w-0 space-y-2">
      <div
        role={question.multiSelect ? "group" : "radiogroup"}
        aria-label={question.prompt}
        className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-2"
      >
        {options.map((option, index) => (
          <VisualOptionTile
            key={option.id}
            option={option}
            threadRef={threadRef}
            multiSelect={question.multiSelect}
            picked={chosenOptionIds.includes(option.id)}
            disabled={disabled}
            onPick={(click) => {
              if (click === undefined || !endedSelection(click)) pick(option.id);
            }}
            onExpand={(button) => {
              opener.current = button;
              setExpanded(index);
            }}
            pageBackground={variables["--background"]}
            layout={layouts[index]!}
            pictureHeight={pictureHeight}
            onPictureWidth={setTileWidth}
            onMockSize={(size) => reportMockSize(option.id, size)}
          />
        ))}
      </div>
      {reasoned.length > 0 ? (
        <Collapsible>
          <CollapsibleTrigger className="group/reasons flex items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
            <ChevronDownIcon
              aria-hidden
              className="size-3.5 -rotate-90 transition-transform duration-150 group-data-panel-open/reasons:rotate-0 motion-reduce:transition-none"
            />
            Cost and reasoning
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 pt-1.5 text-xs">
              {reasoned.map((option) => (
                <div key={option.id} className="contents">
                  <dt className="font-medium">{option.title}</dt>
                  <dd className="min-w-0 space-y-0.5 text-muted-foreground wrap-break-word">
                    {option.cost !== null ? <p>Cost: {option.cost}</p> : null}
                    {option.why !== null ? <p>Why: {option.why}</p> : null}
                  </dd>
                </div>
              ))}
            </dl>
          </CollapsiblePanel>
        </Collapsible>
      ) : null}
      {expanded !== null ? (
        <VisualOptionDialog
          question={question}
          options={options}
          threadRef={threadRef}
          index={expanded}
          onIndex={setExpanded}
          chosenOptionIds={chosenOptionIds}
          disabled={disabled}
          onPick={pick}
          opener={opener}
          onClose={() => setExpanded(null)}
        />
      ) : null}
    </div>
  );
}

function OptionMock({
  option,
  threadRef,
  showFullscreenButton = true,
  onContentWidth,
  onLoadState,
}: {
  readonly option: DesignOptionView;
  readonly threadRef: ScopedThreadRef;
  readonly showFullscreenButton?: boolean;
  readonly onContentWidth?: (width: number) => void;
  readonly onLoadState?: (state: "loaded" | "failed") => void;
}) {
  return option.mockAttachmentId === null ? (
    <p className="flex size-full min-h-24 items-center justify-center text-xs text-muted-foreground">
      No picture
    </p>
  ) : (
    <HtmlRenderFrame
      key={option.mockAttachmentId}
      environmentId={threadRef.environmentId}
      threadRef={threadRef}
      showFullscreenButton={showFullscreenButton}
      onContentWidth={onContentWidth}
      onLoadState={onLoadState}
      htmlRender={{
        attachmentId: option.mockAttachmentId,
        title: `Mock: ${option.title}`,
        height: MOCK_INITIAL_HEIGHT,
      }}
    />
  );
}

function OptionLabels({ option }: { readonly option: DesignOptionView }) {
  return (
    <>
      {option.recommended ? (
        <Badge variant="info-outline" size="sm">
          Recommended
        </Badge>
      ) : null}
      {option.marks.map((mark) => (
        <Badge key={mark} variant="outline" size="sm">
          {mark}
        </Badge>
      ))}
    </>
  );
}

/** One option as two controls: its picture opens it large, and the part under it picks it. */
function VisualOptionTile({
  option,
  threadRef,
  multiSelect,
  picked,
  disabled,
  onPick,
  onExpand,
  pageBackground,
  layout,
  pictureHeight,
  onPictureWidth,
  onMockSize,
}: {
  readonly option: DesignOptionView;
  readonly threadRef: ScopedThreadRef;
  readonly multiSelect: boolean;
  readonly picked: boolean;
  readonly disabled: boolean;
  /** Takes the click on the option's text; absent for the keyboard. */
  readonly onPick: (click?: MouseEvent<HTMLElement>) => void;
  readonly onExpand: (button: HTMLButtonElement) => void;
  /** The mock page's own background, so one shorter than its row ends without a band. */
  readonly pageBackground: string | undefined;
  readonly layout: ReturnType<typeof tileMockLayout>;
  readonly pictureHeight: number;
  readonly onPictureWidth: (width: number) => void;
  readonly onMockSize: (size: MockSize) => void;
}) {
  const observePicture = (box: HTMLSpanElement) => {
    onPictureWidth(box.clientWidth);
    return observeResize(box, ([entry]) => {
      if (entry) onPictureWidth(entry.contentRect.width);
    });
  };
  const observeMock = (box: HTMLSpanElement) => {
    onMockSize({ height: box.offsetHeight });
    return observeResize(box, ([entry]) => {
      if (entry) onMockSize({ height: entry.contentRect.height });
    });
  };
  const scaleNote = mockScaleNote(layout.scale);
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col overflow-hidden rounded-lg border bg-background",
        picked ? "border-primary ring-2 ring-primary" : "border-border",
      )}
    >
      <div className="relative shrink-0">
        <span
          ref={observePicture}
          inert
          aria-hidden
          data-testid="tile-picture"
          className="pointer-events-none relative block overflow-hidden border-b border-border"
          style={{ height: pictureHeight, backgroundColor: pageBackground }}
        >
          {option.mockAttachmentId === null ? (
            <OptionMock option={option} threadRef={threadRef} />
          ) : (
            <span
              className="block overflow-hidden"
              style={{
                maxHeight: layout.measured ? undefined : LEGACY_TILE_HEIGHT - 1,
                maskImage: layout.fade
                  ? "linear-gradient(to bottom, black calc(100% - 32px), transparent)"
                  : undefined,
                height: layout.fade ? TILE_MOCK_MAX_HEIGHT : undefined,
              }}
            >
              <span
                ref={observeMock}
                className="block origin-top-left"
                style={
                  layout.scale === 1
                    ? undefined
                    : { width: layout.width, transform: `scale(${layout.scale})` }
                }
              >
                <OptionMock
                  option={option}
                  threadRef={threadRef}
                  showFullscreenButton={false}
                  onContentWidth={(width) => onMockSize({ width })}
                />
              </span>
            </span>
          )}
          {scaleNote !== null ? (
            <span className="absolute end-1 bottom-1 rounded-sm bg-background/80 px-1 text-3xs text-muted-foreground">
              {scaleNote}
            </span>
          ) : null}
        </span>
        {option.mockAttachmentId !== null ? (
          // Over the page's frame rather than around it, so the frame never takes the pointer.
          <button
            type="button"
            aria-label={`Expand ${option.title}`}
            onClick={(event) => onExpand(event.currentTarget)}
            className="group/expand absolute inset-0 cursor-zoom-in outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            {/* Plain :hover, because Tailwind's hover never applies where the browser reports a
                device without hover; there, and with any touch screen, the symbol always shows. Opaque and unfaded, so it does
                not depend on blending with the frame under it. */}
            <span
              aria-hidden
              data-testid="expand-symbol"
              className="invisible absolute end-1.5 top-1.5 inline-flex size-6 items-center justify-center rounded-full border border-border bg-popover text-popover-foreground group-[:hover]/expand:visible group-focus-visible/expand:visible [@media(hover:none)]:visible any-pointer-coarse:visible"
            >
              <Maximize2Icon className="size-3.5" />
            </span>
          </button>
        ) : null}
      </div>
      {/* Not a button: browsers let no text in one be selected, and this text can be quoted. */}
      <div
        role={multiSelect ? "checkbox" : "radio"}
        aria-checked={picked}
        aria-label={option.title}
        aria-disabled={disabled}
        tabIndex={disabled ? -1 : 0}
        onClick={disabled ? undefined : onPick}
        onKeyDown={(event) => {
          if (disabled || (event.key !== "Enter" && event.key !== " ")) return;
          event.preventDefault();
          if (!event.repeat) onPick();
        }}
        className={cn(
          "flex min-w-0 flex-1 flex-col text-start outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          !disabled && "cursor-pointer [&:hover]:bg-foreground/10",
        )}
      >
        <span className="block min-w-0 space-y-0.5 px-2.5 pt-2 pb-2.5">
          <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm font-medium">
            <span
              aria-hidden
              className={cn(
                "inline-flex size-3.5 shrink-0 items-center justify-center border-2",
                multiSelect ? "rounded-xs" : "rounded-full",
                picked ? "border-primary" : "border-muted-foreground",
              )}
            >
              {picked ? (
                <span
                  className={cn("size-1.5 bg-primary", multiSelect ? "rounded-xs" : "rounded-full")}
                />
              ) : null}
            </span>
            <span className="min-w-0 wrap-break-word">{option.title}</span>
            <OptionLabels option={option} />
          </span>
          {option.what ? (
            <span className="block text-xs text-muted-foreground wrap-break-word">
              {option.what}
            </span>
          ) : null}
        </span>
      </div>
    </div>
  );
}

/** An option's mock scaled up to the dialog's width, no taller than most of the screen. */
function ExpandedOptionMock({
  option,
  threadRef,
}: {
  readonly option: DesignOptionView;
  readonly threadRef: ScopedThreadRef;
}) {
  const [available, setAvailable] = useState(0);
  const [natural, setNatural] = useState(0);
  const [contentWidth, setContentWidth] = useState(0);
  const [loadState, setLoadState] = useState<"loading" | "loaded" | "failed">(
    option.mockAttachmentId === null ? "loaded" : "loading",
  );
  const layoutWidth = Math.max(EXPANDED_MOCK_LAYOUT_WIDTH, contentWidth);
  const observeAvailable = (box: HTMLDivElement) => {
    setAvailable(box.clientWidth);
    return observeResize(box, ([entry]) => {
      if (entry) setAvailable(entry.contentRect.width);
    });
  };
  const observeNatural = (box: HTMLDivElement) => {
    setNatural(box.offsetHeight);
    return observeResize(box, ([entry]) => {
      if (entry) setNatural(entry.contentRect.height);
    });
  };
  const maxHeight = window.innerHeight * EXPANDED_MOCK_MAX_VIEWPORT_SHARE;
  const scale =
    available > 0 && natural > 0 ? Math.min(available / layoutWidth, maxHeight / natural) : 1;
  const scaleNote = available > 0 && natural > 0 ? mockScaleNote(scale) : null;
  return (
    <div>
      <div
        ref={observeAvailable}
        role="img"
        aria-label={`Mock: ${option.title}`}
        data-testid="expanded-mock"
        className="overflow-hidden rounded-md border border-border"
        style={natural > 0 ? { height: natural * scale } : undefined}
      >
        <div
          ref={observeNatural}
          // Focus inside the page would keep Escape and the arrow keys from the dialog.
          inert
          className="origin-top-left"
          style={{
            width: layoutWidth,
            transform: `scale(${scale})`,
            marginInlineStart: Math.max(0, (available - layoutWidth * scale) / 2),
          }}
        >
          <OptionMock
            option={option}
            threadRef={threadRef}
            showFullscreenButton={false}
            onContentWidth={setContentWidth}
            onLoadState={setLoadState}
          />
        </div>
      </div>
      {/* The page is inert, so what it says about loading reaches a screen reader only from here. */}
      <p role="status" className="sr-only">
        {loadState === "loading"
          ? "Loading the picture"
          : loadState === "failed"
            ? "The picture could not be loaded"
            : ""}
      </p>
      {scaleNote !== null ? (
        <p className="mt-1 text-end text-xs text-muted-foreground">{scaleNote}</p>
      ) : null}
    </div>
  );
}

/** One option's mock large, stepping through the question's options with buttons or arrow keys. */
function VisualOptionDialog({
  question,
  options,
  threadRef,
  index,
  onIndex,
  chosenOptionIds,
  disabled,
  onPick,
  opener,
  onClose,
}: {
  readonly question: ThreadQuestion;
  readonly options: ReadonlyArray<DesignOptionView>;
  readonly threadRef: ScopedThreadRef;
  readonly index: number;
  readonly onIndex: (index: number) => void;
  readonly chosenOptionIds: ReadonlyArray<string>;
  readonly disabled: boolean;
  readonly onPick: (optionId: string) => void;
  /** The picture button that opened this; Safari never focuses a clicked button, so it is named. */
  readonly opener: RefObject<HTMLButtonElement | null>;
  readonly onClose: () => void;
}) {
  const current = Math.min(Math.max(0, index), options.length - 1);
  const option = options[current];
  if (option === undefined) return null;
  const previous = current > 0 ? current - 1 : null;
  const next = current < options.length - 1 ? current + 1 : null;
  const picked = chosenOptionIds.includes(option.id);
  const step = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft" && previous !== null) onIndex(previous);
    else if (event.key === "ArrowRight" && next !== null) onIndex(next);
    else return;
    event.preventDefault();
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-4xl" onKeyDown={step} finalFocus={opener}>
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle>{option.title}</DialogTitle>
            <OptionLabels option={option} />
          </div>
          <DialogDescription>
            {question.id} · Option {current + 1} of {options.length}
            {option.what ? ` · ${option.what}` : ""}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <ExpandedOptionMock key={option.id} option={option} threadRef={threadRef} />
          {option.cost !== null || option.why !== null ? (
            <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
              {option.cost !== null ? (
                <>
                  <dt className="text-muted-foreground">Cost</dt>
                  <dd className="min-w-0 wrap-break-word">{option.cost}</dd>
                </>
              ) : null}
              {option.why !== null ? (
                <>
                  <dt className="text-muted-foreground">Why</dt>
                  <dd className="min-w-0 wrap-break-word">{option.why}</dd>
                </>
              ) : null}
            </dl>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <div className="flex gap-2 sm:me-auto">
            <Button
              variant="outline"
              aria-label="Previous option"
              disabled={previous === null}
              onClick={() => previous !== null && onIndex(previous)}
            >
              <ChevronLeftIcon />
              Previous
            </Button>
            <Button
              variant="outline"
              aria-label="Next option"
              disabled={next === null}
              onClick={() => next !== null && onIndex(next)}
            >
              Next
              <ChevronRightIcon />
            </Button>
          </div>
          <Button
            variant={picked ? "secondary" : "default"}
            aria-pressed={picked}
            disabled={disabled}
            onClick={() => onPick(option.id)}
          >
            {picked ? "Selected" : "Select this"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
