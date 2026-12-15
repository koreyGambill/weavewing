import type { EnvironmentId } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";

import { buildHomeListFilterMenuItems } from "../../home/home-list-filter-menu";
import { createWorkspaceListHeaderItems } from "./workspace-list-header-items";

vi.mock("../../../lib/environmentAccentDots.generated", async () => {
  const { ENVIRONMENT_ACCENTS } = await import("@weave/client-runtime/environment-accents");
  return {
    ENVIRONMENT_ACCENT_DOT_SOURCES: Object.fromEntries(
      ENVIRONMENT_ACCENTS.map((accent) => [
        accent.name,
        { light: `${accent.name}-light.png`, dark: `${accent.name}-dark.png` },
      ]),
    ),
  };
});

it("shows an environment's color in the iOS filter menu as an untinted dot", () => {
  const [header] = createWorkspaceListHeaderItems({
    filter: {
      accessibilityLabel: "Filter",
      icon: "line.3.horizontal.decrease",
      title: "Filter",
      items: buildHomeListFilterMenuItems({
        environments: [
          { environmentId: "env-work" as EnvironmentId, label: "Work" },
          { environmentId: "env-home" as EnvironmentId, label: "Home" },
        ],
        environmentAccents: { "env-work": "Teal" },
        appearance: "light",
        projects: [],
        selectedEnvironmentId: null,
        selectedProjectKey: null,
        onEnvironmentChange: () => {},
        onProjectChange: () => {},
      }),
    },
  });
  if (header?.type !== "menu") throw new Error("expected the filter menu");
  const [environmentMenu] = header.menu.items;
  if (environmentMenu?.type !== "submenu") throw new Error("expected the environment submenu");
  const [, work, home] = environmentMenu.items;

  expect(home).toMatchObject({ label: "Home", icon: undefined });
  expect(work).toMatchObject({
    label: "Work",
    icon: { type: "image", source: "Teal-light.png", tinted: false },
  });
});
