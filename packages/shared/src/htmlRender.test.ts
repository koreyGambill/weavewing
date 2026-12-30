import { describe, expect, it } from "vite-plus/test";

import {
  injectHtmlRenderBootstrap,
  readHtmlRenderAnswerRequest,
  readHtmlRenderContentHeight,
  readHtmlRenderContentWidth,
  readHtmlRenderImageRequest,
  readHtmlRenderLinkRequest,
  readHtmlRenderSelection,
} from "./htmlRender.ts";
import { htmlRenderFromToolItem } from "./toolOutput.ts";

const reference = { attachmentId: "thread-abc-123.html", title: "Chart", height: 420 };

describe("injectHtmlRenderBootstrap", () => {
  it("puts the theme ahead of the page's own head content", () => {
    const html =
      "<!doctype html><html><head><style>:root{--background:red}</style></head><body>x</body></html>";
    const injected = injectHtmlRenderBootstrap(html);
    const themeAt = injected.indexOf('<style id="weave-theme">');
    expect(themeAt).toBeGreaterThan(injected.indexOf("<head>"));
    expect(themeAt).toBeLessThan(injected.indexOf(":root{--background:red}"));
    expect(injected).toContain('<meta charset="utf-8">');
    expect(injected).toContain('name="viewport"');
  });

  it.each([
    "<html><head data-condition='x > 0'>",
    '<html><head data-condition="x > 0" data-label=\'it "works"\'>',
    "<html data-condition='x > 0'>",
    '<html data-condition="x > 0" data-label="it \'works\'">',
  ])("keeps the bootstrap after the complete opening tag: %s", (opening) => {
    const prefix = `<!doctype html>${opening}`;
    const head = opening.startsWith("<html><head") ? "" : "<head>";
    const content = `${head ? "" : "<title>Report</title></head>"}<body><p>Report</p></body></html>`;
    const injected = injectHtmlRenderBootstrap(prefix + content);
    expect(injected.startsWith(`${prefix}${head}<meta charset="utf-8">`)).toBe(true);
    expect(injected.indexOf('<style id="weave-theme">')).toBeGreaterThan(prefix.length);
    expect(injected).toContain("<script>");
    expect(injected.endsWith(content)).toBe(true);
  });

  it("wraps fragments without a head and keeps existing meta tags", () => {
    const fragment =
      '<meta charset="utf-8"><meta name="viewport" content="width=device-width"><p>hi</p>';
    const injected = injectHtmlRenderBootstrap(fragment);
    expect(injected.startsWith("<!doctype html><head>")).toBe(true);
    expect(injected.match(/charset/g)).toHaveLength(1);
    expect(injected.match(/name="viewport"/g)).toHaveLength(1);
    expect(injected.endsWith("<p>hi</p>")).toBe(true);
  });

  it.each(["textarea", "iframe", "plaintext"])("keeps the bootstrap outside %s content", (tag) => {
    const fragment = `<${tag}><head><meta name="viewport"></head></${tag}>`;
    const injected = injectHtmlRenderBootstrap(fragment);
    expect(injected.startsWith("<!doctype html><head>")).toBe(true);
    expect(injected.indexOf('<style id="weave-theme">')).toBeLessThan(injected.indexOf(`<${tag}>`));
    expect(injected).toContain('<meta name="viewport" content="width=device-width');
    expect(injected.endsWith(fragment)).toBe(true);
  });

  it.each([
    '<template><head><meta name="viewport"></head></template>',
    '<template><template>inner</template><head><meta name="viewport"></head></template>',
  ])("keeps the bootstrap outside inert template content: %s", (fragment) => {
    const injected = injectHtmlRenderBootstrap(fragment);
    expect(injected.startsWith("<!doctype html><head>")).toBe(true);
    expect(injected.indexOf('<style id="weave-theme">')).toBeLessThan(
      injected.indexOf("<template>"),
    );
    expect(injected).toContain('<meta name="viewport" content="width=device-width');
    expect(injected.endsWith(fragment)).toBe(true);
  });

  it("ignores tags written inside comments and scripts", () => {
    const html =
      '<!-- copy <head> and <meta name="viewport"> here --><html><head>' +
      "<script>const tag = '<meta name=\"viewport\">';</script></head><body>x</body></html>";
    const injected = injectHtmlRenderBootstrap(html);
    expect(injected.indexOf('<style id="weave-theme">')).toBeGreaterThan(
      injected.indexOf("<html><head>"),
    );
    expect(injected).toContain('<meta name="viewport" content="width=device-width');
  });
});

