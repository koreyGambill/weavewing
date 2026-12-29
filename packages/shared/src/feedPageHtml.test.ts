import { Parser } from "parse5";
import { expect, it, vi } from "vite-plus/test";
import {
  FEED_PAGE_ATTRIBUTES,
  FEED_PAGE_MAX_ATTRIBUTES,
  FEED_PAGE_MAX_DEPTH,
  FEED_PAGE_MAX_ELEMENTS,
  FEED_PAGE_MAX_LENGTH,
  FEED_PAGE_MAX_MARKUP,
  FEED_PAGE_MAX_PIXELS,
  FEED_PAGE_SVG_ATTRIBUTES,
  FEED_PAGE_SVG_TAGS,
  FEED_PAGE_TAGS,
  cleanFeedPage as cleanWithKey,
  cssWithoutAddresses,
} from "./feedPageHtml.ts";

/** The start of a real one, whose data block then goes on for as long as the file does. */
const png = (width: number, height: number, more = 0) => {
  const size = [width, height].flatMap((side) =>
    [24, 16, 8, 0].map((bits) => (side >> bits) & 255),
  );
  const header = String.fromCharCode(
    0,
    0,
    0,
    13,
    73,
    72,
    68,
    82,
    ...size,
    8,
    2,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
  );
  return `data:image/png;base64,${btoa(`\x89PNG\r\n\x1a\n${header}\x7f\0\0\0IDAT\0`)}${"A".repeat(more)}`;
};
const PIXEL = png(30, 20, 40);
const OUT = "http://out.test/x";
const KEY = "k3y0f1rand0mletters9";
const cleanFeedPage = (html: string) => cleanWithKey(html, KEY);
const clean = (html: string) => cleanFeedPage(html)?.html;

// Written out on purpose: whoever widens a list decides that this name cannot load, link, submit,
// run or move anything, and that a security review saw it.
it("keeps exactly these tags and attributes", () => {
  expect(FEED_PAGE_TAGS.join(" ")).toBe(
    "abbr address article aside b bdi bdo blockquote br caption center cite code col colgroup dd del details dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup hr i img ins kbd li main mark ol p pre q s samp section small span strong style sub summary sup table tbody td tfoot th thead time tr u ul var wbr",
  );
  expect(FEED_PAGE_SVG_TAGS.join(" ")).toBe(
    "svg g path rect circle ellipse line polyline polygon text tspan defs linearGradient radialGradient stop clipPath",
  );
  expect(FEED_PAGE_ATTRIBUTES.join(" ")).toBe(
    "align alt aria-hidden aria-label class colspan datetime dir height id lang open reversed role rowspan scope span start style valign value width",
  );
  expect(FEED_PAGE_SVG_ATTRIBUTES.join(" ")).toBe(
    "clip-path clip-rule cx cy d dominant-baseline dx dy fill fill-opacity fill-rule font-family font-size font-style font-weight fx fy gradientTransform gradientUnits letter-spacing offset opacity points preserveAspectRatio r rx ry stop-color stop-opacity stroke stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity stroke-width text-anchor transform viewBox x x1 x2 y y1 y2",
  );
});

