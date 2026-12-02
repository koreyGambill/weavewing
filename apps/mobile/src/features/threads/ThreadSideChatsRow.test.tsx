import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

type Children = { children?: ReactNode };

const harness = vi.hoisted(() => ({
  openLinkedThread: vi.fn(),
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children }: Children) => <div>{children}</div>,
  ScrollView: ({ children }: Children) => <div>{children}</div>,
  Pressable: (props: {
    children?: ReactNode;
    accessibilityLabel?: string;
    onPress?: () => void;
  }) => (
    <button type="button" aria-label={props.accessibilityLabel} onClick={props.onPress}>
      {props.children}
    </button>
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Children) => <span>{children}</span>,
}));
vi.mock("./ThreadGlyph", () => ({ ThreadGlyph: () => null }));
vi.mock("./useOpenLinkedThread", () => ({
  useOpenLinkedThread: () => harness.openLinkedThread,
}));

import { ThreadContextArchivesRow, ThreadSideChatsRow } from "./ThreadSideChatsRow";

const ENV_ID = EnvironmentId.make("env-1");

function makeSideChat(
  id: string,
  title: string,
  options?: { readonly contextArchive?: boolean },
): EnvironmentThreadShell {
  return {
    environmentId: ENV_ID,
    id: ThreadId.make(id),
    projectId: ProjectId.make("proj-1"),
    title,
    runtime: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    pendingBackgroundTasks: [],
    blockedOnThreadWait: false,
    lineage: {
      parentThreadId: ThreadId.make("parent-1"),
      relationshipToParent: "fork",
      sideChat: true,
      ...(options?.contextArchive
        ? { contextArchive: { fromRunOrdinal: 1, throughRunOrdinal: 2 } }
        : {}),
    },
    forkedFrom: null,
  } as unknown as EnvironmentThreadShell;
}

beforeEach(() => {
  harness.openLinkedThread.mockReset();
});

describe("ThreadSideChatsRow", () => {
  it("renders unplaced non-archive side chats, excludes contextArchive, and opens standalone thread", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement("div");
    const root = createRoot(container);
    const sideChats = [
      makeSideChat("side-unplaced", "Earlier question"),
      makeSideChat("side-archive", "Earlier conversation", { contextArchive: true }),
    ];

    try {
      act(() => root.render(<ThreadSideChatsRow environmentId={ENV_ID} sideChats={sideChats} />));

      expect(container.textContent).toContain("Earlier question");
      expect(container.textContent).not.toContain("Earlier conversation");

      const button = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Open side chat Earlier question"]',
      );
      expect(button).not.toBeNull();
      await act(async () => button!.click());
      expect(harness.openLinkedThread).toHaveBeenCalledWith({
        environmentId: ENV_ID,
        threadId: ThreadId.make("side-unplaced"),
      });
    } finally {
      act(() => root.unmount());
    }
  });

  it("renders nothing when all remaining side chats are contextArchive branches", () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      act(() =>
        root.render(
          <ThreadSideChatsRow
            environmentId={ENV_ID}
            sideChats={[
              makeSideChat("side-archive", "Earlier conversation", { contextArchive: true }),
            ]}
          />,
        ),
      );
      expect(container.textContent).toBe("");
    } finally {
      act(() => root.unmount());
    }
  });
});

describe("ThreadContextArchivesRow", () => {
  it("keeps rewind contextArchive branches reachable as standalone links", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement("div");
    const root = createRoot(container);
    const archives = [
      makeSideChat("archive-1", "Earlier conversation", { contextArchive: true }),
      makeSideChat("side-regular", "Regular side chat"),
    ];

    try {
      act(() =>
        root.render(<ThreadContextArchivesRow environmentId={ENV_ID} archives={archives} />),
      );

      expect(container.textContent).toContain("Earlier conversation");
      expect(container.textContent).not.toContain("Regular side chat");

      const button = container.querySelector<HTMLButtonElement>(
        'button[aria-label="Open earlier conversation Earlier conversation"]',
      );
      expect(button).not.toBeNull();
      await act(async () => button!.click());
      expect(harness.openLinkedThread).toHaveBeenCalledWith({
        environmentId: ENV_ID,
        threadId: ThreadId.make("archive-1"),
      });
    } finally {
      act(() => root.unmount());
    }
  });
});
