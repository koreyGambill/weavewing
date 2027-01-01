import { scopeThreadRef } from "@weave/client-runtime/environment";
import type { AtomCommandResult } from "@weave/client-runtime/state/runtime";
import {
  TurnItemId,
  CommandId,
  EnvironmentId,
  MessageId,
  OrchestrationV2ProviderSwitchError,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2MessageDispatchCommand,
} from "@weave/contracts";
import * as Cause from "effect/Cause";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

type CommandMock = (value: unknown) => Promise<AtomCommandResult<unknown, unknown>>;
const mocks = vi.hoisted(() => ({
  send: null as CommandMock | null,
  cancel: null as CommandMock | null,
  sendCommand: null as unknown,
  released: [] as Array<readonly [unknown, unknown]>,
  detailRequests: [] as Array<unknown>,
  queueReleases: [] as Array<unknown>,
  queueFailed: false,
  detail: { data: null, isPending: true, error: null } as {
    data: { item: unknown } | null;
    isPending: boolean;
    error: string | null;
  },
}));

vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() => async (value: unknown) => {
    mocks.queueReleases.push(value);
    if (mocks.queueFailed) return { _tag: "Failure" };
    return { _tag: "Success", value: undefined };
  }) as never,
}));

vi.mock(import("../../state/queries"), async (importOriginal) => ({
  ...(await importOriginal()),
  useTurnItemDetail: ((target: unknown) => {
    if (target !== null) mocks.detailRequests.push(target);
    return target === null
      ? { data: null, isPending: false, error: null, refresh: () => {} }
      : { ...mocks.detail, refresh: () => {} };
  }) as never,
}));

vi.mock(import("./ComposerRuntimeModeChange"), async (importOriginal) => ({
  ...(await importOriginal()),
  releaseRuntimeModeChange: ((_target: unknown, mode: unknown, sequence: unknown) => {
    mocks.released.push([mode, sequence]);
  }) as never,
}));

vi.mock(import("../../state/use-atom-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomCommand: ((command: unknown) => (value: unknown) =>
    (command === mocks.sendCommand ? mocks.send : mocks.cancel)?.(value)) as never,
}));

vi.mock(import("../../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    threadEnvironment: {
      ...actual.threadEnvironment,
      sendApprovedProviderSwitch: {
        ...actual.threadEnvironment.sendApprovedProviderSwitch,
        permissionAtom: () => Atom.make(true),
      },
      cancelProviderSwitch: {
        ...actual.threadEnvironment.cancelProviderSwitch,
        permissionAtom: () => Atom.make(true),
      },
    },
  };
});

import { render } from "../../../test/render";
import { useComposerDraftStore } from "../../composerDraftStore";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import { threadEnvironment } from "../../state/threads";
import { ProviderSwitchConsentPanel } from "./ProviderSwitchConsentPanel";
import {
  providerSwitchConsentAtom,
  type ProviderSwitchConsent,
  type ProviderSwitchCurrent,
} from "./providerSwitchConsent";
import { draftSendState } from "./chatViewSend";
import { readSideChatRefreshArm, toggleSideChatRefresh } from "./sideChatContextRefresh";

const environmentId = EnvironmentId.make("environment-local");
const preview = {
  planId: "plan-a",
  route: "inline" as const,
  carry: { mode: "whole" as const, coveredItems: 10, omittedItems: 4 },
  historyBudgetTokens: 9_000,
  inlineLimitApplied: false,
  coverage: {
    carriedMessages: 6,
    carriedToolItems: 0,
    omittedMessages: 1,
    omittedToolItems: 3,
    unavailableItems: 0,
  },
};

const codex = { instanceId: ProviderInstanceId.make("codex"), model: "gpt" };

const current: ProviderSwitchCurrent = {
  serverPreviews: true,
  switchPending: true,
  threadBusy: false,
  modelSelection: codex,
  runtimeMode: "full-access",
  pendingRuntimeMode: null,
  contextCarry: undefined,
  refreshArmed: false,
};