describe("readHtmlRenderContentWidth", () => {
  it("reads a size message's width beside its height, and nothing from a message without one", () => {
    const sized = (params: object) => ({
      jsonrpc: "2.0",
      method: "ui/notifications/size-changed",
      params,
    });
    expect(readHtmlRenderContentWidth(sized({ height: 120, width: 412 }))).toBe(412);
    expect(readHtmlRenderContentHeight(sized({ height: 120, width: 412 }))).toBe(120);
    expect(readHtmlRenderContentWidth(sized({ height: 120 }))).toBeUndefined();
    expect(readHtmlRenderContentWidth(sized({ height: 120, width: "412" }))).toBeUndefined();
  });
});

describe("readHtmlRenderLinkRequest", () => {
  it("accepts only http(s) URLs in an MCP Apps ui/open-link request", () => {
    const link = (url: unknown, modifiers = {}) => ({
      jsonrpc: "2.0",
      id: 1,
      method: "ui/open-link",
      params: { url, ...modifiers },
    });
    expect(readHtmlRenderLinkRequest(link("https://example.com/a"))).toEqual({
      id: 1,
      url: "https://example.com/a",
      metaKey: false,
      ctrlKey: false,
    });
    expect(
      readHtmlRenderLinkRequest(link("https://example.com/a", { metaKey: true, ctrlKey: "yes" })),
    ).toEqual({ id: 1, url: "https://example.com/a", metaKey: true, ctrlKey: false });
    expect(readHtmlRenderLinkRequest(link("javascript:alert(1)"))).toBeUndefined();
    expect(readHtmlRenderLinkRequest(link("file:///etc/passwd"))).toBeUndefined();
    expect(
      readHtmlRenderLinkRequest({
        jsonrpc: "2.0",
        method: "ui/open-link",
        params: { url: "https://example.com" },
      }),
    ).toBeUndefined();
    expect(
      readHtmlRenderLinkRequest({ type: "weave-html-render-link", url: "https://example.com" }),
    ).toBeUndefined();
  });
});

