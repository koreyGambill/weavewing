import type { EnvironmentId } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import {
  expandHomeFolder,
  needsStartFolder,
  pickStartFolderChoice,
  startFolderChoices,
  type StartFolderEnvironment,
} from "./startFolder";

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

it("keeps the folder a computer uses already, so an answer overwrites nothing there", () => {
  const [choice] = startFolderChoices(
    [computer("tower", { root: "/home/me/work", setting: "~/work" })],
    () => true,
  );
  expect(choice).toMatchObject({ folder: "~/work", isInUse: true });
});

it("begins with the computer of the thread, not with this app's own", () => {
  const choices = startFolderChoices(
    [computer("own", { root: "/home/me/code" }), computer("tower", { root: "/data/scratch" })],
    () => true,
  );
  const begin = (...ids: Array<string | null>) =>
    pickStartFolderChoice(choices, ...ids.map((name) => (name === null ? null : id(name))))?.label;
  expect(begin(null, "tower", "own")).toBe("tower");
  expect(begin("own", "tower", "own")).toBe("own");
  expect(begin(null, null, "own")).toBe("own");
  expect(begin(null, "gone", null)).toBe("own");
});

it("finds a folder's entry under its full path", () => {
  expect(expandHomeFolder("~/code", "/home/me")).toBe("/home/me/code");
  expect(expandHomeFolder("~/code", undefined)).toBe("~/code");
  expect(expandHomeFolder("/srv/code", "/home/me")).toBe("/srv/code");
});