function setup(
  name: string,
  overrides: Partial<Extract<ProviderSwitchConsent, { phase: "awaiting" }>> = {},
) {
  const threadId = ThreadId.make(`thread-${name}`);
  const routeThreadKey = `route-${name}`;
  const draftTarget = scopeThreadRef(environmentId, threadId);
  const store = useComposerDraftStore.getState();
  store.setPrompt(draftTarget, "Continue on Codex");
  const command: OrchestrationV2MessageDispatchCommand = {
    type: "message.dispatch",
    commandId: CommandId.make(`command-${name}`),
    threadId,
    messageId: MessageId.make(`message-${name}`),
    text: "Continue on Codex",
    attachments: [],
    modelSelection: codex,
    origin: { kind: "user" },
    createdBy: "user",
    creationSource: "web",
    dispatchMode: { type: "start_immediately" },
  };
  appAtomRegistry.set(providerSwitchConsentAtom(routeThreadKey), {
    phase: "awaiting",
    kind: "send",
    command,
    preview,
    sizing: {
      windowTokens: 128_000,
      windowSource: "default",
      reserveTokens: 32_000,
      nativeTokens: 0,
      turnTokens: 10,
      budgetTokens: 95_990,
    },
    provisional: ["model_window"],
    revised: false,
    sending: false,
    draftTarget,
    draft: useComposerDraftStore.getState().getComposerDraft(draftTarget),
    baseline: current,
    sent: {},
    ...overrides,
  });
  const send = vi.fn<CommandMock>();
  const cancel = vi.fn<CommandMock>(
    async () => ({ _tag: "Success", value: { cancelled: true } }) as never,
  );
  mocks.send = send;
  mocks.cancel = cancel;
  mocks.sendCommand = threadEnvironment.sendApprovedProviderSwitch;
  mocks.released = [];
  mocks.detailRequests = [];
  mocks.queueReleases = [];
  mocks.queueFailed = false;
  mocks.detail = { data: null, isPending: true, error: null };
  const prompt = () => useComposerDraftStore.getState().getComposerDraft(draftTarget)?.prompt;
  const consent = () => appAtomRegistry.get(providerSwitchConsentAtom(routeThreadKey));
  return { routeThreadKey, draftTarget, send, cancel, prompt, consent };
}

function Panel(props: {
  readonly routeThreadKey: string;
  readonly current?: Partial<ProviderSwitchCurrent>;
  readonly onStay?: () => void;
  readonly onSent?: (sent: unknown, outcome: unknown) => void;
  readonly onQueueError?: (threadId: ThreadId, message: string) => void;
}) {
  return (
    <AppAtomRegistryProvider>
      <ProviderSwitchConsentPanel
        environmentId={environmentId}
        routeThreadKey={props.routeThreadKey}
        current={{ ...current, ...props.current }}
        onQueueError={props.onQueueError ?? vi.fn()}
        {...(props.onStay === undefined ? {} : { onStay: props.onStay })}
        {...(props.onSent === undefined ? {} : { onSent: props.onSent })}
      />
    </AppAtomRegistryProvider>
  );
}

it("shows what the switch leaves out and keeps the draft when the user cancels", async () => {
  const { routeThreadKey, cancel, prompt, consent } = setup("cancel");
  await using _screen = await render(<Panel routeThreadKey={routeThreadKey} />);
  await expect
    .element(page.getByText("Leaves out 1 message and 3 tool results", { exact: false }))
    .toBeVisible();
  await expect
    .element(page.getByText("estimate until the model starts", { exact: false }))
    .not.toBeVisible();
  await page.getByRole("button", { name: "Don't send yet" }).click();
  await vi.waitFor(() => expect(consent()).toBeNull());
  expect(cancel).toHaveBeenCalledWith({
    environmentId,
    input: { threadId: ThreadId.make("thread-cancel"), planId: "plan-a" },
  });
  expect(prompt()).toBe("Continue on Codex");
});

