import { EnvironmentId, GroupId, ThreadId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  canOpenThreadInWorkmap,
  initiativeSection,
  threadSection,
  workmapTarget,
} from "./openInWorkmap";

const environmentId = EnvironmentId.make("env");
const groupId = GroupId.make("00000000-0000-4000-8000-000000000001");

describe("Workmap targets", () => {
  it("round-trips a thread whose id contains colons", () => {
    const section = threadSection({ environmentId, threadId: ThreadId.make("mcp:launch:abc") });
    expect(workmapTarget(section)).toEqual({ kind: "thread", key: "env:mcp:launch:abc" });
  });

  it("keeps an initiative in an environment named thread an initiative", () => {
    const section = initiativeSection(EnvironmentId.make("thread"), groupId);
    expect(workmapTarget(section)).toEqual({ kind: "initiative", key: `thread:${groupId}` });
  });

  it("reads the initiative sections earlier builds stored", () => {
    expect(workmapTarget(`thread-map:env:${groupId}`)).toEqual({
      kind: "initiative",
      key: `env:${groupId}`,
    });
    expect(workmapTarget("details:thread")).toBeUndefined();
    expect(workmapTarget(null)).toBeUndefined();
  });

  it("offers only threads the map can show", () => {
    const at = "2026-01-01T00:00:00.000Z";
    const lineage = {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: ThreadId.make("t"),
    };
    const thread = { archivedAt: null, deletedAt: null, lineage };
    expect(canOpenThreadInWorkmap(thread)).toBe(true);
    expect(canOpenThreadInWorkmap({ ...thread, archivedAt: at })).toBe(false);
    expect(canOpenThreadInWorkmap({ ...thread, deletedAt: at })).toBe(false);
    expect(canOpenThreadInWorkmap({ ...thread, lineage: { ...lineage, sideChat: true } })).toBe(
      false,
    );
  });
});
