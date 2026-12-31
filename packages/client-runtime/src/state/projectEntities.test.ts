import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  type ServerConfig,
} from "@weave/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import { PrimaryConnectionTarget } from "../connection/model.ts";
import { isScratchProject } from "./projects.ts";
import { createEnvironmentProjectAtoms } from "./projectEntities.ts";
import { v2Project, v2ShellSnapshot } from "./orchestrationV2TestFixtures.ts";

const environmentId = EnvironmentId.make("local");
const remoteEnvironmentId = EnvironmentId.make("remote");

function makeHarness(withConfig = true) {
  const snapshotAtom = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make({
      ...v2ShellSnapshot,
      projects: [
        { ...v2Project, title: "No project" },
        {
          ...v2Project,
          title: "No project",
          id: ProjectId.make("ordinary"),
          workspaceRoot: "/repo",
        },
      ],
    }),
  );
  const configAtom = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<
      | (Pick<ServerConfig, "scratchWorkspaceRoot" | "legacyScratchWorkspaceRoot"> &
          Partial<Pick<ServerConfig, "settings" | "profileSettings">> & {
            revision?: number;
          })
      | null
    >(null),
  );
  const catalogValueAtom = Atom.make({
    isReady: true,
    entries: new Map(
      [environmentId, remoteEnvironmentId].map((id) => [
        id,
        {
          target: new PrimaryConnectionTarget({
            environmentId: id,
            label: id,
            httpBaseUrl: `https://${id}.example.test`,
            wsBaseUrl: `wss://${id}.example.test`,
          }),
          profile: Option.none(),
          enabled: true,
        },
      ]),
    ),
  });
  const projects = createEnvironmentProjectAtoms({
    catalogValueAtom,
    snapshotAtom,
    ...(withConfig ? { serverConfigValueAtom: configAtom } : {}),
  });
  return { registry: AtomRegistry.make(), projects, configAtom, snapshotAtom, catalogValueAtom };
}

it("gives a project the defaults of the open profile, whichever one the list was loaded for", () => {
  const { registry, projects, configAtom, snapshotAtom } = makeHarness();
  try {
    const project = { ...v2Project, defaultThreadEnvMode: "worktree" as const };
    registry.set(snapshotAtom(environmentId), { projects: [project] } as never);
    const modeWith = (config: Pick<ServerConfig, "settings" | "profileSettings">) => {
      registry.set(configAtom(environmentId), config);
      const ref = { environmentId, projectId: project.id };
      return registry.get(projects.projectAtom(ref))?.defaultThreadEnvMode;
    };
    const settings = (defaultThreadEnvMode: "local" | "worktree") => ({
      ...DEFAULT_SERVER_SETTINGS,
      projectSettingsFolded: true,
      defaultThreadEnvMode,
    });
    expect(modeWith({ settings: settings("local"), profileSettings: {} })).toBe("local");
    expect(modeWith({ settings: settings("worktree"), profileSettings: {} })).toBe("worktree");
    // With one profile the server's word stands.
    expect(modeWith({ settings: settings("local") })).toBe("worktree");
  } finally {
    registry.dispose();
  }
});

describe("project scratch identity", () => {
  it("waits for enabled project configs and ignores a disabled environment with no config", () => {
    const { registry, projects, configAtom, catalogValueAtom } = makeHarness();
    try {
      expect(registry.get(projects.projectConfigsReadyAtom)).toBe(false);
      registry.set(configAtom(environmentId), { scratchWorkspaceRoot: v2Project.workspaceRoot });
      expect(registry.get(projects.projectConfigsReadyAtom)).toBe(false);
      const catalog = registry.get(catalogValueAtom);
      registry.set(catalogValueAtom, {
        ...catalog,
        entries: new Map(
          [...catalog.entries].map(([id, entry]) => [
            id,
            { ...entry, enabled: id === environmentId },
          ]),
        ),
      });
      expect(registry.get(projects.projectConfigsReadyAtom)).toBe(true);
      registry.set(catalogValueAtom, catalog);
      expect(registry.get(projects.projectConfigsReadyAtom)).toBe(false);
      registry.set(configAtom(remoteEnvironmentId), {});
      expect(registry.get(projects.projectConfigsReadyAtom)).toBe(true);
      registry.set(catalogValueAtom, { ...catalog, isReady: false });
      expect(registry.get(projects.projectConfigsReadyAtom)).toBe(false);
    } finally {
      registry.dispose();
    }
  });

  it("updates a loaded project when config arrives, preserving unrelated projects and snapshots", () => {
    const { registry, projects, configAtom, snapshotAtom } = makeHarness();
    try {
      const initial = registry.get(projects.projectsAtom);
      const source = registry.get(snapshotAtom(environmentId));
      registry.set(configAtom(environmentId), {
        scratchWorkspaceRoot: `${v2Project.workspaceRoot}/`,
      });
      const next = registry.get(projects.projectsAtom);

      expect(next[0]?.isScratch).toBe(true);
      expect(next[0]).not.toBe(initial[0]);
      expect(next.slice(1)).toEqual(initial.slice(1));
      for (let index = 1; index < initial.length; index++) {
        expect(next[index]).toBe(initial[index]);
      }
      expect(registry.get(snapshotAtom(environmentId))).toBe(source);
      expect(v2Project).not.toHaveProperty("isScratch");

      registry.set(configAtom(environmentId), {
        scratchWorkspaceRoot: v2Project.workspaceRoot,
        revision: 1,
      });
      expect(registry.get(projects.projectsAtom)).toBe(next);

      registry.set(configAtom(environmentId), { scratchWorkspaceRoot: "/repo" });
      const changedRoot = registry.get(projects.projectsAtom);
      expect(changedRoot[0]).not.toHaveProperty("isScratch");
      expect(changedRoot[1]?.isScratch).toBe(true);
      expect(changedRoot[2]).toBe(initial[2]);

      registry.set(configAtom(environmentId), {
        scratchWorkspaceRoot: "/new/code",
        legacyScratchWorkspaceRoot: v2Project.workspaceRoot,
      });
      const legacy = registry.get(projects.projectsAtom)[0]!;
      expect(legacy.isScratch).toBe(true);
      expect(isScratchProject(legacy, "/new/code")).toBe(true);

      // A named folder at scratchWorkspaceRoot (e.g. ~/code) stays a normal project.
      registry.set(snapshotAtom(environmentId), {
        ...v2ShellSnapshot,
        projects: [
          { ...v2Project, id: ProjectId.make("code"), title: "code", workspaceRoot: "/new/code" },
          {
            ...v2Project,
            id: ProjectId.make("scratch"),
            title: "No project",
            workspaceRoot: "/old/.weave/scratch",
          },
        ],
      });
      registry.set(configAtom(environmentId), {
        scratchWorkspaceRoot: "/new/code",
        legacyScratchWorkspaceRoot: "/old/.weave/scratch",
      });
      const loadedProjects = registry.get(projects.projectsAtom);
      expect(loadedProjects[0]?.isScratch).toBeUndefined();
      expect(loadedProjects[1]?.isScratch).toBe(true);

      registry.set(configAtom(environmentId), null);
      expect(registry.get(projects.projectsAtom).every((project) => !project.isScratch)).toBe(true);
    } finally {
      registry.dispose();
    }
  });
});
