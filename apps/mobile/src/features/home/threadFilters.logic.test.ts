import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import { EnvironmentId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { ThreadListProvider } from "../../state/thread-list-environments";
import {
  NO_THREAD_FILTERS,
  summarizeThreadFilter,
  threadFilterOf,
  toggleThreadFilter,
} from "./threadFilters.logic";

const home = EnvironmentId.make("home");
const thread = (id: string, fields: Partial<EnvironmentThreadShell> = {}) =>
  ({
    id,
    environmentId: home,
    archivedAt: null,
    settledOverride: null,
    snoozedUntil: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    runtime: null,
    modelSelection: { instanceId: "work", model: "any" },
    latestRun: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    ...fields,
  }) as unknown as EnvironmentThreadShell;

describe("toggleThreadFilter", () => {
  it("adds and removes labels, providers and arcs one by one", () => {
    const one = { ...NO_THREAD_FILTERS, ...toggleThreadFilter(NO_THREAD_FILTERS, "label", "shop") };
    const two = { ...one, ...toggleThreadFilter(one, "label", "team") };
    expect(two.selectedLabels).toEqual(["shop", "team"]);
    expect(toggleThreadFilter(two, "label", "shop")).toEqual({ selectedLabels: ["team"] });
    expect(toggleThreadFilter(two, "arc", "home:spring")).toEqual({
      selectedArcs: ["home:spring"],
    });
  });

  it("puts one project or computer in the place of the other", () => {
    const acme = { ...NO_THREAD_FILTERS, selectedProjectKey: "acme" };
    expect(toggleThreadFilter(acme, "project", "notes")).toEqual({ selectedProjectKey: "notes" });
    expect(toggleThreadFilter(acme, "project", "acme")).toEqual({ selectedProjectKey: null });
  });
});

describe("threadFilterOf", () => {
  const providers = new Map([
    [home, [{ instanceId: "work", driver: "codex" } as unknown as ThreadListProvider]],
  ]);
  const arcs = [{ id: "spring", name: "Spring", status: "active", goals: { done: 0, total: 1 } }];
  const passes = (selection: Partial<typeof NO_THREAD_FILTERS>, subject: EnvironmentThreadShell) =>
    threadFilterOf({
      selection: { ...NO_THREAD_FILTERS, ...selection },
      providers,
      arcsByThread: new Map([["home:a", arcs]]) as never,
    })?.(subject);

  it("shows a thread with any chosen label that also passes every other kind", () => {
    const shop = thread("a", { tags: ["shop"] });
    expect(passes({ selectedLabels: ["team", "shop"] }, shop)).toBe(true);
    expect(passes({ selectedLabels: ["shop"], selectedProviders: ["codex"] }, shop)).toBe(true);
    expect(passes({ selectedLabels: ["shop"], selectedProviders: ["claudeAgent"] }, shop)).toBe(
      false,
    );
    expect(passes({ selectedArcs: ["home:spring"] }, shop)).toBe(true);
    expect(passes({ selectedArcs: ["home:spring"] }, thread("b"))).toBe(false);
  });

  it("is no filter while nothing is chosen", () => {
    expect(passes({}, thread("a"))).toBeUndefined();
  });
});

it("counts open threads only, and names the hidden ones that wait on the user", () => {
  const asks = thread("asks", { hasPendingUserInput: true });
  const summary = summarizeThreadFilter({
    threads: [
      thread("shown", { tags: ["shop"] }),
      asks,
      thread("quiet"),
      thread("settled", { settledOverride: "settled", hasPendingUserInput: true }),
      thread("archived", { archivedAt: "2026-01-01T00:00:00.000Z" }),
    ],
    isShown: ({ tags }) => tags?.includes("shop") === true,
    now: "2026-01-02T00:00:00.000Z",
    waitingCardsEnvironmentIds: [],
  });
  expect(summary).toEqual({ shown: 1, total: 3, hiddenNeedingUser: [asks] });
});
