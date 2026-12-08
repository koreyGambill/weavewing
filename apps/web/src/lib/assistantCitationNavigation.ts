import { scopeThreadRef } from "@weave/client-runtime/environment";
import { pipe } from "effect/Function";
import {
  MessageId,
  ThreadId as ThreadIdSchema,
  type AssistantCitation,
  type EnvironmentId,
  type OrchestrationV2ThreadShell,
  type ScopedThreadRef,
  type ThreadId,
} from "@weave/contracts";
import { useRouter, type AnyRouter, type ParsedLocation } from "@tanstack/react-router";
import {
  formatAssistantCitationHref,
  parseAssistantCitationHref,
} from "@weave/shared/assistantCitations";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Result from "effect/Result";
import { getClientSettings } from "../hooks/useSettings";
import { useEffect } from "react";

import { useRightPanelStore } from "../rightPanelStore";
import { useQuietThreadShell } from "~/state/entities";
import { randomUUID } from "./utils";

declare module "@tanstack/react-router" {
  interface HistoryState {
    assistantCitationActivation?: string;
    openInlineSideChat?: ThreadId;
  }
}

const CITATION_HASH_PREFIX = "assistant-citation=";

/** Base64url keeps router hash normalization from decoding quote whitespace or source IDs. */
function assistantCitationHash(citation: AssistantCitation) {
  return `${CITATION_HASH_PREFIX}${Base64Url.encode(formatAssistantCitationHref(citation))}`;
}

export function assistantCitationFromLocation(href: string) {
  const hashIndex = href.indexOf("#");
  if (hashIndex === -1) return null;
  const hash = href.slice(hashIndex + 1);
  if (!hash.startsWith(CITATION_HASH_PREFIX) || hash.length > 140_000) return null;
  try {
    return pipe(
      hash.slice(CITATION_HASH_PREFIX.length),
      Base64Url.decodeString,
      Result.getOrThrow,
      parseAssistantCitationHref,
    );
  } catch {
    return null;
  }
}

const MESSAGE_HASH_PREFIX = "message=";

/** The message a follow-up jump reveals, from `#message=<base64url thread id>~<base64url message id>`. */
export function messageRevealFromLocation(
  href: string,
): { readonly threadId: ThreadId; readonly messageId: MessageId } | null {
  const hashIndex = href.indexOf("#");
  if (hashIndex === -1 || !href.startsWith(MESSAGE_HASH_PREFIX, hashIndex + 1)) return null;
  const [thread, message, ...rest] = href
    .slice(hashIndex + 1 + MESSAGE_HASH_PREFIX.length)
    .split("~")
    .map((part) => Result.getOrUndefined(Base64Url.decodeString(part)));
  return thread && message && rest.length === 0
    ? { threadId: ThreadIdSchema.make(thread), messageId: MessageId.make(message) }
    : null;
}

/** The thread id rides along so a view still showing the previous thread ignores the hash. */
export function messageRevealNavigation(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  messageId: MessageId,
) {
  return {
    to: "/$environmentId/$threadId" as const,
    params: { environmentId, threadId },
    hash: `${MESSAGE_HASH_PREFIX}${Base64Url.encode(threadId)}~${Base64Url.encode(messageId)}`,
    resetScroll: false,
    state: { assistantCitationActivation: randomUUID() },
  };
}

function revealHashIndex(href: string) {
  const hashIndex = href.indexOf("#");
  return hashIndex !== -1 &&
    (href.startsWith(CITATION_HASH_PREFIX, hashIndex + 1) ||
      href.startsWith(MESSAGE_HASH_PREFIX, hashIndex + 1))
    ? hashIndex
    : -1;
}

/** Select the location only when it asks the chat to reveal a citation or message. */
export function selectChatRevealHref(location: ParsedLocation) {
  return revealHashIndex(location.href) === -1 ? null : location.href;
}

