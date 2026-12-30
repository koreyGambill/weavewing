import { STANDARD_APPROVAL_OPTIONS } from "@weave/shared/waitingApprovals";
import type {
  RunId,
  EnvironmentId,
  ScopedThreadRef,
  ThreadId,
  OrchestrationV2ClientThreadProjection,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2UserInputQuestion,
  ProviderApprovalFullAccessOverride,
  ProviderApprovalOption,
  ProviderApprovalDecision,
  ProviderApprovalRepeat,
  ProviderRequestKind,
  RuntimeRequestId,
  ServerProvider,
} from "@weave/contracts";
import { approvalDiscussionMessageId } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import { resolveProviderInstanceDisplayName } from "./providerInstanceDisplay.ts";
import { parseThreadKey, threadKey } from "./entities.ts";
import { getProjectionArrayReplacementIndex } from "./orchestrationV2Projection.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import * as DateTime from "effect/DateTime";
import type { AtomCommandResult } from "./runtime.ts";
import type { ThreadStructure, ThreadStructureVisibleTurnItem } from "./models.ts";
import { PRODUCT_NAME } from "../productName.ts";
import type { ComposerDispatchMode } from "./composerDispatch.ts";

export type ApprovalResponder = (
  requestId: RuntimeRequestId,
  decision: ProviderApprovalDecision,
  feedback?: string,
  /** With `accept`: allow this same command from now on, as the approval's `repeat` offers. */
  repeat?: boolean,
) => Promise<AtomCommandResult<unknown, unknown> | undefined>;

/**
 * Whether a send waits for the active run because it picks another provider. Such a send queues
 * behind the run, so it must not steer the run or answer any of its approvals, as a decline or
 * as feedback. Only an explicit restart switches provider now.
 */
export function sendWaitsForProviderSwitch(input: {
  readonly activeRun: { readonly providerInstanceId: string } | null | undefined;
  readonly selection: { readonly instanceId: string } | null | undefined;
  readonly dispatchMode?: ComposerDispatchMode | undefined;
}): boolean {
  return (
    input.dispatchMode !== "restart" &&
    input.activeRun != null &&
    input.selection != null &&
    input.selection.instanceId !== input.activeRun.providerInstanceId
  );
}

/**
 * The composer's prompt for a send that waits for the active run because it picks another
 * provider, or null when the send would not wait. Composers show it in place of their own prompt,
 * approval prompts included, and label the send as queued, because it neither steers nor answers.
 */
export function providerSwitchWaitPlaceholder(input: {
  readonly activeRun: { readonly providerInstanceId: string } | null | undefined;
  readonly selection: { readonly instanceId: string } | null | undefined;
  readonly providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "driver" | "displayName">>;
}): string | null {
  if (!sendWaitsForProviderSwitch(input)) return null;
  const provider = input.providers.find(
    (candidate) => candidate.instanceId === input.selection?.instanceId,
  );
  const name = provider ? resolveProviderInstanceDisplayName(provider) : "the new provider";
  return `Message for ${name}, sent when this run ends`;
}

/** Feedback belongs to the displayed request, which may be a native child's tool call. */
export async function sendApprovalFeedback(
  approval: ThreadPendingApproval,
  feedback: string,
  respond: ApprovalResponder,
): Promise<boolean> {
  if (!approval.supportsFeedback || approval.responseCapability !== "live" || !feedback.trim())
    return false;
  return (await respond(approval.requestId, "decline", feedback.trim()))?._tag === "Success";
}

/** Declines every approval a redirect replaces; any one still pending would block the agent. */
export async function declinePendingApprovals(
  approvals: ReadonlyArray<ThreadPendingApproval>,
  respond: ApprovalResponder,
): Promise<boolean> {
  for (const approval of approvals) {
    // A request the provider can no longer answer has nothing to decline.
    if (approval.responseCapability !== "live") continue;
    if ((await respond(approval.requestId, "decline"))?._tag !== "Success") return false;
  }
  return true;
}

