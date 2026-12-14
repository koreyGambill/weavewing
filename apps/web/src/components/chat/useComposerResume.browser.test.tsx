import {
  EnvironmentId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2ContextCarry,
} from "@weave/contracts";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import type { AtomCommandResult } from "@weave/client-runtime/state/runtime";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  startedTurn: null as ReturnType<typeof deferred<unknown>> | null,
  resumeQueueCommand: null as unknown,
  queueReleases: 0,
  previews: [] as Array<unknown>,
  previewResult: null as unknown,
}));

vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: ((command: unknown) => async (value: { readonly input: unknown }) => {
    if (command === state.resumeQueueCommand) state.queueReleases += 1;
    else state.startedTurn?.resolve(value.input);
    return AsyncResult.success({ sequence: 1 });
  }) as never,
}));

// Preparing echoes the turn back as its command; previewing answers what the test sets.
vi.mock(import("../../state/use-atom-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomCommand: (() => async (value: { readonly input: Record<string, unknown> }) => {
    if ("planId" in value.input) {
      state.previews.push(value.input);
      return AsyncResult.success(state.previewResult);
    }
    return AsyncResult.success({ type: "message.dispatch", ...value.input });
  }) as never,
}));

import { render } from "../../../test/render";
import { useComposerDraftStore } from "../../composerDraftStore";
import type { ComposerHandleRef } from "../../composerHandleContext";
import { useComposerResume } from "./useComposerResume";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { threadEnvironment } from "../../state/threads";
import { providerSwitchConsentAtom } from "./providerSwitchConsent";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function setup() {
  const startedTurn = deferred<unknown>();
  state.startedTurn = startedTurn;
  state.resumeQueueCommand = threadEnvironment.resumeThreadQueue;
  state.queueReleases = 0;
  state.previews = [];
  state.previewResult = { type: "no_switch" };
  appAtomRegistry.set(providerSwitchConsentAtom("environment:test:thread:a"), null);
  return { startedTurn };
}

const threadA = ThreadId.make("thread:a");
const threadAModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" };
const threadBModel = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus" };
const threadARef = scopeThreadRef(EnvironmentId.make("environment:test"), threadA);

function composerShowing(selectedModelSelection: typeof threadAModel) {
  return { getSendContext: () => ({ selectedModelSelection }) } as never;
}

function ResumeButton(props: {
  readonly composerRef: ComposerHandleRef;
  readonly persistSettings: () => Promise<AtomCommandResult<void, unknown>>;
  readonly contextCarry?: OrchestrationV2ContextCarry;
  readonly switching?: boolean;
  readonly busy?: boolean;
  readonly handoffShown?: boolean;
  readonly heldQueue?: boolean;
  readonly setThreadError?: (threadId: unknown, error: string | null) => void;
}) {
  const { onResume } = useComposerResume({
    environmentId: EnvironmentId.make("environment:test"),
    routeThreadKey: "environment:test:thread:a",
    currentRouteThreadKeyRef: { current: "environment:test:thread:a" },
    activeThread: { id: threadA } as never,
    resumableRunId: RunId.make("run:interrupted"),
    hasHeldQueuedRuns: props.heldQueue ?? false,
    canResume: true,
    isSendBusy: false,
    isRevertingCheckpoint: false,
    threadDetailLoading: false,
    activeEnvironmentUnavailable: false,
    runtimeMode: "full-access",
    localCheckoutBranchMismatch: null,
    composerRef: props.composerRef,
    composerDraftTarget: threadARef,
    contextCarry: props.contextCarry,
    persistThreadSettingsForNextTurn: props.persistSettings,
    clearUsageLimitsFor: () => undefined,
    scrollToEnd: () => undefined,
    setThreadError: (props.setThreadError ?? (() => undefined)) as never,
    providerSwitch: {
      serverPreviews: props.switching !== undefined,
      switchPending: props.switching === true,
      handoffShown: props.handoffShown ?? props.switching === true,
      threadBusy: props.busy ?? false,
      modelSelection: threadBModel,
      runtimeMode: "full-access",
      pendingRuntimeMode: null,
      contextCarry: props.contextCarry,
      refreshArmed: false,
    },
  });
  return (
    <button type="button" onClick={() => void onResume()}>
      Resume
    </button>
  );
}

it("continues on the resumed thread's model after the composer moves to another thread", async () => {
  const { startedTurn } = setup();
  const settingsPersisted = deferred<AtomCommandResult<void, unknown>>();
  // ChatView keeps one composer across thread routes, so its ref follows navigation.
  const composerRef: ComposerHandleRef = { current: composerShowing(threadAModel) };
  await using screen = await render(
    <ResumeButton composerRef={composerRef} persistSettings={() => settingsPersisted.promise} />,
  );

  await screen.getByRole("button", { name: "Resume" }).click();
  composerRef.current = composerShowing(threadBModel);
  settingsPersisted.resolve(AsyncResult.success(undefined));

  expect(await startedTurn.promise).toMatchObject({
    threadId: threadA,
    manualContinuationOfRunId: "run:interrupted",
    modelSelection: threadAModel,
  });
});

