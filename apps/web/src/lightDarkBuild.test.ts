// @effect-diagnostics nodeBuiltinImport:off - builds a stylesheet from a temporary folder.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { build, loadConfigFromFile } from "vite-plus";
import { expect, it } from "vite-plus/test";

const web = NodePath.resolve(import.meta.dirname, "..");

// The fallback for older browsers follows the window, so a tile's own theme would not reach it.
it("keeps light-dark() in the built stylesheet", async () => {
  const loaded = await loadConfigFromFile(
    { command: "build", mode: "production" },
    NodePath.join(web, "vite.config.ts"),
    web,
  );
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "light-dark-build-"));
  try {
    const input = NodePath.join(root, "colors.css");
    await NodeFSP.writeFile(input, ".color { color: light-dark(black, white); }");
    const result = await build({
      configFile: false,
      root,
      logLevel: "silent",
      css: loaded?.config.css ?? {},
      build: { ...loaded?.config.build, write: false, rolldownOptions: { input } },
    });
    const css = [result]
      .flat()
      .flatMap((built) => ("output" in built ? built.output : []))
      .flatMap((file) => (file.type === "asset" ? [String(file.source)] : []))
      .join("");
    expect(css).toContain("light-dark(");
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});
