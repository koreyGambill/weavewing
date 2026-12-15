import { ENVIRONMENT_ACCENTS } from "@weave/client-runtime/environment-accents";
import type { EnvironmentId } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";

import type { WorkspaceEnvironment } from "../../state/workspaceModel";
import { buildHomeListFilterMenuItems, homeListFilterEnvironments } from "./home-list-filter-menu";

vi.mock("../../lib/environmentAccentDots.generated", async () => {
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

function environment(
  environmentId: string,
  environmentLabel: string,
  isEnabled: boolean,
): WorkspaceEnvironment {
  return {
    environmentId: environmentId as EnvironmentId,
    environmentLabel,
    displayUrl: "",
    isEnabled,
    connectionState: isEnabled ? "connected" : "available",
    connectionError: null,
    connectionErrorTraceId: null,
  };
}

it("offers only switched-on environments, sorted by label", () => {
  expect(
    homeListFilterEnvironments([
      environment("env-studio", "Studio", true),
      environment("env-laptop", "Laptop", false),
      environment("env-desk", "Desk", true),
    ]),
  ).toEqual([
    { environmentId: "env-desk", label: "Desk", connectionState: "connected" },
    { environmentId: "env-studio", label: "Studio", connectionState: "connected" },
  ]);
});

it("marks environments that have a color on this device with a dot in that color", () => {
  const [environmentGroup] = buildHomeListFilterMenuItems({
    environments: [
      { environmentId: "env-work" as EnvironmentId, label: "Work" },
      { environmentId: "env-home" as EnvironmentId, label: "Home" },
    ],
    environmentAccents: { "env-work": "Teal", "env-gone": "Red" },
    appearance: "dark",
    projects: [],
    selectedEnvironmentId: null,
    selectedProjectKey: null,
    onEnvironmentChange: () => {},
    onProjectChange: () => {},
  });
  const teal = ENVIRONMENT_ACCENTS.find((accent) => accent.name === "Teal")!;
  const items = environmentGroup && "items" in environmentGroup ? environmentGroup.items : [];
  expect(items.find((item) => item.id === "environment:env-work")).toMatchObject({
    icon: "circle.fill",
    iconColor: teal.dark,
    iconSource: "Teal-dark.png",
  });
  expect(items.find((item) => item.id === "environment:env-home")).not.toHaveProperty("icon");
});
