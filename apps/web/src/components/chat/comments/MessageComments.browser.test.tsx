import type { CommentView } from "@weave/client-runtime/comments";
import { CommentId, EnvironmentId, MessageId, ThreadId } from "@weave/contracts";
import { useRef } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../../test/render";
import { MessageComments } from "./MessageComments";

const fixture = vi.hoisted(() => ({ views: [] as CommentView[] }));

vi.mock("~/state/comments", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    openCommentAtom: Atom.make<{ threadKey: string; commentId: string } | null>(null),
    seenRevisionsAtom: Atom.make<ReadonlySet<string>>(new Set<string>()),
    markRevisionSeen: () => {},
    useCanComment: () => true,
    useCommentCommand: () => async () => {},
    useThreadComments: () => undefined,
    useThreadCommentViews: () => fixture.views,
  };
});

vi.mock("./useCommentPopOut", () => ({ useCommentPopOut: () => async () => {} }));

const threadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread-1"),
};
const messageId = MessageId.make("message-1");
const passage = "The comment should stay off the words it explains.";

function Message() {
  const rootRef = useRef<HTMLDivElement>(null);
  return (
    <div ref={rootRef} style={{ position: "fixed", top: 160, right: 24, width: 380 }}>
      <p>{passage}</p>
      <MessageComments rootRef={rootRef} threadRef={threadRef} messageId={messageId} />
    </div>
  );
}

it("keeps a left-opening comment card off its highlighted passage", async () => {
  await using viewport = new AsyncDisposableStack();
  const { innerWidth, innerHeight } = window;
  viewport.defer(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(960, 800);

  const at = "2026-03-17T19:12:28.000Z";
  fixture.views = [
    {
      number: 1,
      exchanges: [],
      comment: {
        id: CommentId.make("C1"),
        threadId: threadRef.threadId,
        anchor: {
          kind: "message",
          messageId,
          text: passage,
          start: 0,
          end: passage.length,
          prefix: "",
          suffix: "",
        },
        state: "open",
        check: { state: "off", forkThreadId: null, updatedAt: at },
        note: null,
        revisedAt: null,
        createdAt: at,
        updatedAt: at,
      },
    },
  ];
  await using screen = await render(<Message />, { router: false });
  await screen.getByRole("button", { name: "Comment #1" }).click();
  const card = page.getByRole("dialog", { name: "Comment #1" });
  await expect.element(card).toBeVisible();

  const range = document.createRange();
  range.selectNodeContents(screen.getByText(passage).element());
  await vi.waitFor(() => {
    const positioner = card.element().closest('[data-slot="popover-positioner"]');
    expect(positioner?.getAttribute("data-side")).toBe("left");
    const lines = [...range.getClientRects()];
    expect(lines.length).toBeGreaterThan(0);
    expect(card.element().getBoundingClientRect().right).toBeLessThanOrEqual(
      Math.min(...lines.map((line) => line.left)),
    );
  });
});