export interface ThreadPendingApproval {
  readonly requestId: RuntimeRequestId;
  readonly requestKind: ProviderRequestKind;
  readonly createdAt: string;
  readonly detail?: string;
  /** The agent's own reason for the request. */
  readonly purpose?: string;
  readonly reason?: string;
  readonly fullAccessOverride?: ProviderApprovalFullAccessOverride;
  readonly appName?: string;
  readonly options?: ReadonlyArray<ProviderApprovalOption>;
  readonly repeat?: ProviderApprovalRepeat;
  readonly responseCapability: "live" | "not_resumable";
  readonly supportsFeedback?: boolean;
  readonly supportsDiscuss?: boolean;
}

/** Where an approval stands; `discussing` lasts until the agent asks again or its discussion ends. */
export type ThreadApprovalStatus =
  | "waiting"
  | "approved"
  | "always-allowed"
  | "command-allowed"
  | "allowed-earlier"
  | "discussion-queued"
  | "discussing"
  | "discussed"
  | "declined"
  | "cancelled";

type ApprovalRequest = OrchestrationV2RuntimeRequest & { readonly kind: ProviderRequestKind };

const isApprovalRequest = (request: OrchestrationV2RuntimeRequest): request is ApprovalRequest =>
  request.kind !== "user_input" &&
  request.kind !== "auth_refresh" &&
  request.kind !== "dynamic_tool_call";

function threadApproval(
  request: ApprovalRequest,
  item: ThreadStructure["turnItems"][number] | undefined,
): ThreadPendingApproval {
  const approvalItem = item?.type === "approval_request" ? item : undefined;
  return {
    requestId: request.id,
    requestKind: request.kind,
    createdAt: DateTime.formatIso(request.createdAt),
    ...(approvalItem?.prompt ? { detail: approvalItem.prompt } : {}),
    ...(approvalItem?.purpose ? { purpose: approvalItem.purpose } : {}),
    ...(approvalItem?.reason ? { reason: approvalItem.reason } : {}),
    ...(approvalItem?.fullAccessOverride
      ? { fullAccessOverride: approvalItem.fullAccessOverride }
      : {}),
    ...(approvalItem?.appName ? { appName: approvalItem.appName } : {}),
    ...(approvalItem?.options !== undefined ? { options: approvalItem.options } : {}),
    ...(approvalItem?.repeat ? { repeat: approvalItem.repeat } : {}),
    responseCapability: request.responseCapability.type === "live" ? "live" : "not_resumable",
    ...(request.responseCapability.type === "live" && request.responseCapability.supportsFeedback
      ? { supportsFeedback: true }
      : {}),
    ...(request.responseCapability.type === "live" && request.responseCapability.supportsDiscuss
      ? { supportsDiscuss: true }
      : {}),
  };
}

/**
 * The status of every approval request in a thread. A discussed request is `discussion-queued`
 * while its discussion run waits behind another, `discussing` while that run is open, and
 * `discussed` once it ends or the agent asks for another approval in it. Questions and other
 * request kinds do not end a discussion.
 */
function deriveApprovalStatuses(
  projection: Pick<ThreadStructure, "runtimeRequests" | "providerTurns" | "attempts" | "runs">,
): Map<RuntimeRequestId, ThreadApprovalStatus> {
  const approvals = projection.runtimeRequests.filter(isApprovalRequest);
  const runIdByAttempt = new Map(projection.attempts.map((attempt) => [attempt.id, attempt.runId]));
  const runIdByTurn = new Map(
    projection.providerTurns.flatMap((turn) =>
      turn.runAttemptId === null ? [] : [[turn.id, runIdByAttempt.get(turn.runAttemptId)] as const],
    ),
  );
  const runOf = (request: ApprovalRequest) =>
    request.providerTurnId === null ? undefined : runIdByTurn.get(request.providerTurnId);
  const statuses = new Map<RuntimeRequestId, ThreadApprovalStatus>();
  for (const request of approvals) {
    statuses.set(
      request.id,
      approvalStatus(request, projection, {
        askedInRun: (runId) =>
          approvals.some((other) => other !== request && runOf(other) === runId),
        askedInTurnSince: () =>
          approvals.some(
            (other) =>
              other !== request &&
              other.providerTurnId === request.providerTurnId &&
              DateTime.isGreaterThan(other.createdAt, request.resolvedAt ?? request.createdAt),
          ),
      }),
    );
  }
  return statuses;
}

