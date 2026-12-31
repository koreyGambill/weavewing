import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  MessageId,
  ThreadId,
  type ThreadWorkspace,
  type TrackedAnswer,
  WS_METHODS,
} from "@weave/contracts";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import {
  answerRpc,
  ENVIRONMENT_ID,
  type FakeDriver,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import { openCommandPalette } from "../../commandPaletteBus";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { ContextSources } from "../../views/ContextSources";
import { restoreViewSurface, viewTileTab } from "../../views/viewTiles.logic";
import { ThreadAnswerReply } from "../answers/ThreadAnswerCard";
import { PhaseDocument } from "../initiative/GoalPhaseList";
import { ThreadReviewsButton } from "../reviews/ThreadReviewsButton";
import { restoreSideArea } from "../ToolSidebar.logic";
import { emptyWorkspace, mountApp } from "../ToolSidebar.testkit";
import { resetLibrarySearchForTests } from "./librarySearchStore";

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const AT = "2026-11-02T10:00:00.000Z";
const thread = threadWithHistory("library-places", 1);
const elsewhere = threadWithHistory("library-places-elsewhere", 1);
const refOf = ({ id }: { readonly id: ThreadId }) => scopeThreadRef(ENVIRONMENT_ID, id);
const BODY = "Warn the driver ten minutes before.";

const todo = {
  id: "todo",
  text: "Read the plan",
  state: "open",
  owner: "you",
  createdAt: AT,
  doneAt: null,
  details: "",
  parentId: null,
  links: [
    { type: "artifact", target: "plan" },
    { type: "ticket", target: "OR-97" },
  ],
} as const;
const answer = {
  n: 1,
  text: "Ten minutes before.",
  more: "artifact:plan",
  answeredAt: AT,
  runId: null,
} satisfies TrackedAnswer;

/** The app on `thread`, which has one document and a to-do that links to it and to a ticket. */
async function mountPlaces(restore?: () => Promise<void>) {
  await using fixtures = new AsyncDisposableStack();
  resetLibrarySearchForTests();
  fixtures.defer(resetLibrarySearchForTests);
  fixtures.use(
    answerRpc(WS_METHODS.librarySearch, () =>
      Effect.succeed({ entries: [], nextCursor: null, reached: null, looking: false }),
    ),
  );
  fixtures.use(
    answerRpc(WS_METHODS.threadWorkspaceGet, (input: { readonly threadId: ThreadId }) =>
      Effect.succeed({
        ...emptyWorkspace,
        threadId: input.threadId,
        items: [todo],
        artifacts: [
          {
            id: "plan",
            title: "The plan",
            format: "markdown",
            versions: [
              {
                version: 1,
                title: "The plan",
                format: "markdown",
                content: BODY,
                createdAt: AT,
                answers: {},
                questions: [],
              },
            ],
          },
        ],
      } satisfies ThreadWorkspace),
    ),
  );
  fixtures.use(
    answerRpc(WS_METHODS.threadListRead, () =>
      Effect.succeed([
        {
          threadId: thread.id,
          threadTitle: thread.title,
          revision: 1,
          summaryNotes: "",
          childPreamble: "",
          items: [todo],
        },
      ]),
    ),
  );
  const { stack, screen, router } = await mountApp([thread, elsewhere], 1280, undefined, restore);
  fixtures.use(stack);
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  return { screen, router, panel, fixtures: fixtures.move() };
}

const kinds = (label: string) => ({ name: `Kinds: ${label}`, exact: true });

it("opens old /view links on the kind they named", async ({ annotate }) => {
  const { panel, router, fixtures } = await mountPlaces();
  await using _app = fixtures;
  // Each link names another kind than the one before, so none passes on what was already shown.
  for (const [viewId, label] of [
    ["artifacts", "Documents"],
    ["links", "Everything"],
    ["related", "Related threads"],
    ["library-everything", "Everything"],
    ["artifacts", "Documents"],
    ["marks", "Everything"],
    ["related", "Related threads"],
    ["ticket", "Everything"],
  ] as const) {
    await annotate(viewId);
    await act(() => router.navigate({ to: "/view/$viewId", params: { viewId } }));
    await expect
      .element(panel.getByRole("button", kinds(label)), { message: viewId })
      .toBeVisible();
    await expect
      .element(panel.getByRole("button", { name: "This thread" }), { message: viewId })
      .toHaveAttribute("aria-pressed", "true");
    await expect.element(panel.getByRole("tab"), { message: viewId }).not.toBeInTheDocument();
  }
});

it("reopens a side panel saved on a retired view on its kind", async () => {
  const { panel, fixtures } = await mountPlaces(async () => {
    const saved = { open: true, view: "related", width: 300, pinned: true, locked: null };
    useToolSidebarStore.setState(
      restoreSideArea({ ...saved, libraryTab: "links:links", libraryView: "links:links" }),
    );
  });
  await using _app = fixtures;
  await expect.element(panel.getByRole("button", kinds("Related threads"))).toBeVisible();
});

it("reopens a saved tile with its kind", async () => {
  const { screen, fixtures } = await mountPlaces();
  await using _app = fixtures;
  const id = "view:artifacts";
  const surface = restoreViewSurface({ id, kind: "view", viewId: "artifacts" })!;
  await act(() =>
    useRightPanelStore
      .getState()
      .openView(refOf(thread), "links", null, "tile-2", viewTileTab(surface)),
  );
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refOf(thread)).surfaces,
  ).toMatchObject([{ id }]);
  const tile = screen.getByRole("region", { name: "Library", exact: true });
  await expect.element(tile.getByRole("button", kinds("Documents"))).toBeVisible();
});

