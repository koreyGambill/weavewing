import { describe, expect, it } from "vite-plus/test";

import { ACCENT_COLORS } from "./accentColors.ts";
import {
  ENVIRONMENT_ACCENTS,
  resolveEnvironmentAccent,
  withEnvironmentAccent,
} from "./environmentAccents.ts";

describe("ENVIRONMENT_ACCENTS", () => {
  it("offers eight distinct colors drawn from the shared palette", () => {
    expect(ENVIRONMENT_ACCENTS).toHaveLength(8);
    expect(new Set(ENVIRONMENT_ACCENTS.map((accent) => accent.name)).size).toBe(8);
    for (const accent of ENVIRONMENT_ACCENTS) {
      expect(ACCENT_COLORS).toContainEqual(accent);
    }
  });
});

describe("resolveEnvironmentAccent", () => {
  it("returns the stored color for an environment", () => {
    expect(resolveEnvironmentAccent({ "env-1": "Teal" }, "env-1")?.name).toBe("Teal");
  });

  it("returns null when the environment has no color", () => {
    expect(resolveEnvironmentAccent(undefined, "env-1")).toBeNull();
    expect(resolveEnvironmentAccent({ "env-2": "Teal" }, "env-1")).toBeNull();
  });

  it("ignores a name the palette does not offer", () => {
    expect(resolveEnvironmentAccent({ "env-1": "Mauve" }, "env-1")).toBeNull();
  });

  it("ignores inherited object keys", () => {
    expect(resolveEnvironmentAccent({}, "constructor")).toBeNull();
  });
});

describe("withEnvironmentAccent", () => {
  it("sets, changes and clears one environment without touching others", () => {
    const set = withEnvironmentAccent({ "env-2": "Red" }, "env-1", "Teal");
    expect(set).toEqual({ "env-1": "Teal", "env-2": "Red" });

    const changed = withEnvironmentAccent(set, "env-1", "Pink");
    expect(changed).toEqual({ "env-1": "Pink", "env-2": "Red" });

    expect(withEnvironmentAccent(changed, "env-1", null)).toEqual({ "env-2": "Red" });
  });

  it("clears an environment that has no color as a no-op", () => {
    expect(withEnvironmentAccent(undefined, "env-1", null)).toEqual({});
  });

  it("leaves the input record unchanged", () => {
    const accents = { "env-1": "Teal" };
    withEnvironmentAccent(accents, "env-1", null);
    expect(accents).toEqual({ "env-1": "Teal" });
  });
});