it("pauses on revised coverage instead of sending, keeping the draft", async () => {
  const { routeThreadKey, send, prompt, consent } = setup("revised");
  send.mockResolvedValue({
    _tag: "Success",
    value: {
      type: "revised",
      preview: {
        ...preview,
        planId: "plan-b",
        coverage: { ...preview.coverage, carriedMessages: 3, omittedMessages: 4 },
      },
    },
  } as never);
  await using _screen = await render(<Panel routeThreadKey={routeThreadKey} />);
  await page.getByRole("button", { name: "Send with this history" }).click();
  await expect
    .element(page.getByText("different history than you approved", { exact: false }))
    .toBeVisible();
  await expect.element(page.getByText("Carries 3 messages.", { exact: false })).toBeVisible();
  expect(consent()).toMatchObject({ phase: "awaiting", preview: { planId: "plan-b" } });
  expect(prompt()).toBe("Continue on Codex");
});

it("shows the approved handoff is sending and prevents a second approval", async () => {
  const { routeThreadKey, send, consent } = setup("sending");
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  send.mockImplementation(async () => {
    await pending;
    return { _tag: "Success", value: { type: "sent", sequence: 7 } } as never;
  });
  await using _screen = await render(<Panel routeThreadKey={routeThreadKey} />);
  await page.getByRole("button", { name: "Send with this history" }).click();
  const button = page.getByRole("button", { name: "Sending handoff…" });
  await expect.element(button).toBeVisible();
  await expect.element(button).toBeDisabled();
  expect(send).toHaveBeenCalledTimes(1);
  finish();
  await vi.waitFor(() => expect(consent()).toBeNull());
  await expect.element(button).not.toBeInTheDocument();
});

it("clears the draft only once the approved send is accepted", async () => {
  const { routeThreadKey, send, prompt, consent } = setup("sent");
  send.mockResolvedValue({ _tag: "Success", value: { type: "sent", sequence: 7 } } as never);
  await using _screen = await render(<Panel routeThreadKey={routeThreadKey} />);
  await page.getByRole("button", { name: "Send with this history" }).click();
  await vi.waitFor(() => expect(consent()).toBeNull());
  expect(prompt() ?? "").toBe("");
});

it("keeps the draft and says what to do when the approval went stale", async () => {
  const { routeThreadKey, send, prompt } = setup("stale");
  send.mockResolvedValue({
    _tag: "Failure",
    cause: Cause.fail(
      new OrchestrationV2ProviderSwitchError({ reason: "stale", staleReason: "coverage_changed" }),
    ),
  } as never);
  await using _screen = await render(<Panel routeThreadKey={routeThreadKey} />);
  await page.getByRole("button", { name: "Send with this history" }).click();
  await expect.element(page.getByText("Send again to preview it", { exact: false })).toBeVisible();
  expect(prompt()).toBe("Continue on Codex");
});

it("keeps edits typed while the approved send was in flight", async () => {
  const { routeThreadKey, draftTarget, send, prompt, consent } = setup("edited");
  send.mockImplementation(async () => {
    useComposerDraftStore.getState().setPrompt(draftTarget, "A follow-up typed meanwhile");
    return { _tag: "Success", value: { type: "sent", sequence: 9 } } as never;
  });
  await using _screen = await render(<Panel routeThreadKey={routeThreadKey} />);
  await page.getByRole("button", { name: "Send with this history" }).click();
  await vi.waitFor(() => expect(consent()).toBeNull());
  expect(prompt()).toBe("A follow-up typed meanwhile");
});

it("finishes the send the way an ordinary send does", async () => {
  const arm = (() => {
    toggleSideChatRefresh("route-cleanup");
    return readSideChatRefreshArm("route-cleanup")!;
  })();
  const { routeThreadKey, send } = setup("cleanup", {
    sent: { runtimeModeChange: "approval-required", refreshArm: arm },
  });
  send.mockResolvedValue({ _tag: "Success", value: { type: "sent", sequence: 11 } } as never);
  const onSent = vi.fn();
  await using _screen = await render(<Panel routeThreadKey={routeThreadKey} onSent={onSent} />);
  await page.getByRole("button", { name: "Send with this history" }).click();
  await vi.waitFor(() => expect(onSent).toHaveBeenCalled());
  expect(mocks.released).toEqual([["approval-required", 11]]);
  expect(readSideChatRefreshArm(routeThreadKey)).toBeUndefined();
});

