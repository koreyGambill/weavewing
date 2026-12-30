import { artifactHtmlDocument } from "@weave/contracts";
import DOMPurify from "dompurify";
import { MinusIcon, PlusIcon, RotateCcwIcon } from "lucide-react";
import { FileSurfaceAction } from "./fileSurfaceChrome";
import { use, useEffect, useEffectEvent, useRef, useState } from "react";
import { type TileAppearance, TileAppearanceContext } from "~/hooks/tileAppearance";
import { useRenderedAppearance, useTheme } from "~/hooks/useTheme";
import { observeResize } from "~/lib/observeResize";
import { type PageSelection, watchPageSelection } from "./pageQuote";

const formattedDocumentPolicy = {
  ALLOWED_TAGS: [
    "p",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "div",
    "span",
    "strong",
    "b",
    "em",
    "i",
    "u",
    "s",
    "ul",
    "ol",
    "li",
    "blockquote",
    "pre",
    "code",
    "table",
    "thead",
    "tbody",
    "tr",
    "th",
    "td",
    "caption",
    "figure",
    "figcaption",
    "br",
    "hr",
    "sub",
    "sup",
    "dl",
    "dt",
    "dd",
    "img",
    "ruby",
    "rt",
    "rp",
  ],
  ADD_ATTR: (attribute: string, tag: string) => attribute === "type" && tag === "ol",
  ALLOWED_ATTR: [
    "src",
    "alt",
    "colspan",
    "rowspan",
    "start",
    "reversed",
    "value",
    "data-odf-whitespace",
    "data-odf-normal-weight",
    "data-odf-normal-style",
    "data-rtf-whitespace",
  ],
};

/** HTML, SVG and styles without scripts, links, forms or anything that loads or navigates. */
export const documentMarkupPolicy = {
  USE_PROFILES: { html: true, svg: true, svgFilters: true },
  FORCE_BODY: true,
  ADD_TAGS: ["style"],
  FORBID_TAGS: [
    "a",
    "area",
    "base",
    "link",
    "meta",
    "form",
    "animate",
    "animateMotion",
    "animateTransform",
    "set",
    "discard",
  ],
};

export function sanitizeDocumentHtml(source: string, markup = false): string {
  const fragment = DOMPurify.sanitize(source, {
    ...(markup ? documentMarkupPolicy : formattedDocumentPolicy),
    RETURN_DOM_FRAGMENT: true,
  });
  const imageSource = markup
    ? /^data:image\//i
    : /^data:image\/(png|jpeg|gif|webp);base64,[a-z\d+/\t\n\f\r ]*(?:=[\t\n\f\r ]*){0,2}$/i;
  for (const image of fragment.querySelectorAll("img")) {
    if (!imageSource.test(image.getAttribute("src") ?? "")) image.remove();
    image.removeAttribute("srcset");
  }
  // In the parser's own inert document: moved into the app's, media in the markup would load.
  const container = fragment.ownerDocument.createElement("div");
  container.append(fragment);
  return container.innerHTML;
}

function windowColors() {
  const style = getComputedStyle(document.documentElement);
  return ["background", "foreground", "card", "border"].map((token) =>
    style.getPropertyValue(`--${token}`),
  );
}

const tileColors = ({ canvas, text, surface, border }: TileAppearance["colors"]) => [
  canvas,
  text,
  surface,
  border,
];

