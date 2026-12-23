import {
  EnvironmentId,
  GroupId,
  ThreadId,
  type Group,
  type GroupProjection,
} from "@weave/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, onTestFinished, vi } from "vite-plus/test";

import type { EnvironmentThreadShell } from "../state/models.ts";
import { createThreadStandingAtoms } from "../state/threadStandings.ts";
import { createArcReader, type ArcInput } from "./arcReader.ts";
import { goalAsks, goalWorkStatus } from "./goalBrief.ts";
import { groupKey } from "./goalRequests.ts";
import { initiativeGoals, initiativeRequests } from "./goals.ts";
import { arcNeeds, knownGroups } from "./threadActivity.ts";

const workedOut: string[] = [];
vi.mock(import("./threadActivity.ts"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    arcAttention: (projection, environmentId, arc, ...rest) => {
      workedOut.push(arc.name);
      return actual.arcAttention(projection, environmentId, arc, ...rest);
    },
  };
});

const home = EnvironmentId.make("home");
const away = EnvironmentId.make("away");
const at = (minute: number) => `2026-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`;
const groupId = (n: number) =>
  GroupId.make(`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`);

const shell = (environmentId: EnvironmentId, id: string, extra: object = {}) =>
  ({
    environmentId,
    id: ThreadId.make(id),
    title: id,
    archivedAt: null,
    settledOverride: null,
    updatedAt: at(0),
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    latestRun: null,
    runtime: null,
    ...extra,
  }) as unknown as EnvironmentThreadShell;
const group = (n: number, parent: number | null, extra: object = {}) =>
  ({
    id: groupId(n),
    name: `G${n}`,
    kind: parent === null ? "initiative" : "goal",
    parentId: parent === null ? null : groupId(parent),
    order: n,
    notes: "",
    notesEditedAt: null,
    status: null,
    statusChangedAt: null,
    leadThread: null,
    homeProject: { environmentId: home },
    ...extra,
  }) as unknown as Group;
const link = (n: number, environmentId: EnvironmentId, id: string, extra: object = {}) =>
  ({
    id: `${n}:${environmentId}:${id}`,
    groupId: groupId(n),
    thread: { environmentId, threadId: ThreadId.make(id) },
    relation: "member",
    order: 0,
    ...extra,
  }) as unknown as GroupProjection["memberships"][number];
const projection = (groups: Group[], memberships: ReturnType<typeof link>[] = []) =>
  ({ sequence: 1, groups, memberships }) as unknown as GroupProjection;

/** All that any surface says about an arc. */
function everything({ projection, environmentId, arc, threads, scope, known }: ArcInput) {
  const rows = initiativeGoals(projection, environmentId, arc, threads, scope);
  return {
    rows,
    statuses: rows.map((row) => goalWorkStatus(row, { threads, live: scope.live })),
    asks: rows.map((row) => goalAsks(row, { threads, live: scope.live })),
    needs: arcNeeds(projection, environmentId, arc, rows, threads, scope, known),
    requests: initiativeRequests(projection, environmentId, arc, threads, scope),
  };
}

/** The same numbers in the same order for a seed, so a failure can be run again. */
function random(seed: number) {
  let state = seed;
  const below = (limit: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % limit;
  };
  return {
    below,
    chance: (percent: number) => below(100) < percent,
    pick: <T>(items: readonly T[]) => items[below(items.length)]!,
  };
}