export interface ThreadApprovalCards {
  readonly statuses: ReadonlyMap<RuntimeRequestId, ThreadApprovalStatus>;
  /** The discussed approval whose card stays open while the agent explains it. */
  readonly discussing: ThreadPendingApproval | null;
}

export const NO_APPROVAL_CARDS: ThreadApprovalCards = { statuses: new Map(), discussing: null };

/**
 * Projects a thread's approval statuses, returning the previous result while nothing it shows
 * changed, so timeline rows do not re-render on every streamed event.
 */
export function createApprovalCardsProjector() {
  let previous: ThreadApprovalCards = { statuses: new Map(), discussing: null };
  let previousItem: ThreadStructure["turnItems"][number] | undefined;
  return (
    projection: Pick<
      ThreadStructure,
      "runtimeRequests" | "providerTurns" | "attempts" | "runs" | "turnItems"
    >,
  ): ThreadApprovalCards => {
    const statuses = deriveApprovalStatuses(projection);
    // Of several open discussions, the latest one keeps its card open.
    const request = projection.runtimeRequests
      .filter((candidate) => isOpenDiscussion(statuses.get(candidate.id)))
      .reduce<OrchestrationV2RuntimeRequest | undefined>(
        (latest, candidate) =>
          latest === undefined ||
          DateTime.isGreaterThanOrEqualTo(
            candidate.resolvedAt ?? candidate.createdAt,
            latest.resolvedAt ?? latest.createdAt,
          )
            ? candidate
            : latest,
        undefined,
      );
    const discussingId = request?.id;
    const item =
      request === undefined
        ? undefined
        : projection.turnItems.findLast(
            (candidate) =>
              candidate.type === "approval_request" && candidate.requestId === request.id,
          );
    const sameStatuses =
      statuses.size === previous.statuses.size &&
      [...statuses].every(([id, status]) => previous.statuses.get(id) === status);
    const sameDiscussing = discussingId === previous.discussing?.requestId && item === previousItem;
    if (sameStatuses && sameDiscussing) return previous;
    previousItem = item;
    previous = {
      statuses: sameStatuses ? previous.statuses : statuses,
      discussing:
        request === undefined || !isApprovalRequest(request)
          ? null
          : sameDiscussing
            ? previous.discussing
            : threadApproval(request, item),
    };
    return previous;
  };
}

const OPEN_RUN_STATUSES: ReadonlySet<ThreadStructure["runs"][number]["status"]> = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);

/** The run that answers a discussion: the one its message started, or the run it merged into. */
function discussionRun(request: ApprovalRequest, runs: ThreadStructure["runs"]) {
  const messageId = approvalDiscussionMessageId(request.id);
  const run = runs.find(
    (candidate) =>
      candidate.userMessageId === messageId || candidate.inputMessageIds?.includes(messageId),
  );
  return run?.mergedIntoRunId === undefined
    ? run
    : (runs.find((candidate) => candidate.id === run.mergedIntoRunId) ?? run);
}

/** A discussion whose card stays open: queued behind another run, or being answered. */
export const isOpenDiscussion = (status: ThreadApprovalStatus | undefined) =>
  status === "discussion-queued" || status === "discussing";

