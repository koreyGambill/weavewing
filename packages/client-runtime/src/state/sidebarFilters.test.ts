import type { SidebarFilters } from "@weave/contracts/settings";
import { describe, expect, it } from "@effect/vitest";

import {
  computerFilterValues,
  filterChoicesOf,
  filtersOf,
  NO_FILTER_VALUES,
  OTHER_COMPUTERS,
  passesFilter,
  sidebarFilterMode,
  type SidebarFilterChoices,
  THIS_COMPUTER,
  toggleFilterChoice,
} from "./sidebarFilters.ts";

const nothing: SidebarFilterChoices = { only: NO_FILTER_VALUES, hide: NO_FILTER_VALUES };
const show = { automation: "show", remoteSubagents: "hide" } as const;

describe("toggleFilterChoice", () => {
  it("takes a value off when it is pressed the same way again", () => {
    for (const mode of ["only", "hide"] as const) {
      const on = toggleFilterChoice(nothing, "provider", "codex", mode);
      expect(sidebarFilterMode(on, "provider", "codex")).toBe(mode);
      expect(toggleFilterChoice(on, "provider", "codex", mode)).toEqual(nothing);
    }
  });

  it("moves a value from shown alone to left out, and keeps the others", () => {
    const both = ["codex", "claudeAgent"].reduce(
      (choices, id) => toggleFilterChoice(choices, "provider", id, "only"),
      nothing,
    );
    const moved = toggleFilterChoice(both, "provider", "codex", "hide");
    expect(moved.only.provider).toEqual(["claudeAgent"]);
    expect(moved.hide.provider).toEqual(["codex"]);
  });
});

it("shows an arc alone where it is asked to leave it out", () => {
  expect(toggleFilterChoice(nothing, "arc", "spring", "hide").only.arc).toEqual(["spring"]);
});

it("adds up what is shown alone, and lets what is left out win", () => {
  expect(passesFilter([], [], ["shop"])).toBe(true);
  expect(passesFilter(["shop", "team"], [], ["team"])).toBe(true);
  expect(passesFilter(["shop", "team"], [], [])).toBe(false);
  expect(passesFilter(["shop"], ["urgent"], ["shop", "urgent"])).toBe(false);
  expect(passesFilter([], ["urgent"], [])).toBe(true);
});

it("filters by this or another computer only where that is known", () => {
  expect(computerFilterValues("desk", true)).toEqual(["desk", THIS_COMPUTER]);
  expect(computerFilterValues("desk", false)).toEqual(["desk", OTHER_COMPUTERS]);
  expect(computerFilterValues("desk", null)).toEqual(["desk"]);
});

describe("saved filters", () => {
  it("reads one saved before several labels and values to leave out existed", () => {
    const old: SidebarFilters = {
      ...show,
      projects: ["shop"],
      computers: [],
      label: "urgent",
      arc: "spring",
    };
    expect(filterChoicesOf(old)).toEqual({
      only: { ...NO_FILTER_VALUES, project: ["shop"], label: ["urgent"], arc: ["spring"] },
      hide: NO_FILTER_VALUES,
    });
  });

  it("gives back every choice it saved", () => {
    const choices: SidebarFilterChoices = {
      only: { ...NO_FILTER_VALUES, provider: ["codex"], label: ["shop", "team"], arc: ["spring"] },
      hide: { ...NO_FILTER_VALUES, project: ["blog"], computer: [OTHER_COMPUTERS] },
    };
    const saved = filtersOf(choices, show);
    expect(filterChoicesOf(saved)).toEqual(choices);
    // An older version reads one label and one arc, and no label where there are two.
    expect(saved).toMatchObject({ label: null, arc: "spring" });
  });
});
