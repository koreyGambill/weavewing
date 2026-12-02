import { EnvironmentId, ProjectId, SourceControlProviderKind } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentProject } from "./models.ts";
import { chooseLoadBalancedEnvironment } from "../load-balancing.ts";
import { scratchProjectFolderLabel, scratchProjectLabel } from "../operations/projects.ts";
import { deriveEnvironmentHomeDirectory } from "./projects.ts";
import {
  buildProjectGroups,
  buildProjectPresentationByRef,
  deriveLogicalProjectKeyFromSettings,
  pickableProjectGroups,
  derivePhysicalProjectKey,
  resolveScratchProjectScopeKey,
  sortProjectsByGroupOrder,
  type ProjectGroupingSettings,
} from "./projectGrouping.ts";

const environmentId = EnvironmentId.make("environment");

describe("load balancing shared project machines", () => {
  const now = 100_000;
  const resources = {
    sampledAt: now,
    cpuUtilization: 0.2,
    cpuCount: 8,
    availableMemoryBytes: 8_000,
    totalMemoryBytes: 16_000,
  };

  it("compares three machines using free capacity and preference", () => {
    const candidates = [
      { environmentId: "busy", resources: { ...resources, cpuUtilization: 0.9 }, weight: 1 },
      { environmentId: "idle", resources, weight: 1 },
      { environmentId: "preferred", resources: { ...resources, cpuCount: 4 }, weight: 3 },
    ];
    expect(chooseLoadBalancedEnvironment(candidates, now)).toBe("preferred");
    expect(chooseLoadBalancedEnvironment(candidates.slice(0, 2), now)).toBe("idle");
  });

  it("rejects stale, unknown, excluded and saturated machines", () => {
    expect(
      chooseLoadBalancedEnvironment(
        [
          {
            environmentId: "stale",
            resources: { ...resources, sampledAt: now - 15_001 },
            weight: 1,
          },
          { environmentId: "unknown", resources: null, weight: 1 },
          {
            environmentId: "no-cpu-sample",
            resources: { ...resources, cpuUtilization: null },
            weight: 1,
          },
          { environmentId: "excluded", resources, weight: 0 },
          {
            environmentId: "cpu-full",
            resources: { ...resources, cpuUtilization: 0.95 },
            weight: 1,
          },
          {
            environmentId: "memory-full",
            resources: { ...resources, availableMemoryBytes: 100 },
            weight: 1,
          },
        ],
        now,
      ),
    ).toBeNull();
  });

  it("uses client receipt time when host clocks differ", () => {
    const candidate = {
      environmentId: "different-clock",
      resources: { ...resources, sampledAt: now + 60_000 },
      receivedAt: now,
      weight: 1,
    };
    expect(chooseLoadBalancedEnvironment([candidate], now)).toBe("different-clock");
    expect(chooseLoadBalancedEnvironment([candidate], now + 15_001)).toBeNull();
  });
});
const repositoryIdentity = {
  canonicalKey: "github.com/t3tools/t3code",
  locator: {
    source: "git-remote" as const,
    remoteName: "upstream",
    remoteUrl: "https://github.com/t3tools/t3code.git",
  },
  provider: SourceControlProviderKind.make("github"),
  owner: "t3tools",
  name: "t3code",
  displayName: "T3 Code",
};

function makeProject(
  id: string,
  workspaceRoot: string,
  overrides: Partial<EnvironmentProject> = {},
): EnvironmentProject {
  return {
    environmentId,
    id: ProjectId.make(id),
    title: id,
    workspaceRoot,
    repositoryIdentity,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    ...overrides,
  };
}

function settings(
  mode: ProjectGroupingSettings["sidebarProjectGroupingMode"],
  overrides: ProjectGroupingSettings["sidebarProjectGroupingOverrides"] = {},
): ProjectGroupingSettings {
  return {
    sidebarProjectGroupingMode: mode,
    sidebarProjectGroupingOverrides: overrides,
  };
}