it.each([1, 2, 3, 4, 5, 6])("says what a full reading says after any change, seed %i", (seed) => {
  const { below, chance, pick } = random(seed);
  const environments = [home, away];
  const ARCS = 5;
  const GOALS = 14;
  const THREADS = 16;
  const somewhere = () => pick(environments);
  const reference = () => ({ environmentId: somewhere(), threadId: ThreadId.make(`t${below(9)}`) });
  const randomShell = (environmentId: EnvironmentId, id: string) => {
    const parentThreadId = chance(45) ? ThreadId.make(`t${below(9)}`) : null;
    const questions = Array.from({ length: chance(40) ? 1 + below(2) : 0 }, (_, index) => ({
      kind: chance(75) ? "question" : "task",
      ref: `Q${index}`,
      key: `${id}-${index}`,
      title: `Q${index} of ${id}`,
      state: chance(85) ? "open" : "deferred",
      since: at(below(2)),
      ...(chance(65) && { targetGroupId: groupId(1 + below(chance(50) ? 8 : ARCS + GOALS)) }),
    }));
    const open = questions.filter(({ kind, state }) => kind === "question" && state === "open");
    const run = {
      status: pick(["running", "completed", "failed"]),
      startedAt: at(below(9)),
      completedAt: at(below(9)),
    };
    return shell(environmentId, id, {
      updatedAt: at(below(30)),
      archivedAt: chance(8) ? at(1) : null,
      settledOverride: chance(8) ? "settled" : null,
      hasPendingApprovals: chance(15),
      hasPendingUserInput: chance(15),
      pendingSubagentRequest: chance(10) ? pick(["approval", "user_input"]) : null,
      blockedOnThreadWait: chance(15),
      runtime: chance(80)
        ? { status: pick(["running", "queued", "waiting", "idle", "failed"]), updatedAt: at(1) }
        : null,
      latestRun: chance(60) ? run : null,
      waiting: questions,
      waitingCounts: {
        question: open.length + (chance(10) ? 1 : 0),
        task: questions.length - open.length,
        answer: chance(10) ? 1 : 0,
      },
      lineage: {
        parentThreadId,
        relationshipToParent: parentThreadId && (chance(80) ? "subagent" : "fork"),
        sideChat: chance(10),
        rootThreadId: id,
      },
      ...(chance(15) && { delegatedFrom: reference() }),
    });
  };
  const randomProjection = () => {
    const parents = Array.from({ length: GOALS }, (_, n) =>
      n > 0 && chance(35) ? ARCS + 1 + below(n) : 1 + below(ARCS),
    );
    const status = () =>
      pick([null, "active", "blocked", "paused", "needs_you", "done", "dropped"]);
    return projection(
      [
        ...Array.from({ length: ARCS }, (_, n) =>
          group(n + 1, null, {
            order: below(3),
            status: pick(["active", "done"]),
            leadThread: chance(50) ? reference() : null,
          }),
        ),
        ...parents.flatMap((parent, n) =>
          chance(20) ? [] : [group(ARCS + 1 + n, parent, { order: below(3), status: status() })],
        ),
      ],
      Array.from({ length: 14 }, (_, n) => {
        const { environmentId, threadId } = reference();
        return link(1 + below(ARCS + GOALS), environmentId, threadId, {
          id: String(n),
          order: below(3),
          relation: chance(80) ? "member" : "watches",
        });
      }),
    );
  };

  const read = vi.fn(everything);
  const readArcs = createArcReader(read);
  let threads = environments.flatMap((environmentId) =>
    Array.from({ length: THREADS / 2 }, (_, n) => randomShell(environmentId, `t${n}`)),
  );
  const projections = new Map(environments.map((id) => [id, randomProjection()]));
  let live = new Set(environments);
  let questionsOn = environments;
  let arcs = 0;
  for (let step = 0; step < 250; step++) {
    const change = below(100);
    const place = below(threads.length);
    if (change < 70)
      threads = threads.map((thread, index) =>
        index === place ? randomShell(thread.environmentId, thread.id) : thread,
      );
    else if (change < 78) threads = threads.filter((_, index) => index !== place);
    else if (change < 86) {
      const [environmentId, id] = [somewhere(), `t${below(9)}`];
      threads = threads
        .filter((other) => other.environmentId !== environmentId || other.id !== id)
        .concat(randomShell(environmentId, id));
    } else if (change < 94) projections.set(somewhere(), randomProjection());
    else if (change < 97) live = new Set(environments.filter(() => chance(75)));
    else questionsOn = environments.filter(() => chance(75));

    const scope = { live, questionsOn };
    const known = knownGroups(projections);
    const sources = Array.from(projections, ([environmentId, projection]) => ({
      environmentId,
      projection,
    }));
    const full = sources.flatMap(({ environmentId, projection }) =>
      projection.groups
        .filter(({ kind }) => kind === "initiative")
        .toSorted((a, b) => a.order - b.order)
        .map((arc): [string, ReturnType<typeof everything>] => [
          groupKey(environmentId, arc.id),
          everything({ environmentId, projection, arc, threads, scope, known }),
        ]),
    );
    arcs += full.length;
    expect([...readArcs(sources, threads, scope)]).toEqual(full);
  }
  // Else this would compare one full reading with another.
  expect(read.mock.calls.length).toBeLessThan(arcs * 0.6);
});

it("works out only the arcs a changed thread is about", () => {
  const projectionsAtom = Atom.make<ReadonlyMap<EnvironmentId, GroupProjection>>(
    new Map([
      [
        home,
        projection(
          [group(1, null), group(2, 1), group(3, null), group(4, 3), group(5, null)],
          [link(2, home, "worker"), link(4, home, "shared"), link(5, home, "shared")],
        ),
      ],
    ]),
  );
  const threads = {
    worker: shell(home, "worker"),
    helper: shell(home, "helper", {
      lineage: { parentThreadId: "worker", relationshipToParent: "subagent" },
    }),
    shared: shell(home, "shared"),
    unrelated: shell(home, "unrelated"),
  };
  const threadShellsAtom = Atom.make<ReadonlyArray<EnvironmentThreadShell>>(Object.values(threads));
  const standings = createThreadStandingAtoms({
    threadShellsAtom,
    projectionsAtom,
    liveEnvironmentIdsAtom: Atom.make<ReadonlySet<EnvironmentId>>(new Set([home])),
    waitingCardsEnvironmentIdsAtom: Atom.make<ReadonlyArray<EnvironmentId>>([home]),
  });
  const registry = AtomRegistry.make();
  onTestFinished(() => registry.dispose());
  onTestFinished(registry.mount(standings.arcAttentionAtom(home, groupId(1))));
  const after = (change: Partial<typeof threads>) => {
    Object.assign(threads, change);
    workedOut.length = 0;
    registry.set(threadShellsAtom, Object.values(threads));
    registry.get(standings.arcAttentionAtom(home, groupId(1)));
    return workedOut.toSorted();
  };
  expect(after({ unrelated: shell(home, "unrelated", { title: "Renamed" }) })).toEqual([]);
  expect(after({ helper: { ...threads.helper, hasPendingApprovals: true } })).toEqual(["G1"]);
  expect(registry.get(standings.arcAttentionAtom(home, groupId(1))).needsYou).toHaveLength(1);
  expect(after({ shared: { ...threads.shared, title: "Renamed" } })).toEqual(["G3", "G5"]);
  const asks = { kind: "question", ref: "Q1", key: "q", title: "Q", state: "open" };
  const asking = shell(home, "unrelated", {
    waiting: [{ ...asks, targetGroupId: groupId(4) }],
    waitingCounts: { question: 1, task: 0 },
  });
  expect(after({ unrelated: asking })).toEqual(["G3"]);
  // It no longer asks, which the arc it asked about must hear too.
  expect(after({ unrelated: shell(home, "unrelated") })).toEqual(["G3"]);
});
