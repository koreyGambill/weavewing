import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  type Decision,
  type DecisionOverview,
  type EnvironmentId,
  ProjectId,
  ThreadId,
} from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { DecisionsView } from "./DecisionsView";

const server = vi.hoisted(() => ({
  overview: null as DecisionOverview | null,
  canWrite: true,
  sent: [] as Array<{ readonly command: string; readonly input: unknown }>,
}));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: server.overview,
    error: null,
    refresh: () => {},
  })) as never,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: ((command: { readonly label: string }) =>
    async ({ input }: { input: unknown }) => {
      server.sent.push({ command: command.label, input });
      return { _tag: "Success", value: undefined };
    }) as never,
}));
vi.mock(import("./decisionState"), async () => {
  const { Atom } = await import("effect/reactivity");
  const command = (label: string) => ({
    label,
    permissionAtom: () => Atom.make(server.canWrite),
  });
  return {
    decisionsList: (() => null) as never,
    decisionsConfirm: command("confirm") as never,
    decisionsCorrect: command("correct") as never,
    decisionsDiscard: command("discard") as never,
    decisionsWithdraw: command("withdraw") as never,
    decisionsRestore: command("restore") as never,
    decisionsOverview: (() => null) as never,
  };
});

const threadId = ThreadId.make("thread-here");
const archivedThread = ThreadId.make("thread-archived");
const threadRef = scopeThreadRef("env-1" as EnvironmentId, threadId);
const project = {
  kind: "project" as const,
  projectId: ProjectId.make("project-1"),
  label: "Checkout service",
};
const decision = (fields: Partial<Decision> & Pick<Decision, "id" | "text">): Decision => ({
  scope: { kind: "thread" },
  expiry: { kind: "replaced" },
  source: { threadId },
  state: "confirmed",
  createdAt: "2026-12-09T12:00:00.000Z",
  updatedAt: "2026-12-09T12:00:00.000Z",
  ...fields,
});

const d23 = decision({ id: "D-23", text: "Keep the old retry path behind a flag." });
const d12 = decision({
  id: "D-12",
  text: "Integration tests call the payment provider's sandbox, never the live API.",
  scope: project,
  source: { threadId: archivedThread },
  condition: "Unless I say a release needs a live smoke test.",
  createdAt: "2026-12-01T09:31:00.000Z",
});
const d22 = decision({
  id: "D-22",
  text: "Skip the flaky refund test on CI.",
  state: "withdrawn",
  createdAt: "2026-12-08T17:02:00.000Z",
});
const d24 = decision({ id: "D-24", text: "Ship behind a dark launch.", state: "awaiting" });

const fullOverview = (): DecisionOverview => ({
  inForce: [d12, d23],
  history: [d24, d23, d22, d12],
  scopes: [
    { scope: { kind: "thread" }, threadCount: 1 },
    { scope: project, threadCount: 7 },
    { scope: { kind: "everywhere" }, threadCount: 23 },
  ],
  sources: [{ threadId: archivedThread, title: "Refund webhook cleanup", archived: true }],
  newThread: {
    text: "<weave_decisions>\n- D-12 (applies to this project, until replaced): Integration tests call the sandbox.\n</weave_decisions>",
    bytes: 715,
    maxBytes: 2_000,
    estimatedTokens: 179,
    shown: ["D-12"],
  },
});

const emptyOverview = (): DecisionOverview => ({
  ...fullOverview(),
  inForce: [],
  history: [],
  sources: [],
  newThread: { text: "", bytes: 0, maxBytes: 2_000, estimatedTokens: 0, shown: [] },
});

function setup(overview: DecisionOverview, canWrite = true) {
  server.overview = overview;
  server.canWrite = canWrite;
  server.sent = [];
}

const view = () => (
  <div className="w-[640px]">
    <DecisionsView threadRef={threadRef} />
  </div>
);

it("groups In force by reach and names an archived source thread", async () => {
  setup(fullOverview());
  await using _screen = await render(view());

  const thread = page.getByRole("region", { name: "This thread" });
  const projectGroup = page.getByRole("region", { name: "Project Checkout service" });
  await expect.element(thread.getByText("only here")).toBeVisible();
  await expect.element(thread.getByText("Keep the old retry path behind a flag.")).toBeVisible();
  await expect.element(projectGroup.getByText("reaches 7 threads")).toBeVisible();
  await expect
    .element(projectGroup.getByRole("link", { name: "Refund webhook cleanup" }))
    .toBeVisible();
  await expect.element(projectGroup.getByText("(archived)", { exact: false })).toBeVisible();
  await expect.element(page.getByText("2 decisions apply", { exact: false })).toBeVisible();
  await expect.element(page.getByText("1 awaiting you", { exact: false })).toBeVisible();
});