/** Track repeated activations of the same reveal link by their navigation key. */
export function selectChatRevealKey(location: ParsedLocation) {
  if (revealHashIndex(location.href) === -1) return null;
  return location.state.assistantCitationActivation ?? location.state.__TSR_key ?? null;
}

/** Return paths drop a reveal hash so going back does not reveal its source again. */
export function withoutAssistantCitationHash(href: string) {
  const hashIndex = revealHashIndex(href);
  return hashIndex === -1 ? href : href.slice(0, hashIndex);
}

type SourceThread = Pick<OrchestrationV2ThreadShell, "lineage"> | null;

function sideChatParentId(sourceThread: SourceThread) {
  return sourceThread?.lineage.sideChat && sourceThread.lineage.sideChatAnchor === undefined
    ? sourceThread.lineage.parentThreadId
    : null;
}

/** Quotes from tab-based side chats open in their tab on the parent thread. */
export function assistantCitationRoute(citation: AssistantCitation, sourceThread: SourceThread) {
  return {
    to: "/$environmentId/$threadId" as const,
    params: {
      environmentId: citation.environmentId,
      threadId: sideChatParentId(sourceThread) ?? citation.threadId,
    },
    hash: assistantCitationHash(citation),
    resetScroll: false,
  };
}

/** A fresh activation lets the same link reveal its source again after dismissal. */
export function assistantCitationNavigation(
  citation: AssistantCitation,
  sourceThread: SourceThread,
) {
  return {
    ...assistantCitationRoute(citation, sourceThread),
    state: { assistantCitationActivation: randomUUID() },
  };
}

/**
 * Reveals the location's side chat quote in its tab on `parentThreadId`, moving off the side
 * chat's own route. Links, reloads and late-loading shells all land here, not only clicks.
 */
export function revealSideChatCitation(
  router: Pick<AnyRouter, "navigate" | "state">,
  routeThreadRef: ScopedThreadRef,
  sideChatThreadId: ThreadId,
  parentThreadId: ThreadId,
  activation: string,
) {
  const { location } = router.state;
  const citation = assistantCitationFromLocation(location.href);
  if (
    citation === null ||
    citation.threadId !== sideChatThreadId ||
    citation.environmentId !== routeThreadRef.environmentId ||
    (routeThreadRef.threadId !== parentThreadId && routeThreadRef.threadId !== citation.threadId)
  ) {
    return;
  }
  useRightPanelStore
    .getState()
    .openSideChat(
      scopeThreadRef(citation.environmentId, parentThreadId),
      citation.threadId,
      getClientSettings().linkTileDestination,
    );
  if (routeThreadRef.threadId === parentThreadId) return;
  return router.navigate({
    to: "/$environmentId/$threadId",
    params: { environmentId: citation.environmentId, threadId: parentThreadId },
    hash: true,
    state: (state) => ({ ...state, assistantCitationActivation: activation }),
    replace: true,
    resetScroll: false,
  });
}

export function useSideChatCitationReveal(
  routeThreadRef: ScopedThreadRef | null,
  citation: AssistantCitation | null,
  activation: string,
) {
  const router = useRouter();
  const sourceRef =
    routeThreadRef && citation?.environmentId === routeThreadRef.environmentId
      ? scopeThreadRef(citation.environmentId, citation.threadId)
      : null;
  const parentThreadId = sideChatParentId(useQuietThreadShell(sourceRef));
  const environmentId = routeThreadRef?.environmentId;
  const threadId = routeThreadRef?.threadId;
  const sideChatThreadId = sourceRef?.threadId;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- moves a side chat quote's router location and parent right panel once per activation, including after its shell loads
  useEffect(() => {
    if (
      environmentId === undefined ||
      threadId === undefined ||
      sideChatThreadId === undefined ||
      parentThreadId === null
    ) {
      return;
    }
    void revealSideChatCitation(
      router,
      scopeThreadRef(environmentId, threadId),
      sideChatThreadId,
      parentThreadId,
      activation,
    );
  }, [router, environmentId, threadId, sideChatThreadId, parentThreadId, activation]);
}