it("cancels a preview whose target changed instead of sending it", async () => {
  const { routeThreadKey, send, cancel, consent } = setup("retargeted");
  await using _screen = await render(
    <Panel
      routeThreadKey={routeThreadKey}
      current={{ modelSelection: { instanceId: ProviderInstanceId.make("gemini"), model: "pro" } }}
    />,
  );
  await vi.waitFor(() => expect(consent()).toBeNull());
  expect(cancel).toHaveBeenCalledWith({
    environmentId,
    input: { threadId: ThreadId.make("thread-retargeted"), planId: "plan-a" },
  });
  expect(send).not.toHaveBeenCalled();
});

it("cancels a preview once no switch is pending any more", async () => {
  const { routeThreadKey, cancel, consent } = setup("switched-back");
  await using _screen = await render(
    <Panel routeThreadKey={routeThreadKey} current={{ switchPending: false }} />,
  );
  await vi.waitFor(() => expect(consent()).toBeNull());
  expect(cancel).toHaveBeenCalled();
});

it("cancels and returns the composer to the source model when the user stays", async () => {
  const { routeThreadKey, cancel, prompt, consent } = setup("stay");
  const onStay = vi.fn();
  await using _screen = await render(<Panel routeThreadKey={routeThreadKey} onStay={onStay} />);
  await page.getByRole("button", { name: "Stay on current model" }).click();
  await vi.waitFor(() => expect(consent()).toBeNull());
  expect(onStay).toHaveBeenCalled();
  expect(cancel).toHaveBeenCalled();
  expect(prompt()).toBe("Continue on Codex");
});

it("shows the estimated history size and the prompt-limited budget", async () => {
  const { routeThreadKey } = setup("sized", {
    preview: {
      ...preview,
      inlineLimitApplied: true,
      historyBudgetTokens: 20_000,
      carry: { ...preview.carry, estimatedTokens: 18_400 },
    },
  });
  await using _screen = await render(<Panel routeThreadKey={routeThreadKey} />);
  await expect
    .element(page.getByText("Leaves out 1 message and 3 tool results", { exact: false }))
    .toBeVisible();
  const estimate = page.getByText("Estimated history transfer: 18k tokens", { exact: false });
  await expect.element(estimate).not.toBeVisible();
  await page.getByText("Details", { exact: true }).click();
  await expect.element(estimate).toBeVisible();
  await expect
    .element(page.getByText("Available for history: 20k tokens", { exact: false }))
    .toBeVisible();
  await page.getByText("Details", { exact: true }).click();
  await expect.element(estimate).not.toBeVisible();
});

