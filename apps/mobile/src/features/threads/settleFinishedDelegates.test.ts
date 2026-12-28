import { EnvironmentId, ThreadId } from "@weave/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  permitted: true,
  confirmedSettlement: true,
  permissionRequests: [] as unknown[],
  result: null as unknown,
  dispatched: [] as unknown[],
  confirms: [] as {
    title: string;
    message: string;
    confirmText: string;
    onConfirm: () => void | Promise<void>;
  }[],
  alerts: [] as { title: string; message: string }[],
}));

vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: string) =>
    atom === "configs"
      ? new Map([
          [
            "env",
            {
              environment: {
                capabilities: state.confirmedSettlement
                  ? { confirmedDelegateSettlement: true }
                  : {},
              },
            },
          ],
        ])
      : state.permitted,
}));
vi.mock("../../state/server", () => ({ environmentServerConfigsAtom: "configs" }));
vi.mock("../../components/ui/Dialog", () => ({
  confirm: (dialog: (typeof state.confirms)[number]) => state.confirms.push(dialog),
  alert: (title: string, message: string) => state.alerts.push({ title, message }),
}));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "command-1" }));
vi.mock("../../state/orchestration", () => ({
  orchestrationEnvironment: {
    v2: {
      dispatchCommand: {
        permissionAtom: (environmentId: unknown, input: unknown) => {
          state.permissionRequests.push([environmentId, input]);
          return "permission";
        },
      },
    },
    settleFinishedDelegates: {
      permissionAtom: (environmentId: unknown) => {
        state.permissionRequests.push(environmentId);
        return "permission";
      },
    },
  },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => (value: unknown) => {
    state.dispatched.push(value);
    return Promise.resolve(state.result);
  },
}));

import { useCanSettleDelegates, useSettleFinishedDelegates } from "./settleFinishedDelegates";

const environmentId = EnvironmentId.make("env");
const lead = {
  environmentId,
  id: ThreadId.make("lead"),
  lineage: {
    parentThreadId: null,
    relationshipToParent: null,
    rootThreadId: ThreadId.make("lead"),
  },
};
const subagent = {
  ...lead,
  id: ThreadId.make("sub"),
  lineage: {
    parentThreadId: lead.id,
    relationshipToParent: "subagent" as const,
    rootThreadId: lead.id,
  },
};

beforeEach(() => {
  state.permitted = true;
  state.confirmedSettlement = true;
  state.permissionRequests = [];
  state.result = AsyncResult.success({ candidates: [subagent.id], settled: [], failedCount: 0 });
  state.dispatched = [];
  state.confirms = [];
  state.alerts = [];
});

describe("useCanSettleDelegates", () => {
  it("offers settling on a permitted lead, not on a subagent or without permission", () => {
    expect(useCanSettleDelegates(lead)).toBe(true);
    expect(state.permissionRequests).toEqual([environmentId]);
    expect(useCanSettleDelegates(subagent)).toBe(false);
    state.permitted = false;
    expect(useCanSettleDelegates(lead)).toBe(false);
  });
});

describe("useSettleFinishedDelegates", () => {
  it("settles the thread's finished delegates only after the user confirms", async () => {
    await useSettleFinishedDelegates()(lead);
    expect(state.dispatched).toEqual([
      { environmentId, input: { threadId: lead.id, scope: "thread" } },
    ]);
    expect(state.confirms[0]).toMatchObject({
      title: "Settle 1 finished delegate?",
      message: "It isn't shown in the thread list. Pinned, reopened and unfinished ones stay open.",
      confirmText: "Settle 1",
    });

    state.result = AsyncResult.success({
      candidates: [],
      settled: [{ threadId: subagent.id }],
      failedCount: 0,
    });
    await state.confirms[0]!.onConfirm();

    expect(state.dispatched).toEqual([
      { environmentId, input: { threadId: lead.id, scope: "thread" } },
      {
        environmentId,
        input: {
          threadId: lead.id,
          scope: "thread",
          selection: { commandId: "command-1", threadIds: [subagent.id] },
        },
      },
    ]);
    expect(state.alerts).toEqual([{ title: "Settled 1 thread", message: "" }]);
  });

  it("keeps the existing action and wording on an older server", async () => {
    state.confirmedSettlement = false;
    expect(useCanSettleDelegates(lead)).toBe(true);
    expect(state.permissionRequests).toEqual([
      [environmentId, { type: "thread.settle-delegates" }],
    ]);
    useSettleFinishedDelegates()(lead);
    expect(state.dispatched).toEqual([]);
    expect(state.confirms[0]).toMatchObject({
      title: "Settle finished delegates?",
      message: "Pinned, reopened and unfinished delegates stay open.",
      confirmText: "Settle",
    });

    await state.confirms[0]!.onConfirm();
    expect(state.dispatched).toEqual([
      {
        environmentId,
        input: {
          type: "thread.settle-delegates",
          commandId: "command-1",
          threadId: lead.id,
          scope: "thread",
        },
      },
    ]);
    expect(state.alerts).toEqual([]);
  });

  it("names the server's error when settling fails", async () => {
    state.result = AsyncResult.failure(Cause.fail(new Error("Not allowed here")));
    await useSettleFinishedDelegates()(lead);

    expect(state.alerts).toEqual([
      { title: "Could not settle finished delegates", message: "Not allowed here" },
    ]);
  });
});