describe("buildProjectGroups", () => {
  it.each(["repository", "repository_path", "separate"] as const)(
    "keeps scratch project ownership separate by default in %s mode",
    (mode) => {
      const projects = [
        makeProject("scratch-local", "/local/scratch", {
          isScratch: true,
          repositoryIdentity: null,
        }),
        makeProject("scratch-remote", "/remote/scratch", {
          environmentId: EnvironmentId.make("remote"),
          isScratch: true,
          repositoryIdentity: null,
        }),
      ];
      const groups = buildProjectGroups({ projects, settings: settings(mode) });
      expect(groups.map((group) => group.key)).toEqual(projects.map(derivePhysicalProjectKey));
      expect(groups.map((group) => group.memberProjectRefs)).toEqual(
        projects.map((project) => [
          { environmentId: project.environmentId, projectId: project.id },
        ]),
      );
      expect(
        buildProjectGroups({ projects, settings: settings(mode), groupScratchProjects: true }),
      ).toHaveLength(1);
    },
  );

  it.each(["repository", "repository_path", "separate"] as const)(
    "migrates a pre-config %s scratch selection and retains it after the original host is removed",
    (mode) => {
      const local = makeProject("scratch-local", "/local/repo/scratch", {
        repositoryIdentity: { ...repositoryIdentity, rootPath: "/local/repo" },
      });
      const remote = makeProject("scratch-remote", "/remote/scratch", {
        environmentId: EnvironmentId.make("remote"),
        repositoryIdentity: null,
        isScratch: true,
      });
      const groupingSettings = settings(mode);
      const selectedBeforeConfig = deriveLogicalProjectKeyFromSettings(local, groupingSettings);
      const loaded = [{ ...local, isScratch: true as const }, remote];
      const migrated = resolveScratchProjectScopeKey(
        selectedBeforeConfig,
        loaded,
        groupingSettings,
      );
      const scratchKey = buildProjectGroups({
        projects: loaded,
        settings: groupingSettings,
        groupScratchProjects: true,
      })[0]!.key;
      expect(migrated).toBe(scratchKey);
      expect(resolveScratchProjectScopeKey(migrated, [remote], groupingSettings)).toBe(scratchKey);
      expect(
        buildProjectGroups({
          projects: [remote],
          settings: groupingSettings,
          groupScratchProjects: true,
        })[0]?.memberProjectRefs,
      ).toEqual([{ environmentId: remote.environmentId, projectId: remote.id }]);
    },
  );

  it("retains a repository filter that still belongs to an ordinary project", () => {
    const scratch = makeProject("scratch", "/scratch", { isScratch: true });
    const ordinary = makeProject("ordinary", "/ordinary");
    const key = deriveLogicalProjectKeyFromSettings(ordinary, settings("repository"));
    expect(resolveScratchProjectScopeKey(key, [scratch, ordinary])).toBe(key);
  });

  it.each(["repository", "repository_path", "separate"] as const)(
    "coalesces scratch homes in %s mode without merging ordinary same-title projects",
    (mode) => {
      const remoteEnvironmentId = EnvironmentId.make("remote");
      const projects = [
        makeProject("scratch-local", "/local/scratch", {
          title: "No project",
          isScratch: true,
          repositoryIdentity: null,
        }),
        makeProject("scratch-remote", "/remote/scratch", {
          title: "No project",
          environmentId: remoteEnvironmentId,
          isScratch: true,
        }),
        makeProject("scratch-duplicate", "/remote/scratch/", {
          title: "No project",
          environmentId: remoteEnvironmentId,
          isScratch: true,
          repositoryIdentity: null,
          updatedAt: "2026-07-02T00:00:00.000Z",
        }),
        makeProject("ordinary", "/ordinary", { title: "No project" }),
        makeProject("reserved-collision", "/other", {
          title: "No project",
          repositoryIdentity: { ...repositoryIdentity, canonicalKey: "\0no-project" },
        }),
      ];
      const groups = buildProjectGroups({
        projects,
        groupScratchProjects: true,
        settings: settings(mode, { [derivePhysicalProjectKey(projects[0]!)]: "separate" }),
        preferredEnvironmentId: remoteEnvironmentId,
      });
      expect(groups).toHaveLength(3);
      const scratch = groups.find((group) => group.representative.isScratch)!;
      expect(scratch.label).toBe("No project");
      const config = {
        scratchWorkspaceRoot: "/remote/scratch/",
        legacyScratchWorkspaceRoot: "/remote/.t3/scratch",
        settings: { scratchStartDirectory: "~/scratch" },
      };
      const labelled = buildProjectGroups({
        projects,
        groupScratchProjects: true,
        settings: settings(mode, { [derivePhysicalProjectKey(projects[0]!)]: "separate" }),
        preferredEnvironmentId: remoteEnvironmentId,
        scratchLabel: (project) => scratchProjectFolderLabel(project, config),
      });
      expect(labelled.find((group) => group.representative.isScratch)?.label).toBe("scratch");
      const sameLabel = buildProjectGroups({
        projects: projects.slice(0, 3),
        groupScratchProjects: true,
        settings: settings(mode),
        scratchLabel: () => "~/code",
      });
      expect(sameLabel[0]?.label).toBe("~/code");
      const legacyScratchOnly = buildProjectGroups({
        projects: [{ ...projects[0]!, workspaceRoot: "/remote/.t3/scratch" }],
        groupScratchProjects: true,
        settings: settings(mode),
        scratchLabel: (project) => scratchProjectFolderLabel(project, config),
      });
      expect(legacyScratchOnly[0]?.label).toBe("No project");
      const ungrouped = buildProjectGroups({
        projects: [projects[0]!, { ...projects[1]!, title: "Notes" }],
        settings: settings("separate"),
      });
      expect(ungrouped.map((group) => group.label)).toEqual(["No project", "Notes"]);
      // A renamed default folder keeps its name everywhere, grouped or not.
      const renamed = buildProjectGroups({
        projects: projects.map((project) =>
          project.isScratch ? { ...project, title: "Notes" } : project,
        ),
        groupScratchProjects: true,
        settings: settings(mode, { [derivePhysicalProjectKey(projects[0]!)]: "separate" }),
        preferredEnvironmentId: remoteEnvironmentId,
        scratchLabel: (project) => scratchProjectFolderLabel(project, config),
      });
      expect(renamed.find((group) => group.representative.isScratch)?.label).toBe("Notes");
      expect(
        scratchProjectLabel({ workspaceRoot: "/remote/scratch/", title: "Notes" }, config),
      ).toBe("Notes");
      expect(
        scratchProjectLabel({ workspaceRoot: "/remote/scratch/", title: "No project" }, config),
      ).toBe("~/scratch");
      // Legacy scratch always labels as "No project", while an unknown older path keeps its path.
      expect(scratchProjectFolderLabel({ workspaceRoot: "/remote/.t3/scratch" }, config)).toBe(
        "No project",
      );
      expect(scratchProjectFolderLabel({ workspaceRoot: "/old/scratch" }, config)).toBe(
        "/old/scratch",
      );
      expect(scratch.representative.id).toBe(projects[2]?.id);
      expect(scratch.members).toHaveLength(2);
      expect(scratch.memberProjectRefs).toEqual(
        projects.slice(0, 3).map((project) => ({
          environmentId: project.environmentId,
          projectId: project.id,
        })),
      );
      expect(resolveScratchProjectScopeKey(derivePhysicalProjectKey(projects[1]!), projects)).toBe(
        scratch.key,
      );
      expect(resolveScratchProjectScopeKey(derivePhysicalProjectKey(projects[3]!), projects)).toBe(
        derivePhysicalProjectKey(projects[3]!),
      );
      expect(groups.filter((group) => !group.representative.isScratch)).toHaveLength(2);
    },
  );

  it("preserves every physical clone as a selectable member in repository modes", () => {
    const projects = [
      makeProject("t3code", "/work/t3code"),
      makeProject("t3code-2", "/work/t3code-2"),
      makeProject("t3code-3", "/work/t3code-3"),
    ];

    for (const mode of ["repository", "repository_path"] as const) {
      const groups = buildProjectGroups({ projects, settings: settings(mode) });
      expect(groups).toHaveLength(1);
      expect(groups[0]?.members.map((member) => member.project.id)).toEqual([
        "t3code",
        "t3code-2",
        "t3code-3",
      ]);
      expect(groups[0]?.memberProjectRefs).toHaveLength(3);
    }
  });

  it("keeps a fork apart from its upstream checkout and labels each by short name unless names collide", () => {
    const fork = makeProject("fork", "/work/t3code-fork", {
      repositoryIdentity: {
        ...repositoryIdentity,
        origin: {
          canonicalKey: "github.com/julius/t3code-fork",
          displayName: "julius/t3code-fork",
        },
      },
    });
    const forkWorktree = makeProject("fork-2", "/work/t3code-fork-2", {
      repositoryIdentity: fork.repositoryIdentity,
    });
    const projects = [makeProject("t3code", "/work/t3code"), fork, forkWorktree];

    const groups = buildProjectGroups({ projects, settings: settings("repository") });
    expect(groups.map((group) => group.key)).toEqual([
      "github.com/t3tools/t3code",
      "github.com/julius/t3code-fork",
    ]);
    expect(groups[1]?.members.map((member) => member.project.id)).toEqual(["fork", "fork-2"]);
    expect(groups.map((group) => group.label)).toEqual(["t3code", "t3code-fork"]);

    // When a fork shares the same short name as upstream, both add their owner.
    const sameNameFork = makeProject("same-fork", "/work/same-fork", {
      repositoryIdentity: {
        ...repositoryIdentity,
        origin: {
          canonicalKey: "github.com/julius/t3code",
          displayName: "julius/t3code",
        },
      },
    });
    const colliding = buildProjectGroups({
      projects: [makeProject("t3code", "/work/t3code"), sameNameFork],
      settings: settings("repository"),
    });
    expect(colliding.map((group) => group.label)).toEqual(["T3 Code", "julius/t3code"]);
  });

  // regression: #15049 a rename to the repository name snapped back to the display path
  it("labels a renamed group by its custom title even when two repositories share a short name", () => {
    const folderTitles = [
      makeProject("t3code", "/work/t3code", { title: "t3code" }),
      makeProject("t3code-2", "/work/t3code-2", { title: "t3code" }),
    ];
    const otherOwner = makeProject("other-t3code", "/work/other-t3code", {
      title: "t3code",
      repositoryIdentity: {
        ...repositoryIdentity,
        canonicalKey: "github.com/other/t3code",
        owner: "other",
        name: "t3code",
        displayName: "other/t3code",
      },
    });
    const renamed = folderTitles.map((project) => ({ ...project, hasCustomTitle: true }));

    expect(
      buildProjectGroups({
        projects: [...folderTitles, otherOwner],
        settings: settings("repository"),
      }).map((group) => group.label),
    ).toEqual(["T3 Code", "other/t3code"]);
    expect(
      buildProjectGroups({
        projects: [...renamed, otherOwner],
        settings: settings("repository"),
      }).map((group) => group.label),
    ).toEqual(["t3code", "t3code"]);
  });

  it("uses short repository names and compares owner/displayName case-insensitively on collision", () => {
    const mac = EnvironmentId.make("laptop-env");
    const wsl = EnvironmentId.make("devbox-env");
    const xwingMac = makeProject("xwing-mac", "/work/xwing", {
      environmentId: mac,
      title: "xwing",
      repositoryIdentity: {
        canonicalKey: "github.com/alexdev/xwing",
        locator: {
          source: "git-remote",
          remoteName: "origin",
          remoteUrl: "git@github.com:alexDev/xwing.git",
        },
        owner: "alexDev",
        name: "xwing",
        displayName: "alexDev/xwing",
      },
    });
    const xwingWsl = makeProject("xwing-wsl", "/remote/xwing", {
      environmentId: wsl,
      title: "xwing",
      repositoryIdentity: {
        canonicalKey: "github.com/alexdev/xwing",
        locator: {
          source: "git-remote",
          remoteName: "origin",
          remoteUrl: "git@github.com:alexdev/xwing",
        },
        owner: "alexdev",
        name: "xwing",
        displayName: "alexdev/xwing",
      },
    });
    const weavewingMac = makeProject("ww-mac", "/work/weavewing", {
      environmentId: mac,
      title: "weavewing",
      repositoryIdentity: {
        canonicalKey: "github.com/alexdev/weavewing",
        locator: {
          source: "git-remote",
          remoteName: "origin",
          remoteUrl: "git@github.com:alexDev/weavewing.git",
        },
        owner: "alexDev",
        name: "weavewing",
        displayName: "alexDev/weavewing",
      },
    });
    const weavewingWsl = makeProject("ww-wsl", "/remote/weavewing", {
      environmentId: wsl,
      title: "weavewing",
      repositoryIdentity: weavewingMac.repositoryIdentity,
    });

    const groups = buildProjectGroups({
      projects: [xwingMac, xwingWsl, weavewingMac, weavewingWsl],
      settings: settings("repository"),
    });
    expect(groups.map((group) => group.label)).toEqual(["xwing", "weavewing"]);

    // Adding a second distinct repository named "xwing" disambiguates both with canonical lowercase owner/name.
    const acmeXwing = makeProject("acme-xwing", "/work/acme-xwing", {
      environmentId: mac,
      title: "xwing",
      repositoryIdentity: {
        canonicalKey: "github.com/acme/xwing",
        locator: {
          source: "git-remote",
          remoteName: "origin",
          remoteUrl: "https://github.com/acme/xwing.git",
        },
        owner: "acme",
        name: "xwing",
        displayName: "acme/xwing",
      },
    });
    const macView = buildProjectGroups({
      projects: [xwingMac, xwingWsl, acmeXwing],
      settings: settings("repository"),
      preferredEnvironmentId: mac,
    });
    const wslView = buildProjectGroups({
      projects: [xwingMac, xwingWsl, acmeXwing],
      settings: settings("repository"),
      preferredEnvironmentId: wsl,
    });
    expect(macView.map((group) => group.label)).toEqual(["alexdev/xwing", "acme/xwing"]);
    expect(wslView.map((group) => group.label)).toEqual(["alexdev/xwing", "acme/xwing"]);
  });

  it("picks the same icon and pin presentation regardless of preferredEnvironmentId", () => {
    const mac = EnvironmentId.make("laptop-env");
    const wsl = EnvironmentId.make("devbox-env");
    const macProject = makeProject("ww-mac", "/Users/alex/code/weavewing", {
      environmentId: mac,
      title: "weavewing",
      faviconPath: "assets/weavewing/mark.svg",
      projectIcon: null,
      pinnedAt: null,
      updatedAt: "2026-12-01T20:08:09.515Z",
    });
    const wslProject = makeProject("ww-wsl", "/home/devbox/code/weavewing", {
      environmentId: wsl,
      title: "weavewing",
      faviconPath: null,
      projectIcon: { kind: "lucide", name: "globe-2", color: "green" },
      pinnedAt: "2026-11-17T13:57:08.446Z",
      updatedAt: "2026-11-19T16:41:44.818Z",
    });

    const macGroups = buildProjectGroups({
      projects: [macProject, wslProject],
      settings: settings("repository"),
      preferredEnvironmentId: mac,
    });
    const wslGroups = buildProjectGroups({
      projects: [macProject, wslProject],
      settings: settings("repository"),
      preferredEnvironmentId: wsl,
    });

    expect(macGroups[0]?.icon).toEqual(wslGroups[0]?.icon);
    expect(macGroups[0]?.icon).toEqual({
      environmentId: mac,
      workspaceRoot: "/Users/alex/code/weavewing",
      title: "t3code",
      faviconPath: "assets/weavewing/mark.svg",
      projectIcon: null,
    });
    expect(macGroups[0]?.pinned).toBe(true);
    expect(wslGroups[0]?.pinned).toBe(true);
    expect(macGroups[0]?.pinnedAt).toBe("2026-11-17T13:57:08.446Z");
    expect(wslGroups[0]?.pinnedAt).toBe("2026-11-17T13:57:08.446Z");
    // Local representative still tracks preferredEnvironmentId for checkout actions.
    expect(macGroups[0]?.representative.environmentId).toBe(mac);
    expect(wslGroups[0]?.representative.environmentId).toBe(wsl);

    // Explicitly customized member beats an uncustomized member even with a newer updatedAt.
    const uncustomizedNewer = makeProject("ww-mac-auto", "/Users/alex/code/weavewing", {
      environmentId: mac,
      faviconPath: null,
      projectIcon: null,
      updatedAt: "2026-12-02T00:00:00.000Z",
    });
    const customizedOlder = makeProject("ww-wsl-icon", "/home/devbox/code/weavewing", {
      environmentId: wsl,
      faviconPath: null,
      projectIcon: { kind: "lucide", name: "globe-2", color: "green" },
      updatedAt: "2026-11-19T16:41:44.818Z",
    });
    const customizedWins = buildProjectGroups({
      projects: [uncustomizedNewer, customizedOlder],
      settings: settings("repository"),
      preferredEnvironmentId: mac,
    });
    expect(customizedWins[0]?.icon.projectIcon).toEqual({
      kind: "lucide",
      name: "globe-2",
      color: "green",
    });

    // buildProjectPresentationByRef exposes the same icon, label, and pin for every member ref.
    const byRef = buildProjectPresentationByRef(wslGroups);
    expect(byRef.get(`${mac}:${macProject.id}`)).toEqual(byRef.get(`${wsl}:${wslProject.id}`));
  });

  it("matches non-repository folders by home-relative path while keeping non-home folders and scratch separate", () => {
    const mac = EnvironmentId.make("laptop-env");
    const wsl = EnvironmentId.make("devbox-env");
    const win = EnvironmentId.make("win");
    const projects = [
      makeProject("code-mac", "/Users/alex/code", {
        environmentId: mac,
        title: "code",
        repositoryIdentity: null,
      }),
      makeProject("code-wsl", "/home/devbox/code", {
        environmentId: wsl,
        title: "code",
        repositoryIdentity: null,
      }),
      makeProject("code-win", "C:\\Users\\alex\\Code", {
        environmentId: win,
        title: "Code",
        repositoryIdentity: null,
      }),
      makeProject("tmp-wsl", "/tmp/work", {
        environmentId: wsl,
        title: "work",
        repositoryIdentity: null,
      }),
      makeProject("tmp-mac", "/tmp/work", {
        environmentId: mac,
        title: "work",
        repositoryIdentity: null,
      }),
      makeProject("scratch-wsl", "/home/devbox/.t3/scratch", {
        environmentId: wsl,
        title: "No project",
        repositoryIdentity: null,
        isScratch: true,
      }),
    ];

    const groups = buildProjectGroups({
      projects,
      groupScratchProjects: true,
      settings: settings("repository"),
      resolveHomeDirectory: (envId) =>
        envId === mac ? "/Users/alex" : envId === wsl ? "/home/devbox" : "C:\\Users\\alex",
    });

    const codeGroup = groups.find((group) => group.key === "\0home:code");
    expect(codeGroup?.members.map((member) => member.project.id)).toEqual([
      "code-mac",
      "code-wsl",
      "code-win",
    ]);
    expect(codeGroup?.label).toBe("code");

    const scratchGroup = groups.find((group) => group.key === "\0no-project");
    expect(scratchGroup?.members.map((member) => member.project.id)).toEqual(["scratch-wsl"]);
    expect(scratchGroup?.label).toBe("No project");

    // Non-home paths stay separate per machine.
    const tmpGroups = groups.filter(
      (group) => group.members[0]?.project.workspaceRoot === "/tmp/work",
    );
    expect(tmpGroups).toHaveLength(2);
  });

  it("keeps non-repository folders per machine when an environment home directory is unknown", () => {
    const linux = EnvironmentId.make("env-linux");
    const windows = EnvironmentId.make("env-windows");
    const projects = [
      makeProject("other-linux", "/home/other/code", {
        environmentId: linux,
        title: "code",
        repositoryIdentity: null,
      }),
      makeProject("other-win", "D:\\Users\\other\\code", {
        environmentId: windows,
        title: "code",
        repositoryIdentity: null,
      }),
    ];

    const groups = buildProjectGroups({
      projects,
      settings: settings("repository"),
      resolveHomeDirectory: () => null,
    });

    expect(groups).toHaveLength(2);
    expect(groups.map((group) => group.key)).not.toContain("\0home:code");
  });

  it("uses server-reported homeDirectory to match ~/code across usernames while keeping --base-dir and older servers per machine", () => {
    const laptop = EnvironmentId.make("env-laptop");
    const devbox = EnvironmentId.make("env-devbox");
    const workerOne = EnvironmentId.make("worker-one");
    const legacyServer = EnvironmentId.make("env-legacy");
    const configs = new Map<
      EnvironmentId,
      {
        readonly homeDirectory?: string;
        readonly legacyScratchWorkspaceRoot?: string;
        readonly keybindingsConfigPath?: string;
      }
    >([
      [laptop, { homeDirectory: "/Users/alex" }],
      [devbox, { homeDirectory: "/home/devbox" }],
      [
        workerOne,
        {
          homeDirectory: "/home/worker",
          legacyScratchWorkspaceRoot: "/opt/worker-one/.t3/scratch",
          keybindingsConfigPath: "/opt/worker-one/.t3/keybindings.json",
        },
      ],
      [
        legacyServer,
        {
          // Older server: omits homeDirectory entirely.
          legacyScratchWorkspaceRoot: "/home/legacy/.t3/scratch",
          keybindingsConfigPath: "/home/legacy/.t3/keybindings.json",
        },
      ],
    ]);
    const projects = [
      makeProject("laptop-code", "/Users/alex/code", {
        environmentId: laptop,
        title: "code",
        repositoryIdentity: null,
      }),
      makeProject("devbox-code", "/home/devbox/code", {
        environmentId: devbox,
        title: "code",
        repositoryIdentity: null,
      }),
      makeProject("worker-code", "/opt/worker-one/code", {
        environmentId: workerOne,
        title: "code",
        repositoryIdentity: null,
      }),
      makeProject("legacy-code", "/home/legacy/code", {
        environmentId: legacyServer,
        title: "code",
        repositoryIdentity: null,
      }),
    ];

    const groups = buildProjectGroups({
      projects,
      settings: settings("repository"),
      resolveHomeDirectory: (envId) => deriveEnvironmentHomeDirectory(configs.get(envId)),
    });

    const homeCode = groups.find((group) => group.key === "\0home:code");
    expect(homeCode?.members.map((member) => member.project.id)).toEqual([
      "laptop-code",
      "devbox-code",
    ]);
    // Both --base-dir /opt/worker-one/code and the older server lacking homeDirectory stay separate.
    expect(groups).toHaveLength(3);
  });

  it("does not let an archived repository force an owner prefix on an active repository", () => {
    const active = makeProject("ww-active", "/work/alice/weavewing", {
      title: "weavewing",
      repositoryIdentity: {
        canonicalKey: "github.com/alice/weavewing",
        displayName: "alice/weavewing",
        owner: "alice",
        name: "weavewing",
        locator: {
          source: "git-remote",
          remoteName: "origin",
          remoteUrl: "https://github.com/alice/weavewing.git",
        },
      },
      archivedAt: null,
    });
    const archived = makeProject("ww-archived", "/work/bob/weavewing", {
      title: "weavewing",
      repositoryIdentity: {
        canonicalKey: "github.com/bob/weavewing",
        displayName: "bob/weavewing",
        owner: "bob",
        name: "weavewing",
        locator: {
          source: "git-remote",
          remoteName: "origin",
          remoteUrl: "https://github.com/bob/weavewing.git",
        },
      },
      archivedAt: "2026-12-01T00:00:00.000Z",
    });

    const groups = buildProjectGroups({
      projects: [active, archived],
      settings: settings("repository"),
    });

    const activeGroup = groups.find((group) => group.key === "github.com/alice/weavewing");
    expect(activeGroup?.label).toBe("weavewing");
  });

  it("labels a group by its repository when clones disagree on its casing", () => {
    // A subfolder project, its repository root, and a clone whose remote URL is
    // lowercased: no shared title or display name, but one repository.
    const subfolder = makeProject("design-study", "/work/NewCo/reference/design-study");
    const root = makeProject("NewCo", "/work/NewCo");
    const lowercasedClone = makeProject("NewCo", "/remote/NewCo", {
      environmentId: EnvironmentId.make("remote"),
      repositoryIdentity: { ...repositoryIdentity, name: "T3CODE", displayName: "t3 code" },
    });

    const groups = buildProjectGroups({
      projects: [subfolder, root, lowercasedClone],
      settings: settings("repository"),
      preferredEnvironmentId: environmentId,
    });
    expect(groups).toHaveLength(1);
    expect(groups[0]?.label).toBe("t3code");

    // A subfolder group in repository_path mode keeps its own title.
    const localIdentity = { ...repositoryIdentity, rootPath: "/work/t3code" };
    const pathGroups = buildProjectGroups({
      projects: [
        makeProject("design", "/work/t3code/design", {
          title: "Design docs",
          hasCustomTitle: true,
          repositoryIdentity: localIdentity,
        }),
        makeProject("design", "/remote/t3code/design", {
          environmentId: EnvironmentId.make("remote"),
          repositoryIdentity: {
            ...repositoryIdentity,
            rootPath: "/remote/t3code",
            name: "T3CODE",
            displayName: "t3 code",
          },
        }),
        makeProject("t3code", "/work/t3code", { repositoryIdentity: localIdentity }),
      ],
      settings: settings("repository_path"),
      preferredEnvironmentId: environmentId,
    });
    expect(pathGroups.map((group) => group.label)).toEqual(["Design docs", "t3code"]);
  });

  it("applies a physical-project override without dropping its siblings", () => {
    const first = makeProject("t3code", "/work/t3code");
    const second = makeProject("t3code-2", "/work/t3code-2");
    const third = makeProject("t3code-3", "/work/t3code-3");
    const groups = buildProjectGroups({
      projects: [first, second, third],
      settings: settings("repository", {
        [derivePhysicalProjectKey(second)]: "separate",
      }),
    });

    expect(groups).toHaveLength(2);
    expect(groups.flatMap((group) => group.members.map((member) => member.project.id))).toEqual([
      "t3code",
      "t3code-3",
      "t3code-2",
    ]);
  });

  it("dedupes stale registrations at one physical path using the freshest project", () => {
    const stale = makeProject("stale", "/work/t3code", {
      repositoryIdentity: null,
      updatedAt: "2026-07-01T00:00:00.000Z",
    });
    const fresh = makeProject("fresh", "/work/t3code/", {
      updatedAt: "2026-07-02T00:00:00.000Z",
    });

    const groups = buildProjectGroups({
      projects: [stale, fresh],
      settings: settings("repository"),
    });
    expect(groups).toHaveLength(1);
    expect(groups[0]?.members).toHaveLength(1);
    expect(groups[0]?.representative.id).toBe("fresh");
    expect(groups[0]?.memberProjectRefs).toHaveLength(2);
  });

  it("uses the freshest winner's repository identity when stale duplicates disagree", () => {
    const staleIdentity = {
      ...repositoryIdentity,
      canonicalKey: "github.com/t3tools/old-repository",
      name: "old-repository",
      displayName: "Old Repository",
    };
    const stale = makeProject("stale", "/work/t3code", {
      repositoryIdentity: staleIdentity,
      updatedAt: "2026-07-01T00:00:00.000Z",
    });
    const fresh = makeProject("fresh", "/work/t3code/", {
      updatedAt: "2026-07-02T00:00:00.000Z",
    });
    const sibling = makeProject("sibling", "/work/t3code-2");

    const groups = buildProjectGroups({
      projects: [stale, fresh, sibling],
      settings: settings("repository"),
    });
    expect(groups).toHaveLength(1);
    expect(groups[0]?.members.map((member) => member.project.id)).toEqual(["fresh", "sibling"]);
  });

  it("uses the freshest identity-bearing duplicate when the winner lacks identity", () => {
    const staleIdentity = {
      ...repositoryIdentity,
      canonicalKey: "github.com/t3tools/old-repository",
      name: "old-repository",
      displayName: "Old Repository",
    };
    const staleIdentified = makeProject("stale-identified", "/work/t3code", {
      repositoryIdentity: staleIdentity,
      updatedAt: "2026-07-01T00:00:00.000Z",
    });
    const freshIdentified = makeProject("fresh-identified", "/work/t3code/", {
      updatedAt: "2026-07-02T00:00:00.000Z",
    });
    const winner = makeProject("winner", "/work/t3code", {
      repositoryIdentity: null,
      updatedAt: "2026-07-03T00:00:00.000Z",
    });
    const sibling = makeProject("sibling", "/work/t3code-2");

    const groups = buildProjectGroups({
      projects: [staleIdentified, freshIdentified, winner, sibling],
      settings: settings("repository"),
    });
    expect(groups).toHaveLength(1);
    expect(groups[0]?.members.map((member) => member.project.id)).toEqual(["winner", "sibling"]);
  });
});