it("withdraws in one click, collapses the row to one line with Undo, expands it, and undoes", async () => {
  setup(fullOverview());
  await using _screen = await render(view());

  const projectGroup = page.getByRole("region", { name: "Project Checkout service" });
  await projectGroup.getByRole("button", { name: "Withdraw" }).click();
  expect(server.sent).toEqual([{ command: "withdraw", input: { id: "D-12" } }]);

  const row = page.getByRole("listitem", { name: "D-12, withdrawn" });
  await expect.element(row.getByRole("button", { name: "Undo" })).toBeVisible();
  await expect
    .element(row.getByText("Withdrawn just now", { exact: false }))
    .not.toBeInTheDocument();
  await expect.element(page.getByText("1 decision applies", { exact: false })).toBeVisible();

  await row.getByRole("button", { name: "Expand D-12" }).click();
  await expect
    .element(
      row.getByText("The 7 threads it reached drop it from their next turn.", { exact: false }),
    )
    .toBeVisible();
  await expect
    .element(row.getByText("Unless I say a release needs a live smoke test.", { exact: false }))
    .toBeVisible();
  await row.getByRole("button", { name: "Collapse D-12" }).click();
  await expect
    .element(row.getByText("Withdrawn just now", { exact: false }))
    .not.toBeInTheDocument();

  await row.getByRole("button", { name: "Undo" }).click();
  expect(server.sent.at(-1)).toEqual({ command: "restore", input: { id: "D-12" } });
  await expect
    .element(page.getByRole("listitem", { name: "D-12, withdrawn" }))
    .not.toBeInTheDocument();
  await expect.element(projectGroup.getByRole("button", { name: "Withdraw" })).toBeEnabled();
});

it("shows a read-only connection its decisions with Withdraw disabled", async () => {
  setup(fullOverview(), false);
  await using _screen = await render(view());

  const withdraw = page.getByRole("button", { name: "Withdraw" });
  await expect.element(withdraw.first()).toBeDisabled();
  await expect.element(withdraw.nth(1)).toBeDisabled();
  await userEvent.hover(withdraw.first().element().parentElement!);
  await expect.element(page.getByText("This connection can’t change decisions.")).toBeVisible();
  expect(server.sent).toEqual([]);
});

it("lists History newest first, muting what is no longer in force", async () => {
  setup(fullOverview());
  await using _screen = await render(view());

  await page.getByRole("tab", { name: /History/ }).click();
  const rows = page.getByRole("listitem");
  await expect.element(rows.first()).toHaveAccessibleName("D-24, Awaiting you");
  expect(rows.elements().map((row) => row.getAttribute("aria-label"))).toEqual([
    "D-24, Awaiting you",
    "D-23, In force",
    "D-22, Withdrawn",
    "D-12, In force",
  ]);
  await expect.element(rows.nth(2)).toHaveClass(/text-muted-foreground/);
  await expect.element(rows.nth(1)).not.toHaveClass(/text-muted-foreground/);
});

it("previews a new thread's exact text with its size against the cap and what it leaves out", async () => {
  setup(fullOverview());
  await using _screen = await render(view());

  await page.getByRole("tab", { name: /New thread/ }).click();
  await expect.element(page.getByText("A new thread in Checkout service")).toBeVisible();
  await expect.element(page.getByText("715 of 2,000 bytes")).toBeVisible();
  await expect.element(page.getByText("about 179 tokens", { exact: false })).toBeVisible();
  await expect
    .element(page.getByRole("meter", { name: "Size against the cap" }))
    .toHaveAttribute("aria-valuenow", "715");
  const received = page.getByRole("region", { name: "What a new thread receives" });
  await expect.element(received).toBeVisible();
  expect(received.element().querySelector("pre")?.textContent).toBe(fullOverview().newThread.text);
  const leftOut = page.getByRole("region", { name: "Left out" });
  await expect
    .element(leftOut.getByText("apply to this thread only.", { exact: false }))
    .toBeVisible();
  await expect.element(leftOut.getByText("D-24")).toBeVisible();
});

it("says plainly when there is nothing in each view", async () => {
  setup(emptyOverview());
  await using _screen = await render(view());

  await expect
    .element(page.getByText("No decisions apply to this thread yet.", { exact: false }))
    .toBeVisible();
  await page.getByRole("tab", { name: /History/ }).click();
  await expect.element(page.getByText("No decisions yet.", { exact: false })).toBeVisible();
  await page.getByRole("tab", { name: /New thread/ }).click();
  await expect
    .element(
      page.getByText("A new thread in Checkout service starts with no decisions.", {
        exact: false,
      }),
    )
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Copy what a new thread receives" }))
    .toBeDisabled();
});
