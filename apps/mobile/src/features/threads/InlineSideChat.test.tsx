import * as Cause from "effect/Cause";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import type {
  PendingThreadRequests,
  ThreadApprovalCards,
} from "@weave/client-runtime/state/thread-requests";
import type { ThreadQueueWorkflowState } from "@weave/client-runtime/state/thread-workflows";
import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadProjection,
  type ServerConfig,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import { act, useState, useSyncExternalStore, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

type Children = { children?: ReactNode; className?: string };

const harness = vi.hoisted(() => ({
  atomRegistry: null as AtomRegistry.AtomRegistry | null,
  atomListeners: new Set<() => void>(),
  atomVersion: 0,
  canOperate: true,
  sideChatsByParent: new Map<string, ReadonlyArray<EnvironmentThreadShell>>(),
  liveThreadShellById: new Map<string, EnvironmentThreadShell>(),
  threadStateById: new Map<
    string,
    {
      status: "idle" | "loading" | "ready" | "deleted";
      data: Option.Option<OrchestrationV2ThreadProjection>;
      error: Option.Option<string>;
      history: { hasMoreHistory: boolean; loading: boolean; error: string | null };
    }
  >(),
  pendingRequestsById: new Map<string, PendingThreadRequests>(),
  approvalCardsById: new Map<string, ThreadApprovalCards>(),
  queueWorkflowById: new Map<string, ThreadQueueWorkflowState | null>(),
  outboxByThreadKey: {} as Record<
    string,
    ReadonlyArray<{
      readonly messageId: MessageId;
      readonly text: string;
      readonly attachments: ReadonlyArray<{ readonly name: string }>;
      readonly refreshSideChatContext?: boolean;
    }>
  >,
  followUpBehavior: "steer" as "steer" | "queue",
  serverConfig: {
    environment: {
      capabilities: {
        sideChatContextRefresh: true,
      },
    },
  } as unknown as ServerConfig | null,
  draftTextByKey: new Map<string, string>(),
  draftAttachmentsByKey: new Map<
    string,
    ReadonlyArray<{
      readonly id: string;
      readonly type: "image" | "file";
      readonly name: string;
      readonly mimeType: string;
      readonly sizeBytes: number;
      readonly uploadedAttachmentId?: string;
      readonly uploadEnvironmentId?: EnvironmentId;
    }>
  >(),
  draftContextByKey: new Map<
    string,
    { readonly version: 1; readonly records: ReadonlyArray<unknown> }
  >(),
  refreshArmedByKey: new Map<string, boolean>(),
  clearDraftCalls: [] as Array<{ readonly key: string; readonly options?: unknown }>,
  scheduleUnusedAttachmentCleanup: vi.fn(),
  mergeComposerDraftContent: vi.fn(async (_key: string, _patch: unknown) => {}),
  appendComposerDraftAttachments: vi.fn(),
  removeComposerDraftAttachment: vi.fn(),
  retryComposerAttachmentUpload: vi.fn(),
  enqueueThreadOutboxMessage: vi.fn(
    async (_input: { readonly messageId: MessageId; readonly text: string }) => {},
  ),
  openLinkedThread: vi.fn(),
  stageThreadContextInDraft: vi.fn(async () => true),
  dialogAlert: vi.fn(),
  startTurn: vi.fn(async () => ({ _tag: "Success" as const, value: {} })),
  interruptTurn: vi.fn(async () => ({ _tag: "Success" as const, value: {} })),
  respondToApproval: vi.fn(async () => ({ _tag: "Success" as const, value: {} })),
  respondToUserInput: vi.fn(async () => ({ _tag: "Success" as const, value: {} })),
  dismissUserInput: vi.fn(async () => ({ _tag: "Success" as const, value: {} })),
  formField: { onFocus: vi.fn(), onBlur: vi.fn() },
  loadEarlierHistory: vi.fn(async () => ({ _tag: "Success" as const, value: {} })),
}));

vi.mock("../../state/server", async () => {
  const { Atom } = await import("effect/reactivity");
  return { serverEnvironment: { configValueAtom: Atom.family(() => Atom.make(null)) } };
});
vi.mock("./chatFormField", () => ({
  useChatFormField: () => ({ field: harness.formField, actions: {} }),
}));
vi.mock("react-native", () => ({
  useWindowDimensions: () => ({ fontScale: 1 }),
  View: ({ children, className }: Children) => <div className={className}>{children}</div>,
  Pressable: (props: {
    children?: ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    accessibilityLabel?: string;
    accessibilityRole?: string;
    accessibilityState?: {
      expanded?: boolean;
      selected?: boolean;
      checked?: boolean;
      disabled?: boolean;
    };
    className?: string;
  }) => (
    <button
      type="button"
      className={props.className}
      aria-label={props.accessibilityLabel}
      aria-expanded={props.accessibilityState?.expanded}
      aria-pressed={props.accessibilityState?.selected}
      aria-checked={props.accessibilityState?.checked}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  ),
}));

vi.mock("../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: () => <span data-spinner="true" />,
}));
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: (props: { name: string }) => <span data-symbol={props.name} />,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: (props: { children?: ReactNode; accessibilityRole?: string; className?: string }) => (
    <span role={props.accessibilityRole} className={props.className}>
      {props.children}
    </span>
  ),
  AppTextInput: (props: {
    accessibilityLabel?: string;
    value: string;
    editable?: boolean;
    placeholder?: string;
    onChangeText: (value: string) => void;
    onFocus?: () => void;
  }) => (
    <textarea
      aria-label={props.accessibilityLabel}
      placeholder={props.placeholder}
      readOnly={props.editable === false}
      value={props.value}
      onFocus={props.onFocus}
      onChange={(event) => props.onChangeText(event.currentTarget.value)}
    />
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: {
    label: string;
    accessibilityLabel?: string;
    disabled?: boolean;
    loading?: boolean;
    onPress: () => void;
  }) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel ?? props.label}
      disabled={props.disabled || props.loading}
      onClick={props.onPress}
    >
      {props.label}
    </button>
  ),
}));
vi.mock("../../components/ui/ControlPill", () => ({ ControlPill: () => null }));
vi.mock("../../components/ui/Menu", () => ({ Menu: () => null }));
vi.mock("../../components/ui/Dialog", () => ({ alert: harness.dialogAlert }));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "test-uuid-1" }));
vi.mock("../../lib/commandMetadata", () => ({
  makeQueuedMessageMetadata: () => ({
    messageId: "msg-queued-1",
    commandId: "cmd-queued-1",
    createdAt: "2026-01-01T00:00:10.000Z",
  }),
}));
vi.mock("../../state/thread-outbox", () => ({
  enqueueThreadOutboxMessage: harness.enqueueThreadOutboxMessage,
  threadOutboxManager: {
    queuedMessagesByThreadKeyAtom: { kind: "outbox" },
  },
}));
vi.mock("../../state/composer-attachment-uploads", () => ({
  composerAttachmentUploadsAtom: { kind: "uploads" },
  composerAttachmentUploadBlockReason: () => null,
  composerAttachmentsStillUploading: () => false,
  retryComposerAttachmentUpload: harness.retryComposerAttachmentUpload,
}));
vi.mock("../../state/use-thread-selection", () => ({
  useThreadSelection: () => ({ selectedThread: null, selectedThreadDetailRef: null }),
}));
vi.mock("../../state/atom-registry", () => ({
  appAtomRegistry: {
    get: (atom: { kind?: string; threadId?: string }) => {
      if (atom && typeof atom === "object" && "kind" in atom && typeof atom.kind === "string") {
        if (atom.kind === "pendingRequests") {
          return (
            harness.pendingRequestsById.get(atom.threadId ?? "") ?? {
              approvals: [],
              userInputs: [],
            }
          );
        }
        if (atom.kind === "threadShell") {
          return harness.liveThreadShellById.get(atom.threadId ?? "") ?? null;
        }
        if (atom.kind === "composerDrafts") {
          return Object.fromEntries(
            [...harness.draftAttachmentsByKey.entries()].map(([key, attachments]) => [
              key,
              { text: harness.draftTextByKey.get(key) ?? "", attachments },
            ]),
          );
        }
        if (atom.kind === "questionAttachments") {
          const prefix = atom.threadId ?? "";
          return Object.fromEntries(
            [...harness.draftAttachmentsByKey.entries()]
              .filter(([key]) => key.startsWith(prefix))
              .map(([key, attachments]) => [key, { text: "", attachments }]),
          );
        }
        return {};
      }
      return harness.atomRegistry?.get(atom as never);
    },
    set: (atom: unknown, value: unknown) => {
      harness.atomRegistry?.set(atom as never, value as never);
      harness.atomVersion += 1;
      for (const listener of harness.atomListeners) listener();
    },
  },
}));
vi.mock("../../native/SelectableMarkdownText", () => ({
  SelectableMarkdownText: (props: { markdown: string }) => (
    <div data-markdown="true">{props.markdown}</div>
  ),
}));
vi.mock("../files/FileMarkdownPreview", () => ({
  useMarkdownPreviewStyles: () => ({ nativeTextStyle: {} }),
}));
vi.mock("./useOpenLinkedThread", () => ({
  useOpenLinkedThread: () => harness.openLinkedThread,
}));
vi.mock("../../state/session", () => ({
  useEnvironmentScope: (_environmentId: EnvironmentId, scope: string) =>
    scope === AuthOrchestrationOperateScope ? harness.canOperate : false,
  readEnvironmentScope: (_environmentId: EnvironmentId, scope: string) =>
    scope === AuthOrchestrationOperateScope ? harness.canOperate : false,
}));
vi.mock("../../state/entities", () => ({
  useSideChats: (ref: { threadId: ThreadId }) => harness.sideChatsByParent.get(ref.threadId) ?? [],
  useEnvironmentServerConfig: () => harness.serverConfig,
  useServerConfigs: () =>
    harness.serverConfig ? new Map([[ENV_ID, harness.serverConfig]]) : new Map(),
}));
vi.mock("../../state/preferences", () => ({
  mobilePreferencesAtom: { kind: "preferences" },
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: { kind?: string; threadId?: string }) => {
    useSyncExternalStore(
      (listener) => {
        harness.atomListeners.add(listener);
        return () => harness.atomListeners.delete(listener);
      },
      () => harness.atomVersion,
    );
    if (atom && typeof atom === "object" && "kind" in atom && typeof atom.kind === "string") {
      if (atom.kind === "pendingRequests") {
        return (
          harness.pendingRequestsById.get(atom.threadId ?? "") ?? { approvals: [], userInputs: [] }
        );
      }
      if (atom.kind === "approvalCards") {
        return (
          harness.approvalCardsById.get(atom.threadId ?? "") ?? {
            statuses: new Map(),
            discussing: null,
          }
        );
      }
      if (atom.kind === "looksOnly") return false;
      if (atom.kind === "queueWorkflow") {
        return harness.queueWorkflowById.get(atom.threadId ?? "") ?? null;
      }
      if (atom.kind === "outbox") {
        return harness.outboxByThreadKey;
      }
      if (atom.kind === "preferences") {
        return AsyncResult.success({ followUpBehavior: harness.followUpBehavior });
      }
      if (atom.kind === "uploads") {
        return {};
      }
      if (atom.kind === "questionAttachments") {
        const prefix = atom.threadId ?? "";
        return Object.fromEntries(
          [...harness.draftAttachmentsByKey.entries()]
            .filter(([key]) => key.startsWith(prefix))
            .map(([key, attachments]) => [key, { text: "", attachments }]),
        );
      }
      return null;
    }
    return harness.atomRegistry?.get(atom as never);
  },
}));
vi.mock("../../state/threads", () => ({
  useEnvironmentThread: (_environmentId: EnvironmentId, threadId: ThreadId) =>
    harness.threadStateById.get(threadId) ?? {
      status: "loading" as const,
      data: Option.none(),
      error: Option.none(),
      history: { hasMoreHistory: false, loading: false, error: null },
    },
  environmentThreadShells: {
    threadShellAtom: (ref: { threadId: ThreadId }) => ({
      kind: "threadShell",
      threadId: ref.threadId,
    }),
  },
  environmentThreadDetails: {
    pendingRequestsAtom: (ref: { threadId: ThreadId }) => ({
      kind: "pendingRequests",
      threadId: ref.threadId,
    }),
    approvalCardsAtom: (ref: { threadId: ThreadId }) => ({
      kind: "approvalCards",
      threadId: ref.threadId,
    }),
    looksOnlyAtom: () => ({ kind: "looksOnly" }),
    queueWorkflowAtom: (ref: { threadId: ThreadId }) => ({
      kind: "queueWorkflow",
      threadId: ref.threadId,
    }),
  },
  threadEnvironment: {
    startTurn: "startTurn",
    interruptTurn: "interruptTurn",
    respondToApproval: "respondToApproval",
    respondToUserInput: "respondToUserInput",
    dismissUserInput: "dismissUserInput",
    loadEarlierHistory: "loadEarlierHistory",
  },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (cmd: string) => {
    switch (cmd) {
      case "startTurn":
        return harness.startTurn;
      case "interruptTurn":
        return harness.interruptTurn;
      case "respondToApproval":
        return harness.respondToApproval;
      case "respondToUserInput":
        return harness.respondToUserInput;
      case "dismissUserInput":
        return harness.dismissUserInput;
      case "loadEarlierHistory":
        return harness.loadEarlierHistory;
      default:
        return vi.fn();
    }
  },
}));
vi.mock("../../state/use-composer-drafts", () => {
  const listeners = new Set<() => void>();
  let version = 0;
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const notify = () => {
    version += 1;
    for (const listener of listeners) listener();
  };
  const readDraft = (key: string) => ({
    text: harness.draftTextByKey.get(key) ?? "",
    attachments: harness.draftAttachmentsByKey.get(key) ?? [],
    context: harness.draftContextByKey.get(key),
    modelSelection: undefined,
    runtimeMode: undefined,
    interactionMode: undefined,
  });
  return {
    composerContextImportsAtom: { kind: "contextImports" },
    composerDraftsAtom: { kind: "composerDrafts" },
    questionAttachmentDraftsAtom: (prefix: string) => ({
      kind: "questionAttachments",
      threadId: prefix,
    }),
    clearComposerDraft: (key: string) => {
      harness.draftTextByKey.delete(key);
      harness.draftAttachmentsByKey.delete(key);
      harness.draftContextByKey.delete(key);
      notify();
      harness.atomVersion += 1;
      for (const listener of harness.atomListeners) listener();
    },
    getComposerDraftSnapshot: (key: string) => readDraft(key),
    useComposerDraft: (key: string) => {
      useSyncExternalStore(subscribe, () => version);
      return readDraft(key);
    },
    useComposerDraftSettings: (key: string) => {
      useSyncExternalStore(subscribe, () => version);
      return {
        sideChatRefresh: harness.refreshArmedByKey.get(key) ? true : undefined,
        modelSelection: undefined,
        runtimeMode: undefined,
        interactionMode: undefined,
      };
    },
    setComposerDraftText: (key: string, value: string) => {
      harness.draftTextByKey.set(key, value);
      notify();
    },
    setSideChatRefreshArmed: (key: string, armed: boolean) => {
      harness.refreshArmedByKey.set(key, armed);
      notify();
    },
    clearComposerDraftContent: (key: string, options?: unknown) => {
      harness.clearDraftCalls.push({ key, options });
      harness.draftTextByKey.set(key, "");
      harness.draftAttachmentsByKey.set(key, []);
      harness.draftContextByKey.delete(key);
      notify();
    },
    mergeComposerDraftContent: async (
      key: string,
      patch: {
        text?: string;
        context?: { readonly version: 1; readonly records: ReadonlyArray<unknown> };
      },
    ) => {
      harness.mergeComposerDraftContent(key, patch);
      const current = harness.draftTextByKey.get(key) ?? "";
      if (patch.text) {
        harness.draftTextByKey.set(key, current ? `${patch.text}\n${current}` : patch.text);
      }
      if (patch.context) harness.draftContextByKey.set(key, patch.context);
      notify();
    },
    appendComposerDraftAttachments: (key: string, attachments: ReadonlyArray<never>) => {
      harness.appendComposerDraftAttachments(key, attachments);
      const current = harness.draftAttachmentsByKey.get(key) ?? [];
      harness.draftAttachmentsByKey.set(key, [...current, ...attachments]);
      notify();
    },
    removeComposerDraftAttachment: (key: string, attachmentId: string) => {
      harness.removeComposerDraftAttachment(key, attachmentId);
      const current = harness.draftAttachmentsByKey.get(key) ?? [];
      harness.draftAttachmentsByKey.set(
        key,
        current.filter((entry) => entry.id !== attachmentId),
      );
      notify();
      harness.atomVersion += 1;
      for (const listener of harness.atomListeners) listener();
    },
    scheduleUnusedComposerAttachmentCleanup: harness.scheduleUnusedAttachmentCleanup,
    stageThreadContextInDraft: harness.stageThreadContextInDraft,
  };
});

