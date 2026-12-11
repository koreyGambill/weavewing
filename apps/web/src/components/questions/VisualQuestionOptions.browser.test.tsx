import { scopeThreadRef } from "@weave/client-runtime/environment";
import { type EnvironmentId, type ThreadQuestion, ThreadId } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { ThreadQuestionCard } from "./ThreadQuestionCard";

const writes = vi.hoisted(() => ({ sent: [] as unknown[] }));
vi.mock(import("../../state/use-atom-command"), async () => {
  const command = async ({ input }: { input: unknown }) => {
    writes.sent.push(input);
    return { _tag: "Success", value: { revision: 1, questions: [] } };
  };
  return { useAtomCommand: (() => command) as never };
});
vi.mock(import("../../state/threadQuestions"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const actual = await original();
  return {
    ...actual,
    threadQuestionDraft: {
      ...actual.threadQuestionDraft,
      permissionAtom: () => Atom.make(true),
    } as never,
  };
});
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQueryRefresh: () => ({ refresh: () => {}, isPending: () => false }),
}));
// The frame loads its page from the environment; the test reads which page it was given.
vi.mock(import("../chat/HtmlRenderFrame"), () => ({
  HtmlRenderFrame: (
    props: Parameters<typeof import("../chat/HtmlRenderFrame").HtmlRenderFrame>[0],
  ) => (
    <div
      data-testid="mock-frame"
      data-attachment={props.htmlRender.attachmentId}
      data-fullscreen-button={String(props.showFullscreenButton ?? true)}
      className="h-24"
    />
  ),
}));

const threadRef = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-1"));

const visual: ThreadQuestion = {
  id: "Q92",
  prompt: "What does one bar show?",
  options: [
    { id: "tightest", label: "Tightest limit", description: "One bar per provider." },
    { id: "pair", label: "Session and week", description: "Two thin bars per provider." },
    { id: "rows", label: "Rows", description: "Grows taller, not wider." },
  ],
  recommendedOptionIds: ["tightest"],
  multiSelect: false,
  state: "open",
  createdAt: "2026-12-11T07:00:00.000Z",
  closedAt: null,
  answer: null,
  answeredBy: null,
  replacedBy: null,
  visual: {
    options: [
      {
        optionId: "tightest",
        cost: "Hides the weekly limit.",
        why: "Reads at a glance.",
        mockAttachmentId: "thread-1-tightest-html",
      },
      { optionId: "pair", mockAttachmentId: "thread-1-pair-html" },
      { optionId: "rows", mockAttachmentId: "thread-1-rows-html" },
    ],
  },
};

const chosen = () =>
  writes.sent.flatMap((input) => {
    const answers = (input as { answers?: Record<string, { chosenOptionIds: string[] }> }).answers;
    return answers?.Q92 ? [answers.Q92.chosenOptionIds] : [];
  });

it("shows a visual question's options as tiles that a click anywhere picks, with reasons folded", async () => {
  writes.sent.length = 0;
  // router: false because the card never navigates.
  await using screen = await render(
    <ThreadQuestionCard question={visual} threadRef={threadRef} />,
    { router: false },
  );
  const tiles = screen.getByRole("radiogroup", { name: visual.prompt });
  expect(tiles.getByRole("radio").elements()).toHaveLength(3);
  const tightest = tiles.getByRole("radio", { name: "Tightest limit" });
  await expect.element(tightest.getByText("Recommended")).toBeVisible();
  await expect.element(tightest.getByText("One bar per provider.")).toBeVisible();
  await expect.element(tightest).not.toBeChecked();
  await expect
    .element(screen.getByTestId("mock-frame").first())
    .toHaveAttribute("data-attachment", "thread-1-tightest-html");
  await expect
    .element(screen.getByTestId("mock-frame").first())
    .toHaveAttribute("data-fullscreen-button", "false");

  // The picture is click-through, so a click on it picks the tile.
  const rows = tiles.getByRole("radio", { name: "Rows" });
  // The card's question never takes the saved draft here, so the pick shows as the write.
  await userEvent.click(rows, { position: { x: 24, y: 24 } });
  await vi.waitFor(() => expect(chosen().at(-1)).toEqual(["rows"]));
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

  await expect.element(screen.getByText("Cost: Hides the weekly limit.")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Cost and reasoning" }));
  await expect.element(screen.getByText("Cost: Hides the weekly limit.")).toBeVisible();
  await expect.element(screen.getByText("Why: Reads at a glance.")).toBeVisible();
  await expect.element(screen.getByRole("textbox", { name: "Note for Q92" })).toBeVisible();
});

it("expands a tile's mock and steps through the options, picking one with Select this", async () => {
  writes.sent.length = 0;
  // A desktop window, wide enough for the dialog to show the mock larger than its tile.
  await page.viewport(1280, 900);
  await using screen = await render(
    <ThreadQuestionCard question={visual} threadRef={threadRef} />,
    { router: false },
  );
  await userEvent.click(screen.getByRole("button", { name: "Expand Session and week" }));
  // The dialog renders in a portal, outside the card's container.
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByRole("heading", { name: /Session and week/ })).toBeVisible();
  await expect
    .element(dialog.getByTestId("mock-frame"))
    .toHaveAttribute("data-attachment", "thread-1-pair-html");
  await expect.element(dialog.getByText(/Q92 · Option 2 of 3/)).toBeVisible();
  // A small mock shows larger than its tile picture, and no taller than most of the screen.
  await vi.waitFor(() => {
    const height = dialog.getByTestId("expanded-mock").element().getBoundingClientRect().height;
    expect(height).toBeGreaterThan(2 * 96);
    expect(height).toBeLessThanOrEqual(window.innerHeight * 0.65 + 2);
  });

  await userEvent.keyboard("{ArrowRight}");
  await expect.element(dialog.getByRole("heading", { name: /Rows/ })).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Next option" })).toBeDisabled();
  await userEvent.click(dialog.getByRole("button", { name: "Previous option" }));
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(dialog.getByRole("heading", { name: /Tightest limit/ })).toBeVisible();
  await expect.element(dialog.getByText("Recommended")).toBeVisible();
  await expect.element(dialog.getByText("Hides the weekly limit.")).toBeVisible();
  await expect.element(dialog.getByText("Reads at a glance.")).toBeVisible();

  await userEvent.click(dialog.getByRole("button", { name: "Select this" }));
  await vi.waitFor(() => expect(chosen().at(-1)).toEqual(["tightest"]));
});
