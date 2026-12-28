import { sanitize, type Schema } from "hast-util-sanitize";
import { toHtml } from "hast-util-to-html";
import rehypeRaw from "rehype-raw";

/**
 * Every tag that a feed page keeps where a client cleans it itself. Any other goes, and what it
 * holds stays as text. None of these can load, link, submit, run or move by itself.
 */
export const FEED_PAGE_TAGS = [
  "abbr",
  "address",
  "article",
  "aside",
  "b",
  "bdi",
  "bdo",
  "blockquote",
  "br",
  "caption",
  "center",
  "cite",
  "code",
  "col",
  "colgroup",
  "dd",
  "del",
  "details",
  "dfn",
  "div",
  "dl",
  "dt",
  "em",
  "figcaption",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hgroup",
  "hr",
  "i",
  "img",
  "ins",
  "kbd",
  "li",
  "main",
  "mark",
  "ol",
  "p",
  "pre",
  "q",
  "s",
  "samp",
  "section",
  "small",
  "span",
  "strong",
  "style",
  "sub",
  "summary",
  "sup",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "time",
  "tr",
  "u",
  "ul",
  "var",
  "wbr",
] as const;

/** The drawing tags beside them: shapes and text only. */
export const FEED_PAGE_SVG_TAGS = [
  "svg",
  "g",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "text",
  "tspan",
  "defs",
  "linearGradient",
  "radialGradient",
  "stop",
  "clipPath",
] as const;

/** Every attribute that they keep, by its property name. `img` also keeps an embedded `src`. */
export const FEED_PAGE_ATTRIBUTES = [
  "align",
  "alt",
  "ariaHidden",
  "ariaLabel",
  "className",
  "colSpan",
  "dateTime",
  "dir",
  "height",
  "id",
  "lang",
  "open",
  "reversed",
  "role",
  "rowSpan",
  "scope",
  "span",
  "start",
  "style",
  "vAlign",
  "value",
  "width",
] as const;

/** The attributes of drawings. */
export const FEED_PAGE_SVG_ATTRIBUTES = [
  "clipPath",
  "clipRule",
  "cx",
  "cy",
  "d",
  "dominantBaseline",
  "dx",
  "dy",
  "fill",
  "fillOpacity",
  "fillRule",
  "fontFamily",
  "fontSize",
  "fontStyle",
  "fontWeight",
  "fx",
  "fy",
  "gradientTransform",
  "gradientUnits",
  "letterSpacing",
  "offset",
  "opacity",
  "points",
  "preserveAspectRatio",
  "r",
  "rx",
  "ry",
  "stopColor",
  "stopOpacity",
  "stroke",
  "strokeDashArray",
  "strokeDashOffset",
  "strokeLineCap",
  "strokeLineJoin",
  "strokeMiterLimit",
  "strokeOpacity",
  "strokeWidth",
  "textAnchor",
  "transform",
  "viewBox",
  "x",
  "x1",
  "x2",
  "y",
  "y1",
  "y2",
] as const;

/** Tags that go with everything in them, because their content is no text for a reader. */
const DROPPED_WHOLE = [
  "script",
  "template",
  "iframe",
  "object",
  "noembed",
  "noframes",
  "title",
  "math",
  "foreignObject",
  "textarea",
  "select",
];

const EMBEDDED_IMAGE = /^data:image\/(?:png|jpeg|gif|webp|avif|svg\+xml)[;,]/i;

const SCHEMA: Schema = {
  tagNames: [...FEED_PAGE_TAGS, ...FEED_PAGE_SVG_TAGS],
  attributes: {
    "*": [...FEED_PAGE_ATTRIBUTES, ...FEED_PAGE_SVG_ATTRIBUTES],
    img: [["src", EMBEDDED_IMAGE]],
  },
  strip: DROPPED_WHOLE,
  // Ids stay as they are: a drawing names its own gradients by them, and no script reads them.
  clobber: [],
  protocols: {},
  required: {},
  ancestors: {},
  allowComments: false,
  allowDoctypes: false,
};

/** Characters of markup, embedded files not counted, up to which cleaning does not hold up a phone. */
export const FEED_PAGE_MAX_MARKUP = 100_000;
/** The same with embedded files, which never reach the parser. */
const FEED_PAGE_MAX_LENGTH = 8_000_000;
/** Open tags inside each other. The parser's helpers call themselves once per level. */
export const FEED_PAGE_MAX_DEPTH = 200;

interface PageNode {
  type?: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: PageNode[];
  content?: PageNode;
}

/** Tags the parser closes by itself, so they never add a level, and those that hold nothing. */
const NO_LEVEL = new Set(
  "p li dt dd tr td th tbody thead tfoot colgroup option optgroup rt rp br hr img input col wbr meta link base area source track embed param".split(
    " ",
  ),
);

/** How deep the tags stand in each other at most, read in one pass before any parsing. */
function markupDepth(html: string): number {
  const open = new Map<string, number>();
  let depth = 0;
  let deepest = 0;
  for (const [, slash, name = ""] of html.matchAll(/<(\/?)([a-z][^\s/>]*)/gi)) {
    const tag = name.toLowerCase();
    if (NO_LEVEL.has(tag)) continue;
    const count = open.get(tag) ?? 0;
    if (slash === "") {
      open.set(tag, count + 1);
      depth += 1;
      if (depth > deepest) deepest = depth;
    } else if (count > 0) {
      open.set(tag, count - 1);
      depth -= 1;
    }
  }
  return deepest;
}