import { scopeThreadRef } from "@weave/client-runtime/environment";
import { threadContextRecord } from "@weave/shared/composerContextReferences";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { questionAttachmentDraftKey } from "../../state/question-attachments";
import {
  setThreadComposerError,
  threadComposerErrorsAtom,
} from "../../state/thread-composer-error";
import { mergeComposerDraftContent } from "../../state/use-composer-drafts";
import { InlineSideChatGroup } from "./InlineSideChat";

const ENV_ID = EnvironmentId.make("env-1");
const PARENT_ID = ThreadId.make("parent-1");

function makeShell(
  id: string,
  options?: {
    readonly title?: string;
    readonly parentId?: string;
    readonly anchorMessageId?: string;
    readonly anchorText?: string;
    readonly working?: boolean;
    readonly approval?: boolean;
    readonly userInput?: boolean;
    readonly latestUserMessageAt?: string | null;
  },
): EnvironmentThreadShell {
  return {
    environmentId: ENV_ID,
    id: ThreadId.make(id),
    projectId: ProjectId.make("proj-1"),
    title: options?.title ?? `Side chat ${id}`,
    modelSelection: { provider: "codex", instanceId: "codex-1", model: "gpt-5" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:01.000Z",
    archivedAt: null,
    deletedAt: null,
    lastVisitedAt: null,
    latestUserMessageAt: options?.latestUserMessageAt ?? "2026-01-01T00:00:01.000Z",
    latestRun: null,
    runtime: options?.working
      ? {
          status: "running",
          activeRunId: RunId.make("run-active"),
          activeAttemptId: null,
          activeSince: "2026-01-01T00:00:01.000Z",
          lastError: null,
          lastErrorClass: null,
          usageLimitResetAt: null,
        }
      : null,
    hasPendingApprovals: options?.approval ?? false,
    hasPendingUserInput: options?.userInput ?? false,
    pendingSubagentRequest: null,
    pendingBackgroundTasks: [],
    blockedOnThreadWait: false,
    snoozedUntil: null,
    settledOverride: null,
    limitRecovery: null,
    goal: null,
    lineage: {
      parentThreadId: ThreadId.make(options?.parentId ?? "parent-1"),
      relationshipToParent: "fork",
      sideChat: true,
      ...(options?.anchorMessageId !== undefined
        ? {
            sideChatAnchor: {
              messageId: MessageId.make(options.anchorMessageId),
              text: options.anchorText ?? "Quoted line",
            },
          }
        : {}),
    },
    forkedFrom: null,
    source: {} as EnvironmentThreadShell["source"],
  } as unknown as EnvironmentThreadShell;
}

function makeProjection(
  threadId: string,
  items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): OrchestrationV2ThreadProjection {
  return {
    thread: { id: ThreadId.make(threadId) },
    runs: [],
    attempts: [],
    nodes: [],
    visibleTurnItems: items,
    turnItems: items.map((entry) => entry.item),
    messages: [],
    runtimeRequests: [],
    providerTurns: [],
    providerSessions: [],
    checkpoints: [],
    subagents: [],
    contextTransfers: [],
    plans: [],
  } as unknown as OrchestrationV2ThreadProjection;
}

function projectedMessage(
  id: string,
  role: "user" | "assistant",
  text: string,
  options?: {
    readonly threadId?: string;
    readonly visibility?: "local" | "inherited";
    readonly attachments?: ReadonlyArray<{
      readonly type: "image" | "file";
      readonly id: string;
      readonly name: string;
      readonly mimeType: string;
      readonly sizeBytes: number;
    }>;
  },
): OrchestrationV2ProjectedTurnItem {
  const sourceThreadId = ThreadId.make(options?.threadId ?? "side-1");
  const at = DateTime.makeUnsafe("2026-01-01T00:00:01.000Z");
  const base = {
    id: TurnItemId.make(`item-${id}`),
    threadId: sourceThreadId,
    runId: RunId.make("run-1"),
    nodeId: null,
    sequence: 1,
    status: "completed" as const,
    startedAt: at,
    updatedAt: at,
    completedAt: at,
    messageId: MessageId.make(id),
    text,
    attachments: options?.attachments ?? [],
  };
  return {
    sourceThreadId,
    sourceItemId: base.id,
    visibility: options?.visibility ?? "local",
    item:
      role === "user"
        ? { ...base, type: "user_message", origin: { kind: "user" } }
        : { ...base, type: "assistant_message", streaming: false },
  } as unknown as OrchestrationV2ProjectedTurnItem;
}

function renderHarness(sideChats: ReadonlyArray<EnvironmentThreadShell>) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  function Host() {
    const [expanded, setExpanded] = useState<ReadonlySet<ThreadId>>(() => new Set());
    return (
      <InlineSideChatGroup
        environmentId={ENV_ID}
        parentThreadId={PARENT_ID}
        sideChats={sideChats}
        expandedSideChatIds={expanded}
        onToggleSideChat={(id) =>
          setExpanded((current) => {
            const next = new Set(current);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
          })
        }
      />
    );
  }
  act(() => root.render(<Host />));
  const byAriaLabel = (label: string) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const byAriaLabelIncludes = (fragment: string) =>
    [...container.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.getAttribute("aria-label")?.includes(fragment),
    );
  return {
    container,
    text: () => container.textContent ?? "",
    byAriaLabel,
    byAriaLabelIncludes,
    async click(button: HTMLButtonElement | null | undefined) {
      if (!button) throw new Error("Expected button to exist");
      await act(async () => button.click());
    },
    type(ariaLabel: string, value: string) {
      const textarea = container.querySelector<HTMLTextAreaElement>(
        `textarea[aria-label="${ariaLabel}"]`,
      );
      if (!textarea) throw new Error(`No textarea labelled ${ariaLabel}`);
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      act(() => {
        setter.call(textarea, value);
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      });
    },
    [Symbol.dispose]() {
      act(() => root.unmount());
    },
  };
}