function approvalStatus(
  request: ApprovalRequest,
  projection: Pick<ThreadStructure, "providerTurns" | "runs">,
  asked: {
    /** Whether the agent asked for another approval in this run. */
    readonly askedInRun: (runId: RunId) => boolean;
    /** For a discussion recorded before discussions became messages. */
    readonly askedInTurnSince: () => boolean;
  },
): ThreadApprovalStatus {
  switch (request.status) {
    case "pending":
      return "waiting";
    case "expired":
    case "cancelled":
      return "cancelled";
    case "resolved":
      break;
  }
  if (request.discussed) {
    const run = discussionRun(request, projection.runs);
    if (run !== undefined) {
      if (!OPEN_RUN_STATUSES.has(run.status) || asked.askedInRun(run.id)) return "discussed";
      return run.status === "queued" ? "discussion-queued" : "discussing";
    }
    // A discussion recorded before discussions became messages stays open while its turn runs.
    const turn = projection.providerTurns.find(
      (candidate) => candidate.id === request.providerTurnId,
    );
    return (turn?.status === "running" || turn?.status === "pending") && !asked.askedInTurnSince()
      ? "discussing"
      : "discussed";
  }
  switch (request.decision) {
    case "accept":
      if (request.allowedBy !== undefined) return "allowed-earlier";
      return request.repeat ? "command-allowed" : "approved";
    case "acceptAlways":
      return "approved";
    case "acceptForSession":
      return "always-allowed";
    case "decline":
      return "declined";
    case "cancel":
    case undefined:
      return "cancelled";
  }
}

/** What each approval status says, and what it means; clients choose its colour. */
export const APPROVAL_STATUS_COPY = {
  waiting: { label: "Waiting", help: "The agent is paused until you answer." },
  approved: { label: "Approved", help: "You approved this." },
  "always-allowed": { label: "Always allowed", help: "You approved this and more like it." },
  "command-allowed": { label: "Always allowed", help: "You always allow this command." },
  "allowed-earlier": {
    label: "Allowed by your earlier choice",
    help: "It ran without asking, because you had already allowed it.",
  },
  "discussion-queued": {
    label: "Discussion queued",
    help: "It did not run. Your question goes to the agent as your next message once its current turn ends.",
  },
  discussing: {
    label: "Discussing",
    help: "It did not run. The agent was asked to explain it and to ask again if it still needs it.",
  },
  discussed: {
    label: "Discussed",
    help: "It did not run. You asked the agent to explain it instead.",
  },
  declined: { label: "Declined", help: "You declined this, so it did not run." },
  cancelled: { label: "Cancelled", help: "Closed without an answer, so it did not run." },
} as const satisfies Record<
  ThreadApprovalStatus,
  { readonly label: string; readonly help: string }
>;

/** What each kind of approval is called, and what its detail holds. */
export const APPROVAL_KIND_COPY = {
  command: { label: "Command approval", detailLabel: "Command" },
  "file-change": { label: "File change approval", detailLabel: "File change" },
  "file-read": { label: "File read approval", detailLabel: "File to read" },
  permission: { label: "App permission approval", detailLabel: "Permission request" },
  "mcp-elicitation": { label: "App access approval", detailLabel: "App access request" },
} as const satisfies Record<
  ThreadPendingApproval["requestKind"],
  { readonly label: string; readonly detailLabel: string }
>;

export const APPROVAL_DISCUSS_HELP =
  "Ask the agent to explain this before you decide. It does not run, and the agent asks again if it still needs it.";

const APPROVAL_ANSWER_HELP: Partial<Record<ProviderApprovalDecision, string>> = {
  accept: "Let the agent do this once.",
  decline: "Refuse it. The agent carries on without it.",
};

/** What a card offers, as the approval and its row in the conversation both carry it. */
export interface ApprovalOffers {
  readonly options?: ReadonlyArray<ProviderApprovalOption> | undefined;
  readonly repeat?: ProviderApprovalRepeat | undefined;
}

/** One answer of a card. `repeat` marks the one that also allows this same command from now on. */
export type ApprovalAnswer = ProviderApprovalOption & { readonly repeat?: true };

const grantText = ({ allows, lasts }: Pick<ProviderApprovalOption, "allows" | "lasts">) =>
  allows === undefined ? undefined : [allows, lasts].filter(Boolean).join(" ");

/** What an answer does, for its tooltip or spoken hint: a warning first, then what it allows. */
export function approvalAnswerHelp(option: ProviderApprovalOption): string | undefined {
  return (
    [option.warning, grantText(option)].filter(Boolean).join(" ") ||
    APPROVAL_ANSWER_HELP[option.decision]
  );
}

