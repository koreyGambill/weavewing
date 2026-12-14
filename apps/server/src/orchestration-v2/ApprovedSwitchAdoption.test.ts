import { describe, expect, it } from "@effect/vitest";
import {
  ContextHandoffId,
  ContextTransferId,
  type OrchestrationV2ContextHandoff,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";

import { matchAdoptedHandoffs } from "./ApprovedSwitchAdoption.ts";

const now = DateTime.makeUnsafe("2026-12-14T00:00:00.000Z");
const runId = RunId.make("run:switch");
const forkTransfer = ContextTransferId.make("transfer:fork");

const record = (
  id: string,
  overrides: Partial<OrchestrationV2ContextHandoff> = {},
): OrchestrationV2ContextHandoff => ({
  id: ContextHandoffId.make(id),
  transferId: null,
  threadId: ThreadId.make("thread:fork"),
  targetRunId: runId,
  fromProviderThreadIds: [ProviderThreadId.make("provider-thread:claude")],
  toProviderThreadId: ProviderThreadId.make("provider-thread:codex"),
  coveredRunOrdinals: { from: 1, to: 1 },
  strategy: "full_thread_summary",
  status: "ready",
  summaryMessageId: null,
  summaryText: "",
  history: {
    sources: [{ threadId: ThreadId.make("thread:fork"), itemIds: [TurnItemId.make("item:1")] }],
    coverage: "",
    omittedItems: 0,
  },
  createdByProviderInstanceId: null,
  createdAt: now,
  updatedAt: now,
  ...overrides,
});
const injected = { nativeThreadId: "codex:prepared", status: "injected" as const, itemIds: [] };

// A fork's second send creates its fork record and its switch record afresh in each plan.
const forkRecord = (id: string, delivered = false) =>
  record(id, {
    transferId: forkTransfer,
    history: {
      sources: [{ threadId: ThreadId.make("thread:source"), itemIds: [TurnItemId.make("item:s")] }],
      coverage: "",
      omittedItems: 0,
    },
    ...(delivered ? { delivery: injected } : {}),
  });
const switchRecord = (id: string, delivered = false) =>
  record(id, {
    transferId: ContextTransferId.make(`transfer:${id}`),
    history: {
      sources: [{ threadId: ThreadId.make("thread:fork"), itemIds: [TurnItemId.make("item:1")] }],
      coverage: "",
      omittedItems: 0,
      carry: { mode: "whole" },
    },
    ...(delivered ? { delivery: injected } : {}),
  });
const match = (input: {
  readonly planned: ReadonlyArray<OrchestrationV2ContextHandoff>;
  readonly adopted: ReadonlyArray<OrchestrationV2ContextHandoff>;
  readonly createdByPreparation?: ReadonlyArray<string>;
  readonly existing?: ReadonlyArray<OrchestrationV2ContextHandoff>;
}) =>
  matchAdoptedHandoffs({
    runId,
    planned: input.planned,
    plannedTransferIds: new Set(
      input.planned.flatMap((handoff) =>
        handoff.transferId != null && handoff.transferId !== forkTransfer
          ? [handoff.transferId]
          : [],
      ),
    ),
    adopted: input.adopted,
    createdByPreparation: new Set(input.createdByPreparation ?? []),
    existing: new Map((input.existing ?? []).map((handoff) => [handoff.id, handoff] as const)),
  });

describe("matchAdoptedHandoffs", () => {
  it("pairs each record a send creates with the one its final plan creates", () => {
    const result = match({
      planned: [forkRecord("fork-2"), switchRecord("switch-2")],
      adopted: [forkRecord("fork-1", true), switchRecord("switch-1", true)],
    });
    expect(result.type).toBe("matched");
    if (result.type !== "matched") return;
    expect(result.delivered.get("fork-2")?.id).toBe("fork-1");
    expect(result.delivered.get("switch-2")?.id).toBe("switch-1");
    expect(result.riding).toEqual([]);
  });

  it("keeps earlier runs' records and preparation's own records under their IDs", () => {
    const earlier = { ...switchRecord("earlier"), targetRunId: RunId.make("run:earlier") };
    const retry = record("retry", { strategy: "delta_since_target_last_seen", delivery: injected });
    const result = match({
      planned: [],
      adopted: [{ ...earlier, delivery: injected }, retry],
      createdByPreparation: ["retry"],
      existing: [earlier],
    });
    expect(result.type).toBe("matched");
    if (result.type !== "matched") return;
    expect(result.riding.map((handoff) => handoff.id)).toEqual(["earlier", "retry"]);
  });

  it("refuses a planned record the destination never took", () => {
    expect(
      match({
        planned: [forkRecord("fork-2"), switchRecord("switch-2")],
        adopted: [switchRecord("switch-1", true)],
      }).type,
    ).toBe("refused");
  });

  it("refuses a record the destination took that the final plan does not create", () => {
    expect(
      match({
        planned: [switchRecord("switch-2")],
        adopted: [forkRecord("fork-1", true), switchRecord("switch-1", true)],
      }).type,
    ).toBe("refused");
  });

  it("refuses records it cannot tell apart", () => {
    expect(
      match({
        planned: [forkRecord("fork-2"), forkRecord("fork-3")],
        adopted: [forkRecord("fork-1", true), forkRecord("fork-0", true)],
      }).type,
    ).toBe("refused");
  });

  it("does not pair records that differ only in what they carry", () => {
    // Same strategy and runs, different history: never the same record.
    const other = record("other-1", {
      delivery: injected,
      history: {
        sources: [{ threadId: ThreadId.make("thread:other"), itemIds: [] }],
        coverage: "",
        omittedItems: 0,
      },
    });
    expect(match({ planned: [forkRecord("fork-2")], adopted: [other] }).type).toBe("refused");
  });

  it.each([
    { label: "the thread no longer holds", existing: [] },
    {
      label: "the thread already delivered",
      existing: [
        {
          ...switchRecord("earlier"),
          targetRunId: RunId.make("run:earlier"),
          delivery: { ...injected, nativeThreadId: "codex:elsewhere" },
        },
      ],
    },
  ])("refuses an earlier run's record $label", ({ existing }) => {
    const earlier = { ...switchRecord("earlier", true), targetRunId: RunId.make("run:earlier") };
    expect(match({ planned: [], adopted: [earlier], existing }).type).toBe("refused");
  });

  it("refuses a record preparation claims to have created that already exists", () => {
    const retry = record("retry", { strategy: "delta_since_target_last_seen", delivery: injected });
    expect(
      match({
        planned: [],
        adopted: [retry],
        createdByPreparation: ["retry"],
        existing: [record("retry", { strategy: "delta_since_target_last_seen" })],
      }).type,
    ).toBe("refused");
  });
});