export default function DocumentPages(props: {
  readonly html: string;
  readonly name: string;
  readonly output?: boolean;
  readonly markup?: boolean;
  readonly maxHeight?: number;
  readonly details?: string;
  /** Hears what the reader selects in a page with a `maxHeight`, and null once it is gone. */
  readonly onSelection?: (frame: HTMLIFrameElement, selection: PageSelection | null) => void;
}) {
  const onSelection = useEffectEvent((frame: HTMLIFrameElement, selection: PageSelection | null) =>
    props.onSelection?.(frame, selection),
  );
  const { theme, resolvedTheme, themeHalves } = useTheme();
  const appearance = useRenderedAppearance();
  const tile = use(TileAppearanceContext);
  const [colorsOfWindow, setColorsOfWindow] = useState(windowColors);
  const colors = tile ? tileColors(tile.colors) : colorsOfWindow;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Read the host DOM's applied theme tokens so the sandboxed document receives the current palette.
  useEffect(() => {
    // The iframe cannot inherit the host palette across its sandbox boundary.
    // oxlint-disable-next-line react/set-state-in-effect -- Read tokens after useTheme applies the selected palette.
    setColorsOfWindow(windowColors());
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Theme values invalidate the palette read from the host DOM.
  }, [theme, resolvedTheme, themeHalves]);
  const [zoom, setZoom] = useState(1);
  const [outputHeight, setOutputHeight] = useState(0);
  const stopObserving = useRef<(() => void) | null>(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Disconnect the iframe body's resize observer when the document unmounts.
  useEffect(() => () => stopObserving.current?.(), []);
  const { maxHeight } = props;
  const measureOutput = props.output === true && !props.markup;
  const html = sanitizeDocumentHtml(props.html, props.markup);
  const documentCss = `html{background:${colors[0]}}body{color:${colors[1]};font:${15 * zoom}px/1.65 system-ui,sans-serif;box-sizing:border-box;margin:${props.output ? "0" : "20px auto"};padding:${props.output ? "16px" : "32px"};width:${props.output ? "100%" : "calc(100% - 40px)"};max-width:${860 * zoom}px;min-height:${props.output ? "0" : "calc(100vh - 40px)"};display:flow-root;background:${colors[2]};overflow-wrap:anywhere}h1,h2,h3{line-height:1.25}img{max-width:100%;height:auto}table{border-collapse:collapse;min-width:100%;max-width:100%}td,th{border:1px solid ${colors[3]};padding:6px 12px;text-align:left}th{background:${colors[0]}}tr:nth-child(even){background:${colors[0]}}pre,span[data-odf-whitespace],p[data-rtf-whitespace]{white-space:pre-wrap}[data-odf-normal-weight]{font-weight:400}[data-odf-normal-style]{font-style:normal}*{scrollbar-width:thin}${props.output ? "" : "@media(max-width:420px){body{padding:20px;width:calc(100% - 24px);margin:12px auto}}"}`;
  const srcDoc = artifactHtmlDocument(html, appearance, {
    stylesheet: props.markup ? "body{display:flow-root}" : documentCss,
    allowEmbeddedFonts: props.markup === true,
  });
  const frame = (
    <iframe
      title={props.name}
      srcDoc={srcDoc}
      // The parent measures the body of fitted documents. The sandbox and CSP disable scripts.
      sandbox={measureOutput || maxHeight !== undefined ? "allow-same-origin" : ""}
      onLoad={(event) => {
        if (!measureOutput && maxHeight === undefined) return;
        stopObserving.current?.();
        const body = event.currentTarget.contentDocument?.body;
        if (!body) return;
        const measure = () => {
          const bounds = body.getBoundingClientRect();
          const height =
            maxHeight === undefined
              ? bounds.height
              : Math.min(
                  maxHeight,
                  bounds.top +
                    Math.max(bounds.height, body.scrollHeight) +
                    (Number.parseFloat(getComputedStyle(body).marginBottom) || 0),
                );
          setOutputHeight(Math.ceil(height));
        };
        const frame = event.currentTarget;
        // A new theme draws the page anew, without its selection.
        onSelection(frame, null);
        const stopMeasuring = observeResize(body, measure);
        const stopReading = watchPageSelection(frame, (selection) => onSelection(frame, selection));
        stopObserving.current = () => {
          stopMeasuring();
          stopReading();
        };
        measure();
      }}
      style={
        maxHeight !== undefined
          ? { height: maxHeight }
          : measureOutput
            ? { height: outputHeight }
            : undefined
      }
      className={
        maxHeight !== undefined
          ? "absolute inset-x-0 top-0 block w-full border-0"
          : measureOutput
            ? "block w-full border-0"
            : "min-h-0 flex-1 border-0"
      }
    />
  );
  return (
    <>
      {!props.output && !props.markup ? (
        <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-1 border-b border-border/60 px-3 py-1 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1 text-muted-foreground tabular-nums" role="status">
            {props.details}
          </span>
          <FileSurfaceAction
            label="Decrease reading size"
            disabled={zoom <= 0.5}
            onPress={() => setZoom((value) => Math.max(0.5, value - 0.25))}
          >
            <MinusIcon className="size-3.5" />
          </FileSurfaceAction>
          <span className="min-w-10 text-center tabular-nums">{Math.round(zoom * 100)}%</span>
          <FileSurfaceAction
            label="Increase reading size"
            disabled={zoom >= 2}
            onPress={() => setZoom((value) => Math.min(2, value + 0.25))}
          >
            <PlusIcon className="size-3.5" />
          </FileSurfaceAction>
          <FileSurfaceAction
            label="Reset reading size"
            disabled={zoom === 1}
            onPress={() => setZoom(1)}
          >
            <RotateCcwIcon className="size-3.5" />
          </FileSurfaceAction>
        </div>
      ) : null}
      {maxHeight === undefined ? (
        frame
      ) : (
        // Only the clip changes height, so viewport units cannot feed back into measurement.
        <div className="relative overflow-hidden" style={{ height: outputHeight }}>
          {frame}
        </div>
      )}
    </>
  );
}