beforeEach(() => {
  harness.formField.onFocus.mockClear();
  harness.atomRegistry?.dispose();
  harness.atomRegistry = AtomRegistry.make();
  harness.atomVersion = 0;
  harness.canOperate = true;
  harness.sideChatsByParent.clear();
  harness.liveThreadShellById.clear();
  harness.threadStateById.clear();
  harness.pendingRequestsById.clear();
  harness.approvalCardsById.clear();
  harness.queueWorkflowById.clear();
  harness.outboxByThreadKey = {};
  harness.followUpBehavior = "steer";
  harness.draftTextByKey.clear();
  harness.draftAttachmentsByKey.clear();
  harness.draftContextByKey.clear();
  harness.refreshArmedByKey.clear();
  harness.clearDraftCalls = [];
  harness.scheduleUnusedAttachmentCleanup.mockReset();
  harness.mergeComposerDraftContent.mockReset();
  harness.appendComposerDraftAttachments.mockReset();
  harness.removeComposerDraftAttachment.mockReset();
  harness.retryComposerAttachmentUpload.mockReset();
  harness.enqueueThreadOutboxMessage.mockReset().mockResolvedValue(undefined);
  harness.serverConfig = {
    environment: { capabilities: { sideChatContextRefresh: true } },
  } as unknown as ServerConfig;
  harness.openLinkedThread.mockReset();
  harness.stageThreadContextInDraft.mockReset().mockResolvedValue(true);
  harness.dialogAlert.mockReset();
  harness.startTurn.mockReset().mockResolvedValue({ _tag: "Success", value: {} });
  harness.interruptTurn.mockReset().mockResolvedValue({ _tag: "Success", value: {} });
  harness.respondToApproval.mockReset().mockResolvedValue({ _tag: "Success", value: {} });
  harness.respondToUserInput.mockReset().mockResolvedValue({ _tag: "Success", value: {} });
  harness.dismissUserInput.mockReset().mockResolvedValue({ _tag: "Success", value: {} });
});