const EMBEDDED_FILE = /(data:[a-z]+\/[a-z0-9.+-]+;base64,)([a-z0-9+/=]{64,})/gi;
const KEPT_FILE = /weave-file-(\d+)/g;

/**
 * CSS without any address. Escapes are read first, so a name such as `url` cannot hide behind one;
 * after that a function or rule exists only where its name is spelled out. Embedded images and
 * fonts stay, and so does a drawing's `url(#name)`, which points into the page.
 */
export function cssWithoutAddresses(css: string): string {
  return (
    css
      .replace(
        /\\(?:([0-9a-f]{1,6})\s?|([\s\S]|$))/gi,
        (_all, hex: string | undefined, sign: string | undefined) => {
          const code = hex === undefined ? 0 : Number.parseInt(hex, 16);
          const read =
            hex === undefined
              ? (sign ?? "")
              : code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
                ? String.fromCodePoint(code)
                : "";
          // Letters spell names, and signs beyond ASCII are text. Others could end a string.
          return /^[\w-]$|^[^\0-\u009f]$/u.test(read) ? read : "";
        },
      )
      // Nothing in here may end the style tag it is written into; a comparison may stay.
      .replace(/<(?![\s=\d])/g, "")
      .replace(/\/\*[\s\S]*?(?:\*\/|$)/g, " ")
      .replace(/@(?:import|namespace)[^;{}]*;?/gi, "")
      .replace(/(?:-webkit-)?(?:image-set|cross-fade|image|src|element)\s*\(/gi, "x-none(")
      .replace(
        /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"']*))\s*\)/gi,
        (all, double?: string, single?: string, bare?: string) =>
          PAGE_OWN_URL.test((double ?? single ?? bare ?? "").trim()) ? all : "none",
      )
      // What is left is broken, such as an address that never ends.
      .replace(/url\((?!\s*["']?\s*(?:#|data:))/gi, "x-none(")
  );
}

const PAGE_OWN_URL = /^(?:#|data:(?:image|font|application\/(?:x-)?font)[/a-z0-9+.-]*[;,])/i;

const ADDRESS_FREE = new Set<string>(["style", "clipPath", "fill", "stroke"]);

const textOf = (node: PageNode): string =>
  node.type === "text" ? (node.value ?? "") : (node.children ?? []).map(textOf).join("");

/** Turns links into marked text and cleans styles. Says whether there was a link to switch off. */
function disarm(node: PageNode, parent: PageNode | null, inDrawing: boolean): boolean {
  let links = false;
  const { tagName, properties = {} } = node;
  if (node.type === "element") {
    for (const name of Object.keys(properties)) {
      const value = properties[name];
      if (ADDRESS_FREE.has(name) && typeof value === "string")
        properties[name] = cssWithoutAddresses(value);
    }
    if (tagName === "a" || tagName === "area") {
      links = Object.keys(properties).some((name) => /href$/i.test(name));
      const inText = parent?.tagName === "text" || parent?.tagName === "tspan";
      node.tagName = !inDrawing ? "span" : inText ? "tspan" : "g";
      node.properties = links ? { className: ["weave-page-link"] } : {};
    } else if (tagName === "img" && !EMBEDDED_IMAGE.test(String(properties.src ?? ""))) {
      // An image from outside never loads, so its description stands in for it.
      node.tagName = "span";
      node.children = [{ type: "text", value: String(properties.alt ?? "") }];
    } else if (tagName === "style") {
      // A drawing's style tag is read as markup, not as raw text, so it could smuggle tags.
      node.children = [{ type: "text", value: inDrawing ? "" : cssWithoutAddresses(textOf(node)) }];
    }
  }
  const drawing = inDrawing || tagName === "svg";
  for (const child of node.children ?? []) if (disarm(child, node, drawing)) links = true;
  return links;
}

/**
 * A feed page's markup for a view that must not reach anything: read by a real HTML parser and
 * written again from the allowed tags and attributes only. Null when it is too large, too deep or
 * cannot be read; the post then shows its text.
 */
export function cleanFeedPage(
  html: string,
): { readonly html: string; readonly links: boolean } | null {
  if (html.length > FEED_PAGE_MAX_LENGTH) return null;
  // Files are letters and digits only, so they pass around the parser and come back unchanged.
  const files: string[] = [];
  const markup = html.replace(
    EMBEDDED_FILE,
    (_all, head: string, file: string) => `${head}weave-file-${files.push(file) - 1}`,
  );
  if (markup.length > FEED_PAGE_MAX_MARKUP || markupDepth(markup) > FEED_PAGE_MAX_DEPTH) {
    return null;
  }
  try {
    const parse = rehypeRaw() as unknown as (tree: PageNode, file: object) => PageNode;
    const tree = parse({ type: "root", children: [{ type: "raw", value: markup }] }, {});
    const links = disarm(tree, null, false);
    const cleaned = toHtml(sanitize(tree as never, SCHEMA));
    if (cleaned.trim() === "") return null;
    return {
      html: cleaned.replace(KEPT_FILE, (all, index: string) => files[Number(index)] ?? all),
      links,
    };
  } catch {
    return null;
  }
}