it("lets no address through, whatever carries it", () => {
  const carriers = [
    `<a href="${OUT}" ping="${OUT}">a</a>`,
    `<map name="m"><area href="${OUT}" shape="rect" coords="0,0,9,9"></map>`,
    `<img src="${OUT}" srcset="${OUT} 2x" longdesc="${OUT}" usemap="${OUT}">`,
    `<picture><source srcset="${OUT}"><img src="${OUT}"></picture>`,
    `<link rel="preconnect" href="${OUT}"><link rel="dns-prefetch" href="${OUT}">`,
    `<meta http-equiv="refresh" content="0;url=${OUT}"><base href="${OUT}">`,
    `<iframe src="${OUT}" srcdoc="<a href='${OUT}'>x</a>"></iframe>`,
    `<object data="${OUT}"><embed src="${OUT}"></object><portal src="${OUT}"></portal>`,
    `<video src="${OUT}" poster="${OUT}"><track src="${OUT}"></video><audio src="${OUT}"></audio>`,
    `<form action="${OUT}"><button formaction="${OUT}">b</button><input type="image" src="${OUT}"></form>`,
    `<blockquote cite="${OUT}">q</blockquote><table background="${OUT}"><td background="${OUT}">t</table>`,
    `<script src="${OUT}">fetch("${OUT}")</script><p onclick="fetch('${OUT}')">p</p>`,
    `<svg><a href="${OUT}" xlink:href="${OUT}"><text>t</text></a><image href="${OUT}"/><use href="${OUT}#a"/></svg>`,
    `<svg><animate attributeName="href" to="${OUT}"/><set to="${OUT}"/><foreignObject><img src="${OUT}"></foreignObject></svg>`,
    `<svg fill="url(${OUT})"><rect stroke="url('${OUT}')" clip-path="url(${OUT})" filter="url(${OUT})" mask="url(${OUT})"/></svg>`,
    `<style>@import "${OUT}";@import url(${OUT});b{background:url("${OUT}")}</style>`,
    `<p style="background:url(${OUT});list-style-image:URL( '${OUT}' )">p</p>`,
    `<math href="${OUT}"><mtext><a href="${OUT}">m</a></mtext></math>`,
    `<template><a href="${OUT}">t</a></template><noscript><a href="${OUT}">n</a></noscript>`,
  ];
  for (const carrier of carriers) {
    expect(clean(`<p>kept</p>${carrier}`), carrier).toContain("kept");
    expect(clean(`<p>kept</p>${carrier}`), carrier).not.toMatch(/out\.test/);
  }
});

it("stays closed when markup hides in text, styles or drawings", () => {
  const hidden = [
    `<svg><style><img src="${OUT}" onerror="x()"></style></svg>`,
    `<svg><style>&lt;/style&gt;&lt;img src=${OUT} onerror=x()&gt;</style></svg>`,
    `<style>b{content:"\\3c/style\\3e\\3cimg src=${OUT} onerror=x()\\3e"}</style>`,
    `<svg></p><style><a title="</style><img src=${OUT} onerror=x()>">`,
    `<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=${OUT} onerror=x()&gt;">`,
    `<noscript><p title="</noscript><img src=${OUT} onerror=x()>"></noscript>`,
    `<textarea></textarea><img src=${OUT} onerror=x()></textarea>`,
  ];
  for (const markup of hidden) {
    const once = clean(`<p>kept</p>${markup}`) ?? "";
    expect(once, markup).not.toMatch(/<(?:img|a|script)\b/i);
    // Read again, as the web view does, it must not turn into anything else.
    expect(clean(once), markup).toBe(once);
  }
});

it("turns links into marked text and says that it did", () => {
  expect(
    cleanFeedPage(`<p>See <a href="${OUT}" style="color:red">the <b>shop</b></a>.</p>`),
  ).toEqual({
    html: '<p>See <span class="weave-page-link">the <b>shop</b></span>.</p>',
    links: true,
  });
  expect(cleanFeedPage('<p><a name="top">Top</a></p>')).toEqual({
    html: "<p><span>Top</span></p>",
    links: false,
  });
  expect(
    clean(
      `<svg><a href="${OUT}"><circle r="2"></circle></a><text><a href="${OUT}">t</a></text></svg>`,
    ),
  ).toBe(
    '<svg><g class="weave-page-link"><circle r="2"></circle></g><text><tspan class="weave-page-link">t</tspan></text></svg>',
  );
});