/**
 * Each standing answer a card offers with what it allows and until when, to read before choosing.
 * An end that two of them share is said once, for both.
 */
export function approvalGrantNotes({
  options = [],
  repeat,
}: ApprovalOffers): ReadonlyArray<{ readonly label?: string; readonly text: string }> {
  const grants = [repeat, ...options].filter((grant) => grant?.allows !== undefined);
  const ends = grants.map((grant) => grant?.lasts ?? "");
  const shared = ends.length === 2 && ends.find((end) => ends.every((o) => o.startsWith(end)));
  const joint = shared && shared.startsWith("Ends ") ? shared : "";
  return [
    ...grants.flatMap((grant) =>
      grant === undefined
        ? []
        : [
            {
              label: grant.label,
              text: grantText({ ...grant, lasts: grant.lasts?.slice(joint.length).trim() }) ?? "",
            },
          ],
    ),
    ...(joint === "" ? [] : [{ text: joint.replace("Ends", "Both end") }]),
  ];
}

/** What the user allowed with a standing answer, where the provider says. */
export function approvalGrantedText(
  status: ThreadApprovalStatus | undefined,
  offers: ApprovalOffers | undefined,
): string | undefined {
  const granted =
    status === "command-allowed"
      ? offers?.repeat
      : status === "always-allowed"
        ? offers?.options?.find((option) => option.decision === "acceptForSession")
        : undefined;
  return granted && grantText(granted);
}

/** What an approval's status means, for its tooltip or spoken label. */
export function approvalStatusHelp(
  status: ThreadApprovalStatus,
  offers: ApprovalOffers | undefined,
): string {
  return approvalGrantedText(status, offers) ?? APPROVAL_STATUS_COPY[status].help;
}

/**
 * Splits an approval's answers into its buttons and its overflow menu: Approve and Decline, then
 * allowing this same command and any answer the provider marks prominent, are buttons; the rest go
 * in the menu.
 */
export function approvalAnswers(approval: ApprovalOffers) {
  const options = approval.options ?? STANDARD_APPROVAL_OPTIONS;
  const approve = options.find((option) => option.decision === "accept");
  const decline = options.find((option) => option.decision === "decline");
  const isButton = (option: ProviderApprovalOption) =>
    option.decision === "accept" || option.decision === "decline" || option.prominent === true;
  const prominent: ReadonlyArray<ApprovalAnswer> = [
    ...(approval.repeat
      ? [{ ...approval.repeat, decision: "accept" as const, repeat: true as const }]
      : []),
    ...options.filter(
      (option) => option.prominent === true && option !== approve && option !== decline,
    ),
  ];
  return {
    approve,
    decline,
    prominent,
    menu: options.filter((option) => !isButton(option)),
  };
}

export const FULL_ACCESS_OVERRIDE_QUESTION = "Why am I being asked this?";

export function fullAccessOverrideExplanation(
  override: ProviderApprovalFullAccessOverride,
): string {
  return override === "ask_rule"
    ? "Full access skips approvals, but an ask rule in the agent's own settings matches this action, so it still asks. Remove or narrow that rule to stop these prompts."
    : `Full access skips approvals, but the agent still stops for a few safety checks of its own that no setting can skip, such as a delete whose path it can't verify. ${PRODUCT_NAME} can't turn these off, so check the request and approve it if it's what you expect.`;
}

export interface ThreadUserInputQuestion extends Omit<
  OrchestrationV2UserInputQuestion,
  "multiSelect"
> {
  readonly multiSelect: boolean;
}

export interface ThreadPendingUserInput {
  readonly requestId: RuntimeRequestId;
  readonly createdAt: string;
  readonly questions: ReadonlyArray<ThreadUserInputQuestion>;
  readonly responseCapability: OrchestrationV2RuntimeRequest["responseCapability"]["type"];
  readonly responseMode?: "message";
  readonly dismissible: boolean;
}

