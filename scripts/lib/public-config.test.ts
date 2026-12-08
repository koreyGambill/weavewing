// @effect-diagnostics nodeBuiltinImport:off - Tests exercise root env file precedence directly.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { loadRepoEnv } from "./public-config.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

describe("loadRepoEnv", () => {
  it("applies process, root local, and root precedence in that order", () => {
    const repoRoot = makeTemporaryDirectory();
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env"),
      "WEAVE_HOSTED_APP_URL=https://root.example.test\nWEAVE_TELEMETRY_CHANNEL=dev\n",
    );
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env.local"),
      "WEAVE_HOSTED_APP_URL=https://local.example.test\n",
    );

    expect(loadRepoEnv({ baseEnv: {}, repoRoot })).toMatchObject({
      WEAVE_HOSTED_APP_URL: "https://local.example.test",
      WEAVE_TELEMETRY_CHANNEL: "dev",
    });
    expect(
      loadRepoEnv({ baseEnv: { WEAVE_HOSTED_APP_URL: "https://ci.example.test" }, repoRoot })
        .WEAVE_HOSTED_APP_URL,
    ).toBe("https://ci.example.test");
  });

  it("never passes mobile trace exporters to a build", () => {
    const repoRoot = makeTemporaryDirectory();
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env"),
      "WEAVE_MOBILE_OTLP_TRACES_URL=https://traces.example.test\nWEAVE_MOBILE_OTLP_TRACES_TOKEN=root-token\n",
    );
    const env = loadRepoEnv({
      baseEnv: { EXPO_PUBLIC_OTLP_TRACES_TOKEN: "ci-token", EXPO_PUBLIC_OTLP_TRACES_URL: "x" },
      repoRoot,
    });
    expect(Object.keys(env).filter((key) => key.includes("OTLP"))).toEqual([]);
  });
});

function makeTemporaryDirectory() {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "weave-public-config-"));
  temporaryDirectories.push(directory);
  return directory;
}