it("shows a complete native carry without requiring token math", async () => {
  const { routeThreadKey } = setup("whole-native", {
    preview: {
      ...preview,
      route: "native",
      carry: { mode: "whole", coveredItems: 42, estimatedTokens: 29_000 },
      historyBudgetTokens: 356_000,
      coverage: {
        carriedMessages: 19,
        carriedToolItems: 23,
        omittedMessages: 0,
        omittedToolItems: 0,
        unavailableItems: 0,
      },
    },
  });
  await using _screen = await render(<Panel routeThreadKey={routeThreadKey} />);
  await expect.element(page.getByText("All 19 messages and 23 tool results fit.")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
  await expect
    .element(page.getByText("Available for history: 356k tokens", { exact: false }))
    .not.toBeVisible();
});

it("drops the first preview's window once a revision re-plans coverage", async () => {
  const { routeThreadKey, send } = setup("revised-sizing");
  send.mockResolvedValue({
    _tag: "Success",
    value: { type: "revised", preview: { ...preview, planId: "plan-b" } },
  } as never);
  await using _screen = await render(<Panel routeThreadKey={routeThreadKey} />);
  await page.getByText("Details", { exact: true }).click();
  await expect.element(page.getByText("128k window", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Send with this history" }).click();
  await expect
    .element(page.getByText("different history than you approved", { exact: false }))
    .toBeVisible();
  await page.getByText("Details", { exact: true }).click();
  await expect.element(page.getByText("128k window", { exact: false })).not.toBeInTheDocument();
});

const sources = [
  {
    threadId: ThreadId.make("thread-sources"),
    itemId: TurnItemId.make("item-first-request"),
    kind: "user_message" as const,
    disposition: "carried" as const,
  },
  {
    threadId: ThreadId.make("thread-sources"),
    itemId: TurnItemId.make("item-old-answer"),
    kind: "assistant_message" as const,
    disposition: "omitted" as const,
  },
  {
    threadId: ThreadId.make("thread-elsewhere"),
    itemId: TurnItemId.make("item-elsewhere"),
    kind: "user_message" as const,
    disposition: "omitted" as const,
  },
];

it("does not recommend messages first after falling back to it", async () => {
  const { routeThreadKey } = setup("fallback", {
    preview: { ...preview, carry: { ...preview.carry, fellBack: true } },
  });
  await using _screen = await render(<Panel routeThreadKey={routeThreadKey} />);
  await expect
    .element(page.getByText("Or choose other history above and send again."))
    .toBeVisible();
});

it("reads no item until the user opens one, then reads only that one", async () => {
  const { routeThreadKey } = setup("sources", { preview: { ...preview, sources } });
  await using _screen = await render(<Panel routeThreadKey={routeThreadKey} />);
  const toggle = page.getByRole("button", { name: /Review sampled items/ });
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  expect(mocks.detailRequests).toEqual([]);
  await toggle.click();
  await expect.element(page.getByText("1 included, 2 left out", { exact: false })).toBeVisible();
  expect(mocks.detailRequests).toEqual([]);
  mocks.detail = {
    data: {
      item: {
        type: "assistant_message",
        id: "item-old-answer",
        threadId: "thread-sources",
        text: "An answer the switch leaves out",
      },
    },
    isPending: false,
    error: null,
  };
  await page.getByRole("button", { name: /Assistant.*left out/ }).click();
  await expect
    .element(page.getByRole("button", { name: /Assistant.*left out/ }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(page.getByText("An answer the switch leaves out")).toBeVisible();
  expect(mocks.detailRequests.at(-1)).toMatchObject({
    environmentId,
    threadId: "thread-sources",
    itemId: "item-old-answer",
  });
  await expect.element(page.getByRole("button", { name: "Send with this history" })).toBeVisible();
});

it("never reads an item that names another thread", async () => {
  const { routeThreadKey } = setup("sources", { preview: { ...preview, sources } });
  await using _screen = await render(<Panel routeThreadKey={routeThreadKey} />);
  await page.getByRole("button", { name: /Review sampled items/ }).click();
  await page.getByRole("button", { name: /You.*left out/ }).click();
  await expect.element(page.getByText("isn't in this thread", { exact: false })).toBeVisible();
  expect(mocks.detailRequests).toEqual([]);
});

it("shows an item the server no longer has as unavailable", async () => {
  const { routeThreadKey } = setup("sources", { preview: { ...preview, sources } });
  mocks.detail = { data: { item: null }, isPending: false, error: null };
  await using _screen = await render(<Panel routeThreadKey={routeThreadKey} />);
  await page.getByRole("button", { name: /Review sampled items/ }).click();
  await page.getByRole("button", { name: /You.*included/ }).click();
  await expect.element(page.getByText("no longer available", { exact: false })).toBeVisible();
});

it("offers no sample from an older server", async () => {
  const { routeThreadKey } = setup("no-sources");
  await using _screen = await render(<Panel routeThreadKey={routeThreadKey} />);
  await expect.element(page.getByRole("button", { name: "Send with this history" })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: /Review sampled items/ }))
    .not.toBeInTheDocument();
});

it("clears the opened item when a revision replaces the sample", async () => {
  const { routeThreadKey, send } = setup("sources", { preview: { ...preview, sources } });
  mocks.detail = {
    data: {
      item: {
        type: "user_message",
        id: "item-first-request",
        threadId: "thread-sources",
        text: "The first request",
      },
    },
    isPending: false,
    error: null,
  };
  send.mockResolvedValue({
    _tag: "Success",
    value: { type: "revised", preview: { ...preview, planId: "plan-b", sources } },
  } as never);
  await using _screen = await render(<Panel routeThreadKey={routeThreadKey} />);
  await page.getByRole("button", { name: /Review sampled items/ }).click();
  await page.getByRole("button", { name: /You.*included/ }).click();
  await expect.element(page.getByText("The first request")).toBeVisible();
  await page.getByRole("button", { name: "Send with this history" }).click();
  await expect
    .element(page.getByText("different history than you approved", { exact: false }))
    .toBeVisible();
  await expect.element(page.getByText("The first request")).not.toBeInTheDocument();
});

it("releases a held queue only once the approved resume is accepted, leaving the draft", async () => {
  const { routeThreadKey, send, prompt } = setup("resume", {
    kind: "resume",
    sent: { resumeQueue: true },
  });
  useComposerDraftStore
    .getState()
    .setPrompt(scopeThreadRef(environmentId, ThreadId.make("thread-resume")), "Unrelated draft");
  send.mockResolvedValueOnce({
    _tag: "Failure",
    cause: Cause.fail(new OrchestrationV2ProviderSwitchError({ reason: "stale" })),
  } as never);
  const onSent = vi.fn();
  await using _screen = await render(<Panel routeThreadKey={routeThreadKey} onSent={onSent} />);
  await page.getByRole("button", { name: "Send with this history" }).click();
  await expect.element(page.getByText("Send again to preview it", { exact: false })).toBeVisible();
  expect(mocks.queueReleases).toEqual([]);
  expect(onSent).not.toHaveBeenCalled();

  const accepted = setup("resume-accepted", { kind: "resume", sent: { resumeQueue: true } });
  useComposerDraftStore
    .getState()
    .setPrompt(
      scopeThreadRef(environmentId, ThreadId.make("thread-resume-accepted")),
      "Unrelated draft",
    );
  accepted.send.mockResolvedValue({
    _tag: "Success",
    value: { type: "sent", sequence: 3 },
  } as never);
  await using _second = await render(
    <Panel routeThreadKey={accepted.routeThreadKey} onSent={onSent} />,
  );
  await page.getByRole("button", { name: "Send with this history" }).last().click();
  await vi.waitFor(() => expect(mocks.queueReleases).toHaveLength(1));
  expect(mocks.queueReleases[0]).toMatchObject({
    environmentId,
    input: { threadId: "thread-resume-accepted" },
  });
  expect(onSent).toHaveBeenCalledWith(expect.objectContaining({ kind: "resume" }), {
    draftCleared: false,
  });
  expect(accepted.prompt()).toBe("Unrelated draft");
  expect(prompt()).toBe("Unrelated draft");
});

it("keeps a preview whose sent model carries options the composer's pick leaves implicit", async () => {
  const { routeThreadKey, cancel, consent } = setup("fast-mode", {});
  const held = consent();
  if (held?.phase !== "awaiting") throw new Error("expected a held preview");
  appAtomRegistry.set(providerSwitchConsentAtom(routeThreadKey), {
    ...held,
    command: {
      ...held.command,
      modelSelection: { ...codex, options: [{ id: "fastMode", value: false }] },
    },
  });
  await using _screen = await render(<Panel routeThreadKey={routeThreadKey} />);
  await expect.element(page.getByRole("button", { name: "Send with this history" })).toBeVisible();
  expect(cancel).not.toHaveBeenCalled();
  expect(consent()).toMatchObject({ phase: "awaiting" });
});

it("clears the sent prompt and its tracked answer together", async () => {
  const name = "tracked";
  const draftTarget = scopeThreadRef(environmentId, ThreadId.make(`thread-${name}`));
  const answerDraft = { track: true, discuss: [] };
  useComposerDraftStore.getState().setTrackedAnswer(draftTarget, answerDraft);
  const { routeThreadKey, send, prompt } = setup(name, { sent: { answerDraft } });
  send.mockResolvedValue({ _tag: "Success", value: { type: "sent", sequence: 4 } } as never);
  await using _screen = await render(<Panel routeThreadKey={routeThreadKey} />);
  await page.getByRole("button", { name: "Send with this history" }).click();
  await vi.waitFor(() => expect(prompt() ?? "").toBe(""));
  expect(useComposerDraftStore.getState().getComposerDraft(draftTarget)?.trackedAnswer).toBe(
    undefined,
  );
});

it("spends the history choice even when the prompt was edited while sending", async () => {
  const name = "carry-spent";
  const draftTarget = scopeThreadRef(environmentId, ThreadId.make(`thread-${name}`));
  useComposerDraftStore.getState().setContextCarry(draftTarget, { mode: "messages" });
  const { routeThreadKey, send, prompt } = setup(name);
  send.mockImplementation(async () => {
    useComposerDraftStore.getState().setPrompt(draftTarget, "Typed while sending");
    return { _tag: "Success", value: { type: "sent", sequence: 5 } } as never;
  });
  await using _screen = await render(<Panel routeThreadKey={routeThreadKey} />);
  await page.getByRole("button", { name: "Send with this history" }).click();
  await vi.waitFor(() =>
    expect(useComposerDraftStore.getState().getComposerDraft(draftTarget)?.contextCarry).toBe(
      undefined,
    ),
  );
  expect(prompt()).toBe("Typed while sending");
});

it("reports a queue failure on the resumed thread after consent has cleared", async () => {
  const { routeThreadKey, send, consent } = setup("queue-error", {
    kind: "resume",
    sent: { resumeQueue: true },
  });
  mocks.queueFailed = true;
  send.mockResolvedValue({ _tag: "Success", value: { type: "sent", sequence: 3 } } as never);
  const onQueueError = vi.fn();
  await using _screen = await render(
    <Panel routeThreadKey={routeThreadKey} onQueueError={onQueueError} />,
  );
  await page.getByRole("button", { name: "Send with this history" }).click();
  await vi.waitFor(() => expect(mocks.queueReleases).toHaveLength(1));
  expect(onQueueError).toHaveBeenCalledWith(
    "thread-queue-error",
    expect.stringContaining("stayed queued"),
  );
  expect(consent()).toBeNull();
});

it("drops a held notice once no switch is pending", async () => {
  const { routeThreadKey, cancel } = setup("notice");
  appAtomRegistry.set(providerSwitchConsentAtom(routeThreadKey), {
    phase: "blocked",
    message: "This message switches models, so it stays here until the current run ends.",
    sizing: undefined,
    provisional: [],
  });
  await using _screen = await render(
    <Panel routeThreadKey={routeThreadKey} current={{ switchPending: false }} />,
  );
  await vi.waitFor(() =>
    expect(appAtomRegistry.get(providerSwitchConsentAtom(routeThreadKey))).toBeNull(),
  );
  expect(cancel).not.toHaveBeenCalled();
});

it("cancels a preview once the side-chat refresh or a pending access level changes", async () => {
  for (const [name, changed] of [
    ["refresh-armed", { refreshArmed: true }],
    ["access-applied", { pendingRuntimeMode: "approval-required" as const }],
  ] as const) {
    const { routeThreadKey, cancel, consent, send } = setup(name);
    await using _screen = await render(<Panel routeThreadKey={routeThreadKey} current={changed} />);
    await vi.waitFor(() => expect(consent()).toBeNull());
    expect(cancel).toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  }
});

it("sends nothing while another send on the thread is in flight", async () => {
  const { routeThreadKey, send, consent } = setup("in-flight");
  const lock = draftSendState(routeThreadKey).sendInFlight;
  lock.current = true;
  try {
    await using _screen = await render(<Panel routeThreadKey={routeThreadKey} />);
    await page.getByRole("button", { name: "Send with this history" }).click();
    expect(send).not.toHaveBeenCalled();
    expect(consent()).toMatchObject({ phase: "awaiting", sending: false });
  } finally {
    lock.current = false;
  }
});

it("holds the thread's send lock while the approved send is in flight", async () => {
  const { routeThreadKey, send } = setup("locks");
  const lock = draftSendState(routeThreadKey).sendInFlight;
  let lockedDuringSend = false;
  send.mockImplementation(async () => {
    lockedDuringSend = lock.current;
    return { _tag: "Success", value: { type: "sent", sequence: 6 } } as never;
  });
  await using _screen = await render(<Panel routeThreadKey={routeThreadKey} />);
  await page.getByRole("button", { name: "Send with this history" }).click();
  await vi.waitFor(() => expect(send).toHaveBeenCalled());
  expect(lockedDuringSend).toBe(true);
  await vi.waitFor(() => expect(lock.current).toBe(false));
});
