// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { loadConfigFromFile, type TestUserConfig } from "vite-plus";
import { expect, it } from "vite-plus/test";
import { readWorkspace } from "../.github/scripts/ci-changes.cjs";

const repo = NodePath.resolve(import.meta.dirname, "..");
const guard = NodePath.join(repo, "packages/shared/src/testing/realDataGuard.ts");
const configEnv = { command: "serve", mode: "test" } as const;
const configNames = ["vitest.config", "vite.config"].flatMap((name) =>
  [".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"].map((extension) => name + extension),
);

const hasGuard = (root: string, test: TestUserConfig | undefined) =>
  [test?.setupFiles].flat().some((file) => file && NodePath.resolve(root, file) === guard);

it("loads the real-data guard in every workspace's Node test config", async () => {
  const workspaces = readWorkspace();
  expect(workspaces).not.toHaveLength(0);
  const mobilePackages = NodeFS.globSync("apps/mobile/modules/*/package.json", { cwd: repo }).map(
    (file) => NodePath.resolve(repo, NodePath.dirname(file)),
  );
  const roots = new Set([
    repo,
    ...workspaces.map(({ dir }) => NodePath.join(repo, dir)),
    ...mobilePackages,
    NodePath.join(repo, "native/kde-snap-shot"),
  ]);
  const missing: string[] = [];

  for (const root of roots) {
    const name = NodePath.relative(repo, root) || ".";
    const file = configNames.map((config) => NodePath.join(root, config)).find(NodeFS.existsSync);
    const loaded = file && (await loadConfigFromFile(configEnv, file, root));
    const test = loaded ? loaded.config.test : undefined;
    if (!test?.projects?.length) {
      if (!test?.browser?.enabled && !hasGuard(root, test)) missing.push(name);
      continue;
    }
    for (const project of test.projects) {
      if (typeof project === "string") {
        if (!roots.has(NodePath.resolve(root, project))) missing.push(`${name} (${project})`);
        continue;
      }
      const config = await (typeof project === "function" ? project(configEnv) : project);
      const projectRoot = NodePath.resolve(root, config.test?.root ?? config.root ?? ".");
      if (config.test?.browser?.enabled || hasGuard(projectRoot, config.test)) continue;
      if ("extends" in config && config.extends === true && hasGuard(root, test)) continue;
      missing.push(`${name} (${config.test?.name ?? "unnamed project"})`);
    }
  }

  expect(missing, "Node test configurations missing the real-data guard").toEqual([]);
});