export interface PendingThreadRequests {
  readonly approvals: ReadonlyArray<ThreadPendingApproval>;
  readonly userInputs: ReadonlyArray<ThreadPendingUserInput>;
}

export function seedUserInputDraftAnswers<Draft extends { readonly customAnswer?: string }>(
  questions: ReadonlyArray<
    Pick<OrchestrationV2UserInputQuestion, "id" | "allowCustomAnswer" | "initialAnswer">
  >,
  drafts: Record<string, Draft>,
): Record<string, Draft | { customAnswer: string }> {
  // Entries, not assignment, so an id such as `__proto__` becomes an own draft.
  const seeds = questions.flatMap((question) =>
    question.initialAnswer === undefined ||
    question.allowCustomAnswer === false ||
    Object.hasOwn(drafts, question.id)
      ? []
      : [[question.id, { customAnswer: question.initialAnswer }] as const],
  );
  return seeds.length === 0 ? drafts : { ...drafts, ...Object.fromEntries(seeds) };
}

/** Keys a user-input draft by thread so a thread's resolved requests can be pruned together. */
export function userInputDraftKey(
  environmentId: string,
  threadId: string | null,
  requestId: string | undefined,
): string {
  return JSON.stringify([environmentId, threadId, requestId]);
}

/**
 * Drops the thread's drafts for requests outside `pendingRequestIds`, leaving
 * other threads alone. Returns the input itself when nothing is dropped.
 */
export function pruneResolvedUserInputDrafts<T>(
  draftsByRequestKey: Record<string, T>,
  environmentId: string,
  threadId: string,
  pendingRequestIds: ReadonlyArray<string>,
): Record<string, T> {
  const threadPrefix = JSON.stringify([environmentId, threadId]).slice(0, -1);
  const pendingKeys = new Set(
    pendingRequestIds.map((requestId) => userInputDraftKey(environmentId, threadId, requestId)),
  );
  const retained = Object.entries(draftsByRequestKey).filter(
    ([key]) => !key.startsWith(threadPrefix) || pendingKeys.has(key),
  );
  return retained.length === Object.keys(draftsByRequestKey).length
    ? draftsByRequestKey
    : Object.fromEntries(retained);
}

/**
 * Question attachment drafts are keyed `<thread prefix><encoded [requestId, questionId]>`.
 * Returns the keys under `threadPrefix` whose request is outside `pendingRequestIds`.
 */
export function resolvedQuestionDraftKeys(
  keys: Iterable<string>,
  threadPrefix: string,
  pendingRequestIds: ReadonlyArray<string>,
): string[] {
  // encodeURIComponent is per character, so an encoded JSON prefix prefixes the encoded key.
  const pendingPrefixes = pendingRequestIds.map(
    (requestId) =>
      `${threadPrefix}${encodeURIComponent(`${JSON.stringify([requestId]).slice(0, -1)},`)}`,
  );
  const resolved: string[] = [];
  for (const key of keys) {
    if (key.startsWith(threadPrefix) && !pendingPrefixes.some((prefix) => key.startsWith(prefix)))
      resolved.push(key);
  }
  return resolved;
}

export interface ThreadRequestsResolved {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** Every request the thread still waits on; drafts for any other request are stale. */
  readonly pendingRequestIds: ReadonlyArray<RuntimeRequestId>;
  /** Requests that closed without an answer (cancelled or expired), so typed drafts were never sent. */
  readonly unansweredRequestIds: ReadonlyArray<RuntimeRequestId>;
}

const threadRequestsResolvedListeners = new Set<(event: ThreadRequestsResolved) => void>();

/**
 * Clients register draft pruners once at module level. Thread state announces
 * when its synchronized projection first lands and whenever a request leaves
 * pending, wherever the resolution came from (another device, interrupt, turn end).
 */
export function onThreadRequestsResolved(
  listener: (event: ThreadRequestsResolved) => void,
): () => void {
  threadRequestsResolvedListeners.add(listener);
  return () => threadRequestsResolvedListeners.delete(listener);
}

