import { defineConfig } from "vite-plus";
import { nodeTestSetupFiles } from "../../vite-test.config.ts";

// Astro reads astro.config.mjs.
export default defineConfig({
  test: { setupFiles: nodeTestSetupFiles },
  run: {
    tasks: {
      // `astro check` regenerates .astro/*.d.ts and then reads them, which
      // keeps a task out of the cache. Its real inputs are tracked as usual.
      typecheck: {
        command: "astro check",
        cache: { input: [{ auto: true }, "!.astro/**"] },
      },
    },
  },
});
