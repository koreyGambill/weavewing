import { ActivityIcon } from "lucide-react";
import { describe, expect, it } from "vite-plus/test";

import { resolveHostedViewLayout, viewHosts } from "./viewHost.logic";
import { VIEW_DEFINITIONS, type ViewDefinition } from "./viewRegistry";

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

describe("view hosts", () => {
  it("renders a view compact below its minimum width", () => {
    const wide = view({ id: "calendar", minWidthPx: 720 });
    expect(resolveHostedViewLayout(wide, { layout: "full", width: 300 })).toBe("compact");
    expect(resolveHostedViewLayout(wide, { layout: "full", width: 720 })).toBe("full");
    expect(resolveHostedViewLayout(wide, { layout: "compact", width: 900 })).toBe("compact");
  });

  it("hosts a view in the panel and tiles by default, and a view listing its hosts only there", () => {
    expect(viewHosts(view({ id: "links", scope: "thread" }))).toEqual(["panel", "tile"]);
    expect(viewHosts(view({ id: "work-map", hosts: ["tile"] }))).toEqual(["tile"]);
  });

  it("hosts every registered view beside the conversation, in the side panel or a tile", () => {
    for (const definition of VIEW_DEFINITIONS) {
      expect(viewHosts(definition).length, definition.id).toBeGreaterThan(0);
      for (const host of viewHosts(definition)) expect(["panel", "tile"]).toContain(host);
      expect(Object.keys(definition)).not.toContain("page");
    }
  });
});
