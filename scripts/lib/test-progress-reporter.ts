// @effect-diagnostics nodeBuiltinImport:off - Vitest loads this file as a plain reporter.
// Tells check:changed which test files have started and finished, one line each, in the file
// named by CHECK_CHANGED_PROGRESS. The gate stops a test step by its silence, not by its size.
import * as NodeFS from "node:fs";

interface TestFile {
  readonly moduleId: string;
  readonly project: { readonly name: string };
}

export default class TestProgressReporter {
  readonly #file = process.env.CHECK_CHANGED_PROGRESS;
  #write(state: "start" | "end", { moduleId, project }: TestFile) {
    // Two projects can run one file.
    if (this.#file) NodeFS.appendFileSync(this.#file, `${state} ${moduleId} [${project.name}]\n`);
  }
  // Before the file loads: loading can hang too, and onTestModuleStart comes after it.
  onTestModuleQueued(file: TestFile) {
    this.#write("start", file);
  }
  onTestModuleEnd(file: TestFile) {
    this.#write("end", file);
  }
}