describe("readHtmlRenderAnswerRequest", () => {
  const answer = (text: unknown, id: unknown = "weave-answer-1") => ({
    jsonrpc: "2.0",
    id,
    method: "weave/answer",
    params: { text },
  });

  it("strips control characters and bidi overrides but keeps tabs and line breaks", () => {
    expect(
      readHtmlRenderAnswerRequest(
        answer("  Palette:\tHarbor\r\nNote: \u0007warm\u202egreys\u0000  "),
      ),
    ).toEqual({ id: "weave-answer-1", text: "Palette:\tHarbor\nNote: warmgreys" });
  });

  it("strips invisible and hidden-text characters but keeps emoji joiners", () => {
    const hidden = [
      "­",
      "؜",
      "​",
      "‎",
      "‏",
      " ",
      " ",
      "⁠",
      "﻿",
      "\u{e0001}",
      "\u{e0041}",
      "\u{e007f}",
    ].join("");
    expect(readHtmlRenderAnswerRequest(answer(`Use${hidden} Harbor 👩‍💻 ‌`))).toEqual({
      id: "weave-answer-1",
      text: "Use Harbor 👩‍💻 ‌",
    });
  });

  it("strips fillers, invisible operators, annotations and variation characters", () => {
    const hidden = String.fromCodePoint(
      0x034f,
      0x115f,
      0x1160,
      0x180b,
      0x180f,
      0x2061,
      0x2064,
      0x206a,
      0x206f,
      0x3164,
      0xfe00,
      0xfe0d,
      0xffa0,
      0xfff9,
      0xfffb,
      0x1d173,
      0x1d17a,
      0xe0080,
      0xe0fff,
    );
    expect(readHtmlRenderAnswerRequest(answer(`Use${hidden} Harbor`))).toEqual({
      id: "weave-answer-1",
      text: "Use Harbor",
    });
  });

  it("shortens runs of joiners and presentation selectors but keeps emoji whole", () => {
    const [zwnj, zwj, text, emoji] = [0x200c, 0x200d, 0xfe0e, 0xfe0f].map((code) =>
      String.fromCodePoint(code),
    );
    const flag = `🏳${emoji}${zwj}🌈`;
    const hiddenBits = [zwnj, zwj, zwj, zwnj, text, emoji, zwnj].join("");
    expect(readHtmlRenderAnswerRequest(answer(`Harbor${hiddenBits} ${flag} ok`))).toEqual({
      id: "weave-answer-1",
      text: `Harbor${zwnj} ${flag} ok`,
    });
  });

  it("collapses blank lines made of any whitespace", () => {
    const [nbsp, ideographic] = [0x00a0, 0x3000].map((code) => String.fromCodePoint(code));
    expect(
      readHtmlRenderAnswerRequest(answer(`Harbor\n${nbsp}\n${ideographic}${nbsp}\n\ngreys`)),
    ).toEqual({ id: "weave-answer-1", text: "Harbor\n\ngreys" });
  });

  it("collapses runs of blank lines to one", () => {
    expect(readHtmlRenderAnswerRequest(answer("Harbor\n\n\n\nwarm\n \t\n\ngreys\n\nend"))).toEqual({
      id: "weave-answer-1",
      text: "Harbor\n\nwarm\n\ngreys\n\nend",
    });
  });

  it("refuses text over 4,000 characters instead of truncating it", () => {
    expect(readHtmlRenderAnswerRequest(answer("x".repeat(4_000)))).toEqual({
      id: "weave-answer-1",
      text: "x".repeat(4_000),
    });
    expect(readHtmlRenderAnswerRequest(answer("x".repeat(4_001)))).toEqual({
      id: "weave-answer-1",
      rejected: "too-long",
    });
    expect(readHtmlRenderAnswerRequest(answer("x".repeat(100_000)))).toEqual({
      id: "weave-answer-1",
      rejected: "too-long",
    });
  });

  it("refuses empty or non-text answers and ignores messages that are not answer calls", () => {
    expect(readHtmlRenderAnswerRequest(answer(" \u0000\n "))).toEqual({
      id: "weave-answer-1",
      rejected: "empty",
    });
    expect(readHtmlRenderAnswerRequest(answer({ text: "Harbor" }))).toEqual({
      id: "weave-answer-1",
      rejected: "empty",
    });
    expect(readHtmlRenderAnswerRequest(answer("Harbor", null))).toBeUndefined();
    expect(
      readHtmlRenderAnswerRequest({ ...answer("Harbor"), method: "ui/open-link" }),
    ).toBeUndefined();
    expect(readHtmlRenderAnswerRequest({ ...answer("Harbor"), jsonrpc: "1.0" })).toBeUndefined();
  });
});

