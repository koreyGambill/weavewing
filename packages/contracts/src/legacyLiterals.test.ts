import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { WorktreeProvider } from "./settings.ts";

const decodeWorktreeProvider = Schema.decodeSync(WorktreeProvider);
const decodeUnknownWorktreeProvider = Schema.decodeUnknownSync(WorktreeProvider);
const encodeWorktreeProvider = Schema.encodeSync(WorktreeProvider);

describe("LiteralsWithLegacy", () => {
  it("decodes a pre-rename name to the current one and encodes only the current one", () => {
    expect(decodeWorktreeProvider("t3")).toBe("weave");
    expect(decodeWorktreeProvider("xwing")).toBe("xwing");
    expect(encodeWorktreeProvider("weave")).toBe("weave");
    const unknownName: unknown = "other";
    expect(() => decodeUnknownWorktreeProvider(unknownName)).toThrow();
  });
});
