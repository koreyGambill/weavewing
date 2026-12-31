import { describe, expect, it } from "vite-plus/test";

import {
  gridColumns,
  gridDrawingBackground,
  gridDrawingSvg,
  gridDrawingUrl,
} from "./visualGrid.ts";

const svgOf = (url: string | null) => {
  expect(url).not.toBeNull();
  return decodeURIComponent(url!.slice("data:image/svg+xml;charset=utf-8,".length));
};

describe("gridDrawingUrl", () => {
  const variables = {
    "--foreground": "#eeeeee",
    "--primary": "#3366ff",
    "--font-sans": '-apple-system, "Segoe UI", sans-serif',
  };

  it("fills the template, resolves theme variables and draws currentColor in the text color", () => {
    const svg = svgOf(
      gridDrawingUrl(
        '<svg viewBox="0 0 24 24" stroke="currentColor">{{mock}}</svg>',
        '<path fill="var(--primary)" stroke="var(--unknown, red)" d="$&"/>',
        variables,
      ),
    );
    expect(svg).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" stroke="currentColor"><style>:root{color:#eeeeee}</style><path fill="#3366ff" stroke="var(--unknown, red)" d="$&"/></svg>',
    );
  });

  it("keeps a drawing's own namespace and takes a whole SVG without a template", () => {
    const own = '<svg xmlns="http://www.w3.org/2000/svg"><rect fill="#f00"/></svg>';
    expect(svgOf(gridDrawingUrl(undefined, own, variables))).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg"><style>:root{color:#eeeeee}</style><rect fill="#f00"/></svg>',
    );
  });

  it("rejects markup that does not start with an svg root, escapes quoted variables and preserves self-closing roots", () => {
    expect(
      gridDrawingUrl(undefined, '<!DOCTYPE svg [<!ENTITY x "a">]><svg>&x;</svg>', variables),
    ).toBeNull();
    expect(gridDrawingUrl(undefined, "<script>alert(1)</script>", variables)).toBeNull();
    expect(
      svgOf(
        gridDrawingUrl(
          '<svg viewBox="0 0 24 24">{{mock}}</svg>',
          '<text font-family="var(--font-sans)">A</text>',
          variables,
        ),
      ),
    ).toContain('font-family="-apple-system, &quot;Segoe UI&quot;, sans-serif"');
    expect(svgOf(gridDrawingUrl(undefined, '<svg viewBox="0 0 24 24" />', variables))).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" />',
    );
  });
});

it("fits as many 88 px tiles with 8 px gaps as the width allows, at least one", () => {
  expect([0, 88, 183, 184, 700].map(gridColumns)).toEqual([1, 1, 1, 2, 7]);
});

it("gives black-only drawings a light surface on dark tiles", () => {
  const template = '<svg viewBox="0 0 24 24" fill="none" stroke="#000">{{mock}}</svg>';
  const drawing = '<path d="M2 2L22 22"/>';
  expect(gridDrawingBackground(template, drawing, "dark")).toBe("#f3f4f6");
  expect(gridDrawingBackground(template, drawing, "light")).toBeUndefined();
  expect(gridDrawingBackground(undefined, `<svg>${drawing}</svg>`, "dark")).toBe("#f3f4f6");
});

it.each([
  ["#111827", "#f3f4f6"],
  ["#1e293b", "#f3f4f6"],
  ["#123", "#f3f4f6"],
  ["#333", "#f3f4f6"],
  ["#1d4ed8", undefined],
  ["#555", undefined],
])("judges ink of %s on a dark tile by its brightest channel", (ink, background) => {
  expect(gridDrawingBackground(`<svg stroke="${ink}">{{mock}}</svg>`, "<path/>", "dark")).toBe(
    background,
  );
});

it("leaves multicolor, theme-aware, and stylesheet-painted drawings on their tile backgrounds", () => {
  for (const drawing of [
    '<path fill="black" stroke="#e11d48"/>',
    '<path fill="black" stroke="\n#e11d48"/>',
    '<path fill="currentColor"/>',
    '<path stroke="var(--primary)"/>',
    "<style>path { fill: blue }</style><path/>",
  ]) {
    expect(gridDrawingBackground("<svg>{{mock}}</svg>", drawing, "dark")).toBeUndefined();
  }
});

it("gives the same themed markup as SVG that the image URL carries", () => {
  const variables = { "--foreground": "#eeeeee", "--primary": "#3366ff" };
  const svg = gridDrawingSvg("<svg>{{mock}}</svg>", '<rect fill="var(--primary)"/>', variables);
  expect(svg).toBe(
    '<svg xmlns="http://www.w3.org/2000/svg"><style>:root{color:#eeeeee}</style><rect fill="#3366ff"/></svg>',
  );
  expect(gridDrawingUrl("<svg>{{mock}}</svg>", '<rect fill="var(--primary)"/>', variables)).toBe(
    `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg!)}`,
  );
  expect(gridDrawingSvg(undefined, "<g/>", variables)).toBeNull();
});
