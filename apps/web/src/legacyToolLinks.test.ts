import { createMemoryHistory } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";

import { legacyViewTarget, redirectLegacyViewLink } from "./legacyToolLinks";
import { getRouter } from "./router";
import { useThreadContextSidebarStore } from "./threadContextSidebarStore";
import { useToolSidebarStore } from "./toolSidebarStore";

describe("legacy tool links", () => {
  it("opens a retired view page's tool in the side panel, with its tab or initiative", () => {
    expect(legacyViewTarget("calendar", {})).toEqual({ view: "calendar" });
    expect(legacyViewTarget("work-map", { tab: "work-map:pull-requests" })).toEqual({
      view: "work-map",
      section: "work-map:pull-requests",
    });
    expect(legacyViewTarget("work-map", { tab: "nope" })).toEqual({ view: "work-map" });
    expect(legacyViewTarget("thread-map", { initiative: "env:group" })).toEqual({
      view: "work-map",
      section: "thread-map:initiative:env:group",
    });
    expect(legacyViewTarget("timeline", {})).toEqual({
      view: "work-map",
      section: "work-map:activity",
    });
    expect(legacyViewTarget("pull-requests", {})).toEqual({
      view: "work-map",
      section: "work-map:pull-requests",
    });
  });

  it("opens an Initiative or Bitwing page link on its Work tab", () => {
    expect(legacyViewTarget("initiative", {})).toEqual({
      view: "work-map",
      section: "work-map:initiative",
    });
    expect(legacyViewTarget("bitwing", {})).toEqual({
      view: "work-map",
      section: "work-map:bitwing",
    });
  });

  it.each([
    ["artifacts", "links:artifacts"],
    ["links", "links:everything"],
  ])("opens the Library at a %s link without a document asked for earlier", (link, section) => {
    vi.stubGlobal("document", { activeElement: null });
    vi.stubGlobal("HTMLElement", Object);
    using _state = {
      [Symbol.dispose]: () => {
        useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
        vi.unstubAllGlobals();
      },
    };
    useThreadContextSidebarStore
      .getState()
      .show("links", { section: "links:artifacts", artifactId: "another-threads-plan" });
    expect(() => redirectLegacyViewLink(link, {}, false)).toThrow();
    expect(useToolSidebarStore.getState()).toMatchObject({
      revealSection: section,
      revealDocument: null,
    });
  });

  it("opens nothing for an unknown view or one the side panel cannot host", () => {
    expect(legacyViewTarget("nope", {})).toBeNull();
    expect(legacyViewTarget("settings", {})).toBeNull();
  });

  it("keeps the retired tool page routes as redirects that render no page", () => {
    const router = getRouter(createMemoryHistory());
    for (const path of ["/view/$viewId", "/pull-requests", "/initiatives/$groupId"] as const) {
      const { options } = router.routesByPath[path];
      expect(options.component, path).toBeUndefined();
      expect(options.beforeLoad, path).toBeTypeOf("function");
    }
  });
});