describe("project pins and archives", () => {
  const at = "2026-07-02T00:00:00.000Z";
  const remote = EnvironmentId.make("remote");
  const group = (...projects: EnvironmentProject[]) =>
    buildProjectGroups({ projects, settings: settings("repository") })[0]!;

  it("keeps a project visible while its machines disagree", () => {
    const local = makeProject("local", "/work/t3code");
    const other = makeProject("remote", "/work/t3code", { environmentId: remote });
    const partial = group({ ...local, pinnedAt: at, archivedAt: at }, other);
    expect(partial).toMatchObject({ pinned: true, archived: false });
    expect(group({ ...local, archivedAt: at }, { ...other, archivedAt: at }).archived).toBe(true);
  });

  it("offers pinned projects first and leaves archived ones out", () => {
    const pickable = pickableProjectGroups([
      { key: "a", pinned: false, archived: false },
      { key: "b", pinned: true, archived: true },
      { key: "c", pinned: true, archived: false },
      { key: "d", pinned: false, archived: true },
    ]);
    expect(pickable.map((entry) => entry.key)).toEqual(["c", "a"]);
  });
});

describe("sortProjectsByGroupOrder", () => {
  const remote = EnvironmentId.make("remote");
  const ref = (projectId: string, env = environmentId) => ({
    environmentId: env,
    projectId: ProjectId.make(projectId),
  });
  const project = (id: string, env: string = environmentId) => ({ id, environmentId: env });

  it("tells the same project id on two environments apart", () => {
    const sorted = sortProjectsByGroupOrder(
      [project("shared"), project("shared", remote)],
      [
        { memberProjectRefs: [ref("shared", remote)], pinned: false, archived: false },
        { memberProjectRefs: [ref("shared")], pinned: false, archived: false },
      ],
    );
    expect(sorted.map((entry) => entry.environmentId)).toEqual([remote, environmentId]);
  });

  it("lists pinned projects first and archived ones last, like the sidebar's project menu", () => {
    const sorted = sortProjectsByGroupOrder(
      [project("archived"), project("recent"), project("pinned"), project("unlisted")],
      [
        { memberProjectRefs: [ref("archived")], pinned: false, archived: true },
        { memberProjectRefs: [ref("recent")], pinned: false, archived: false },
        { memberProjectRefs: [ref("pinned")], pinned: true, archived: false },
      ],
    );
    expect(sorted.map((entry) => entry.id)).toEqual(["pinned", "recent", "archived", "unlisted"]);
  });
});
