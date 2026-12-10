import { EnvironmentId, ThreadId } from "@weave/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  permitted: true,
  permissionRequests: [] as unknown[],
  result: null as unknown,
  dispatched: [] as unknown[],
  pending: Promise.resolve() as Promise<unknown>,
  confirms: [] as { title: string; onConfirm: () => void }[],
  alerts: [] as { title: string; message: string }[],
}));

vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => state.permitted,
}));
vi.mock("../../components/ui/Dialog", () => ({
  confirm: (dialog: { title: string; onConfirm: () => void }) => state.confirms.push(dialog),
  alert: (title: string, message: string) => state.alerts.push({ title, message }),
}));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "command-1" }));
vi.mock("../../state/orchestration", () => ({
  orchestrationEnvironment: {
    v2: {
      dispatchCommand: {
        permissionAtom: (environmentId: unknown, input: unknown) => {
          state.permissionRequests.push({ environmentId, input });
          return "permission";
        },
      },
    },
  },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => (value: unknown) => {
    state.dispatched.push(value);
    state.pending = Promise.resolve(state.result);
    return state.pending;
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
  state.permissionRequests = [];
  state.result = AsyncResult.success(null);
  state.dispatched = [];
  state.confirms = [];
  state.alerts = [];
});

describe("useCanSettleDelegates", () => {
  it("offers settling on a permitted lead, not on a subagent or without permission", () => {
    expect(useCanSettleDelegates(lead)).toBe(true);
    expect(state.permissionRequests).toEqual([
      { environmentId, input: { type: "thread.settle-delegates" } },
    ]);
    expect(useCanSettleDelegates(subagent)).toBe(false);
    state.permitted = false;
    expect(useCanSettleDelegates(lead)).toBe(false);
  });
});

describe("useSettleFinishedDelegates", () => {
  it("settles the thread's finished delegates only after the user confirms", async () => {
    useSettleFinishedDelegates()(lead);
    expect(state.dispatched).toEqual([]);
    expect(state.confirms.map((dialog) => dialog.title)).toEqual(["Settle finished delegates?"]);

    state.confirms[0]!.onConfirm();
    await state.pending;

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
    useSettleFinishedDelegates()(lead);
    state.confirms[0]!.onConfirm();
    await state.pending;

    expect(state.alerts).toEqual([
      { title: "Could not settle finished delegates", message: "Not allowed here" },
    ]);
  });
});