describe("InlineSideChat", () => {
  it("renders title, anchor quote, working/attention indicators, and expands/collapses conversation", async () => {
    const child = makeShell("side-1", {
      title: "Explain caching",
      anchorMessageId: "parent-msg-1",
      anchorText: "memoize across turns",
      working: true,
    });
    harness.threadStateById.set("side-1", {
      status: "ready",
      data: Option.some(
        makeProjection("side-1", [
          projectedMessage("inh-1", "assistant", "Inherited parent text", {
            visibility: "inherited",
          }),
          projectedMessage("u-1", "user", "Why memoize here?"),
          projectedMessage("a-1", "assistant", "Because recomputing on every frame is slow."),
        ]),
      ),
      error: Option.none(),
      history: { hasMoreHistory: false, loading: false, error: null },
    });

    using view = renderHarness([child]);
    expect(view.text()).toContain("Explain caching");
    expect(view.text()).toContain("memoize across turns");
    expect(view.text()).toContain("Working");
    expect(view.text()).not.toContain("Why memoize here?");

    const toggle = view.byAriaLabelIncludes("Toggle side chat Explain caching");
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");

    await view.click(toggle);
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    expect(view.text()).toContain("Why memoize here?");
    expect(view.text()).toContain("Because recomputing on every frame is slow.");
    expect(view.text()).not.toContain("Inherited parent text");

    // Open full-screen stays reachable.
    await view.click(view.byAriaLabel("Open side chat Explain caching full screen"));
    expect(harness.openLinkedThread).toHaveBeenCalledWith({
      environmentId: ENV_ID,
      threadId: ThreadId.make("side-1"),
    });

    // Collapse back.
    await view.click(toggle);
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(view.text()).not.toContain("Why memoize here?");
  });

  it("says when a side chat could not be stopped", async () => {
    const run = { id: "run-active", threadId: "side-1", ordinal: 1, status: "running" };
    harness.threadStateById.set("side-1", {
      status: "ready",
      data: Option.some({
        ...makeProjection("side-1", []),
        runs: [{ ...run, modelSelection: { instanceId: "codex", model: "gpt-5" } }],
      } as never),
      error: Option.none(),
      history: { hasMoreHistory: false, loading: false, error: null },
    });
    using view = renderHarness([makeShell("side-1", { title: "Explain caching", working: true })]);
    await view.click(view.byAriaLabelIncludes("Toggle side chat Explain caching"));
    const stop = () => view.click(view.byAriaLabel("Stop side chat Explain caching"));
    await stop();
    expect(harness.interruptTurn).toHaveBeenCalledOnce();
    expect(harness.dialogAlert).not.toHaveBeenCalled();
    harness.interruptTurn.mockResolvedValue({
      _tag: "Failure",
      cause: Cause.fail(new Error("The connection was lost.")),
    } as never);
    await stop();
    expect(harness.dialogAlert).toHaveBeenCalledWith(
      "Could not stop the side chat",
      "The connection was lost.",
    );
  });

  it("replaces a raw history failure with plain-language retry that reloads the page", async () => {
    const child = makeShell("side-1", { title: "Explain caching" });
    harness.threadStateById.set("side-1", {
      status: "ready",
      data: Option.some(
        makeProjection("side-1", [projectedMessage("u-1", "user", "Why memoize here?")]),
      ),
      error: Option.none(),
      history: {
        hasMoreHistory: true,
        loading: false,
        error:
          "Request to https://host.example/api/threads/side-1/history?cursor=c2Vx timed out after 6000ms",
      },
    });
    harness.loadEarlierHistory.mockClear();

    using view = renderHarness([child]);
    await view.click(view.byAriaLabelIncludes("Toggle side chat Explain caching"));

    expect(view.text()).toContain("Couldn't load earlier messages.");
    expect(view.text()).not.toContain("cursor=");
    expect(view.text()).not.toContain("6000ms");
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn't load earlier messages.",
    );
    await view.click(view.byAriaLabel("Retry loading earlier messages in Explain caching"));
    expect(harness.loadEarlierHistory).toHaveBeenCalledWith({
      environmentId: ENV_ID,
      input: { threadId: ThreadId.make("side-1") },
    });
  });

  it("shows retry when loading earlier messages fails without a history error", async () => {
    const child = makeShell("side-1", { title: "Explain caching" });
    harness.threadStateById.set("side-1", {
      status: "ready",
      data: Option.some(
        makeProjection("side-1", [projectedMessage("u-1", "user", "Why memoize here?")]),
      ),
      error: Option.none(),
      history: { hasMoreHistory: true, loading: false, error: null },
    });
    harness.loadEarlierHistory.mockClear();
    harness.loadEarlierHistory.mockResolvedValueOnce({
      _tag: "Failure",
    } as unknown as Awaited<ReturnType<typeof harness.loadEarlierHistory>>);

    using view = renderHarness([child]);
    await view.click(view.byAriaLabelIncludes("Toggle side chat Explain caching"));
    expect(view.text()).not.toContain("Couldn't load earlier messages.");
    await view.click(view.byAriaLabel("Load earlier in Explain caching"));

    expect(view.text()).toContain("Couldn't load earlier messages.");
    expect(view.byAriaLabel("Retry loading earlier messages in Explain caching")).not.toBeNull();
  });

  it("renders nested child side chats both collapsed and expanded", async () => {
    const parentSideChat = makeShell("side-1", { title: "Outer branch" });
    const anchoredGrandchild = makeShell("side-2", {
      title: "Nested drill-in",
      parentId: "side-1",
      anchorMessageId: "a-1",
      anchorText: "deep detail",
      approval: true,
    });
    const unplacedGrandchild = makeShell("side-3", {
      title: "Earlier nested note",
      parentId: "side-1",
      anchorMessageId: "not-loaded-msg",
    });
    harness.sideChatsByParent.set("side-1", [anchoredGrandchild, unplacedGrandchild]);
    harness.threadStateById.set("side-1", {
      status: "ready",
      data: Option.some(
        makeProjection("side-1", [projectedMessage("a-1", "assistant", "Outer reply")]),
      ),
      error: Option.none(),
      history: { hasMoreHistory: false, loading: false, error: null },
    });

    using view = renderHarness([parentSideChat]);
    // Nested children are visible even while the outer branch is collapsed.
    expect(view.text()).toContain("Outer branch");
    expect(view.text()).toContain("Nested drill-in");
    expect(view.text()).toContain("Approval");
    expect(view.text()).toContain("Earlier nested note");

    // Expanding the outer branch places anchored grandchild under a-1 and keeps unplaced grandchild reachable.
    await view.click(view.byAriaLabelIncludes("Toggle side chat Outer branch"));
    expect(view.text()).toContain("Outer reply");
    expect(view.text()).toContain("Nested drill-in");
    expect(view.text()).toContain("Earlier nested note");
  });

  it("supports inline replies with Get newest context, pending approvals, and user input in operate mode", async () => {
    const child = makeShell("side-1", { title: "Debug branch", approval: true });
    harness.threadStateById.set("side-1", {
      status: "ready",
      data: Option.some(makeProjection("side-1", [])),
      error: Option.none(),
      history: { hasMoreHistory: false, loading: false, error: null },
    });
    harness.pendingRequestsById.set("side-1", {
      approvals: [
        {
          requestId: RuntimeRequestId.make("req-approval"),
          requestKind: "command",
          createdAt: "2026-01-01T00:00:01.000Z",
          detail: "git status",
          responseCapability: "live",
        },
      ],
      userInputs: [
        {
          requestId: RuntimeRequestId.make("req-input"),
          createdAt: "2026-01-01T00:00:02.000Z",
          responseCapability: "live",
          dismissible: true,
          questions: [
            {
              id: "q-1",
              header: "Scope",
              question: "Which target?",
              multiSelect: false,
              options: [{ label: "Mobile", description: "Only apps/mobile" }],
            },
          ],
        },
      ],
    });

    using view = renderHarness([child]);
    await view.click(view.byAriaLabelIncludes("Toggle side chat Debug branch"));

    // Pending approval responds inline.
    await view.click(view.byAriaLabel("Approve"));
    expect(harness.respondToApproval).toHaveBeenCalledWith({
      environmentId: ENV_ID,
      input: {
        threadId: ThreadId.make("side-1"),
        requestId: RuntimeRequestId.make("req-approval"),
        decision: "accept",
      },
    });

    // Pending user input selects option and submits inline.
    await view.click(view.byAriaLabel("Mobile"));
    await view.click(view.byAriaLabel("Submit answers"));
    expect(harness.respondToUserInput).toHaveBeenCalledWith({
      environmentId: ENV_ID,
      input: {
        threadId: ThreadId.make("side-1"),
        requestId: RuntimeRequestId.make("req-input"),
        answers: { "q-1": "Mobile" },
      },
    });

    // Both fields tell the chat when they take the keyboard, so the main message box makes way.
    for (const label of ["Custom answer for Scope", "Reply in side chat Debug branch"])
      await act(async () =>
        view.container
          .querySelector(`textarea[aria-label="${label}"]`)
          ?.dispatchEvent(new FocusEvent("focusin", { bubbles: true })),
      );
    expect(harness.formField.onFocus).toHaveBeenCalledTimes(2);

    // Toggle Get newest context and send inline reply.
    const refreshButton = view.byAriaLabel("Get newest context");
    expect(refreshButton?.getAttribute("aria-pressed")).toBe("false");
    await view.click(refreshButton);
    expect(refreshButton?.getAttribute("aria-pressed")).toBe("true");

    view.type("Reply in side chat Debug branch", "Check the latest diff");
    await view.click(view.byAriaLabel("Send reply in Debug branch"));

    expect(harness.enqueueThreadOutboxMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        environmentId: ENV_ID,
        threadId: ThreadId.make("side-1"),
        refreshSideChatContext: true,
        text: "Check the latest diff",
      }),
    );
  });

  it("enforces read-only permissions when AuthOrchestrationOperateScope is absent", async () => {
    harness.canOperate = false;
    const child = makeShell("side-1", { title: "Read-only branch", approval: true });
    harness.threadStateById.set("side-1", {
      status: "ready",
      data: Option.some(
        makeProjection("side-1", [projectedMessage("a-1", "assistant", "Visible to viewer")]),
      ),
      error: Option.none(),
      history: { hasMoreHistory: false, loading: false, error: null },
    });
    harness.pendingRequestsById.set("side-1", {
      approvals: [
        {
          requestId: RuntimeRequestId.make("req-approval"),
          requestKind: "command",
          createdAt: "2026-01-01T00:00:01.000Z",
          detail: "ls",
          responseCapability: "live",
        },
      ],
      userInputs: [
        {
          requestId: RuntimeRequestId.make("req-input"),
          createdAt: "2026-01-01T00:00:02.000Z",
          responseCapability: "live",
          dismissible: false,
          questions: [
            {
              id: "q-1",
              header: "Confirm",
              question: "Proceed?",
              multiSelect: false,
              options: [{ label: "Yes", description: "Continue" }],
            },
          ],
        },
      ],
    });

    using view = renderHarness([child]);
    await view.click(view.byAriaLabelIncludes("Toggle side chat Read-only branch"));

    expect(view.text()).toContain("Visible to viewer");
    expect(view.text()).toContain("This connection cannot respond to approvals.");
    expect(view.text()).toContain("This connection cannot submit answers.");
    expect(view.text()).toContain(
      "This connection is read-only and cannot reply in this side chat.",
    );
    expect(view.byAriaLabel("Approve")).toBeNull();
    expect(view.byAriaLabel("Get newest context")).toBeNull();
    expect(view.byAriaLabel("Send reply in Read-only branch")).toBeNull();
    expect(view.byAriaLabel("Submit answers")?.disabled).toBe(true);

    // Viewing full-screen remains permitted for read-only connections.
    await view.click(view.byAriaLabel("Open side chat Read-only branch full screen"));
    expect(harness.openLinkedThread).toHaveBeenCalledWith({
      environmentId: ENV_ID,
      threadId: ThreadId.make("side-1"),
    });
  });

  it("hides Get newest context when server lacks sideChatContextRefresh capability", async () => {
    harness.serverConfig = {
      environment: { capabilities: { sideChatContextRefresh: false } },
    } as unknown as ServerConfig;
    const child = makeShell("side-1", { title: "Legacy server branch" });
    harness.threadStateById.set("side-1", {
      status: "ready",
      data: Option.some(makeProjection("side-1", [])),
      error: Option.none(),
      history: { hasMoreHistory: false, loading: false, error: null },
    });

    using view = renderHarness([child]);
    await view.click(view.byAriaLabelIncludes("Toggle side chat Legacy server branch"));

    expect(view.byAriaLabel("Get newest context")).toBeNull();
    view.type("Reply in side chat Legacy server branch", "Plain reply");
    await view.click(view.byAriaLabel("Send reply in Legacy server branch"));
    expect(harness.enqueueThreadOutboxMessage).toHaveBeenCalledWith(
      expect.not.objectContaining({ refreshSideChatContext: true }),
    );
  });

  it("preserves staged draft attachments and context when sending inline and defers attachment cleanup", async () => {
    const child = makeShell("side-1", { title: "Shared draft branch" });
    const draftKey = scopedThreadKey(ENV_ID, child.id);
    const photo = {
      id: "att-1",
      type: "image" as const,
      name: "photo.png",
      mimeType: "image/png",
      sizeBytes: 1024,
    };
    const context = {
      version: 1 as const,
      records: [
        threadContextRecord(scopeThreadRef(ENV_ID, ThreadId.make("nested-1")), "Nested branch"),
      ],
    };
    harness.draftTextByKey.set(draftKey, "Look at this photo");
    harness.draftAttachmentsByKey.set(draftKey, [photo]);
    harness.draftContextByKey.set(draftKey, context);
    harness.threadStateById.set("side-1", {
      status: "ready",
      data: Option.some(makeProjection("side-1", [])),
      error: Option.none(),
      history: { hasMoreHistory: false, loading: false, error: null },
    });

    using view = renderHarness([child]);
    await view.click(view.byAriaLabelIncludes("Toggle side chat Shared draft branch"));
    await view.click(view.byAriaLabel("Send reply in Shared draft branch"));

    expect(harness.enqueueThreadOutboxMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        environmentId: ENV_ID,
        threadId: ThreadId.make("side-1"),
        text: "Look at this photo",
        attachments: [photo],
        context,
      }),
    );
    expect(harness.clearDraftCalls).toEqual([
      { key: draftKey, options: { deferAttachmentCleanup: true } },
    ]);
    expect(harness.scheduleUnusedAttachmentCleanup).toHaveBeenCalledWith([photo]);
  });

  it("keeps newer draft edits made while an inline send is in flight", async () => {
    const child = makeShell("side-1", { title: "Slow send branch" });
    const draftKey = scopedThreadKey(ENV_ID, child.id);
    harness.draftTextByKey.set(draftKey, "First message");
    harness.threadStateById.set("side-1", {
      status: "ready",
      data: Option.some(makeProjection("side-1", [])),
      error: Option.none(),
      history: { hasMoreHistory: false, loading: false, error: null },
    });

    let finishSend: () => void = () => {};
    harness.enqueueThreadOutboxMessage.mockImplementationOnce(
      () => new Promise<void>((resolve) => (finishSend = resolve)),
    );

    using view = renderHarness([child]);
    await view.click(view.byAriaLabelIncludes("Toggle side chat Slow send branch"));

    // Start the send; the draft clears synchronously so follow-up typing belongs to the next draft.
    await view.click(view.byAriaLabel("Send reply in Slow send branch"));
    expect(harness.enqueueThreadOutboxMessage).toHaveBeenCalledTimes(1);
    expect(harness.draftTextByKey.get(draftKey)).toBe("");

    // Collapse, reopen, and type a new draft while the first send is still pending.
    const toggle = view.byAriaLabelIncludes("Toggle side chat Slow send branch");
    await view.click(toggle);
    await view.click(toggle);
    view.type("Reply in side chat Slow send branch", "Second follow-up");

    await act(async () => finishSend());
    expect(harness.draftTextByKey.get(draftKey)).toBe("Second follow-up");
  });

  it("renders attachment-only replies and preserves nested side chats placed on them", async () => {
    const outer = makeShell("side-1", { title: "Outer with attachment" });
    const nested = makeShell("side-2", {
      title: "Nested on diagram",
      parentId: "side-1",
    });
    const nestedFromRun: EnvironmentThreadShell = {
      ...nested,
      forkedFrom: {
        type: "run",
        threadId: ThreadId.make("side-1"),
        runId: RunId.make("run-1"),
      },
    };
    harness.sideChatsByParent.set("side-1", [nestedFromRun]);
    harness.threadStateById.set("side-1", {
      status: "ready",
      data: Option.some(
        makeProjection("side-1", [
          projectedMessage("a-att", "assistant", "", {
            attachments: [
              {
                type: "image",
                id: "att-diagram",
                name: "diagram.png",
                mimeType: "image/png",
                sizeBytes: 512,
              },
            ],
          }),
        ]),
      ),
      error: Option.none(),
      history: { hasMoreHistory: false, loading: false, error: null },
    });

    using view = renderHarness([outer]);
    await view.click(view.byAriaLabelIncludes("Toggle side chat Outer with attachment"));

    expect(view.text()).toContain("diagram.png");
    expect(view.text()).toContain("Nested on diagram");
  });

  it("respects the Queue follow-up preference when sending inline to a running steer-capable side chat", async () => {
    harness.followUpBehavior = "queue";
    const child = makeShell("side-1", { title: "Steer-capable branch", working: true });
    harness.queueWorkflowById.set("side-1", {
      activeRun: { id: RunId.make("run-active"), status: "running" } as never,
      queuedRuns: [],
      isHeld: false,
      canPromoteToSteer: true,
      promoteSkipsCompaction: false,
      canSendNow: true,
    });
    harness.threadStateById.set("side-1", {
      status: "ready",
      data: Option.some(makeProjection("side-1", [])),
      error: Option.none(),
      history: { hasMoreHistory: false, loading: false, error: null },
    });

    using view = renderHarness([child]);
    await view.click(view.byAriaLabelIncludes("Toggle side chat Steer-capable branch"));
    view.type("Reply in side chat Steer-capable branch", "Queue this follow-up");
    await view.click(view.byAriaLabel("Send reply in Steer-capable branch"));

    expect(harness.enqueueThreadOutboxMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: ThreadId.make("side-1"),
        text: "Queue this follow-up",
        dispatchMode: "queue",
      }),
    );
  });

  it("shows server-queued and local outbox replies inline in the side chat flow", async () => {
    const child = makeShell("side-1", { title: "Queued branch", working: true });
    const draftKey = scopedThreadKey(ENV_ID, child.id);
    harness.queueWorkflowById.set("side-1", {
      activeRun: { id: RunId.make("run-active"), status: "waiting" } as never,
      queuedRuns: [
        {
          run: { id: RunId.make("run-queued-1"), status: "queued" } as never,
          text: "Server queued refresh reply",
          attachments: [],
          messageId: MessageId.make("msg-srv-queued"),
          messages: [],
          bringsBack: false,
          switchesProvider: false,
        },
      ],
      isHeld: false,
      canPromoteToSteer: false,
      promoteSkipsCompaction: false,
      canSendNow: true,
    });
    harness.outboxByThreadKey = {
      [draftKey]: [
        {
          messageId: MessageId.make("msg-local-queued"),
          text: "Outbox pending reply",
          attachments: [],
          refreshSideChatContext: true,
        },
      ],
    };
    harness.threadStateById.set("side-1", {
      status: "ready",
      data: Option.some(makeProjection("side-1", [])),
      error: Option.none(),
      history: { hasMoreHistory: false, loading: false, error: null },
    });

    using view = renderHarness([child]);
    await view.click(view.byAriaLabelIncludes("Toggle side chat Queued branch"));

    expect(view.text()).toContain("Queued");
    expect(view.text()).toContain("Server queued refresh reply");
    expect(view.text()).toContain("Outbox pending reply");
  });

  it("preserves unfinished inline question option selections and custom answers across collapse and reopen", async () => {
    const child = makeShell("side-1", { title: "Question branch", userInput: true });
    harness.threadStateById.set("side-1", {
      status: "ready",
      data: Option.some(makeProjection("side-1", [])),
      error: Option.none(),
      history: { hasMoreHistory: false, loading: false, error: null },
    });
    harness.pendingRequestsById.set("side-1", {
      approvals: [],
      userInputs: [
        {
          requestId: RuntimeRequestId.make("req-persist"),
          createdAt: "2026-01-01T00:00:02.000Z",
          responseCapability: "live",
          dismissible: true,
          questions: [
            {
              id: "q-1",
              header: "Scope",
              question: "Which target?",
              multiSelect: false,
              options: [
                { label: "Mobile", description: "Only apps/mobile" },
                { label: "Web", description: "Only apps/web" },
              ],
            },
            {
              id: "q-2",
              header: "Notes",
              question: "Any extra constraints?",
              multiSelect: false,
              options: [],
            },
          ],
        },
      ],
    });

    using view = renderHarness([child]);
    const toggle = view.byAriaLabelIncludes("Toggle side chat Question branch");
    await view.click(toggle);

    await view.click(view.byAriaLabel("Mobile"));
    view.type("Custom answer for Notes", "Keep left rail");

    // Collapse and reopen the inline side chat.
    await view.click(toggle);
    await view.click(toggle);

    expect(view.byAriaLabel("Mobile")?.getAttribute("aria-checked")).toBe("true");
    const customField = view.container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Custom answer for Notes"]',
    );
    expect(customField?.value).toBe("Keep left rail");
  });

  it("surfaces outbox delivery rejection errors inline and preserves them across collapse and reopen", async () => {
    const child = makeShell("side-1", { title: "Model branch" });
    const childThreadKey = scopedThreadKey(ENV_ID, child.id);
    harness.threadStateById.set("side-1", {
      status: "ready",
      data: Option.some(makeProjection("side-1", [])),
      error: Option.none(),
      history: { hasMoreHistory: false, loading: false, error: null },
    });
    harness.enqueueThreadOutboxMessage.mockImplementation(
      async (input: { readonly messageId: MessageId; readonly text: string }) => {
        harness.outboxByThreadKey = {
          [childThreadKey]: [
            {
              messageId: input.messageId,
              text: input.text,
              attachments: [],
            },
          ],
        };
      },
    );

    using view = renderHarness([child]);
    const toggle = view.byAriaLabelIncludes("Toggle side chat Model branch");
    await view.click(toggle);

    view.type("Reply in side chat Model branch", "Try the deprecated model");
    await view.click(view.byAriaLabel("Send reply in Model branch"));

    expect(harness.enqueueThreadOutboxMessage).toHaveBeenCalledTimes(1);
    expect(view.text()).toContain("Queued");
    expect(view.text()).toContain("Try the deprecated model");

    // Simulate outbox delivery rejecting the saved reply: removes queued row, restores draft, records shared error.
    await act(async () => {
      harness.outboxByThreadKey = {};
      setThreadComposerError(
        childThreadKey,
        "Selected model is no longer available.",
        MessageId.make("msg-queued-1"),
      );
      await mergeComposerDraftContent(childThreadKey, {
        text: "Try the deprecated model",
        attachments: [],
      });
    });

    expect(view.text()).not.toContain("Queued");
    const replyInput = view.container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Reply in side chat Model branch"]',
    );
    expect(replyInput?.value).toBe("Try the deprecated model");
    expect(view.text()).toContain("Selected model is no longer available.");

    // Collapse and reopen: delivery error and restored draft remain visible inline.
    await view.click(toggle);
    await view.click(toggle);

    expect(view.text()).toContain("Selected model is no longer available.");
    const reopenedInput = view.container.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Reply in side chat Model branch"]',
    );
    expect(reopenedInput?.value).toBe("Try the deprecated model");

    // Dismissing the inline error clears the shared composer error state.
    await view.click(view.byAriaLabel("Dismiss error in Model branch"));
    expect(view.text()).not.toContain("Selected model is no longer available.");
    expect(harness.atomRegistry?.get(threadComposerErrorsAtom)[childThreadKey]).toBeUndefined();
  });

  it("keeps a delivery rejection that arrives after render when inline Send is tapped", async () => {
    const child = makeShell("side-1", { title: "Race branch" });
    const childThreadKey = scopedThreadKey(ENV_ID, child.id);
    harness.threadStateById.set("side-1", {
      status: "ready",
      data: Option.some(makeProjection("side-1", [])),
      error: Option.none(),
      history: { hasMoreHistory: false, loading: false, error: null },
    });

    using view = renderHarness([child]);
    await view.click(view.byAriaLabelIncludes("Toggle side chat Race branch"));
    view.type("Reply in side chat Race branch", "Follow-up before seeing rejection");

    const sendButton = view.byAriaLabel("Send reply in Race branch");
    expect(sendButton).not.toBeNull();

    // Outbox rejects an earlier send after the last render; user taps Send before the banner renders.
    await act(async () => {
      setThreadComposerError(
        childThreadKey,
        "Rate limit exceeded.",
        MessageId.make("msg-prior-rejection"),
      );
      sendButton!.click();
    });

    expect(harness.enqueueThreadOutboxMessage).toHaveBeenCalledTimes(1);
    expect(harness.atomRegistry?.get(threadComposerErrorsAtom)[childThreadKey]?.message).toBe(
      "Rate limit exceeded.",
    );
    expect(view.text()).toContain("Rate limit exceeded.");

    // Once the rejection has rendered, sending a retry clears that rendered error.
    view.type("Reply in side chat Race branch", "Retry after seeing rejection");
    await view.click(view.byAriaLabel("Send reply in Race branch"));

    expect(harness.atomRegistry?.get(threadComposerErrorsAtom)[childThreadKey]).toBeUndefined();
    expect(view.text()).not.toContain("Rate limit exceeded.");
  });

  it("reads the live child model, runtime, and interaction settings on inline Send after a remote settings-only update", async () => {
    const staleChild = makeShell("side-1", { title: "Settings branch" });
    const updatedChild: EnvironmentThreadShell = {
      ...staleChild,
      modelSelection: {
        instanceId: "codex" as EnvironmentThreadShell["modelSelection"]["instanceId"],
        model: "gpt-5.4",
      },
      runtimeMode: "full-access",
      interactionMode: "plan",
    };
    harness.threadStateById.set("side-1", {
      status: "ready",
      data: Option.some(makeProjection("side-1", [])),
      error: Option.none(),
      history: { hasMoreHistory: false, loading: false, error: null },
    });

    using view = renderHarness([staleChild]);
    await view.click(view.byAriaLabelIncludes("Toggle side chat Settings branch"));

    // Another client updates model/runtime/interaction settings while sideChatsAtom keeps staleChild.
    harness.liveThreadShellById.set("side-1", updatedChild);

    view.type("Reply in side chat Settings branch", "Keep the newer remote settings");
    await view.click(view.byAriaLabel("Send reply in Settings branch"));

    expect(harness.enqueueThreadOutboxMessage).toHaveBeenCalledTimes(1);
    expect(harness.enqueueThreadOutboxMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "Keep the newer remote settings",
        modelSelection: updatedChild.modelSelection,
        runtimeMode: "full-access",
        interactionMode: "plan",
      }),
    );
  });

  it("shows staged question attachments inline and lets users remove them before submitting", async () => {
    const child = makeShell("side-1", { title: "Question attachments branch", userInput: true });
    const requestId = RuntimeRequestId.make("req-attach");
    const attachmentKey = questionAttachmentDraftKey(ENV_ID, child.id, requestId, "q-1");
    harness.threadStateById.set("side-1", {
      status: "ready",
      data: Option.some(makeProjection("side-1", [])),
      error: Option.none(),
      history: { hasMoreHistory: false, loading: false, error: null },
    });
    harness.pendingRequestsById.set("side-1", {
      approvals: [],
      userInputs: [
        {
          requestId,
          createdAt: "2026-01-01T00:00:02.000Z",
          responseCapability: "live",
          dismissible: false,
          questions: [
            {
              id: "q-1",
              header: "Reference",
              question: "Share any reference files.",
              multiSelect: false,
              options: [],
            },
          ],
        },
      ],
    });
    harness.draftAttachmentsByKey.set(attachmentKey, [
      {
        id: "att-q1",
        type: "image",
        name: "spec-wireframe.png",
        mimeType: "image/png",
        sizeBytes: 2048,
        uploadedAttachmentId: "uploaded-q1",
        uploadEnvironmentId: ENV_ID,
      },
      {
        id: "att-q2",
        type: "file",
        name: "notes.pdf",
        mimeType: "application/pdf",
        sizeBytes: 4096,
        uploadedAttachmentId: "uploaded-q2",
        uploadEnvironmentId: ENV_ID,
      },
    ]);

    using view = renderHarness([child]);
    await view.click(view.byAriaLabelIncludes("Toggle side chat Question attachments branch"));

    // Both staged question attachments are visible inline before submission.
    expect(view.text()).toContain("spec-wireframe.png");
    expect(view.text()).toContain("notes.pdf");

    // Removing one file updates the inline card and drops it from submission.
    await view.click(view.byAriaLabel("Remove spec-wireframe.png"));
    expect(harness.removeComposerDraftAttachment).toHaveBeenCalledWith(attachmentKey, "att-q1");
    expect(view.text()).not.toContain("spec-wireframe.png");
    expect(view.text()).toContain("notes.pdf");

    await view.click(view.byAriaLabel("Submit answers"));
    expect(harness.respondToUserInput).toHaveBeenCalledWith({
      environmentId: ENV_ID,
      input: {
        threadId: child.id,
        requestId,
        answers: { "q-1": "" },
        attachmentsByQuestionId: {
          "q-1": [
            {
              type: "file",
              id: "uploaded-q2",
              name: "notes.pdf",
              mimeType: "application/pdf",
              sizeBytes: 4096,
            },
          ],
        },
      },
    });
  });

  it("shows staged question attachments as read-only without remove controls when operate scope is absent", async () => {
    harness.canOperate = false;
    const child = makeShell("side-1", { title: "Readonly question branch", userInput: true });
    const requestId = RuntimeRequestId.make("req-ro-attach");
    const attachmentKey = questionAttachmentDraftKey(ENV_ID, child.id, requestId, "q-1");
    harness.threadStateById.set("side-1", {
      status: "ready",
      data: Option.some(makeProjection("side-1", [])),
      error: Option.none(),
      history: { hasMoreHistory: false, loading: false, error: null },
    });
    harness.pendingRequestsById.set("side-1", {
      approvals: [],
      userInputs: [
        {
          requestId,
          createdAt: "2026-01-01T00:00:02.000Z",
          responseCapability: "live",
          dismissible: false,
          questions: [
            {
              id: "q-1",
              header: "Reference",
              question: "Share any reference files.",
              multiSelect: false,
              options: [],
            },
          ],
        },
      ],
    });
    harness.draftAttachmentsByKey.set(attachmentKey, [
      {
        id: "att-ro",
        type: "file",
        name: "readonly-spec.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1024,
        uploadedAttachmentId: "uploaded-ro",
        uploadEnvironmentId: ENV_ID,
      },
    ]);

    using view = renderHarness([child]);
    await view.click(view.byAriaLabelIncludes("Toggle side chat Readonly question branch"));

    expect(view.text()).toContain("readonly-spec.pdf");
    expect(view.byAriaLabel("Remove readonly-spec.pdf")).toBeNull();
  });
});