it("keeps tables, styles, drawings and embedded images", () => {
  const page = [
    '<h2 id="food" class="big">Food</h2>',
    '<table><tbody><tr><th scope="col">Left</th><td colspan="2" style="text-align:right;color:var(--primary)">187.70</td></tr></tbody></table>',
    `<img src="${PIXEL}" alt="Chart" width="90">`,
    '<svg viewBox="0 0 9 9"><defs><linearGradient id="g"><stop offset="0" stop-color="red"></stop></linearGradient></defs><path d="M0 0L9 9" stroke-width="2" fill="url(#g)"></path></svg>',
    `<style>td>b{color:red}@media (width < 600px){i{background:url("${PIXEL}")}}</style>`,
  ].join("");
  expect(clean(page)).toBe(page);
  expect(clean(`<p>In <img src="${OUT}" alt="Chart of spending"></p>`)).toContain(
    ">Chart of spending</span>",
  );
});

it("reads escapes in CSS before it looks for addresses", () => {
  for (const css of [
    `u\\72l(${OUT})`,
    `\\75 rl(${OUT})`,
    `\\000055RL("${OUT}")`,
    `ur\\l(${OUT})`,
    `url(/**/${OUT})`,
  ])
    expect(cssWithoutAddresses(`background:${css};color:red`), css).toMatch(
      /^background:(?:none|x-none\([^)]*\));color:red$/,
    );
  expect(cssWithoutAddresses(`@im\\port "${OUT}";b{color:red}`)).toBe("@x-none;b{color:red}");
  expect(cssWithoutAddresses('a::before{content:"\\2022"}')).toBe('a::before{content:"•"}');
  for (const name of ["image-set", "-webkit-image-set", "cross-fade", "src"])
    expect(cssWithoutAddresses(`background:${name}("${OUT}" 1x)`)).toMatch(/^background:x-none\(/);
});

it("gives up on a page that is empty, too large or too deep", () => {
  expect(cleanFeedPage("")).toBeNull();
  expect(cleanFeedPage("<script>x()</script>")).toBeNull();
  expect(cleanFeedPage(`<p>${"x".repeat(FEED_PAGE_MAX_MARKUP)}</p>`)).toBeNull();
  expect(cleanFeedPage(`${"<div>".repeat(FEED_PAGE_MAX_DEPTH)}x`)).not.toBeNull();
  expect(cleanFeedPage(`${"<div>".repeat(FEED_PAGE_MAX_DEPTH + 1)}x`)).toBeNull();
  // Cells and paragraphs that never close stand beside each other, not in each other.
  expect(cleanFeedPage(`<table>${"<tr><td>x".repeat(900)}</table>`)).not.toBeNull();
});

it("does not count an embedded file as markup, and repairs broken markup", () => {
  const image = png(30, 20, FEED_PAGE_MAX_MARKUP * 2);
  expect(clean(`<img src="${image}">`)).toBe(`<img src="${image}">`);
  expect(clean("</div></body><table><tr><td>Half<!-- never closed <b>")).toBe(
    "<table><tbody><tr><td>Half</td></tr></tbody></table>",
  );
});

it("escapes text that a dropped tag would have let stand as it is", () => {
  for (const tag of ["plaintext", "xmp", "noscript"])
    expect(
      clean(`<${tag}><img src="${PIXEL}" onerror=x()><a href="${OUT}">t</a>`),
      tag,
    ).not.toMatch(/<a|<[^>]*onerror/);
});

it("lets no style into a drawing, where its text would be read as markup", () => {
  expect(clean("<svg><desc><style>u&amp;#114;l(x)</style>d</desc><g></g></svg>")).toBe(
    "<svg>d<g></g></svg>",
  );
});

