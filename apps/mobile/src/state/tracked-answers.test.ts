import { AuthOrchestrationReadScope, EnvironmentId, ThreadId } from "@weave/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  session: null as unknown,
  canRead: false,
  denied: false,
  refreshSession: vi.fn(),
  revision: 1 as number | undefined,
  mounted: [] as Array<unknown>,
}));

vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown, select?: (value: unknown) => unknown) => {
    const value = atom === "session" ? harness.session : harness.revision;
    return select === undefined ? value : select(value);
  },
}));
vi.mock("@weave/client-runtime/state/runtime", () => ({
  createEnvironmentRpcCommand: () => null,
  createEnvironmentRpcQueryAtomFamily: () => (target: unknown) => target,
}));
vi.mock("effect/reactivity", async (importOriginal) => {
  const original = await importOriginal<typeof import("effect/reactivity")>();
  return {
    ...original,
    Atom: { ...original.Atom, family: () => () => "revision", map: () => "revision" },
  };
});
vi.mock("../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("./threads", () => ({ environmentThreads: { stateAtom: () => "thread" } }));
vi.mock("./session", () => ({
  environmentSession: { sessionStateAtom: () => "session" },
  sessionStateAtomFor: () => "session",
  useEnvironmentScope: () => harness.canRead,
  useEnvironmentScopeDenied: () => harness.denied,
}));
vi.mock("./query", () => ({
  useEnvironmentQuery: (atom: unknown) => {
    harness.mounted.push(atom);
    if (atom === "session") {
      const result = harness.session as AsyncResult.AsyncResult<unknown, unknown>;
      const failure = result._tag === "Failure" ? Cause.squash(result.cause) : null;
      return {
        data: null,
        error: failure instanceof Error ? failure.message : null,
        isPending: result.waiting,
        refresh: harness.refreshSession,
      };
    }
    return { data: null, error: null, isPending: atom !== null, refresh: () => {} };
  },
}));

import { useAnswerArtifact, useTrackedAnswers } from "./tracked-answers";

const ref = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("chat") };

beforeEach(() => {
  harness.mounted = [];
  harness.revision = 1;
});

it("stays pending while the session has not answered whether answers are readable", () => {
  harness.session = AsyncResult.initial(true);
  harness.canRead = false;
  expect(useTrackedAnswers(ref, true).isPending).toBe(true);
  expect(harness.mounted).toEqual([null]);
});

it("stops pending once the session answers without the read scope", () => {
  harness.session = AsyncResult.success({ authenticated: true, scopes: [] });
  harness.canRead = false;
  expect(useTrackedAnswers(ref, true).isPending).toBe(false);
  expect(harness.mounted).toEqual([null]);
});

it("reads an answer revision even without waiting rows", () => {
  harness.session = AsyncResult.success({
    authenticated: true,
    scopes: [AuthOrchestrationReadScope],
  });
  harness.canRead = true;
  expect(useTrackedAnswers(ref, false).isPending).toBe(true);
  expect(harness.mounted).toEqual([
    { environmentId: ref.environmentId, input: { threadId: ref.threadId } },
  ]);
  expect(useTrackedAnswers(null, false).isPending).toBe(false);
  expect(harness.mounted.at(-1)).toBeNull();
});

it("resumes reading answers when the session recovers from a transient failure", () => {
  harness.session = AsyncResult.failure(Cause.fail(new Error("Session lookup failed")));
  harness.canRead = false;
  expect(useTrackedAnswers(ref, true).isPending).toBe(false);

  harness.session = AsyncResult.success({
    authenticated: true,
    scopes: [AuthOrchestrationReadScope],
  });
  harness.canRead = true;
  expect(useTrackedAnswers(ref, true).isPending).toBe(true);
  expect(harness.mounted).toEqual([
    null,
    { environmentId: ref.environmentId, input: { threadId: ref.threadId } },
  ]);
});

it("reads the latest or a chosen artifact version only while the thread is readable", () => {
  harness.canRead = false;
  harness.denied = true;
  expect(useAnswerArtifact(ref, "artifact-1", 2).denied).toBe(true);
  expect(harness.mounted.filter((query) => query !== null)).toEqual([]);

  harness.canRead = true;
  harness.denied = false;
  expect(useAnswerArtifact(ref, "artifact-1", undefined).denied).toBe(false);
  expect(useAnswerArtifact(ref, "artifact-1", 2).denied).toBe(false);
  expect(harness.mounted.filter((query) => query !== null)).toEqual([
    { environmentId: ref.environmentId, input: { threadId: ref.threadId, id: "artifact-1" } },
    {
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, id: "artifact-1", version: 2 },
    },
  ]);
});

it("lets an artifact read retry the failed session before requesting content", () => {
  harness.canRead = false;
  harness.denied = false;
  harness.refreshSession.mockClear();
  harness.session = AsyncResult.failure(Cause.fail(new Error("Session lookup failed")));
  const failed = useAnswerArtifact(ref, "artifact-1", undefined);
  expect(failed).toMatchObject({ error: "Session lookup failed", isPending: false, denied: false });
  failed.refresh();
  expect(harness.refreshSession).toHaveBeenCalledOnce();

  harness.session = AsyncResult.initial(true);
  expect(useAnswerArtifact(ref, "artifact-1", undefined)).toMatchObject({
    error: null,
    isPending: true,
  });
  expect(harness.mounted.filter((query) => query !== null)).toEqual(["session", "session"]);

  harness.canRead = true;
  harness.session = AsyncResult.success({
    authenticated: true,
    scopes: [AuthOrchestrationReadScope],
  });
  expect(useAnswerArtifact(ref, "artifact-1", undefined)).toMatchObject({
    error: null,
    isPending: true,
  });
  expect(harness.mounted.filter((query) => query !== null).at(-1)).toEqual({
    environmentId: ref.environmentId,
    input: { threadId: ref.threadId, id: "artifact-1" },
  });
});
