import { EnvironmentId } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import type { Preferences } from "../persistence/mobile-preferences";
import { preferencesWithoutEnvironment } from "./forget-environment-preferences";

it("drops what points at a forgotten server and keeps every other choice", () => {
  const gone = EnvironmentId.make("gone");
  const kept = EnvironmentId.make("kept");
  const controls = {
    state: "open",
    involvement: "all",
    filters: {},
    sort: "updated",
  } as unknown as NonNullable<Preferences["pullRequestListFilters"]>["controls"][string];
  const preferences: Preferences = {
    codeFontSize: 14,
    environmentAccents: { gone: "blue", kept: "green" },
    lastThreadProject: { environmentId: gone, projectId: "secret" },
    threadListFilters: { environmentId: gone, projectKey: "gone:secret" },
    overrideReceiptsSeenThrough: { "gone:thread": 1, "kept:thread": 2 },
    pullRequestListFilters: { environmentId: gone, controls: { gone: controls, kept: controls } },
    workspaceSelections: {
      threads: { environmentId: gone, threadId: "secret" },
      pullRequests: {
        environmentId: kept,
        projectId: "project",
        repository: "acme/app",
        number: 1,
      },
      settings: "general",
    },
  };
  const next = { ...preferences, ...preferencesWithoutEnvironment(preferences, gone) };
  expect(JSON.stringify(next)).not.toMatch(/gone|secret/);
  expect(next).toMatchObject({
    codeFontSize: 14,
    environmentAccents: { kept: "green" },
    overrideReceiptsSeenThrough: { "kept:thread": 2 },
    pullRequestListFilters: { environmentId: null, controls: { kept: controls } },
    workspaceSelections: { pullRequests: { environmentId: kept }, settings: "general" },
  });
  expect(preferencesWithoutEnvironment({}, gone)).toEqual({});

  const threadListFilters = {
    environmentId: null,
    projectKey: null,
    arcs: ["gone:secret-arc", "kept:arc"],
  };
  expect(preferencesWithoutEnvironment({ threadListFilters }, gone)).toEqual({
    threadListFilters: { ...threadListFilters, arcs: ["kept:arc"] },
  });
});
