import { expect, it, vi } from "vite-plus/test";

import TestProgressReporter from "./test-progress-reporter.ts";

it("prints how many test files really ran at once", () => {
  using write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const reporter = new TestProgressReporter();
  const file = (moduleId: string, name = "") => ({ moduleId, project: { name } });
  reporter.onTestModuleQueued(file("a"));
  reporter.onTestModuleQueued(file("b", "unit"));
  reporter.onTestModuleQueued(file("b", "browser"));
  reporter.onTestModuleEnd(file("a"));
  reporter.onTestModuleQueued(file("c"));
  reporter.onTestRunEnd();
  expect(write).toHaveBeenCalledExactlyOnceWith("Test files at once: 3 at most\n");
});
