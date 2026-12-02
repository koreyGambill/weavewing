import { MessageId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { ThreadFeedEntry } from "../../lib/threadActivity";
import {
  canRefreshSideChatContext,
  collectInlineSideChatSourceMessages,
  collectUnrenderedPlacedSideChats,
  INLINE_SIDE_CHAT_RAIL_COLORS,
  inlineSideChatRailColor,
  placeInlineSideChats,
  resolveSideChatAttention,
  type InlineSideChatBranch,
  type InlineSideChatSourceMessage,
} from "./inlineSideChat.logic";

function branch(
  id: string,
  options?: {
    readonly anchorMessageId?: string;
    readonly anchorText?: string;
    readonly forkedRunId?: string;
    readonly contextArchive?: boolean;
  },
): InlineSideChatBranch {
  return {
    id: ThreadId.make(id),
    lineage: {
      rootThreadId: ThreadId.make("parent-1"),
      parentThreadId: ThreadId.make("parent-1"),
      relationshipToParent: "fork",
      sideChat: true,
      ...(options?.anchorMessageId !== undefined
        ? {
            sideChatAnchor: {
              messageId: MessageId.make(options.anchorMessageId),
              text: options.anchorText ?? "selected quote",
              start: 0,
              end: (options.anchorText ?? "selected quote").length,
              prefix: "",
              suffix: "",
            },
          }
        : {}),
      ...(options?.contextArchive
        ? { contextArchive: { fromRunOrdinal: 1, throughRunOrdinal: 2 } }
        : {}),
    },
    forkedFrom:
      options?.forkedRunId !== undefined
        ? {
            type: "run",
            threadId: ThreadId.make("parent-1"),
            runId: RunId.make(options.forkedRunId),
          }
        : null,
  };
}

function assistantMsg(
  id: string,
  options?: {
    readonly runId?: string | null;
    readonly streaming?: boolean;
    readonly hasVisibleContent?: boolean;
  },
): InlineSideChatSourceMessage {
  return {
    id: MessageId.make(id),
    role: "assistant",
    runId:
      options?.runId === undefined
        ? RunId.make("run-1")
        : options.runId
          ? RunId.make(options.runId)
          : null,
    streaming: options?.streaming ?? false,
    ...(options?.hasVisibleContent !== undefined
      ? { hasVisibleContent: options.hasVisibleContent }
      : {}),
  };
}

describe("placeInlineSideChats", () => {
  it("places anchored side chats under their exact source assistant message", () => {
    const anchored = branch("side-anchor", {
      anchorMessageId: "msg-1",
      anchorText: "specific passage",
      forkedRunId: "run-2",
    });
    const messages = [
      assistantMsg("msg-1", { runId: "run-1" }),
      assistantMsg("msg-2", { runId: "run-2" }),
    ];

    const placed = placeInlineSideChats([anchored], messages);

    expect(placed.byMessageId.get(MessageId.make("msg-1"))).toEqual([anchored]);
    expect(placed.byMessageId.get(MessageId.make("msg-2"))).toBeUndefined();
    expect(placed.unplaced).toEqual([]);
  });

  it("falls back to the latest completed assistant reply for forkedFrom.runId", () => {
    const forked = branch("side-run", { forkedRunId: "run-1" });
    const messages = [
      assistantMsg("msg-1a", { runId: "run-1", streaming: false }),
      assistantMsg("msg-1b", { runId: "run-1", streaming: false }),
      assistantMsg("msg-1-streaming", { runId: "run-1", streaming: true }),
    ];

    const placed = placeInlineSideChats([forked], messages);

    expect(placed.byMessageId.get(MessageId.make("msg-1b"))).toEqual([forked]);
    expect(placed.unplaced).toEqual([]);
  });

  it("excludes contextArchive branches from inline placement and unplaced fallback while surfacing them as contextArchives", () => {
    const archivedAnchored = branch("archive-1", {
      anchorMessageId: "msg-1",
      contextArchive: true,
    });
    const archivedUnplaced = branch("archive-2", {
      contextArchive: true,
    });
    const regular = branch("side-regular", { anchorMessageId: "msg-1" });

    const placed = placeInlineSideChats(
      [archivedAnchored, archivedUnplaced, regular],
      [assistantMsg("msg-1")],
    );

    expect(placed.byMessageId.get(MessageId.make("msg-1"))).toEqual([regular]);
    expect(placed.unplaced).toEqual([]);
    expect(placed.contextArchives).toEqual([archivedAnchored, archivedUnplaced]);
  });

  it("keeps side chats in unplaced when their anchored source message is not in the loaded history page", () => {
    const unloadedAnchor = branch("side-old", {
      anchorMessageId: "msg-earlier-page",
      forkedRunId: "run-2",
    });
    const unmatchedRun = branch("side-unmatched-run", { forkedRunId: "run-missing" });
    const streamingRunOnly = branch("side-streaming", { forkedRunId: "run-live" });
    const noLink = branch("side-orphan");

    const messages = [
      assistantMsg("msg-2", { runId: "run-2" }),
      assistantMsg("msg-live", { runId: "run-live", streaming: true }),
      assistantMsg("msg-empty", { runId: "run-empty", hasVisibleContent: false }),
    ];

    const placed = placeInlineSideChats(
      [
        unloadedAnchor,
        unmatchedRun,
        streamingRunOnly,
        noLink,
        branch("side-empty", { anchorMessageId: "msg-empty" }),
      ],
      messages,
    );

    expect(placed.byMessageId.size).toBe(0);
    expect(placed.unplaced.map((item) => item.id)).toEqual([
      "side-old",
      "side-unmatched-run",
      "side-streaming",
      "side-orphan",
      "side-empty",
    ]);
  });
});

describe("collectInlineSideChatSourceMessages and unrendered fallback", () => {
  it("extracts only assistant messages and flags empty assistant rows as non-visible", () => {
    const feed: ThreadFeedEntry[] = [
      {
        type: "message",
        id: "user-1",
        createdAt: "2026-01-01T00:00:00.000Z",
        message: {
          id: MessageId.make("user-1"),
          role: "user",
          text: "Question",
          attachments: [],
          runId: RunId.make("run-1"),
          streaming: false,
          visibility: "local",
          sourceThreadId: ThreadId.make("parent-1"),
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      },
      {
        type: "message",
        id: "assistant-visible",
        createdAt: "2026-01-01T00:00:01.000Z",
        message: {
          id: MessageId.make("assistant-visible"),
          role: "assistant",
          text: "Answer body",
          attachments: [],
          runId: RunId.make("run-1"),
          streaming: false,
          visibility: "local",
          sourceThreadId: ThreadId.make("parent-1"),
          createdAt: "2026-01-01T00:00:01.000Z",
          updatedAt: "2026-01-01T00:00:01.000Z",
        },
      },
      {
        type: "message",
        id: "assistant-empty",
        createdAt: "2026-01-01T00:00:02.000Z",
        message: {
          id: MessageId.make("assistant-empty"),
          role: "assistant",
          text: "   ",
          attachments: [],
          runId: RunId.make("run-2"),
          streaming: false,
          visibility: "local",
          sourceThreadId: ThreadId.make("parent-1"),
          createdAt: "2026-01-01T00:00:02.000Z",
          updatedAt: "2026-01-01T00:00:02.000Z",
        },
      },
    ];

    expect(collectInlineSideChatSourceMessages(feed)).toEqual([
      {
        id: MessageId.make("assistant-visible"),
        role: "assistant",
        runId: RunId.make("run-1"),
        streaming: false,
        hasVisibleContent: true,
      },
      {
        id: MessageId.make("assistant-empty"),
        role: "assistant",
        runId: RunId.make("run-2"),
        streaming: false,
        hasVisibleContent: false,
      },
    ]);
  });

  it("collects placed side chats whose target message is folded out of the presented feed", () => {
    const visibleChat = branch("side-visible", { anchorMessageId: "msg-visible" });
    const foldedChat = branch("side-folded", { anchorMessageId: "msg-folded" });
    const byMessageId = new Map<MessageId, ReadonlyArray<InlineSideChatBranch>>([
      [MessageId.make("msg-visible"), [visibleChat]],
      [MessageId.make("msg-folded"), [foldedChat]],
    ]);
    const presentedFeed: ThreadFeedEntry[] = [
      {
        type: "message",
        id: "msg-visible",
        createdAt: "2026-01-01T00:00:01.000Z",
        message: {
          id: MessageId.make("msg-visible"),
          role: "assistant",
          text: "Visible",
          attachments: [],
          runId: RunId.make("run-1"),
          streaming: false,
          visibility: "local",
          sourceThreadId: ThreadId.make("parent-1"),
          createdAt: "2026-01-01T00:00:01.000Z",
          updatedAt: "2026-01-01T00:00:01.000Z",
        },
      },
    ];

    expect(collectUnrenderedPlacedSideChats(byMessageId, presentedFeed)).toEqual([foldedChat]);
  });
});

describe("inlineSideChat visual and capability helpers", () => {
  it("cycles left-rail color tokens by depth", () => {
    expect(inlineSideChatRailColor(1)).toBe(INLINE_SIDE_CHAT_RAIL_COLORS[0]);
    expect(inlineSideChatRailColor(2)).toBe(INLINE_SIDE_CHAT_RAIL_COLORS[1]);
    expect(inlineSideChatRailColor(3)).toBe(INLINE_SIDE_CHAT_RAIL_COLORS[2]);
    expect(inlineSideChatRailColor(4)).toBe(INLINE_SIDE_CHAT_RAIL_COLORS[0]);
  });

  it("prioritizes approval attention over user input attention", () => {
    expect(
      resolveSideChatAttention({
        hasPendingApprovals: true,
        hasPendingUserInput: true,
        pendingSubagentRequest: null,
      }),
    ).toBe("approval");
    expect(
      resolveSideChatAttention({
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        pendingSubagentRequest: "approval",
      }),
    ).toBe("approval");
    expect(
      resolveSideChatAttention({
        hasPendingApprovals: false,
        hasPendingUserInput: true,
        pendingSubagentRequest: null,
      }),
    ).toBe("input");
    expect(
      resolveSideChatAttention({
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        pendingSubagentRequest: null,
      }),
    ).toBeNull();
  });

  it("exposes side-chat context refresh only with operate permission and support or armed state", () => {
    expect(
      canRefreshSideChatContext({ canOperate: false, supportsRefresh: true, armed: true }),
    ).toBe(false);
    expect(
      canRefreshSideChatContext({ canOperate: true, supportsRefresh: false, armed: false }),
    ).toBe(false);
    expect(
      canRefreshSideChatContext({ canOperate: true, supportsRefresh: true, armed: false }),
    ).toBe(true);
    expect(
      canRefreshSideChatContext({ canOperate: true, supportsRefresh: false, armed: true }),
    ).toBe(true);
  });
});
