import { EnvironmentId, ThreadId } from "@weave/contracts";
import { expect, it } from "vite-plus/test";
import { orderThreadsByRecentActivity } from "./recentThreads.logic";

const environmentId = EnvironmentId.make("env");
const listed = {
  rootThreadId: ThreadId.make("root"),
  parentThreadId: null,
  relationshipToParent: null,
};

function thread(
  id: string,
  activity: {
    updatedAt: string;
    latestUserMessageAt?: string | null;
    completedAt?: string;
    archivedAt?: string;
    subagent?: boolean;
  },
) {
  return {
    id: ThreadId.make(id),
    environmentId,
    title: id,
    archivedAt: activity.archivedAt ?? null,
    lineage: activity.subagent
      ? {
          ...listed,
          parentThreadId: ThreadId.make("root"),
          relationshipToParent: "subagent" as const,
        }
      : listed,
    latestUserMessageAt: activity.latestUserMessageAt ?? null,
    latestRun: activity.completedAt
      ? {
          requestedAt: activity.completedAt,
          startedAt: activity.completedAt,
          completedAt: activity.completedAt,
        }
      : null,
    updatedAt: activity.updatedAt,
  } as unknown as Parameters<typeof orderThreadsByRecentActivity>[0][number];
}

it("orders listed threads by their latest activity and leaves out archived and nested ones", () => {
  const threads = [
    thread("messaged", {
      updatedAt: "2026-01-01T00:00:00Z",
      latestUserMessageAt: "2026-01-03T00:00:00Z",
    }),
    thread("run-finished", {
      updatedAt: "2026-01-01T00:00:00Z",
      completedAt: "2026-01-04T00:00:00Z",
    }),
    thread("updated", { updatedAt: "2026-01-02T00:00:00Z" }),
    thread("archived", { updatedAt: "2026-01-09T00:00:00Z", archivedAt: "2026-01-09T00:00:00Z" }),
    thread("subagent", { updatedAt: "2026-01-09T00:00:00Z", subagent: true }),
    thread("delegated", { updatedAt: "2026-01-09T00:00:00Z" }),
  ];
  const ordered = orderThreadsByRecentActivity(threads, new Set(["env\u0000delegated"]));
  expect(ordered.map((visit) => visit.title)).toEqual(["run-finished", "messaged", "updated"]);
  expect(orderThreadsByRecentActivity(threads, new Set(), 2).map((visit) => visit.title)).toEqual([
    "delegated",
    "run-finished",
  ]);
});
