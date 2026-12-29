import {
  Parser,
  type Token,
  type TreeAdapter,
  type TreeAdapterTypeMap,
  html as spec,
  serialize,
} from "parse5";

import { picturePixels } from "./pictureSize.ts";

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

/** Every attribute that they keep. `img` also keeps an embedded `src`. */
export const FEED_PAGE_ATTRIBUTES = [
  "align",
  "alt",
  "aria-hidden",
  "aria-label",
  "class",
  "colspan",
  "datetime",
  "dir",
  "height",
  "id",
  "lang",
  "open",
  "reversed",
  "role",
  "rowspan",
  "scope",
  "span",
  "start",
  "style",
  "valign",
  "value",
  "width",
] as const;

/** The attributes that only drawings keep, beside those above. */
export const FEED_PAGE_SVG_ATTRIBUTES = [
  "clip-path",
  "clip-rule",
  "cx",
  "cy",
  "d",
  "dominant-baseline",
  "dx",
  "dy",
  "fill",
  "fill-opacity",
  "fill-rule",
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "fx",
  "fy",
  "gradientTransform",
  "gradientUnits",
  "letter-spacing",
  "offset",
  "opacity",
  "points",
  "preserveAspectRatio",
  "r",
  "rx",
  "ry",
  "stop-color",
  "stop-opacity",
  "stroke",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-opacity",
  "stroke-width",
  "text-anchor",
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
const DROPPED_WHOLE = new Set([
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
]);

const HTML_TAGS = new Set<string>(FEED_PAGE_TAGS);
const SVG_TAGS = new Set<string>(FEED_PAGE_SVG_TAGS);
const HTML_ATTRIBUTES = new Set<string>(FEED_PAGE_ATTRIBUTES);
const SVG_ATTRIBUTES = new Set<string>([...FEED_PAGE_ATTRIBUTES, ...FEED_PAGE_SVG_ATTRIBUTES]);
/** The attributes that are read as CSS, where an address can stand. */
const CSS_ATTRIBUTES = new Set(["style", "clip-path", "fill", "stroke"]);

/** Characters of markup, embedded files not counted. */
export const FEED_PAGE_MAX_MARKUP = 50_000;
/** Characters of a page with its embedded files, both as it comes and as it leaves. */
export const FEED_PAGE_MAX_LENGTH = 8_000_000;
/** Pixels of all pictures on a page. Each takes four bytes once drawn, however small its file. */
export const FEED_PAGE_MAX_PIXELS = 24_000_000;
/** Blocks read in all pictures of a page to find their sizes. The largest GIF needs about 24,000. */
const MAX_PICTURE_STEPS = 40_000;
/** Elements the parser may make. It copies unclosed tags, so a page can hold more than it names. */
export const FEED_PAGE_MAX_ELEMENTS = 5_000;
/** Elements, texts and comments together. */
const MAX_NODES = 12_000;
/** Attributes of one tag. The parser compares each with all before it. */
export const FEED_PAGE_MAX_ATTRIBUTES = 200;
/** Characters that the parser reads between two looks at the tag it is in. */
const PARSED_AT_ONCE = 2_000;
/** Characters in all attributes, copies included. */
const MAX_ATTRIBUTE_LENGTH = 200_000;
/** Elements inside each other. */
export const FEED_PAGE_MAX_DEPTH = 200;

interface PageNode {
  readonly kind: "root" | "element" | "text" | "comment" | "doctype";
  tag: string;
  namespace: spec.NS;
  attributes: Token.Attribute[];
  value: string;
  children: PageNode[];
  parent: PageNode | null;
  depth: number;
  /** What a template tag holds; it is never shown. */
  content: PageNode | null;
}

type PageTree = TreeAdapterTypeMap<
  PageNode,
  PageNode,
  PageNode,
  PageNode,
  PageNode,
  PageNode,
  PageNode,
  PageNode,
  PageNode,
  PageNode
>;

const node = (kind: PageNode["kind"], value = "", tag = ""): PageNode => ({
  kind,
  tag,
  namespace: spec.NS.HTML,
  attributes: [],
  value,
  children: [],
  parent: null,
  depth: 0,
  content: null,
});

/** Builds the page's tree for the parser, and stops it at the limits instead of after them. */
function pageTreeAdapter(): TreeAdapter<PageTree> {
  let nodes = 0;
  let elements = 0;
  let attributeLength = 0;
  const made = (made: PageNode) => {
    nodes += 1;
    if (nodes > MAX_NODES) throw new RangeError("Feed page: too many nodes");
    return made;
  };
  const place = (parent: PageNode, child: PageNode, index: number) => {
    child.parent = parent;
    child.depth = parent.depth + (child.kind === "element" ? 1 : 0);
    // The parser's own root element stands above the page while it reads.
    if (child.depth > FEED_PAGE_MAX_DEPTH + 1) throw new RangeError("Feed page: too deep");
    // What a template holds hangs beside the tree, and templates can hold each other.
    if (child.content) child.content.depth = child.depth;
    if (index === parent.children.length) parent.children.push(child);
    else parent.children.splice(index, 0, child);
  };
  const adapter: TreeAdapter<PageTree> = {
    createDocument: () => node("root"),
    createDocumentFragment: () => node("root"),
    createElement(tag, namespace, attributes) {
      elements += 1;
      for (const { name, value } of attributes) attributeLength += name.length + value.length;
      if (elements > FEED_PAGE_MAX_ELEMENTS) throw new RangeError("Feed page: too many elements");
      if (attributeLength > MAX_ATTRIBUTE_LENGTH)
        throw new RangeError("Feed page: too many attributes");
      return made({ ...node("element", "", tag), namespace, attributes });
    },
    createCommentNode: (value) => made(node("comment", value)),
    createTextNode: (value) => made(node("text", value)),
    appendChild: (parent, child) => place(parent, child, parent.children.length),
    insertBefore: (parent, child, reference) =>
      place(parent, child, parent.children.indexOf(reference)),
    setTemplateContent(template, content) {
      template.content = content;
    },
    getTemplateContent: (template) => template.content ?? template,
    setDocumentType: () => {},
    setDocumentMode: () => {},
    getDocumentMode: () => spec.DOCUMENT_MODE.NO_QUIRKS,
    detachNode(child) {
      const siblings = child.parent?.children;
      if (siblings) siblings.splice(siblings.indexOf(child), 1);
      child.parent = null;
    },
    insertText(parent, text) {
      const last = parent.children.at(-1);
      if (last?.kind === "text") last.value += text;
      else adapter.appendChild(parent, adapter.createTextNode(text));
    },
    insertTextBefore(parent, text, reference) {
      const before = parent.children[parent.children.indexOf(reference) - 1];
      if (before?.kind === "text") before.value += text;
      else adapter.insertBefore(parent, adapter.createTextNode(text), reference);
    },
    // Only `html` and `body` get attributes late, and a fragment has neither.
    adoptAttributes: () => {},
    getFirstChild: (parent) => parent.children[0] ?? null,
    getChildNodes: (parent) => parent.children,
    getParentNode: (child) => child.parent,
    getAttrList: (element) => element.attributes,
    getTagName: (element) => element.tag,
    getNamespaceURI: (element) => element.namespace,
    getTextNodeContent: (text) => text.value,
    getCommentNodeContent: (comment) => comment.value,
    getDocumentTypeNodeName: () => "",
    getDocumentTypeNodePublicId: () => "",
    getDocumentTypeNodeSystemId: () => "",
    isTextNode: (item): item is PageNode => item.kind === "text",
    isCommentNode: (item): item is PageNode => item.kind === "comment",
    isDocumentTypeNode: (item): item is PageNode => item.kind === "doctype",
    isElementNode: (item): item is PageNode => item.kind === "element",
    setNodeSourceCodeLocation: () => {},
    getNodeSourceCodeLocation: () => null,
    updateNodeSourceCodeLocation: () => {},
  };
  return adapter;
}

/** Reads the markup in pieces, because a tag reaches the tree only once all of it is read. */
function parsePage(markup: string, treeAdapter: TreeAdapter<PageTree>): PageNode {
  const parser = Parser.getFragmentParser<PageTree>(null, { treeAdapter, scriptingEnabled: false });
  const { tokenizer } = parser;
  // A private field: without it, the check below would let everything through.
  if (!("currentToken" in tokenizer)) throw new TypeError("Feed page: the parser has changed");
  for (let from = 0, last = false; !last; from += PARSED_AT_ONCE) {
    last = from + PARSED_AT_ONCE >= markup.length;
    tokenizer.write(markup.slice(from, from + PARSED_AT_ONCE), last);
    const token = tokenizer["currentToken"];
    if (token && "attrs" in token && token.attrs.length > FEED_PAGE_MAX_ATTRIBUTES)
      throw new RangeError("Feed page: too many attributes on a tag");
  }
  return parser.getFragment();
}

/** The parser moves whole branches, so the depth is counted again once it is done. */
function checkDepth(root: PageNode) {
  let level = [root];
  for (let depth = 0; level.length > 0; depth += 1) {
    if (depth > FEED_PAGE_MAX_DEPTH) throw new RangeError("Feed page: too deep");
    level = level.flatMap(({ children }) => children.filter(({ kind }) => kind === "element"));
  }
}

const PAGE_OWN_NAME = /^#[\w-]+$/;

/** The embedded files of one page, while a placeholder stands for each. */
interface PageFiles {
  /** Whether an embedded picture may show. It takes its pixels from what the page has left. */
  readonly picture: (address: string) => boolean;
  /** The same in CSS. No other file may stand there, and no font: a font can hold pictures too. */
  readonly inStyle: (address: string) => boolean;
  /** CSS outside an address that was accepted: a file there could spell out `url` itself. */
  readonly outside: (css: string) => string;
}

function pageFiles(key: string, files: readonly string[]): PageFiles {
  // The base64 command breaks lines, and an image's address may keep them. No SVG: a small one can
  // keep the view busy for minutes. Drawings in the page itself stay.
  const image = new RegExp(
    `^\\s*data:image/(?:png|jpeg|gif|webp);base64,${key}x(\\d+)x([a-z0-9+/=\\s]*)$`,
    "i",
  );
  const placeholder = new RegExp(`${key}x\\d+x`, "g");
  const sizes = new Map<string, number | null>();
  const steps = { left: MAX_PICTURE_STEPS };
  let left = FEED_PAGE_MAX_PIXELS;
  const picture = (address: string) => {
    const [, index, rest = ""] = image.exec(address) ?? [];
    if (index === undefined) return false;
    const known = rest === "" ? sizes.get(index) : undefined;
    const file = (files[Number(index)] ?? "") + rest.replace(/\s+/g, "");
    const pixels = known === undefined ? picturePixels(file, steps) : known;
    if (rest === "") sizes.set(index, pixels);
    if (pixels === null || pixels > left) return false;
    left -= pixels;
    return true;
  };
  return {
    picture,
    // A line break would end the address there and leave its rest to be read as CSS.
    inStyle: (address) => !/\s/.test(address) && picture(address),
    outside: (css) => css.replace(placeholder, "x-none"),
  };
}

const NO_FILES: PageFiles = { picture: () => false, inStyle: () => false, outside: (css) => css };

/** Takes every address out of `url(…)`. It walks through the text once, whatever stands in it. */
function withoutUrls(css: string, files: PageFiles): string {
  const start = /url\(/gi;
  const blank = /\s*/y;
  // A quote or bracket that is not found once will not be found further on either.
  const ends = new Map<string, number>();
  const next = (sign: string, from: number) => {
    const known = ends.get(sign);
    if (known !== undefined && (known === -1 || known >= from)) return known;
    const found = css.indexOf(sign, from);
    ends.set(sign, found);
    return found;
  };
  const after = (from: number) => {
    blank.lastIndex = from;
    blank.exec(css);
    return blank.lastIndex;
  };
  let clean = "";
  let done = 0;
  for (let match = start.exec(css); match !== null; match = start.exec(css)) {
    const inside = after(match.index + match[0].length);
    const quote = css[inside] === '"' || css[inside] === "'" ? css[inside]! : "";
    const end = next(quote || ")", inside + quote.length);
    const close = end === -1 ? -1 : quote ? after(end + 1) : end;
    clean += files.outside(css.slice(done, match.index));
    const address = end === -1 ? "" : css.slice(inside + quote.length, end);
    if (close !== -1 && css[close] === ")" && !address.includes("(")) {
      const own = address.trimEnd();
      clean +=
        PAGE_OWN_NAME.test(own) || files.inStyle(own) ? css.slice(match.index, close + 1) : "none";
      done = close + 1;
    } else {
      // Broken, such as an address that never ends. The name goes, and the rest is read on.
      clean += "x-none(";
      done = match.index + match[0].length;
    }
    start.lastIndex = done;
  }
  return clean + files.outside(css.slice(done));
}

/**
 * Effects that cost far more to draw than to write. The phone's system draws them, so not even the
 * web view's own process keeps them away from the app. Properties lose their name, also behind a
 * prefix such as `-webkit-`; 3D functions make their declaration invalid. `translate`, `rotate` and
 * `scale` as properties go whole, since a variable can hold their third side.
 */
const HEAVY_PROPERTY =
  /(?:filter|mix-blend-mode|will-change|perspective(?:-origin)?|animation[a-z-]{0,24}|backface-visibility|transform-style|translate|rotate|scale)(?=\s*:)/gi;
const HEAVY_FUNCTION =
  /(?:matrix3d|perspective|(?:translate|scale)(?:3d|z)|rotate(?:3d|[xyz]))(?=\s*\()/gi;

/**
 * A box that scrolls by itself becomes a view in the app's own memory. `overflow` stays only with
 * one word that cannot scroll; for one side alone, the other side would turn to `auto` by itself.
 */
const SCROLLING =
  /(?<!text-)overflow(?:-(?:x|y|inline|block)\s*:|\s*:(?!\s*(?:hidden|clip|visible)\s*(?:!\s*important\s*)?(?:[;}]|$)))/gi;

/** A comment that never ends takes the rest. The phone's engine is slow at this as a pattern. */
function withoutComments(css: string): string {
  const parts: string[] = [];
  let done = 0;
  for (let from = css.indexOf("/*"); from !== -1; from = css.indexOf("/*", done)) {
    parts.push(css.slice(done, from));
    const end = css.indexOf("*/", from + 2);
    done = end === -1 ? css.length : end + 2;
  }
  parts.push(css.slice(done));
  return parts.join(" ");
}

/**
 * CSS without any address. Escapes are read first, so a name such as `url` cannot hide behind one;
 * after that a function or rule exists only where its name is spelled out. Whatever goes leaves
 * something in its place, so that no two halves can join. Heavy effects go the same way. Embedded
 * images stay, and so does a drawing's `url(#name)`, which points into the page.
 */
export function cssWithoutAddresses(css: string, files = NO_FILES): string {
  const read = css
    .replace(
      /\\(?:([0-9a-f]{1,6})\s?|([\s\S]|$))/gi,
      (_all, hex: string | undefined, sign: string | undefined) => {
        const code = hex === undefined ? 0 : Number.parseInt(hex, 16);
        const letter =
          hex === undefined
            ? (sign ?? "")
            : code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
              ? String.fromCodePoint(code)
              : "";
        // Letters spell names, and signs beyond ASCII are text. Others could end a string.
        return /^[\w-]$|^[^\0-\u009f]$/u.test(letter) ? letter : " ";
      },
    )
    // Nothing in here may end the style tag it is written into; a comparison may stay.
    .replace(/<(?![\s=\d])/g, " ");
  return withoutUrls(
    withoutComments(read)
      .replace(/@(?:import|namespace)[^;{}]*;?/gi, "@x-none;")
      .replace(/@(?:-[a-z]{1,9}-)?keyframes/gi, "@x-none")
      .replace(HEAVY_PROPERTY, "x-none")
      .replace(HEAVY_FUNCTION, "x-none")
      .replace(SCROLLING, "x-none:")
      .replace(/(?:-webkit-)?(?:image-set|cross-fade|image|src|element)\s*\(/gi, "x-none("),
    files,
  );
}

const textOf = (item: PageNode): string =>
  item.kind === "text" ? item.value : item.children.map(textOf).join("");

/** Keeps what the lists allow, turns links into marked text and cleans styles. */
function keepAllowed(root: PageNode, files: PageFiles): boolean {
  let links = false;
  const element = (tag: string, namespace: spec.NS, children: PageNode[]): PageNode => {
    const made: PageNode = { ...node("element", "", tag), namespace, children };
    // The writer asks for a text's parent: under a tag such as `xmp` it would not escape it.
    for (const child of children) child.parent = made;
    return made;
  };
  const keep = (item: PageNode, parentTag: string, inDrawing: boolean): PageNode[] => {
    if (item.kind === "text") return [item];
    if (item.kind !== "element" || DROPPED_WHOLE.has(item.tag)) return [];
    const drawing = item.namespace === spec.NS.SVG;
    // Without the tag that allowed it there, a page's tag inside a drawing would be read anew as
    // part of the drawing, and a style's text then as markup.
    if (inDrawing && !drawing)
      return item.tag === "style"
        ? []
        : item.children.flatMap((child) => keep(child, parentTag, true));
    const attribute = (name: string) =>
      item.attributes.find((candidate) => candidate.name === name)?.value;
    if (item.tag === "a" || item.tag === "area") {
      const linked = item.attributes.some(({ name }) => /href$/i.test(name));
      if (linked) links = true;
      const inText = parentTag === "text" || parentTag === "tspan";
      const text = element(
        !drawing ? "span" : inText ? "tspan" : "g",
        item.namespace,
        item.children.flatMap((child) => keep(child, inText ? "tspan" : "a", drawing)),
      );
      if (linked) text.attributes = [{ name: "class", value: "weave-page-link" }];
      return [text];
    }
    const known = drawing ? SVG_TAGS : HTML_TAGS;
    if (!known.has(item.tag) || (!drawing && item.namespace !== spec.NS.HTML))
      return item.children.flatMap((child) => keep(child, parentTag, inDrawing));
    if (item.tag === "style")
      return [
        element("style", item.namespace, [node("text", cssWithoutAddresses(textOf(item), files))]),
      ];
    const source = item.tag === "img" ? attribute("src") : undefined;
    // An image from outside never loads, and one can be too large, so its description stands there.
    if (item.tag === "img" && !files.picture(source ?? ""))
      return [element("span", item.namespace, [node("text", attribute("alt") ?? "")])];
    const allowed = drawing ? SVG_ATTRIBUTES : HTML_ATTRIBUTES;
    const kept = element(
      item.tag,
      item.namespace,
      item.children.flatMap((child) => keep(child, item.tag, drawing)),
    );
    for (const { name, value, prefix } of item.attributes) {
      if (prefix || !(allowed.has(name) || (name === "src" && source !== undefined))) continue;
      kept.attributes.push({
        name,
        value: CSS_ATTRIBUTES.has(name) ? cssWithoutAddresses(value, files) : value,
      });
    }
    return [kept];
  };
  root.children = root.children.flatMap((child) => keep(child, "", false));
  for (const child of root.children) child.parent = root;
  return links;
}

/**
 * Takes embedded files out, so that they pass around the parser: they are letters and digits only
 * and come back unchanged. The end is searched for, because one pattern over a file of millions of
 * characters runs out of memory. Null once the markup is over its limit.
 */
function withoutFiles(html: string, key: string, files: string[]): string | null {
  const head = /data:[a-z]+\/[a-z0-9.+-]+;base64,/gi;
  const other = /[^a-z0-9+/=]/gi;
  let markup = "";
  let done = 0;
  for (let match = head.exec(html); match !== null; match = head.exec(html)) {
    if (markup.length + match.index - done > FEED_PAGE_MAX_MARKUP) return null;
    const start = match.index + match[0].length;
    other.lastIndex = start;
    const end = other.exec(html)?.index ?? html.length;
    if (end === start) continue;
    markup += `${html.slice(done, start)}${key}x${files.push(html.slice(start, end)) - 1}x`;
    done = end;
    head.lastIndex = end;
  }
  markup += html.slice(done);
  return markup.length > FEED_PAGE_MAX_MARKUP ? null : markup;
}

/**
 * A feed page's markup for a view that must not reach anything: read by a real HTML parser and
 * written again from the allowed tags and attributes only. Null when it goes over a limit or
 * cannot be read; the post then shows its text. It never throws. `key` is random letters and
 * digits: it names the page's files while they are out, so nothing the page says can name one.
 */
export function cleanFeedPage(
  html: string,
  key: string,
): { readonly html: string; readonly links: boolean } | null {
  try {
    if (html.length > FEED_PAGE_MAX_LENGTH || !/^[a-z0-9]{16,}$/.test(key)) return null;
    const files: string[] = [];
    const markup = withoutFiles(html, key, files);
    if (markup === null) return null;
    const treeAdapter = pageTreeAdapter();
    const root = parsePage(markup, treeAdapter);
    checkDepth(root);
    const links = keepAllowed(root, pageFiles(key, files));
    const cleaned = serialize<PageTree>(root, { treeAdapter, scriptingEnabled: false });
    if (cleaned.trim() === "") return null;
    const kept = new RegExp(`${key}x(\\d+)x`, "g");
    let length = cleaned.length;
    for (const [, index] of cleaned.matchAll(kept)) length += files[Number(index)]?.length ?? 0;
    if (length > FEED_PAGE_MAX_LENGTH) return null;
    return {
      html: cleaned.replace(kept, (_all, index: string) => files[Number(index)] ?? ""),
      links,
    };
  } catch {
    return null;
  }
}
