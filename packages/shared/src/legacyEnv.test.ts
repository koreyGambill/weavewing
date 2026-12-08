import { describe, expect, it } from "@effect/vitest";

import { applyLegacyEnvAliases, weaveEnvName } from "./legacyEnv.ts";

describe("weaveEnvName", () => {
  it("maps each legacy prefix to its WEAVE_ name", () => {
    expect(weaveEnvName("T3CODE_HOME")).toBe("WEAVE_HOME");
    expect(weaveEnvName("T3_CODE_DEVICE_TOKEN")).toBe("WEAVE_DEVICE_TOKEN");
    expect(weaveEnvName("T3_MCP_URL")).toBe("WEAVE_MCP_URL");
    expect(weaveEnvName("VITE_T3CODE_PORT")).toBe("VITE_WEAVE_PORT");
    expect(weaveEnvName("HOME")).toBeUndefined();
  });
});

describe("applyLegacyEnvAliases", () => {
  it("fills unset WEAVE_ names from legacy ones and never overrides a set one", () => {
    const env: Record<string, string | undefined> = {
      T3CODE_HOME: "/old",
      T3CODE_PORT: "3000",
      WEAVE_PORT: "4000",
    };
    applyLegacyEnvAliases(env);
    expect(env.WEAVE_HOME).toBe("/old");
    expect(env.WEAVE_PORT).toBe("4000");
  });
});