// Each of these took from seconds to minutes, or grew without end, before there were limits.
// Without them this runs far past any test's time.
it("reads hostile pages in little time", () => {
  const fill = (piece: string) => piece.repeat(Math.floor(49_000 / piece.length));
  const pages = [
    `<p style="background:url(${" ".repeat(49_000)}">x</p>`,
    ...[
      "url(",
      "animation-",
      "filter ",
      "rotate",
      "url('",
      'url("a',
      "/*",
      "@import",
      "\"'",
      "src  ",
      "\\75 ",
    ].map((piece) => `<style>${fill(piece)}</style>x`),
    `<p ${Array.from({ length: 9_000 }, (_, index) => `${index.toString(36)}a`).join(" ")}>x</p>`,
    ...["<b>x", "<rt>", "<nobr>x", "<a href=x>", "</p>", "<option>"].map(fill),
  ];
  for (const page of pages) expect(cleanFeedPage(page)?.html ?? "").not.toMatch(/<a/);
});

it("counts the elements that the parser makes, not those that the page names", () => {
  // Unclosed formatting is copied into every paragraph after it.
  const open = `<p>${Array.from({ length: 100 }, (_, index) => `<b id="${index}">`).join("")}x`;
  expect(cleanFeedPage(`${open}${"<p>x".repeat(20)}`)).not.toBeNull();
  expect(cleanFeedPage(`${open}${"<p>x".repeat(200)}`)).toBeNull();
  expect(cleanFeedPage(`<p>x</p>${"<br>".repeat(FEED_PAGE_MAX_ELEMENTS)}`)).toBeNull();
  // Templates are never shown, but they can hold each other.
  expect(cleanFeedPage(`<p>x</p>${"<template>".repeat(FEED_PAGE_MAX_DEPTH + 1)}`)).toBeNull();
  // An end tag that closes nothing does not make the page any flatter.
  expect(cleanFeedPage(`${"<div></b>".repeat(FEED_PAGE_MAX_DEPTH + 1)}x`)).toBeNull();
  // One long attribute is copied with its tag.
  expect(cleanFeedPage(`<p><b class="${"a".repeat(20_000)}">${"<p>x".repeat(50)}`)).toBeNull();
  const attributes = (count: number) =>
    cleanFeedPage(`<p ${Array.from({ length: count }, (_, index) => `a${index}`).join(" ")}>x</p>`);
  expect(attributes(FEED_PAGE_MAX_ATTRIBUTES)).not.toBeNull();
  expect(attributes(2_000)).toBeNull();
});

it("adds up copies of an embedded file before it writes them", () => {
  const image = png(30, 20, 300_000);
  const copied = (times: number) =>
    cleanFeedPage(`<p><b style="background:url(${image})">x${"<p>x".repeat(times)}`);
  expect(copied(3)?.html.length).toBeGreaterThan(1_000_000);
  expect(copied(40)).toBeNull();
  const large = `<img src="${png(30, 20, FEED_PAGE_MAX_LENGTH - 200)}">`;
  expect(clean(large)).toBe(large);
});

it("never takes a page's own text for a file", () => {
  const page = `<img src="${PIXEL}"><p>weave-file-0 weave-file-0*</p>`;
  expect(clean(page)).toBe(page);
  // A key that a page could guess is refused.
  for (const key of ["", "short", "weave-file-", "k3y0f1rand0mletters9*"])
    expect(cleanWithKey(page, key), key).toBeNull();
});

