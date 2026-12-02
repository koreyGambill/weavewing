import { EnvironmentId, ProjectId, SourceControlProviderKind } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  applyProjectGroupPresentation,
  buildSidebarProjectPickerEntries,
  buildSidebarProjectPresentationByRef,
  buildSidebarProjectSnapshots,
} from "./sidebarProjectGrouping";
import type { Project } from "./types";

const MAC = EnvironmentId.make("laptop-env");
const WSL = EnvironmentId.make("devbox-env");

function makeProject(id: string, overrides: Partial<Project>): Project {
  return {
    id: ProjectId.make(id),
    environmentId: MAC,
    title: id,
    workspaceRoot: `/Users/alex/code/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("sidebarProjectGrouping unified presentation", () => {
  it("resolves identical icon, label, and pin state regardless of primaryEnvironmentId while keeping local representative", () => {
    const repo = {
      canonicalKey: "github.com/alexdev/weavewing",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "git@github.com:alexDev/weavewing.git",
      },
      provider: SourceControlProviderKind.make("github"),
      owner: "alexDev",
      name: "weavewing",
      displayName: "alexDev/weavewing",
    };
    const macProject = makeProject("ww-mac", {
      environmentId: MAC,
      title: "weavewing",
      workspaceRoot: "/Users/alex/code/weavewing",
      repositoryIdentity: repo,
      faviconPath: "assets/weavewing/mark.svg",
      projectIcon: null,
      pinnedAt: null,
      updatedAt: "2026-12-01T20:08:09.515Z",
    });
    const wslProject = makeProject("ww-wsl", {
      environmentId: WSL,
      title: "weavewing",
      workspaceRoot: "/home/devbox/code/weavewing",
      repositoryIdentity: repo,
      faviconPath: null,
      projectIcon: { kind: "lucide", name: "globe-2", color: "green" },
      pinnedAt: "2026-11-17T13:57:08.446Z",
      updatedAt: "2026-11-19T16:41:44.818Z",
    });
    const settings = {
      sidebarProjectGroupingMode: "repository" as const,
      sidebarProjectGroupingOverrides: {},
    };
    const macSnapshots = buildSidebarProjectSnapshots({
      projects: [macProject, wslProject],
      settings,
      primaryEnvironmentId: MAC,
      resolveEnvironmentLabel: (envId) => (envId === MAC ? "Laptop" : "LinuxBox"),
    });
    const wslSnapshots = buildSidebarProjectSnapshots({
      projects: [macProject, wslProject],
      settings,
      primaryEnvironmentId: WSL,
      resolveEnvironmentLabel: (envId) => (envId === MAC ? "Laptop" : "LinuxBox"),
    });

    expect(macSnapshots).toHaveLength(1);
    expect(wslSnapshots).toHaveLength(1);
    expect(macSnapshots[0]?.displayName).toBe("weavewing");
    expect(wslSnapshots[0]?.displayName).toBe("weavewing");
    expect(macSnapshots[0]?.icon).toEqual(wslSnapshots[0]?.icon);
    expect(macSnapshots[0]?.icon.faviconPath).toBe("assets/weavewing/mark.svg");
    expect(macSnapshots[0]?.icon.projectIcon).toBeNull();
    expect(macSnapshots[0]?.pinned).toBe(true);
    expect(wslSnapshots[0]?.pinned).toBe(true);
    expect(macSnapshots[0]?.environmentId).toBe(MAC);
    expect(wslSnapshots[0]?.environmentId).toBe(WSL);

    const byRef = buildSidebarProjectPresentationByRef(wslSnapshots);
    const presentedWsl = applyProjectGroupPresentation(
      wslProject,
      byRef.get(`${WSL}:${wslProject.id}`),
    );
    expect(presentedWsl.title).toBe("weavewing");
    expect(presentedWsl.icon).toEqual(macSnapshots[0]?.icon);
    expect(presentedWsl.workspaceRoot).toBe("/home/devbox/code/weavewing");
  });

  it("never targets an archived checkout in project pickers while keeping the group's shared presentation", () => {
    const repo = {
      canonicalKey: "github.com/example/weavewing",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "https://github.com/example/weavewing.git",
      },
      provider: SourceControlProviderKind.make("github"),
      owner: "example",
      name: "weavewing",
      displayName: "example/weavewing",
    };
    const archivedMac = makeProject("ww-mac", {
      environmentId: MAC,
      title: "weavewing",
      workspaceRoot: "/Users/alex/code/weavewing",
      repositoryIdentity: repo,
      faviconPath: "assets/weavewing/mark.svg",
      archivedAt: "2026-12-01T12:00:00.000Z",
      updatedAt: "2026-12-01T12:00:00.000Z",
    });
    const activeWsl = makeProject("ww-wsl", {
      environmentId: WSL,
      title: "weavewing",
      workspaceRoot: "/home/dev/code/weavewing",
      repositoryIdentity: repo,
      archivedAt: null,
      updatedAt: "2026-11-20T12:00:00.000Z",
    });
    const groups = buildSidebarProjectSnapshots({
      projects: [archivedMac, activeWsl],
      settings: {
        sidebarProjectGroupingMode: "repository",
        sidebarProjectGroupingOverrides: {},
      },
      primaryEnvironmentId: MAC,
      resolveEnvironmentLabel: (envId) => (envId === MAC ? "Laptop" : "Linux"),
    });

    const allMachineEntries = buildSidebarProjectPickerEntries({
      groups,
      preferredProjectRef: { environmentId: MAC, projectId: archivedMac.id },
      preferredEnvironmentId: MAC,
    });
    expect(allMachineEntries).toHaveLength(1);
    expect(allMachineEntries[0]?.targetProject.environmentId).toBe(WSL);
    expect(allMachineEntries[0]?.targetProject.id).toBe(activeWsl.id);
    expect(allMachineEntries[0]?.group.icon.faviconPath).toBe("assets/weavewing/mark.svg");

    const macOnlyEntries = buildSidebarProjectPickerEntries({
      groups,
      preferredProjectRef: null,
      preferredEnvironmentId: MAC,
      allowedEnvironmentIds: new Set([MAC]),
    });
    expect(macOnlyEntries).toHaveLength(0);
  });

  it("resolves repository owner prefixes only among repositories visible in the filtered picker", () => {
    const aliceRepo = {
      canonicalKey: "github.com/alice/weavewing",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "https://github.com/alice/weavewing.git",
      },
      provider: SourceControlProviderKind.make("github"),
      owner: "alice",
      name: "weavewing",
      displayName: "alice/weavewing",
    };
    const bobRepo = {
      canonicalKey: "github.com/bob/weavewing",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "https://github.com/bob/weavewing.git",
      },
      provider: SourceControlProviderKind.make("github"),
      owner: "bob",
      name: "weavewing",
      displayName: "bob/weavewing",
    };
    const groups = buildSidebarProjectSnapshots({
      projects: [
        makeProject("alice-mac", {
          environmentId: MAC,
          title: "weavewing",
          workspaceRoot: "/Users/alex/code/weavewing",
          repositoryIdentity: aliceRepo,
        }),
        makeProject("bob-wsl", {
          environmentId: WSL,
          title: "weavewing",
          workspaceRoot: "/home/dev/code/weavewing",
          repositoryIdentity: bobRepo,
        }),
      ],
      settings: {
        sidebarProjectGroupingMode: "repository",
        sidebarProjectGroupingOverrides: {},
      },
      primaryEnvironmentId: MAC,
      resolveEnvironmentLabel: (envId) => (envId === MAC ? "Laptop" : "Linux"),
    });

    const allEntries = buildSidebarProjectPickerEntries({
      groups,
      preferredProjectRef: null,
      preferredEnvironmentId: MAC,
    });
    expect(allEntries.map((entry) => entry.group.displayName).sort()).toEqual([
      "alice/weavewing",
      "bob/weavewing",
    ]);

    const macOnlyEntries = buildSidebarProjectPickerEntries({
      groups,
      preferredProjectRef: null,
      preferredEnvironmentId: MAC,
      allowedEnvironmentIds: new Set([MAC]),
    });
    expect(macOnlyEntries).toHaveLength(1);
    expect(macOnlyEntries[0]?.group.displayName).toBe("weavewing");
  });
});