it("resumes with the pending switch's carry and spends it", async () => {
  const { startedTurn } = setup();
  const carry = { mode: "messages" } as const;
  useComposerDraftStore.getState().setContextCarry(threadARef, carry);
  await using screen = await render(
    <ResumeButton
      composerRef={{ current: composerShowing(threadBModel) }}
      persistSettings={async () => AsyncResult.success(undefined)}
      contextCarry={carry}
    />,
  );

  await screen.getByRole("button", { name: "Resume" }).click();
  expect(await startedTurn.promise).toMatchObject({ contextCarry: carry });
  await vi.waitFor(() =>
    expect(useComposerDraftStore.getState().getComposerDraft(threadARef)?.contextCarry).toBe(
      undefined,
    ),
  );
});

const awaitingPreview = {
  type: "awaiting_consent",
  preview: {
    planId: "plan-resume",
    route: "inline",
    carry: { mode: "whole", coveredItems: 4, omittedItems: 1 },
    historyBudgetTokens: 9_000,
    inlineLimitApplied: false,
    coverage: {
      carriedMessages: 3,
      carriedToolItems: 0,
      omittedMessages: 1,
      omittedToolItems: 0,
      unavailableItems: 0,
    },
  },
};

it("holds a resume that switches providers for review, releasing nothing yet", async () => {
  setup();
  state.previewResult = awaitingPreview;
  useComposerDraftStore.getState().setPrompt(threadARef, "A draft for later");
  await using screen = await render(
    <ResumeButton
      composerRef={{ current: composerShowing(threadBModel) }}
      persistSettings={async () => AsyncResult.success(undefined)}
      switching
      heldQueue
    />,
  );
  await screen.getByRole("button", { name: "Resume" }).click();
  await vi.waitFor(() =>
    expect(
      appAtomRegistry.get(providerSwitchConsentAtom("environment:test:thread:a")),
    ).toMatchObject({ phase: "awaiting", kind: "resume", sent: { resumeQueue: true } }),
  );
  expect(state.previews).toEqual([
    expect.objectContaining({
      command: expect.objectContaining({ manualContinuationOfRunId: "run:interrupted" }),
    }),
  ]);
  const started = await Promise.race([state.startedTurn!.promise, Promise.resolve("not started")]);
  expect(started).toBe("not started");
  expect(state.queueReleases).toBe(0);
  expect(useComposerDraftStore.getState().getComposerDraft(threadARef)?.prompt).toBe(
    "A draft for later",
  );
});

it("resumes an idle thread when the selected provider needs no history transfer", async () => {
  const { startedTurn } = setup();
  await using screen = await render(
    <ResumeButton
      composerRef={{ current: composerShowing(threadBModel) }}
      persistSettings={async () => AsyncResult.success(undefined)}
      switching
    />,
  );
  await screen.getByRole("button", { name: "Resume" }).click();
  await vi.waitFor(() => expect(state.previews).toHaveLength(1));
  expect(appAtomRegistry.get(providerSwitchConsentAtom("environment:test:thread:a"))).toBeNull();
  expect(await startedTurn.promise).toMatchObject({
    manualContinuationOfRunId: "run:interrupted",
    modelSelection: threadBModel,
  });
});

it("holds a switch when the thread is already busy", async () => {
  setup();
  await using screen = await render(
    <ResumeButton
      composerRef={{ current: composerShowing(threadBModel) }}
      persistSettings={async () => AsyncResult.success(undefined)}
      switching
      busy
    />,
  );
  await screen.getByRole("button", { name: "Resume" }).click();
  await vi.waitFor(() =>
    expect(
      appAtomRegistry.get(providerSwitchConsentAtom("environment:test:thread:a")),
    ).toMatchObject({ phase: "blocked" }),
  );
  expect(state.previews).toEqual([]);
  const started = await Promise.race([state.startedTurn!.promise, Promise.resolve("not started")]);
  expect(started).toBe("not started");
});

it("resumes a same-provider thread without previewing", async () => {
  const { startedTurn } = setup();
  await using screen = await render(
    <ResumeButton
      composerRef={{ current: composerShowing(threadAModel) }}
      persistSettings={async () => AsyncResult.success(undefined)}
      switching={false}
    />,
  );
  await screen.getByRole("button", { name: "Resume" }).click();
  expect(await startedTurn.promise).toMatchObject({ manualContinuationOfRunId: "run:interrupted" });
  expect(state.previews).toEqual([]);
});

it("stops a switching resume whose model changed while it prepared", async () => {
  setup();
  state.previewResult = awaitingPreview;
  const settingsPersisted = deferred<AtomCommandResult<void, unknown>>();
  const composerRef: ComposerHandleRef = { current: composerShowing(threadBModel) };
  const errors: Array<string | null> = [];
  await using screen = await render(
    <ResumeButton
      composerRef={composerRef}
      persistSettings={() => settingsPersisted.promise}
      switching
      setThreadError={(_threadId, error) => errors.push(error)}
    />,
  );
  await screen.getByRole("button", { name: "Resume" }).click();
  // Still on this thread, the user picks another model before the resume is previewed.
  composerRef.current = composerShowing({
    instanceId: ProviderInstanceId.make("gemini"),
    model: "pro",
  });
  settingsPersisted.resolve(AsyncResult.success(undefined));
  await vi.waitFor(() => expect(errors.at(-1)).toContain("model changed"));
  expect(state.previews).toEqual([]);
});
