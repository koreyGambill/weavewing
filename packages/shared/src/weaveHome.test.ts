import { describe, expect, it } from "@effect/vitest";

import { defaultHomeDirName } from "./weaveHome.ts";

describe("defaultHomeDirName", () => {
  it("uses .weave for a fresh install", () => {
    expect(defaultHomeDirName(() => false)).toBe(".weave");
  });

  it("keeps a pre-rename .t3 home until it is migrated", () => {
    expect(defaultHomeDirName((p) => p === ".t3/userdata")).toBe(".t3");
  });

  it("keeps a pre-rename .t3 home when .weave only holds runtime or ssh-launch state", () => {
    expect(
      defaultHomeDirName(
        (p) => p === ".weave" || p === ".weave/wsl-runtime" || p === ".t3/userdata",
      ),
    ).toBe(".t3");
  });

  it("prefers .weave once .weave/userdata exists", () => {
    expect(defaultHomeDirName(() => true)).toBe(".weave");
  });
});
