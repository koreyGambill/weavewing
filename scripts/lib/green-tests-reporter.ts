// @effect-diagnostics nodeBuiltinImport:off globalDate:off - Vitest loads this file as a plain reporter.
// Records each test file that passed, with everything it read (lib/test-inputs.ts), in the folder
// CHECK_CHANGED_GREEN_TESTS names. A test whose inputs are unclear is not recorded, so it always runs.
import * as NodePath from "node:path";
import type { TestModule, TestProject, Vitest } from "vite-plus/test/node";

import {
  contentReader,
  GREEN_TESTS_DIR,
  GREEN_TESTS_ENV,
  type InputKind,
  recordGreenTest,
} from "./green-tests.ts";

const root = NodePath.resolve(import.meta.dirname, "../..");
const setupFile = NodePath.join(import.meta.dirname, "test-inputs.ts");

const inRoot = (path: string) => {
  const relative = NodePath.relative(root, path).replaceAll("\\", "/");
  return relative.startsWith("..") || relative.includes("node_modules/") ? undefined : relative;
};

/** Why a project's tests cannot be recorded at all. */
const unclearProject = ({ config }: TestProject) =>
  config.browser.enabled
    ? "runs in a browser"
    : !config.isolate || !["forks", "threads"].includes(String(config.pool))
      ? "shares its modules with other tests"
      : undefined;

/** The configs and env files Vite read for a project, and the manifests and tsconfigs above every input. */
const configInputs = (project: TestProject, paths: Iterable<string>) => {
  const found = new Set<string>();
  for (const vite of [project.vite, project.vitest.vite]) {
    for (const file of [vite.config.configFile, ...vite.config.configFileDependencies]) {
      const path = file && inRoot(NodePath.resolve(file));
      if (path) found.add(path);
    }
  }
  for (const folder of new Set([root, project.config.root])) {
    for (const name of [".env", ".env.local", ".env.test", ".env.test.local"]) {
      const path = inRoot(NodePath.join(folder, name));
      if (path) found.add(path);
    }
  }
  const folders = new Set<string>();
  for (const path of [...paths, ...found]) {
    for (let folder = NodePath.posix.dirname(path); !folders.has(folder);) {
      folders.add(folder);
      folder = NodePath.posix.dirname(folder);
    }
  }
  for (const folder of folders) {
    for (const name of ["package.json", "tsconfig.json"])
      found.add(NodePath.posix.join(folder, name));
  }
  return found;
};

export default class GreenTestsReporter {
  readonly #store = process.env[GREEN_TESTS_DIR];
  readonly #environment = process.env[GREEN_TESTS_ENV];
  readonly #startedAt = Date.now();
  #filtered = false;

  onInit(vitest: Vitest) {
    if (!this.#store || !this.#environment) return;
    for (const project of vitest.projects) {
      if (!unclearProject(project)) project.config.setupFiles.unshift(setupFile);
    }
  }

  onTestRunStart(specifications: ReadonlyArray<{ readonly project: TestProject }>) {
    // With -t, a green file did not run all of its tests.
    this.#filtered = specifications.some(({ project }) => project.vitest.config.testNamePattern);
  }

  onTestRunEnd(modules: ReadonlyArray<TestModule>, unhandledErrors: ReadonlyArray<unknown>) {
    if (!this.#store || !this.#environment || this.#filtered || unhandledErrors.length > 0) return;
    const content = contentReader(root);
    const unclear = new Map<string, number>();
    let recorded = 0;
    // Two projects can run one file, which is green when both are.
    for (const [file, runs] of Map.groupBy(modules, (module) => module.moduleId)) {
      const inputs = new Map<string, InputKind>();
      let reason: string | undefined;
      for (const module of runs) {
        const seen = module.meta().greenTests;
        reason ??=
          (module.ok() && module.state() === "passed" ? undefined : "did not pass") ??
          unclearProject(module.project) ??
          (seen ? seen.unclear : "its inputs were not noted");
        for (const [path, kind] of Object.entries(seen?.inputs ?? {})) inputs.set(path, kind);
        for (const path of configInputs(module.project, inputs.keys()))
          if (!inputs.has(path)) inputs.set(path, "file");
      }
      const test = inRoot(file);
      if (reason === undefined && test !== undefined) {
        const kept = recordGreenTest({
          store: this.#store,
          root,
          test,
          inputs,
          environment: this.#environment,
          startedAt: this.#startedAt,
          now: Date.now(),
          content,
        });
        if (kept) {
          recorded += 1;
          continue;
        }
        reason = "its inputs changed during the run";
      }
      unclear.set(
        reason ?? "lies outside the checkout",
        (unclear.get(reason ?? "lies outside the checkout") ?? 0) + 1,
      );
    }
    const others = [...unclear]
      .toSorted((a, b) => b[1] - a[1])
      .map(([reason, count]) => `${count} ${reason}`);
    process.stdout.write(
      `Passes remembered for later landings: ${recorded} of ${modules.length} test files${others.length > 0 ? ` (${others.join(", ")})` : ""}\n`,
    );
  }
}
