import {
  CommentId,
  EnvironmentId,
  ThreadId,
  type DiffCommentAnchor,
  type ScopedThreadRef,
} from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../../test/render";

vi.mock("~/state/comments", () => ({
  useCommentCommand: () => async () => {},
  useThreadComments: () => undefined,
}));

import { CommentCard } from "./CommentCard";

const threadRef: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread-1"),
};
const read: DiffCommentAnchor = {
  kind: "diff",
  target: { type: "workspace", scope: "workspace" },
  path: "src/a.ts",
  side: "new",
  start: 2,
  end: 2,
  lines: "return parts;",
  before: "",
  after: "",
};

function card(anchor: DiffCommentAnchor) {
  return (
    <CommentCard
      view={{
        comment: {
          id: CommentId.make("C1"),
          threadId: threadRef.threadId,
          anchor,
          state: "open",
          check: { state: "off", forkThreadId: null, updatedAt: "2026-12-16T00:00:00.000Z" },
          note: null,
          revisedAt: null,
          createdAt: "2026-12-16T00:00:00.000Z",
          updatedAt: "2026-12-16T00:00:00.000Z",
        },
        number: 1,
        exchanges: [],
      }}
      threadRef={threadRef}
      canOperate
      detached
      updated={false}
      position={null}
      onStep={() => {}}
      onClose={() => {}}
      onPopOut={() => {}}
    />
  );
}

it("shows outdated lines an agent supplied as its quote, not as code that changed", async () => {
  await using screen = await render(card({ ...read, linesFrom: "agent" }));
  await expect
    .element(screen.getByText("Outdated: the agent's quote does not match src/a.ts"))
    .toBeVisible();
});

it("shows outdated lines read from the file as lines that changed", async () => {
  await using screen = await render(card(read));
  await expect.element(screen.getByText("Outdated: these lines changed in src/a.ts")).toBeVisible();
});
