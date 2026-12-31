// @effect-diagnostics nodeBuiltinImport:off -- Vite config runs before any Effect runtime.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

// Their values name no test.
const FLAGS_WITH_A_VALUE = new Set([
  "-t",
  "--testNamePattern",
  "--maxWorkers",
  "--outputFile",
  "--project",
  "--reporter",
]);
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;

/** The files of the two browser projects, as their `include` patterns choose them. */
export const browserProjectFiles = (webRoot: string) => {
  const list = (folder: string, recursive: boolean, matches: RegExp) =>
    NodeFS.readdirSync(NodePath.join(webRoot, folder), { recursive, encoding: "utf8" })
      .filter((file) => matches.test(file))
      .map((file) => `${folder}/${file.replaceAll("\\", "/")}`);
  return {
    browser: list("src", true, /\.browser\.test\.tsx?$/),
    renders: list("test", false, /\.renders\.tsx$/),
  };
};

/**
 * Which browser projects a Vitest command needs. Vitest starts a Vite server for every project it is
 * given, and each browser one bundles the app's dependencies again: 100 MB of writes and a minute of
 * CPU, even for a single server test. A project is left out only when every word of the command is the
 * name of a test file and no file of the project matches one. So no test can stay out unnoticed.
 */
export function neededBrowserProjects(
  args: ReadonlyArray<string>,
  files: () => ReturnType<typeof browserProjectFiles>,
) {
  const all = { browser: true, renders: true };
  // knip and Vite itself read this configuration too, and need to see every project.
  if (args[0] !== "run") return all;
  const words = args
    .slice(1)
    .filter((arg, index) => !arg.startsWith("-") && !FLAGS_WITH_A_VALUE.has(args[index] ?? ""));
  if (words.length === 0 || !words.every((word) => TEST_FILE.test(word))) return all;
  // Vitest looks for a word anywhere in a path, in any case. Its last part finds at least as much.
  const names = args
    .slice(1)
    .filter((arg) => !arg.startsWith("-"))
    .map((arg) => NodePath.basename(arg).toLowerCase());
  const matches = (file: string) => names.some((name) => file.toLowerCase().includes(name));
  const { browser, renders } = files();
  return { browser: browser.some(matches), renders: renders.some(matches) };
}
