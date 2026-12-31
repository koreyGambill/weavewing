import type { EnvironmentId } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import { needsStartFolder, startFolderChoices, type StartFolderEnvironment } from "./startFolder";

const id = (name: string) => name as EnvironmentId;
const computer = (
  name: string,
  config: { root?: string; setting?: string } = {},
  phase = "connected",
) =>
  ({
    environmentId: id(name),
    label: name,
    connection: { phase },
    serverConfig: {
      legacyScratchWorkspaceRoot: "/data/scratch",
      ...(config.root === undefined ? {} : { scratchWorkspaceRoot: config.root }),
      settings: { scratchStartDirectory: config.setting ?? "~/code" },
    },
  }) as unknown as StartFolderEnvironment;
const scratchOn = (name: string) =>
  ({ kind: "scratch", environmentId: id(name), unavailable: null }) as const;

it("asks for a folder where the chosen one is refused or missing, and nowhere else", () => {
  const environments = [
    computer("ready", { root: "/home/me/code" }),
    computer("missing", { root: "/data/scratch" }),
  ];
  expect(needsStartFolder({ kind: "none" }, environments)).toBe(true);
  expect(needsStartFolder(scratchOn("ready"), environments)).toBe(false);
  expect(needsStartFolder(scratchOn("missing"), environments)).toBe(true);
  const project = { environmentId: id("missing"), projectId: "project" } as never;
  expect(
    needsStartFolder({ kind: "project", projectRef: project, unavailable: null }, environments),
  ).toBe(false);
});

it("suggests a missing folder to be made, but not a refused one", () => {
  const choices = startFolderChoices(
    [
      computer("missing", { root: "/data/scratch", setting: "~/work" }),
      computer("refused", { setting: "~/repository" }),
      computer("offline", {}, "offline"),
      computer("read-only"),
    ],
    (environmentId) => environmentId !== id("read-only"),
  );
  expect(choices.map(({ label, folder }) => [label, folder])).toEqual([
    ["missing", "~/work"],
    ["refused", "~/code"],
  ]);
});
