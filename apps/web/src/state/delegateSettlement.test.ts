import { EnvironmentId, ThreadId } from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { readCanSettleDelegates, useSettleFinishedDelegates } from "./delegateSettlement";

const fixtures = vi.hoisted(() => ({
  configs: new Map(),
  review: vi.fn(),
  dispatch: vi.fn(),
  confirm: vi.fn(),
  toast: vi.fn(),
  dismiss: vi.fn(),
  undo: vi.fn(),
  read: vi.fn(),
  reviewCommand: { permissionAtom: () => "reviewPermission" },
  legacyCommand: { permissionAtom: () => "legacyPermission" },
}));

vi.mock("../rpc/atomRegistry", () => ({ appAtomRegistry: { get: fixtures.read } }));
vi.mock("./server", () => ({ environmentServerConfigsAtom: "configs" }));
vi.mock("./orchestration", () => ({
  orchestrationEnvironment: {
    settleFinishedDelegates: fixtures.reviewCommand,
    v2: { dispatchCommand: fixtures.legacyCommand },
  },
}));
vi.mock("./use-atom-command", () => ({
  useAtomCommand: (command: unknown) =>
    command === fixtures.reviewCommand ? fixtures.review : fixtures.dispatch,
}));
vi.mock("../localApi", () => ({
  readLocalApi: () => ({ dialogs: { confirm: fixtures.confirm } }),
}));
vi.mock("../hooks/useThreadActions", () => ({
  useThreadActions: () => ({ acknowledgeDelegateSettlement: fixtures.undo }),
}));
vi.mock("../components/ui/toast", () => ({
  stackedThreadToast: (options: unknown) => options,
  toastManager: { add: fixtures.toast, close: fixtures.dismiss },
}));

const environmentId = EnvironmentId.make("environment");
const threadId = ThreadId.make("lead");
const target = { environmentId, threadId };

function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetAllMocks();
  fixtures.configs.clear();
  fixtures.read.mockImplementation((atom) => (atom === "configs" ? fixtures.configs : true));
  fixtures.confirm.mockResolvedValue(true);
});

it("uses the confirmed count and the actual settled results on a current server", async () => {
  fixtures.configs.set(environmentId, {
    environment: { capabilities: { confirmedDelegateSettlement: true } },
  });
  const first = { threadId: ThreadId.make("first") };
  const second = ThreadId.make("second");
  fixtures.review
    .mockResolvedValueOnce(AsyncResult.success({ candidates: [first.threadId, second] }))
    .mockResolvedValueOnce(AsyncResult.success({ settled: [first], failedCount: 0 }));

  expect(readCanSettleDelegates(environmentId)).toBe(true);
  expect(fixtures.read).toHaveBeenLastCalledWith("reviewPermission");
  await useSettleFinishedDelegates()([target], "project");

  expect(fixtures.confirm).toHaveBeenCalledWith(
    "Settle 2 finished delegates?\n\nThey aren't shown in the thread list. Pinned, reopened and unfinished ones stay open.",
    { confirmLabel: "Settle 2" },
  );
  expect(fixtures.review).toHaveBeenNthCalledWith(2, {
    environmentId,
    input: {
      threadId,
      scope: "project",
      selection: { commandId: expect.any(String), threadIds: [first.threadId, second] },
    },
  });
  expect(fixtures.undo).toHaveBeenCalledExactlyOnceWith(
    { environmentId, threadId: first.threadId },
    first,
  );
  expect(fixtures.dispatch).not.toHaveBeenCalled();
});

it("uses the existing command and notice on an older server", async () => {
  fixtures.configs.set(environmentId, { environment: { capabilities: {} } });
  fixtures.dispatch.mockResolvedValue(AsyncResult.success(undefined));

  expect(readCanSettleDelegates(environmentId)).toBe(true);
  expect(fixtures.read).toHaveBeenLastCalledWith("legacyPermission");
  await useSettleFinishedDelegates()([target], "thread");

  expect(fixtures.review).not.toHaveBeenCalled();
  expect(fixtures.dispatch).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: {
      type: "thread.settle-delegates",
      commandId: expect.any(String),
      threadId,
      scope: "thread",
    },
  });
  expect(fixtures.toast).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Settling finished delegates" }),
  );
});

it("shows progress during a slow preview and application", async () => {
  fixtures.configs.set(environmentId, {
    environment: { capabilities: { confirmedDelegateSettlement: true } },
  });
  const preview = deferred();
  const result = deferred();
  fixtures.review.mockReturnValueOnce(preview.promise).mockReturnValueOnce(result.promise);
  fixtures.toast.mockReturnValueOnce("preview").mockReturnValueOnce("apply");
  vi.useFakeTimers();
  try {
    const done = useSettleFinishedDelegates()([target], "project");
    await vi.advanceTimersByTimeAsync(400);
    expect(fixtures.toast).toHaveBeenCalledWith(
      expect.objectContaining({ type: "loading", title: "Finding finished delegates…" }),
    );
    preview.resolve(AsyncResult.success({ candidates: [ThreadId.make("delegate")] }));
    await vi.advanceTimersByTimeAsync(400);
    expect(fixtures.dismiss).toHaveBeenCalledWith("preview");
    expect(fixtures.toast).toHaveBeenCalledWith(
      expect.objectContaining({ type: "loading", title: "Settling 1 finished delegate…" }),
    );
    result.resolve(AsyncResult.success({ settled: [], failedCount: 0 }));
    await done;
    expect(fixtures.dismiss).toHaveBeenCalledWith("apply");
  } finally {
    vi.useRealTimers();
  }
});
