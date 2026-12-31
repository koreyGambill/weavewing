// Their values name no test. Any other word that is no test file may name a folder of browser tests.
const FLAGS_WITH_A_VALUE = new Set([
  "-t",
  "--testNamePattern",
  "--maxWorkers",
  "--outputFile",
  "--project",
  "--reporter",
]);

/**
 * Which browser test projects a Vitest command can need. Vitest starts a Vite server for every project
 * it is given, and each browser one bundles the app's dependencies again, about 100 MB of writes, even
 * for a single server test. So one is left out only when the command names nothing but other test files.
 */
export function neededBrowserProjects(
  args: ReadonlyArray<string>,
  env: { readonly WEAVE_RENDER_REPORT_DIR?: string | undefined },
) {
  // knip and Vite itself read this configuration too, and need to see every project.
  if (args[0] !== "run") return { browser: true, renders: true };
  const testFile = /\.test\.[cm]?[jt]sx?$/;
  const words = args.filter(
    (arg, index) => !arg.startsWith("-") && !FLAGS_WITH_A_VALUE.has(args[index - 1] ?? ""),
  );
  const files = words.filter((word) => word !== "run");
  const onlyOtherTests =
    files.length > 0 &&
    files.every((file) => testFile.test(file)) &&
    !args.some((arg) => arg.includes("browser"));
  return {
    browser: !onlyOtherTests,
    // scripts/render-metrics.ts sets the folder; no other command runs this project.
    renders: Boolean(env.WEAVE_RENDER_REPORT_DIR) || args.includes("renders"),
  };
}