it("never joins the two sides of what it takes out", () => {
  for (const css of [
    `@imp@import;ort "${OUT}";b{color:red}`,
    `@imp@import x;ort "${OUT}";b{color:red}`,
    `@imp/**/ort "${OUT}";b{color:red}`,
    `b{background:ur@import;l(${OUT})}`,
    `b{background:u/**/rl(${OUT})}`,
    `b{background:image/**/-set("${OUT}" 1x)}`,
    `b{background:urlurl(${OUT})(${OUT})}`,
  ])
    expect(cssWithoutAddresses(css), css).not.toMatch(/@import|\burl\(|image-set\(/i);
});

it("keeps no embedded SVG file, but the page's own drawings", () => {
  const svg = "data:image/svg+xml;base64,PHN2Zy8+";
  expect(clean(`<img src="${svg}" alt="Chart">`)).toBe("<span>Chart</span>");
  expect(cssWithoutAddresses(`background:url("${svg}")`)).toBe("background:none");
  expect(clean('<svg><path d="M0 0"></path></svg>')).toBe('<svg><path d="M0 0"></path></svg>');
});

it("leaves out the pictures that go beyond the page's pixels, and keeps the rest", () => {
  const side = Math.sqrt(FEED_PAGE_MAX_PIXELS / 6);
  const [large, small] = [png(2 * side, 2 * side), png(side, side)];
  expect(
    clean(
      `<p><img src="${large}" alt="1"><img src="${large}" alt="2"><img src="${small}" alt="3"></p>`,
    ),
  ).toBe(`<p><img src="${large}" alt="1"><span>2</span><img src="${small}" alt="3"></p>`);
  // Pictures in CSS count as well, and the parser's copies of a tag do too.
  expect(clean(`<style>b{background:url(${large})}i{background:url(${large})}</style>x`)).toBe(
    `<style>b{background:url(${large})}i{background:none}</style>x`,
  );
  expect(
    clean(`<p><b style="background:url(${large})">1<p>2`)?.match(/background:none/g),
  ).toHaveLength(1);
  expect(clean(`<img src="${png(65_535, 65_535)}" alt="Chart">`)).toBe("<span>Chart</span>");
});

it("shows no picture whose size it cannot read", () => {
  const pixel = PIXEL.slice("data:image/png;base64,".length);
  for (const source of [
    `data:image/avif;base64,${pixel}`,
    `data:image/svg+xml;base64,${pixel}`,
    `data:image/png;base64,${btoa("<svg xmlns='http://www.w3.org/2000/svg'/>")}`,
    "data:image/png;base64,iVBORw0KGgo=",
    "data:image/png,%89PNG",
    `data:image/png;x=y;base64,${pixel}`,
  ]) {
    expect(clean(`<img src="${source}" alt="Chart">`), source).toBe("<span>Chart</span>");
    expect(clean(`<p style="background:url('${source}')">x</p>`), source).toBe(
      '<p style="background:none">x</p>',
    );
  }
  // What the base64 command writes has line breaks.
  const wrapped = `<img src="${PIXEL}\nAAAA\nAAAA">`;
  expect(clean(wrapped)).toBe(wrapped);
  // An animation can stand behind the first line.
  const still = atob(PIXEL.slice("data:image/png;base64,".length));
  const animated = btoa(`${still.slice(0, 33)}\0\0\0\x08acTL${"\0".repeat(12)}`);
  const lines = animated.replace(/.{40}/g, "$&\n");
  expect(clean(`<img src="data:image/png;base64,${lines}" alt="Chart">`)).toBe(
    "<span>Chart</span>",
  );
});

it("lets no file outside an address into CSS, where its letters could spell one", () => {
  for (const css of [
    `b{--a:data:image/png;base64,${"A".repeat(64)}/url(${OUT})}`,
    `b{background:url(${PIXEL})data:a/a;base64,A+url(${OUT})}`,
    `b{color:red}data:a/a;base64,A/* */`,
  ]) {
    const cleaned = clean(`<style>${css}</style>x`);
    expect(cleaned, css).toContain("x-none");
    expect(cleaned, css).not.toMatch(/[+/]url\(|A\/\*/);
  }
});

it("embeds no font: it can hold pictures, and its reader is one more thing to attack", () => {
  for (const type of ["font/woff2", "application/font-woff"])
    expect(
      clean(`<style>@font-face{font-family:a;src:url(data:${type};base64,d09GMgABAAAA)}</style>x`),
    ).toBe("<style>@font-face{font-family:a;src:none}</style>x");
});

it("takes heavy effects out of CSS and leaves simple ones", () => {
  const heavy = [
    "backdrop-filter:blur(40px)",
    "-webkit-backdrop-filter:blur(40px)",
    "filter:blur(9px)",
    "-WebKit-Filter : blur(9px)",
    "f\\69lter:blur(9px)",
    "filter/**/:blur(9px)",
    "mix-blend-mode:difference",
    "will-change:transform",
    "animation:a 1ms infinite",
    "-webkit-animation-name:a",
    "animation-iteration-count:infinite",
    "perspective:9px",
    "-webkit-perspective-origin:0 0",
    "backface-visibility:hidden",
    "transform-style:preserve-3d",
    "translate:0 0 1px",
    "rotate:x 45deg",
    "scale:1 1 2",
    ...["translate3d(0,0,0)", "translateZ(0)", "matrix3d(1)", "rotate3d(1,1,0,9deg)"].map(
      (value) => `transform:${value}`,
    ),
    ...["rotateX(9deg)", "rotatey (9deg)", "rotateZ(9deg)", "scaleZ(2)", "perspective(9px)"].map(
      (value) => `--a:${value};transform:var(--a)`,
    ),
  ];
  // The name of a property or a function that still does something.
  const works =
    /(?<![\w-])(?:-webkit-)?(?:backdrop-filter|filter|mix-blend-mode|will-change|animation[a-z-]*|perspective(?:-origin)?|backface-visibility|transform-style|translate|rotate|scale)\s*:|(?:3d|[xyz]|perspective)\s*\(/i;
  for (const css of heavy) {
    const [inSheet, inAttribute] = [`<style>i{${css}}</style>x`, `<i style="${css}">x</i>`].map(
      clean,
    );
    expect(inSheet, css).toContain("x-none");
    expect(inSheet, css).not.toMatch(works);
    expect(inAttribute, css).toContain("x-none");
    expect(inAttribute, css).not.toMatch(works);
  }
  for (const rule of ["@keyframes a", "@-webkit-keyframes a", "@KeyFrames a"])
    expect(clean(`<style>${rule}{to{opacity:0}}</style>x`)).toBe(
      "<style>@x-none a{to{opacity:0}}</style>x",
    );
  const simple =
    "<style>i{transform:rotate(9deg) scale(2) translate(1px,2px) skewX(3deg);opacity:.5;box-shadow:0 1px 2px red}</style>x";
  expect(clean(simple)).toBe(simple);
});

it("lets no box on a page scroll by itself", () => {
  for (const css of [
    "overflow:scroll",
    "overflow : auto",
    "OVERFLOW:auto !important",
    "overflow:hidden auto",
    "overflow:-webkit-paged-x",
    "--a:scroll;overflow:var(--a)",
    "overflow-x:auto",
    // The other side turns to auto.
    "overflow-y:hidden",
    "overflow-block:scroll",
    "over\\66low:scroll",
  ])
    for (const page of [`<style>i{${css}}</style>x`, `<i style="${css}">x</i>`]) {
      expect(clean(page), css).toContain("x-none:");
      expect(clean(page), css).not.toMatch(/overflow[a-z-]*\s*:/i);
    }
  for (const css of [
    "overflow:hidden",
    "overflow: clip ",
    "overflow:hidden !important;color:red",
    "text-overflow:ellipsis",
    "overflow-wrap:anywhere",
  ])
    expect(clean(`<style>i{${css}}</style><i style="${css}">x</i>`)).toBe(
      `<style>i{${css}}</style><i style="${css}">x</i>`,
    );
});

it("refuses every page when the parser no longer shows the tag it is in", () => {
  const make = Parser.getFragmentParser.bind(Parser);
  const parser = vi.spyOn(Parser, "getFragmentParser").mockImplementation((...given) => {
    const made = make(...given);
    Reflect.deleteProperty(made.tokenizer, "currentToken");
    return made;
  });
  expect(clean("<p>x</p>")).toBeUndefined();
  parser.mockRestore();
  expect(clean("<p>x</p>")).toBe("<p>x</p>");
});
