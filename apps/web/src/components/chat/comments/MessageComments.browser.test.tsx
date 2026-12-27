import { RegistryProvider, useAtomSet } from "@effect/atom-react";
import type { CommentView } from "@weave/client-runtime/comments";
import { CommentId, EnvironmentId, MessageId, ThreadId } from "@weave/contracts";
import { useRef } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../../test/render";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import { commentDraftAtom } from "~/state/comments";
import { CommentComposer } from "./CommentComposer";
import { MessageComments } from "./MessageComments";

const fixture = vi.hoisted(() => ({ views: [] as CommentView[] }));

vi.mock("~/state/comments", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await vi.importActual<typeof import("~/state/comments")>("~/state/comments")),
    useWarmComments: () => () => {},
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

function Message({ tileRight, top }: { tileRight: number; top: number }) {
  const rootRef = useRef<HTMLDivElement>(null);
  return (
    <div
      data-tile-content="chat"
      style={{ position: "fixed", inset: `80px ${tileRight}px 40px 240px` }}
    >
      <div ref={rootRef} style={{ position: "absolute", top, left: 24, width: 360 }}>
        <p style={{ maxWidth: 290 }}>{passage}</p>
        <MessageComments rootRef={rootRef} threadRef={threadRef} messageId={messageId} />
      </div>
    </div>
  );
}

it.each([
  { side: "right", tileRight: 24, top: 80 },
  { side: "bottom", tileRight: 340, top: 80 },
  { side: "top", tileRight: 340, top: 610 },
])("opens the comment $side of the passage inside its tile", async ({ side, tileRight, top }) => {
  await using viewport = new AsyncDisposableStack();
  const { innerWidth, innerHeight } = window;
  viewport.defer(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(1080, 800);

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
  // The marker and card do not participate in routing.
  await using screen = await render(
    <RegistryProvider>
      <Message tileRight={tileRight} top={top} />
    </RegistryProvider>,
    { router: false },
  );
  const marker = screen.getByRole("button", { name: "Comment #1" });
  await marker.click();
  const card = page.getByRole("dialog", { name: "Comment #1" });
  await expect.element(card).toBeVisible();

  const range = document.createRange();
  const paragraph = screen.getByText(passage).element();
  range.selectNodeContents(paragraph);
  await vi.waitFor(() => {
    const positioner = card.element().closest('[data-slot="popover-positioner"]');
    expect(positioner?.getAttribute("data-side")).toBe(side);
    const tile = paragraph.closest("[data-tile-content]")!.getBoundingClientRect();
    const popup = card.element().getBoundingClientRect();
    const highlight = range.getBoundingClientRect();
    const trigger = marker.element().getBoundingClientRect();
    expect(popup.left).toBeGreaterThanOrEqual(tile.left);
    expect(popup.right).toBeLessThanOrEqual(tile.right);
    expect(popup.top).toBeGreaterThanOrEqual(tile.top);
    expect(popup.bottom).toBeLessThanOrEqual(tile.bottom);
    if (side === "right") {
      expect(popup.left).toBeGreaterThan(trigger.right);
    } else {
      expect(Math.abs(popup.right - trigger.right)).toBeLessThanOrEqual(2);
      if (side === "bottom") expect(popup.top).toBeGreaterThan(highlight.bottom);
      else expect(popup.bottom).toBeLessThan(highlight.top);
    }
  });
});

it("keeps the draft and its text inside the chat beside another tile", async () => {
  await using viewport = new AsyncDisposableStack();
  const { innerWidth, innerHeight } = window;
  viewport.defer(() => page.viewport(innerWidth, innerHeight));
  await page.viewport(1080, 800);

  function Draft() {
    const source = useRef<HTMLParagraphElement>(null);
    const setDraft = useAtomSet(commentDraftAtom);
    return (
      <div data-tile-content="chat" style={{ position: "fixed", inset: "80px 340px 40px 240px" }}>
        <p ref={source} style={{ position: "absolute", top: 610, left: 24, maxWidth: 290 }}>
          {passage}
        </p>
        <button
          type="button"
          onClick={() => {
            const range = document.createRange();
            range.selectNodeContents(source.current!);
            setDraft({
              threadKey: scopedThreadKey(threadRef),
              anchor: {
                kind: "message",
                messageId,
                text: passage,
                start: 0,
                end: passage.length,
                prefix: "",
                suffix: "",
              },
              source: source.current!,
              range,
            });
          }}
        >
          Write a comment
        </button>
        <CommentComposer threadRef={threadRef} />
      </div>
    );
  }

  await using screen = await render(
    <RegistryProvider>
      <Draft />
    </RegistryProvider>,
    { router: false },
  );
  await screen.getByRole("button", { name: "Write a comment" }).click();
  const draft = page.getByRole("dialog", { name: "New comment" });
  const field = draft.getByRole("textbox", { name: "Comment" });
  await expect.element(field).toHaveFocus();
  await field.fill("Keep this draft");
  const paragraph = screen.container.querySelector("p")!;
  const range = document.createRange();
  range.selectNodeContents(paragraph);
  await vi.waitFor(() => {
    const tile = paragraph.closest("[data-tile-content]")!.getBoundingClientRect();
    const popup = draft.element().getBoundingClientRect();
    expect(popup.x).toBeGreaterThanOrEqual(tile.x);
    expect(popup.right).toBeLessThanOrEqual(tile.right);
    expect(popup.bottom).toBeLessThan(range.getBoundingClientRect().top);
  });
  await expect.element(field).toHaveValue("Keep this draft");
});
