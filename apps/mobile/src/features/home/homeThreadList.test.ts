import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildHomeProjectScopes,
  buildPresentedProjectByKey,
  findHomeProjectScope,
} from "./homeThreadList";
import { scopedProjectKey } from "../../lib/scopedEntities";
import { makeThreadShellFixture } from "../../test-fixtures";
import { buildThreadListV2Items } from "../threads/threadListV2";

function makeProject(
  input: Partial<EnvironmentProject> & Pick<EnvironmentProject, "environmentId" | "id" | "title">,
): EnvironmentProject {
  return {
    workspaceRoot: `/workspaces/${input.id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...input,
  };
}

function makeThread(
  input: Partial<EnvironmentThreadShell> &
    Pick<EnvironmentThreadShell, "environmentId" | "id" | "projectId" | "title">,
): EnvironmentThreadShell {
  return makeThreadShellFixture({
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    archivedAt: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    ...input,
  });
}

describe("home project scopes", () => {
  it("filters threads across both scratch hosts while retaining the selected environment boundary", () => {
    const localEnvironmentId = EnvironmentId.make("local");
    const remoteEnvironmentId = EnvironmentId.make("remote");
    const projects = [
      makeProject({
        environmentId: localEnvironmentId,
        id: ProjectId.make("scratch-local"),
        title: "No project",
        workspaceRoot: "/local/scratch",
        isScratch: true,
      }),
      makeProject({
        environmentId: remoteEnvironmentId,
        id: ProjectId.make("scratch-remote"),
        title: "No project",
        workspaceRoot: "/remote/scratch",
        isScratch: true,
      }),
      makeProject({
        environmentId: remoteEnvironmentId,
        id: ProjectId.make("ordinary"),
        title: "No project",
      }),
    ];
    const threads = projects.map((project) =>
      makeThread({
        environmentId: project.environmentId,
        projectId: project.id,
        id: ThreadId.make(`thread-${project.id}`),
        title: project.id,
      }),
    );
    const scopes = buildHomeProjectScopes({
      projects,
      environmentId: null,
      projectGroupingMode: "separate",
    });
    expect(scopes).toHaveLength(2);
    const scratchScope = scopes.find((scope) => scope.representative.isScratch)!;
    const filtered = buildThreadListV2Items({
      threads,
      environmentId: null,
      projectRefs: scratchScope.projectRefs,
      searchQuery: "",
      now: "2026-06-01T00:00:00.000Z",
    });
    expect(filtered.items.map((item) => item.thread.id).sort()).toEqual(
      threads
        .slice(0, 2)
        .map((thread) => thread.id)
        .sort(),
    );
    const remoteScopes = buildHomeProjectScopes({
      projects,
      environmentId: remoteEnvironmentId,
      projectGroupingMode: "separate",
    });
    const remoteScratch = remoteScopes.find((scope) => scope.representative.isScratch)!;
    expect(remoteScratch.key).toBe(scratchScope.key);
    expect(remoteScratch.projectRefs).toEqual([
      { environmentId: remoteEnvironmentId, projectId: projects[1]!.id },
    ]);
    expect(
      buildThreadListV2Items({
        threads,
        environmentId: remoteEnvironmentId,
        projectRefs: remoteScratch.projectRefs,
        searchQuery: "",
        now: "2026-06-01T00:00:00.000Z",
      }).items.map((item) => item.thread.id),
    ).toEqual([threads[1]!.id]);
  });

  it("keeps repository identity from an older duplicate when the freshness winner lacks it", () => {
    const localEnvironmentId = EnvironmentId.make("environment-local");
    const remoteEnvironmentId = EnvironmentId.make("environment-remote");
    const repositoryIdentity = {
      canonicalKey: "github.com/pingdotgg/t3code",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "git@github.com:pingdotgg/t3code.git",
      },
    };
    const projects = [
      makeProject({
        environmentId: localEnvironmentId,
        id: ProjectId.make("project-local"),
        title: "t3code",
        repositoryIdentity,
      }),
      makeProject({
        environmentId: remoteEnvironmentId,
        id: ProjectId.make("project-remote-with-identity"),
        title: "t3code",
        workspaceRoot: "/remote/t3code",
        repositoryIdentity,
        updatedAt: "2026-06-01T00:00:00.000Z",
      }),
      makeProject({
        environmentId: remoteEnvironmentId,
        id: ProjectId.make("project-remote-fresh"),
        title: "t3code",
        workspaceRoot: "/remote/t3code/",
        updatedAt: "2026-06-02T00:00:00.000Z",
      }),
    ];

    const scopes = buildHomeProjectScopes({
      projects,
      environmentId: null,
      projectGroupingMode: "repository",
    });

    expect(scopes).toHaveLength(1);
    expect(scopes[0]?.representative.id).toBe(ProjectId.make("project-local"));
    expect(scopes[0]?.projects.map((project) => project.id)).toContain(
      ProjectId.make("project-remote-fresh"),
    );
    expect(scopes[0]?.projectRefs).toHaveLength(3);
  });

  it("does not merge unrelated repositories that share a title", () => {
    const environmentId = EnvironmentId.make("environment-1");
    const projects = ["one", "two"].map((name) =>
      makeProject({
        environmentId,
        id: ProjectId.make(`project-${name}`),
        title: "app",
        repositoryIdentity: {
          canonicalKey: `github.com/example/${name}`,
          locator: {
            source: "git-remote" as const,
            remoteName: "origin",
            remoteUrl: `git@github.com:example/${name}.git`,
          },
        },
      }),
    );

    expect(
      buildHomeProjectScopes({
        projects,
        environmentId: null,
        projectGroupingMode: "repository",
      }),
    ).toHaveLength(2);
  });

  it("prefers an exact scope key over a project ID that collides with it", () => {
    const environmentId = EnvironmentId.make("environment-local");
    const collidingProject = makeProject({
      environmentId,
      id: ProjectId.make("/workspaces/target"),
      title: "Colliding",
      workspaceRoot: "/workspaces/colliding",
    });
    const targetProject = makeProject({
      environmentId,
      id: ProjectId.make("project-target"),
      title: "Target",
      workspaceRoot: "/workspaces/target",
    });
    const scopes = buildHomeProjectScopes({
      projects: [collidingProject, targetProject],
      environmentId: null,
      projectGroupingMode: "separate",
    });
    const targetScope = scopes.find((scope) => scope.title === "Target");
    expect(scopes.map((scope) => scope.title)).toEqual(["Colliding", "Target"]);
    expect(targetScope?.key).toBe("environment-local:/workspaces/target");

    expect(findHomeProjectScope(scopes, "environment-local:/workspaces/target")).toBe(targetScope);
    expect(findHomeProjectScope(scopes, "environment-local:project-target")).toBe(targetScope);
    expect(findHomeProjectScope(scopes, "environment-local:missing")).toBeNull();
    expect(findHomeProjectScope(scopes, null)).toBeNull();
  });

  it("projects unified icon, short repo label, and pin state across machines even under a machine filter", () => {
    const macId = EnvironmentId.make("env-laptop");
    const wslId = EnvironmentId.make("env-devbox");
    const repo = {
      canonicalKey: "github.com/alexdev/weavewing",
      displayName: "alexdev/weavewing",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "https://github.com/alexdev/weavewing.git",
      },
    };
    const macProject = makeProject({
      environmentId: macId,
      id: ProjectId.make("weavewing-mac"),
      title: "weavewing",
      workspaceRoot: "/Users/alex/code/weavewing",
      repositoryIdentity: repo,
      faviconPath: "assets/weavewing/mark.svg",
      pinnedAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
    });
    const wslProject = makeProject({
      environmentId: wslId,
      id: ProjectId.make("weavewing-wsl"),
      title: "t3code",
      workspaceRoot: "/home/devbox/code/weavewing",
      repositoryIdentity: repo,
      projectIcon: { kind: "lucide", name: "globe-2", color: "blue" },
      updatedAt: "2026-11-19T10:00:00.000Z",
    });

    const wslOnlyScopes = buildHomeProjectScopes({
      projects: [wslProject, macProject],
      environmentId: wslId,
      projectGroupingMode: "repository",
    });
    expect(wslOnlyScopes).toHaveLength(1);
    const scope = wslOnlyScopes[0]!;
    expect(scope.title).toBe("weavewing");
    expect(scope.pinned).toBe(true);
    expect(scope.icon).toEqual({
      environmentId: macId,
      workspaceRoot: "/Users/alex/code/weavewing",
      title: "weavewing",
      faviconPath: "assets/weavewing/mark.svg",
      projectIcon: null,
    });
    expect(scope.projectRefs).toEqual([{ environmentId: wslId, projectId: wslProject.id }]);

    const presented = buildPresentedProjectByKey(wslOnlyScopes, [wslProject, macProject]);
    const wslPresented = presented.get(scopedProjectKey(wslId, wslProject.id));
    expect(wslPresented?.title).toBe("weavewing");
    expect(wslPresented?.icon).toEqual(scope.icon);
    expect(wslPresented?.pinnedAt).toBe("2026-12-01T10:00:00.000Z");
  });

  it("matches ~/code across Mac and WSL home directories while keeping scratch separate", () => {
    const macId = EnvironmentId.make("env-laptop");
    const wslId = EnvironmentId.make("env-devbox");
    const macCode = makeProject({
      environmentId: macId,
      id: ProjectId.make("mac-code"),
      title: "code",
      workspaceRoot: "/Users/alex/code",
    });
    const wslCode = makeProject({
      environmentId: wslId,
      id: ProjectId.make("wsl-code"),
      title: "code",
      workspaceRoot: "/home/devbox/code",
    });
    const wslScratch = makeProject({
      environmentId: wslId,
      id: ProjectId.make("wsl-scratch"),
      title: "No project",
      workspaceRoot: "/home/devbox/.t3/scratch",
      isScratch: true,
    });

    const scopes = buildHomeProjectScopes({
      projects: [macCode, wslCode, wslScratch],
      environmentId: null,
      projectGroupingMode: "repository",
      resolveHomeDirectory: (id) => (id === macId ? "/Users/alex" : "/home/devbox"),
    });

    expect(scopes).toHaveLength(2);
    const codeScope = scopes.find((scope) => scope.title === "code");
    expect(codeScope?.projectRefs).toHaveLength(2);
    const scratchScope = scopes.find((scope) => scope.representative.isScratch);
    expect(scratchScope?.title).toBe("No project");
    expect(scratchScope?.projectRefs).toEqual([{ environmentId: wslId, projectId: wslScratch.id }]);
  });

  it("drops the owner prefix when machine filtering leaves only one repository with that short name", () => {
    const macId = EnvironmentId.make("env-laptop");
    const wslId = EnvironmentId.make("env-devbox");
    const projects = [
      makeProject({
        environmentId: macId,
        id: ProjectId.make("alice-ww"),
        title: "weavewing",
        workspaceRoot: "/Users/alex/code/weavewing",
        repositoryIdentity: {
          canonicalKey: "github.com/alice/weavewing",
          displayName: "alice/weavewing",
          owner: "alice",
          name: "weavewing",
          locator: {
            source: "git-remote" as const,
            remoteName: "origin",
            remoteUrl: "https://github.com/alice/weavewing.git",
          },
        },
      }),
      makeProject({
        environmentId: wslId,
        id: ProjectId.make("bob-ww"),
        title: "weavewing",
        workspaceRoot: "/home/dev/code/weavewing",
        repositoryIdentity: {
          canonicalKey: "github.com/bob/weavewing",
          displayName: "bob/weavewing",
          owner: "bob",
          name: "weavewing",
          locator: {
            source: "git-remote" as const,
            remoteName: "origin",
            remoteUrl: "https://github.com/bob/weavewing.git",
          },
        },
      }),
    ];

    const allScopes = buildHomeProjectScopes({
      projects,
      environmentId: null,
      projectGroupingMode: "repository",
    });
    expect(allScopes.map((scope) => scope.title).sort()).toEqual([
      "alice/weavewing",
      "bob/weavewing",
    ]);

    const macScopes = buildHomeProjectScopes({
      projects,
      environmentId: macId,
      projectGroupingMode: "repository",
    });
    expect(macScopes.map((scope) => scope.title)).toEqual(["weavewing"]);
  });

  it("derives archive state from in-scope checkouts so an archived local copy does not force an owner prefix", () => {
    const laptopId = EnvironmentId.make("env-laptop");
    const linuxId = EnvironmentId.make("env-linux");
    const aliceRepo = {
      canonicalKey: "github.com/alice/weavewing",
      displayName: "alice/weavewing",
      owner: "alice",
      name: "weavewing",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "https://github.com/alice/weavewing.git",
      },
    };
    const bobRepo = {
      canonicalKey: "github.com/bob/weavewing",
      displayName: "bob/weavewing",
      owner: "bob",
      name: "weavewing",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "https://github.com/bob/weavewing.git",
      },
    };
    const projects = [
      makeProject({
        environmentId: laptopId,
        id: ProjectId.make("alice-laptop-archived"),
        title: "weavewing",
        workspaceRoot: "/Users/alex/code/alice-weavewing",
        repositoryIdentity: aliceRepo,
        archivedAt: "2026-12-01T00:00:00.000Z",
      }),
      makeProject({
        environmentId: linuxId,
        id: ProjectId.make("alice-linux-active"),
        title: "weavewing",
        workspaceRoot: "/home/devbox/code/alice-weavewing",
        repositoryIdentity: aliceRepo,
        archivedAt: null,
      }),
      makeProject({
        environmentId: laptopId,
        id: ProjectId.make("bob-laptop-active"),
        title: "weavewing",
        workspaceRoot: "/Users/alex/code/bob-weavewing",
        repositoryIdentity: bobRepo,
        archivedAt: null,
      }),
    ];

    const laptopScopes = buildHomeProjectScopes({
      projects,
      environmentId: laptopId,
      projectGroupingMode: "repository",
    });
    const aliceScope = laptopScopes.find((scope) => scope.key === "github.com/alice/weavewing");
    const bobScope = laptopScopes.find((scope) => scope.key === "github.com/bob/weavewing");
    expect(aliceScope?.archived).toBe(true);
    expect(bobScope?.archived).toBe(false);
    expect(bobScope?.title).toBe("weavewing");
  });
});