describe("readHtmlRenderImageRequest", () => {
  it("accepts only embedded images in an open-image notification", () => {
    const image = (params: unknown) => ({
      jsonrpc: "2.0",
      method: "weave/notifications/open-image",
      params,
    });
    expect(
      readHtmlRenderImageRequest(image({ src: "data:image/png;base64,AA", name: " Chart " })),
    ).toEqual({ images: [{ src: "data:image/png;base64,AA", name: "Chart" }], index: 0 });
    expect(readHtmlRenderImageRequest(image({ src: "data:image/png;base64,YQ==" }))).toEqual({
      images: [{ src: "data:image/png;base64,YQ==", name: "Image" }],
      index: 0,
    });
    const boundaryImage = readHtmlRenderImageRequest(
      image({ src: "data:image/png;base64,YQ==", name: "a".repeat(199) + "😀" }),
    );
    expect(boundaryImage?.images[0]?.name.isWellFormed()).toBe(true);
    expect(boundaryImage?.images[0]?.name).toBe("a".repeat(199));
    expect(readHtmlRenderImageRequest(image({ src: "javascript:alert(1)" }))).toBeUndefined();
    expect(readHtmlRenderImageRequest(image({ src: "https://example.com/a.png" }))).toBeUndefined();
    expect(readHtmlRenderImageRequest(image({ src: "data:text/html,<p>" }))).toBeUndefined();
    expect(readHtmlRenderImageRequest(image({ src: "blob:null/1" }))).toBeUndefined();
  });

  it("keeps the page's other images, dropping unsafe ones, around the clicked image", () => {
    const b = { src: "data:image/png;base64,Yg==", name: "B" };
    const params = {
      ...b,
      images: [
        { src: "data:image/png;base64,YQ==", name: "A" },
        { src: "https://example.com/c.png" },
        b,
        null,
      ],
      index: 2,
    };
    const request = (overrides: object) =>
      readHtmlRenderImageRequest({
        jsonrpc: "2.0",
        method: "weave/notifications/open-image",
        params: { ...params, ...overrides },
      });
    expect(request({})).toEqual({
      images: [{ src: "data:image/png;base64,YQ==", name: "A" }, b],
      index: 1,
    });
    // An index that does not point at the clicked image falls back to that image alone.
    expect(request({ index: 0 })).toEqual({ images: [b], index: 0 });
    expect(request({ index: -1 })).toEqual({ images: [b], index: 0 });
  });
});

describe("htmlRenderFromToolItem", () => {
  const result = { htmlRender: reference, message: "Rendered above your reply." };

  it("reads the reference from each provider's result envelope", () => {
    for (const [toolName, output] of [
      ["mcp__weave__html_render", [{ type: "text", text: JSON.stringify(result) }]],
      ["weave.html_render", { structuredContent: result, content: [] }],
      ["weave-thread_1_html_render", JSON.stringify(result)],
      ["html_render", result],
      // OpenCode 2 Code Mode reports a script's nested html_render call as one `execute` item.
      ["execute", JSON.stringify(result)],
    ] as const) {
      expect(htmlRenderFromToolItem({ toolName, output })).toEqual(reference);
    }
  });
});

describe("readHtmlRenderSelection", () => {
  const place = { left: 1, top: 2, right: 30, bottom: 20, width: 300 };
  const message = (params: unknown) => ({
    jsonrpc: "2.0",
    method: "weave/notifications/selection",
    params,
  });

  it("reads the cleaned text and its place", () => {
    expect(
      readHtmlRenderSelection(message({ text: " Twelve\u202e \u200bqueries ", ...place })),
    ).toEqual({
      text: "Twelve queries",
      box: { left: 1, top: 2, right: 30, bottom: 20 },
      width: 300,
    });
  });

  it.each([
    { text: "" },
    { text: "\u200b \u202e", ...place },
    { text: 7, ...place },
    { text: "a".repeat(32_001), ...place },
    { text: "a", ...place, left: Number.NaN },
    { text: "a", ...place, top: "2" },
    { text: "a", ...place, width: 0 },
    null,
  ])("takes a message without a usable selection as none (%#)", (params) => {
    expect(readHtmlRenderSelection(message(params))).toBe("cleared");
  });

  it("leaves other messages alone", () => {
    expect(readHtmlRenderSelection({ jsonrpc: "2.0", method: "weave/answer" })).toBeUndefined();
    expect(readHtmlRenderSelection("text")).toBeUndefined();
  });
});