function notifyThreadRequestsResolved(event: ThreadRequestsResolved): void {
  for (const listener of threadRequestsResolvedListeners) {
    try {
      listener(event);
    } catch (error) {
      // A failing pruner must neither stop the others nor break thread sync.
      queueMicrotask(() => {
        throw error;
      });
    }
  }
}

/**
 * Tracks one thread's announced pending requests. Feed it the runtime requests
 * of each authoritative projection; it notifies on the first one and whenever an
 * announced request is no longer pending. New requests alone stay quiet.
 */
export function makeThreadRequestsResolvedAnnouncer(
  environmentId: EnvironmentId,
  threadId: ThreadId,
) {
  let announced: ReadonlySet<RuntimeRequestId> | null = null;
  return (
    runtimeRequests: ReadonlyArray<
      Pick<OrchestrationV2ClientThreadProjection["runtimeRequests"][number], "id" | "status">
    >,
  ) => {
    const pendingRequestIds = runtimeRequests.flatMap((request) =>
      request.status === "pending" ? [request.id] : [],
    );
    const pending = new Set(pendingRequestIds);
    const resolvedSome = announced === null || [...announced].some((id) => !pending.has(id));
    announced = pending;
    if (!resolvedSome) return;
    const unansweredRequestIds = runtimeRequests.flatMap((request) =>
      request.status === "cancelled" || request.status === "expired" ? [request.id] : [],
    );
    notifyThreadRequestsResolved({
      environmentId,
      threadId,
      pendingRequestIds,
      unansweredRequestIds,
    });
  };
}

export function derivePendingThreadRequests(
  projection: Pick<ThreadStructure, "runtimeRequests" | "turnItems">,
): PendingThreadRequests {
  const approvals: ThreadPendingApproval[] = [];
  const userInputs: ThreadPendingUserInput[] = [];

  for (const request of projection.runtimeRequests) {
    if (request.status !== "pending") continue;
    const responseCapability = request.responseCapability.type;
    if (request.kind === "user_input") {
      const item = projection.turnItems.findLast(
        (candidate) =>
          candidate.type === "user_input_request" && candidate.requestId === request.id,
      );
      if (item === undefined || item.type !== "user_input_request") continue;
      userInputs.push({
        requestId: request.id,
        createdAt: DateTime.formatIso(request.createdAt),
        questions: item.questions.map((question) => ({
          ...question,
          multiSelect: question.multiSelect ?? false,
        })),
        responseCapability,
        dismissible: item.responseMode === "message" || responseCapability === "message",
        ...(item.responseMode === "message" || responseCapability === "message"
          ? { responseMode: "message" as const }
          : {}),
      });
      continue;
    }

    if (!isApprovalRequest(request)) continue;
    approvals.push(
      threadApproval(
        request,
        projection.turnItems.findLast(
          (candidate) =>
            candidate.type === "approval_request" && candidate.requestId === request.id,
        ),
      ),
    );
  }

  return { approvals, userInputs };
}

export function createQuestionHistoryProjector<
  Row extends ThreadStructureVisibleTurnItem =
    OrchestrationV2ClientThreadProjection["visibleTurnItems"][number],
