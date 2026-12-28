import { expect, it } from "vite-plus/test";
import {
  FEED_PAGE_ATTRIBUTES,
  FEED_PAGE_MAX_DEPTH,
  FEED_PAGE_MAX_MARKUP,
  FEED_PAGE_SVG_ATTRIBUTES,
  FEED_PAGE_SVG_TAGS,
  FEED_PAGE_TAGS,
  cleanFeedPage,
  cssWithoutAddresses,
} from "./feedPageHtml.ts";

const PIXEL = `data:image/png;base64,${"iVBORw0KGgo".repeat(9)}=`;
const OUT = "http://out.test/x";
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
    "align alt ariaHidden ariaLabel className colSpan dateTime dir height id lang open reversed role rowSpan scope span start style vAlign value width",
  );
  expect(FEED_PAGE_SVG_ATTRIBUTES.join(" ")).toBe(
    "clipPath clipRule cx cy d dominantBaseline dx dy fill fillOpacity fillRule fontFamily fontSize fontStyle fontWeight fx fy gradientTransform gradientUnits letterSpacing offset opacity points preserveAspectRatio r rx ry stopColor stopOpacity stroke strokeDashArray strokeDashOffset strokeLineCap strokeLineJoin strokeMiterLimit strokeOpacity strokeWidth textAnchor transform viewBox x x1 x2 y y1 y2",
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
  expect(cssWithoutAddresses(`@im\\port "${OUT}";b{color:red}`)).toBe("b{color:red}");
  expect(cssWithoutAddresses('a::before{content:"\\2022"}')).toBe('a::before{content:"•"}');
  for (const name of ["image-set", "-webkit-image-set", "cross-fade", "src"])
    expect(cssWithoutAddresses(`background:${name}("${OUT}" 1x)`)).toMatch(/^background:x-none\(/);
});

it("gives up on a page that is empty, too large or too deep, before parsing it", () => {
  expect(cleanFeedPage("")).toBeNull();
  expect(cleanFeedPage("<script>x()</script>")).toBeNull();
  expect(cleanFeedPage(`<p>${"x".repeat(FEED_PAGE_MAX_MARKUP)}</p>`)).toBeNull();
  expect(cleanFeedPage(`${"<div>".repeat(FEED_PAGE_MAX_DEPTH)}x`)).not.toBeNull();
  expect(cleanFeedPage(`${"<div>".repeat(FEED_PAGE_MAX_DEPTH + 1)}x`)).toBeNull();
  // Cells and paragraphs that never close stand beside each other, not in each other.
  expect(cleanFeedPage(`<table>${"<tr><td>x".repeat(900)}</table>`)).not.toBeNull();
});

it("does not count an embedded file as markup, and repairs broken markup", () => {
  const image = `data:image/png;base64,${"A".repeat(FEED_PAGE_MAX_MARKUP * 2)}`;
  expect(clean(`<img src="${image}">`)).toBe(`<img src="${image}">`);
  expect(clean("</div></body><table><tr><td>Half<!-- never closed <b>")).toBe(
    "<table><tbody><tr><td>Half</td></tr></tbody></table>",
  );
});
