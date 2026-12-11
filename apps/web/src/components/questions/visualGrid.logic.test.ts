import { describe, expect, it } from "vite-plus/test";

import { gridColumns, gridDrawingUrl } from "./visualGrid.logic";

const svgOf = (url: string) =>
  decodeURIComponent(url.slice("data:image/svg+xml;charset=utf-8,".length));

describe("gridDrawingUrl", () => {
  const variables = { "--foreground": "#eeeeee", "--primary": "#3366ff" };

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
});

it("fits as many 88 px tiles with 8 px gaps as the width allows, at least one", () => {
  expect([0, 88, 183, 184, 700].map(gridColumns)).toEqual([1, 1, 1, 2, 7]);
});
