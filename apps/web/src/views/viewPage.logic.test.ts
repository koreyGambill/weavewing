import { ActivityIcon } from "lucide-react";
import { describe, expect, it } from "vite-plus/test";

import {
  resolveHostedViewLayout,
  resolveViewPage,
  viewHosts,
  viewPagePaletteDefinitions,
} from "./viewPage.logic";
import type { ViewDefinition } from "./viewRegistry";

function view(overrides: Partial<ViewDefinition> & Pick<ViewDefinition, "id">): ViewDefinition {
  return {
    title: overrides.id,
    icon: ActivityIcon,
    about: "",
    scope: "global",
    minWidthPx: 280,
    render: () => null,
    ...overrides,
  };
}

const calendar = view({ id: "calendar", page: "/view/$viewId" });
const tileOnly = view({ id: "work-map", page: "/view/$viewId", hosts: ["tile"] });
const links = view({ id: "links", scope: "thread" });
// A wide global view without a page, such as a board before it gets one.
const board = view({ id: "throughput", minWidthPx: 720 });
const definitions = [calendar, tileOnly, links, board];

describe("view pages", () => {
  it("shows a global view with a page and refuses unknown, thread and pageless views", () => {
    expect(resolveViewPage("calendar", definitions)).toEqual({
      kind: "page",
      definition: calendar,
    });
    expect(resolveViewPage("work-map", definitions)).toEqual({ kind: "unknown" });
    expect(resolveViewPage("links", definitions)).toEqual({
      kind: "thread-view",
      definition: links,
    });
    expect(resolveViewPage("throughput", definitions)).toEqual({ kind: "unknown" });
    expect(resolveViewPage("nope", definitions)).toEqual({ kind: "unknown" });
  });

  it("renders a view compact below its minimum width, offering its page when it has one", () => {
    const wide = view({ id: "calendar", minWidthPx: 720, page: "/view/$viewId" });
    expect(resolveHostedViewLayout(wide, { layout: "full", width: 300 })).toEqual({
      layout: "compact",
      openFullSize: true,
    });
    expect(resolveHostedViewLayout(wide, { layout: "full", width: 720 })).toEqual({
      layout: "full",
      openFullSize: false,
    });
    expect(resolveHostedViewLayout(wide, { layout: "compact", width: 900 })).toEqual({
      layout: "compact",
      openFullSize: false,
    });
    expect(resolveHostedViewLayout(board, { layout: "full", width: 300 })).toEqual({
      layout: "compact",
      openFullSize: false,
    });
  });

  it("hosts a view in the panel and tiles by default, and a view listing its hosts only there", () => {
    expect(viewHosts(calendar)).toEqual(["panel", "tile", "page"]);
    expect(viewHosts(links)).toEqual(["panel", "tile"]);
    expect(viewHosts(tileOnly)).toEqual(["tile"]);
  });

  it("offers palette pages only for views on the shared page", () => {
    expect(viewPagePaletteDefinitions(definitions)).toEqual([calendar]);
  });
});