const places: ReadonlyArray<readonly [string, ReactNode, string]> = [
  [
    "a goal's phase",
    <PhaseDocument
      key="phase"
      file={{ name: "Read the plan", artifactId: "plan", thread: refOf(thread) }}
    />,
    "Read the plan",
  ],
  [
    "a tracked answer",
    <ThreadAnswerReply
      key="answer"
      ask={{
        id: "A1",
        state: "answered",
        question: "When?",
        askedInMessageId: MessageId.make("asked"),
        createdAt: AT,
        closedAt: null,
        answers: [answer],
        followUps: [],
      }}
      answer={answer}
      threadRef={refOf(thread)}
      askedMessage={null}
      goTo={[]}
      discussInComposer={false}
      onDiscuss={() => {}}
    />,
    "plan",
  ],
  [
    "a brief's sources",
    <ContextSources key="sources" active threadRef={refOf(thread)} />,
    "The plan",
  ],
];

/** Something outside the panel, as the conversation is. */
const outside = (content: ReactNode) =>
  render(
    <div className="fixed top-24 left-72 z-50 w-96 bg-background" data-testid="outside">
      {content}
    </div>,
  );

it.each(places)(
  "opens the document %s names, over the documents",
  async (_place, content, name) => {
    const { panel, fixtures } = await mountPlaces();
    await using _app = fixtures;
    await using place = await outside(content);
    const sources = place.getByText("Sources", { exact: true });
    if (sources.query()) await sources.click();
    await userEvent.click(place.getByRole("button", { name, exact: true }));
    await expect.element(panel.getByText(BODY)).toBeVisible();
    await userEvent.click(panel.getByRole("button", { name: "Back to results" }));
    await expect.element(panel.getByRole("button", kinds("Documents"))).toBeVisible();
  },
);

it("opens the document a to-do links to", async () => {
  const { panel, fixtures } = await mountPlaces();
  await using _app = fixtures;
  await act(() => useToolSidebarStore.getState().dispatch({ type: "show", view: "checklist" }));
  await userEvent.click(panel.getByRole("button", { name: /^Open artifact: / }).first());
  await expect.element(panel.getByText(BODY)).toBeVisible();
});

it("opens the documents from the Artifacts button and the command palette", async () => {
  const { panel, fixtures } = await mountPlaces();
  await using _app = fixtures;
  await using place = await outside(<ThreadReviewsButton threadRef={refOf(thread)} />);
  await userEvent.click(place.getByRole("button", { name: "Artifacts", exact: true }));
  await expect.element(panel.getByRole("button", kinds("Documents"))).toBeVisible();
  await act(() => useToolSidebarStore.getState().dispatch({ type: "close" }));
  resetLibrarySearchForTests();
  await act(() => openCommandPalette());
  await userEvent.fill(page.getByPlaceholder("Search commands..."), ">open artifacts");
  await page.getByRole("option", { name: /Open documents/ }).click();
  await expect.element(panel.getByRole("button", kinds("Documents"))).toBeVisible();
});

it("opens the tickets from a brief's sources", async () => {
  const { panel, fixtures } = await mountPlaces();
  await using _app = fixtures;
  await using place = await outside(<ContextSources active threadRef={refOf(thread)} />);
  await place.getByText("Sources", { exact: true }).click();
  await userEvent.click(place.getByRole("button", { name: /^OR-97/ }));
  await expect.element(panel.getByRole("button", kinds("Tickets"))).toBeVisible();
  await expect
    .element(panel.getByRole("list", { name: "Results" }).getByText("OR-97"))
    .toBeVisible();
});

it("opens the pull requests from the composer's PRs button", async () => {
  const { screen, panel, fixtures } = await mountPlaces();
  await using _app = fixtures;
  const button = screen
    .getByRole("button", { name: "Pull requests and environments", exact: true })
    .first();
  await expect.element(button).toHaveTextContent("PRs");
  await userEvent.hover(button);
  await expect
    .element(page.getByText("Pull requests and environments", { exact: true }))
    .toBeVisible();
  await userEvent.click(button);
  const quickLook = page.getByRole("region", { name: "Pull requests and environments" });
  await expect.element(quickLook.getByText("PRs", { exact: true }).first()).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Browse pull requests" }));
  await expect.element(panel.getByRole("button", kinds("Pull requests"))).toBeVisible();
});

it("waits for the thread a document is opened for, and keeps what the reader chose after", async () => {
  const { panel, router, fixtures } = await mountPlaces();
  await using _app = fixtures;
  const { useThreadContextSidebarStore } = await import("../../threadContextSidebarStore");
  await act(async () => {
    useThreadContextSidebarStore.getState().show("links", {
      thread: refOf(elsewhere),
      section: "links:artifacts",
      artifactId: "plan",
      arriving: true,
    });
    await router.navigate({ to: `/${ENVIRONMENT_ID}/${elsewhere.id}` });
  });
  await expect.element(panel.getByText(BODY)).toBeVisible();
  await userEvent.click(panel.getByRole("button", { name: "Back to results" }));
  await panel.getByRole("searchbox", { name: "Search the Library" }).fill("plan");
  // Another view and back finds the Library as it was left.
  await act(() => useToolSidebarStore.getState().dispatch({ type: "show", view: "calendar" }));
  await act(() => useToolSidebarStore.getState().dispatch({ type: "show", view: "links" }));
  await expect
    .element(panel.getByRole("searchbox", { name: "Search the Library" }))
    .toHaveValue("plan");
  await expect.element(panel.getByRole("button", kinds("Documents"))).toBeVisible();
});
