import * as NodeZlib from "node:zlib";

import { ENVIRONMENT_ACCENTS } from "@weave/client-runtime/environment-accents";
import type { EnvironmentId } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import { buildHomeListFilterMenuItems } from "../../home/home-list-filter-menu";
import { createWorkspaceListHeaderItems } from "./workspace-list-header-items";

function decodePngPixel(uri: string, x: number, y: number) {
  const png = Buffer.from(uri.replace("data:image/png;base64,", ""), "base64");
  expect(png.subarray(1, 4).toString()).toBe("PNG");
  const width = png.readUInt32BE(16);
  const dataLength = png.readUInt32BE(33);
  const pixels = NodeZlib.inflateSync(png.subarray(41, 41 + dataLength));
  const at = y * (1 + width * 4) + 1 + x * 4;
  return { width, rgba: [...pixels.subarray(at, at + 4)] };
}

it("shows an environment's color in the iOS filter menu as an untinted dot", () => {
  const teal = ENVIRONMENT_ACCENTS.find((accent) => accent.name === "Teal")!;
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
  expect(work).toMatchObject({ label: "Work", icon: { type: "image", tinted: false } });
  const icon = work?.type === "action" ? work.icon : undefined;
  if (icon?.type !== "image") throw new Error("expected an image icon");
  const source = icon.source as { uri: string };
  const { width, rgba } = decodePngPixel(source.uri, 21, 21);
  expect(width).toBe(42);
  expect(rgba).toEqual([
    Number.parseInt(teal.light.slice(1, 3), 16),
    Number.parseInt(teal.light.slice(3, 5), 16),
    Number.parseInt(teal.light.slice(5, 7), 16),
    255,
  ]);
  expect(decodePngPixel(source.uri, 0, 0).rgba[3]).toBe(0);
});