>() {
  type Rows = ReadonlyArray<Row>;
  type Requests = OrchestrationV2ClientThreadProjection["runtimeRequests"];
  let previousRows: Rows | undefined;
  let previousRequests: Requests | undefined;
  let previousResult: Rows | undefined;
  let byId = new Map<RuntimeRequestId, Requests[number]>();
  const cache = new WeakMap<Row, { request: Requests[number]; row: Row }>();
  const projectRow = (row: Row): Row => {
    const item = row.item;
    if (item.type !== "user_input_request" || item.questionAnswer) return row;
    const request = byId.get(item.requestId);
    if (request?.status !== "resolved" || request.answers === undefined) return row;
    const cached = cache.get(row);
    const next: Row =
      cached?.request === request
        ? cached.row
        : {
            ...row,
            item: {
              ...item,
              questionAnswer: {
                requestId: request.id,
                answers: request.answers,
                attachmentsByQuestionId: {},
                questionTextById: Object.fromEntries(
                  item.questions.map((question) => [question.id, question.question]),
                ),
              },
            },
          };
    cache.set(row, { request, row: next });
    return next;
  };
  const projectRows = (rows: Rows): Rows => {
    let result: Row[] | undefined;
    for (const [index, row] of rows.entries()) {
      const next = projectRow(row);
      if (next !== row) result ??= rows.slice(0, index);
      result?.push(next);
    }
    return result ?? rows;
  };
  return (projection: {
    readonly visibleTurnItems: Rows;
    readonly runtimeRequests: Requests;
  }): Rows => {
    const { visibleTurnItems: rows, runtimeRequests: requests } = projection;
    const sameRequests = requests === previousRequests;
    if (rows === previousRows && sameRequests && previousResult) return previousResult;
    if (!sameRequests) byId = new Map(requests.map((request) => [request.id, request]));
    // Nothing was overlaid and requests are unchanged, so only an exactly replaced row can differ.
    const replacedIndex =
      sameRequests && previousRows !== undefined && previousResult === previousRows
        ? getProjectionArrayReplacementIndex(previousRows, rows)
        : undefined;
    const unchanged =
      replacedIndex !== undefined && projectRow(rows[replacedIndex]!) === rows[replacedIndex];
    previousRows = rows;
    previousRequests = requests;
    previousResult = unchanged ? rows : projectRows(rows);
    return previousResult;
  };
}

export interface ChildThreadApproval {
  readonly thread: ScopedThreadRef;
  readonly title: string;
  readonly approval: ThreadPendingApproval;
  /** `waiting`, or the open discussion's status while the child's agent explains it. */
  readonly status: ThreadApprovalStatus;
}

export function createChildThreadApprovalsAtom(input: {
  readonly childThreadInputsAtom: (
    ref: ScopedThreadRef,
  ) => Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
  readonly pendingRequestsAtom: (ref: ScopedThreadRef) => Atom.Atom<PendingThreadRequests | null>;
  /** Without it, a discussed child approval leaves the parent once it stops waiting. */
  readonly approvalCardsAtom?: (ref: ScopedThreadRef) => Atom.Atom<ThreadApprovalCards>;
}) {
  const family = Atom.family((key: string) => {
    let previous: ReadonlyArray<ChildThreadApproval> = [];
    return Atom.make((get) => {
      const next = get(input.childThreadInputsAtom(parseThreadKey(key))).flatMap(
        (child): ReadonlyArray<ChildThreadApproval> => {
          const thread = { environmentId: child.environmentId, threadId: child.id };
          // Only children asking for approval, or discussing one, need a detail subscription.
          const discussingApproval =
            input.approvalCardsAtom !== undefined && child.discussingApproval === true;
          if (!child.hasPendingApprovals && !discussingApproval) return [];
          const waiting = (get(input.pendingRequestsAtom(thread))?.approvals ?? []).map(
            (approval) => ({ thread, title: child.title, approval, status: "waiting" as const }),
          );
          const cards = input.approvalCardsAtom ? get(input.approvalCardsAtom(thread)) : null;
          const discussing = cards?.discussing ?? null;
          const status = discussing && cards?.statuses.get(discussing.requestId);
          return discussing === null ||
            !status ||
            waiting.some((entry) => entry.approval.requestId === discussing.requestId)
            ? waiting
            : [...waiting, { thread, title: child.title, approval: discussing, status }];
        },
      );
      if (
        next.length === previous.length &&
        next.every((entry, index) => {
          const old = previous[index]!;
          return (
            old.approval === entry.approval &&
            old.status === entry.status &&
            old.title === entry.title &&
            threadKey(old.thread) === threadKey(entry.thread)
          );
        })
      )
        return previous;
      previous = next;
      return next;
    });
  });
  const empty = Atom.make<ReadonlyArray<ChildThreadApproval>>([]);
  return (ref: ScopedThreadRef | null) => (ref === null ? empty : family(threadKey(ref)));
}
