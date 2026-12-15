import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  type Decision,
  type DecisionList,
  type EnvironmentId,
  ProjectId,
  ThreadId,
} from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { DecisionTimelineRow } from "./DecisionTimelineRow";

const server = vi.hoisted(() => ({
  list: null as DecisionList | null,
  sent: [] as Array<{ readonly command: string; readonly input: unknown }>,
  denied: new Set<string>(),
}));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: server.list,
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
    permissionAtom: () => Atom.make(!server.denied.has(label)),
  });
  return {
    decisionsList: (() => null) as never,
    decisionsConfirm: command("confirm") as never,
    decisionsCorrect: command("correct") as never,
    decisionsDiscard: command("discard") as never,
    decisionsWithdraw: command("withdraw") as never,
    decisionsAuthor: command("author") as never,
    decisionsRescope: command("rescope") as never,
  };
});

const threadId = ThreadId.make("thread-1");
const threadRef = scopeThreadRef("env-1" as EnvironmentId, threadId);
const now = "2026-12-09T12:00:00.000Z";
const decision = (fields: Partial<Decision> & Pick<Decision, "id" | "text">): Decision => ({
  scope: { kind: "thread" },
  expiry: { kind: "replaced" },
  source: { threadId },
  state: "awaiting",
  createdAt: now,
  updatedAt: now,
  ...fields,
});
const projectScope = {
  kind: "project" as const,
  projectId: ProjectId.make("project-1"),
  label: "app",
};
const scopes = [
  { scope: { kind: "thread" as const }, threadCount: 1 },
  { scope: projectScope, threadCount: 6 },
];

it("shows what an awaiting decision replaces, and warns while it would apply more narrowly", async () => {
  server.list = {
    decisions: [decision({ id: "D-4", text: "Snapshots run weekly.", replaces: "D-2" })],
    scopes,
    replaced: [
      decision({
        id: "D-2",
        text: "Snapshots run nightly.",
        state: "confirmed",
        scope: projectScope,
        source: { threadId: ThreadId.make("thread-elsewhere") },
      }),
    ],
  };
  await using screen = await render(
    <DecisionTimelineRow threadRef={threadRef} decisionId="D-4" />,
    // The card never navigates, so it needs no router.
    { router: false },
  );
  await expect.element(screen.getByText("Replaces")).toBeVisible();
  await expect.element(screen.getByText("D-2 (Project app): Snapshots run nightly.")).toBeVisible();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent(
      "This replaces D-2, which applies to Project app. Confirmed for This thread, it stops D-2 everywhere else.",
    );
  await screen.getByRole("combobox", { name: "Applies to" }).click();
  await page.getByRole("option", { name: /^Project app/ }).click();
  await screen.getByRole("button", { name: /^Widen to/ }).click();
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
});

it("quotes a confirmed decision's condition on its settled line and withdraws it", async () => {
  server.sent.length = 0;
  server.list = {
    decisions: [
      decision({
        id: "D-5",
        text: "Benchmarks run on the shared runner.",
        condition: "while the runner is idle",
        state: "confirmed",
      }),
    ],
    scopes,
    replaced: [],
  };
  await using screen = await render(
    <DecisionTimelineRow threadRef={threadRef} decisionId="D-5" />,
    // The card never navigates, so it needs no router.
    { router: false },
  );
  await expect
    .element(screen.getByRole("blockquote"))
    .toHaveTextContent("Your condition: while the runner is idle");
  await screen.getByRole("button", { name: "Withdraw" }).click();
  await expect.poll(() => server.sent).toEqual([{ command: "withdraw", input: { id: "D-5" } }]);
});

it("confirms with the agent's date after the user picks a preset and then picks it again", async () => {
  server.sent.length = 0;
  const proposed = { kind: "date" as const, at: "2027-03-01T00:00:00.000Z" };
  server.list = {
    decisions: [decision({ id: "D-6", text: "Freeze the API.", expiry: proposed })],
    scopes,
    replaced: [],
  };
  await using screen = await render(
    <DecisionTimelineRow threadRef={threadRef} decisionId="D-6" />,
    // The card never navigates, so it needs no router.
    { router: false },
  );
  const until = screen.getByRole("combobox", { name: "Until" });
  await until.click();
  await page.getByRole("option", { name: "For a week" }).click();
  await until.click();
  await page.getByRole("option", { name: "Keep its end date" }).click();
  await screen.getByRole("button", { name: "Confirm" }).click();
  await expect
    .poll(() => server.sent)
    .toEqual([
      {
        command: "confirm",
        input: { id: "D-6", scope: { kind: "thread" }, expiry: proposed },
      },
    ]);
});

it("confirms through a calendar day the user picks, ending at the next local midnight", async () => {
  server.sent.length = 0;
  server.list = {
    decisions: [decision({ id: "D-8", text: "Use Opus for reviews." })],
    scopes,
    replaced: [],
  };
  await using screen = await render(
    <DecisionTimelineRow threadRef={threadRef} decisionId="D-8" />,
    { router: false },
  );
  await screen.getByRole("combobox", { name: "Until" }).click();
  await page.getByRole("option", { name: "Through a date…" }).click();
  await screen.getByLabelText("Last day").fill("2030-06-12");
  await expect.element(screen.getByText(/^Applies through .*2030 and stops at/)).toBeVisible();
  await expect
    .element(screen.getByText(new RegExp(Intl.DateTimeFormat().resolvedOptions().timeZone)))
    .toBeVisible();
  await screen.getByRole("button", { name: "Confirm" }).click();
  await expect
    .poll(() => server.sent)
    .toEqual([
      {
        command: "confirm",
        input: {
          id: "D-8",
          scope: { kind: "thread" },
          expiry: { kind: "date", at: new Date(2030, 5, 13).toISOString() },
        },
      },
    ]);
});

it("refuses a day already over and accepts today, which runs to tomorrow's local midnight", async () => {
  server.sent.length = 0;
  server.list = {
    decisions: [decision({ id: "D-9", text: "Use Opus until the release." })],
    scopes,
    replaced: [],
  };
  await using screen = await render(
    <DecisionTimelineRow threadRef={threadRef} decisionId="D-9" />,
    { router: false },
  );
  const now = new Date(2030, 5, 12, 15, 0);
  vi.setSystemTime(now);
  using _clock = { [Symbol.dispose]: () => vi.useRealTimers() };
  const day = (offset: number) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  };
  await screen.getByRole("combobox", { name: "Until" }).click();
  await page.getByRole("option", { name: "Through a date…" }).click();
  await screen.getByLabelText("Last day").fill(day(-1));
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Pick today or a later day.");
  await expect.element(screen.getByRole("button", { name: "Confirm" })).toBeDisabled();
  await screen.getByLabelText("Last day").fill(day(0));
  await screen.getByRole("button", { name: "Confirm" }).click();
  await expect
    .poll(() => server.sent)
    .toEqual([
      {
        command: "confirm",
        input: {
          id: "D-9",
          scope: { kind: "thread" },
          expiry: {
            kind: "date",
            at: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).toISOString(),
          },
        },
      },
    ]);
});

it("holds Edit and Save and confirm while a wider scope waits for the user", async () => {
  server.list = {
    decisions: [decision({ id: "D-7", text: "Use pnpm." })],
    scopes,
    replaced: [],
  };
  await using screen = await render(
    <DecisionTimelineRow threadRef={threadRef} decisionId="D-7" />,
    // The card never navigates, so it needs no router.
    { router: false },
  );
  await screen.getByRole("button", { name: "Edit" }).click();
  await screen.getByRole("combobox", { name: "Applies to" }).click();
  await page.getByRole("option", { name: /^Project app/ }).click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Save and confirm" })).toBeDisabled();
  await screen.getByRole("button", { name: "Cancel" }).click();
  await expect.element(screen.getByRole("button", { name: "Edit" })).toBeDisabled();
});

it("corrects the condition with the wording, so a cleared one is not kept", async () => {
  server.sent.length = 0;
  server.list = {
    decisions: [
      decision({
        id: "D-8",
        text: "Move the snapshot suite to nightly.",
        condition: "only if the agent says so",
      }),
    ],
    scopes,
    replaced: [],
  };
  await using screen = await render(
    <DecisionTimelineRow threadRef={threadRef} decisionId="D-8" />,
    // The card never navigates, so it needs no router.
    { router: false },
  );
  await screen.getByRole("button", { name: "Edit" }).click();
  await expect
    .element(screen.getByLabelText("Decision", { exact: true }))
    .toHaveValue("Move the snapshot suite to nightly.");
  await screen.getByLabelText("Condition", { exact: true }).clear();
  await screen.getByRole("button", { name: "Save and confirm" }).click();
  await expect
    .poll(() => server.sent)
    .toEqual([
      {
        command: "correct",
        input: {
          id: "D-8",
          text: "Move the snapshot suite to nightly.",
          scope: { kind: "thread" },
          expiry: { kind: "replaced" },
        },
      },
    ]);
});

it("reopens Edit with the decision's own condition after a cancelled edit", async () => {
  server.list = {
    decisions: [decision({ id: "D-9", text: "Use pnpm.", condition: "only in apps/" })],
    scopes,
    replaced: [],
  };
  await using screen = await render(
    <DecisionTimelineRow threadRef={threadRef} decisionId="D-9" />,
    // The card never navigates, so it needs no router.
    { router: false },
  );
  const field = screen.getByLabelText("Condition", { exact: true });
  await screen.getByRole("button", { name: "Edit" }).click();
  await field.fill("everywhere");
  await screen.getByRole("button", { name: "Cancel" }).click();
  await screen.getByRole("button", { name: "Edit" }).click();
  await expect.element(field).toHaveValue("only in apps/");
});

it("drops invisible characters from the user's own wording and condition before saving", async () => {
  server.sent.length = 0;
  server.list = {
    decisions: [decision({ id: "D-10", text: "Use pnpm." })],
    scopes,
    replaced: [],
  };
  await using screen = await render(
    <DecisionTimelineRow threadRef={threadRef} decisionId="D-10" />,
    // The card never navigates, so it needs no router.
    { router: false },
  );
  await screen.getByRole("button", { name: "Edit" }).click();
  await screen.getByLabelText("Decision", { exact: true }).fill("Use\u200b pnpm\u00ad here.");
  await screen.getByLabelText("Condition", { exact: true }).fill("\u{1F468}\u200d\u{1F4BB} only");
  await screen.getByRole("button", { name: "Save and confirm" }).click();
  await expect
    .poll(() => server.sent)
    .toEqual([
      {
        command: "correct",
        input: {
          id: "D-10",
          text: "Use pnpm here.",
          condition: "\u{1F468}\u{1F4BB} only",
          scope: { kind: "thread" },
          expiry: { kind: "replaced" },
        },
      },
    ]);
});

it("edits a confirmed decision from its card, sending the version the user opened", async () => {
  server.sent.length = 0;
  server.denied.clear();
  const confirmed = decision({
    id: "D-11",
    text: "Use pnpm.",
    condition: "only in apps/",
    state: "confirmed",
  });
  server.list = { decisions: [confirmed], scopes, replaced: [] };
  await using screen = await render(
    <DecisionTimelineRow threadRef={threadRef} decisionId="D-11" />,
    { router: false },
  );
  await screen.getByRole("button", { name: "Edit D-11" }).click();
  await screen.getByLabelText("Decision", { exact: true }).fill("Use pnpm everywhere.");
  await screen.getByRole("button", { name: "Save edit" }).click();
  await expect
    .poll(() => server.sent)
    .toEqual([
      {
        command: "correct",
        input: {
          id: "D-11",
          text: "Use pnpm everywhere.",
          condition: "only in apps/",
          confirmed: { threadId, updatedAt: confirmed.updatedAt },
        },
      },
    ]);
});

it("offers Edit on a confirmed card only with the correct permission", async () => {
  server.denied = new Set(["correct"]);
  server.list = {
    decisions: [decision({ id: "D-12", text: "Use pnpm.", state: "confirmed" })],
    scopes,
    replaced: [],
  };
  await using screen = await render(
    <DecisionTimelineRow threadRef={threadRef} decisionId="D-12" />,
    { router: false },
  );
  await expect.element(screen.getByRole("button", { name: "Withdraw" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Edit D-12" })).not.toBeInTheDocument();
  server.denied.clear();
});

it("keeps the card on the current version after repeated edits, so it can be edited and withdrawn again", async () => {
  server.sent.length = 0;
  server.denied.clear();
  const later = "2026-12-10T09:00:00.000Z";
  server.list = {
    decisions: [
      decision({ id: "D-13", text: "Use npm.", state: "replaced", replacedBy: "D-14" }),
      decision({
        id: "D-14",
        text: "Use pnpm.",
        state: "replaced",
        replaces: "D-13",
        replacedBy: "D-15",
      }),
      decision({
        id: "D-15",
        text: "Use pnpm everywhere.",
        state: "confirmed",
        replaces: "D-14",
        updatedAt: later,
      }),
    ],
    scopes,
    replaced: [],
  };
  await using screen = await render(
    <DecisionTimelineRow threadRef={threadRef} decisionId="D-13" />,
    { router: false },
  );
  await expect.element(screen.getByText("Use pnpm everywhere.")).toBeVisible();
  await expect.element(screen.getByText(/Current version of D-13/)).toBeVisible();
  await screen.getByRole("button", { name: "Edit D-15" }).click();
  await screen.getByLabelText("Decision", { exact: true }).fill("Use pnpm in every repo.");
  await screen.getByRole("button", { name: "Save edit" }).click();
  await expect
    .poll(() => server.sent)
    .toEqual([
      {
        command: "correct",
        input: {
          id: "D-15",
          text: "Use pnpm in every repo.",
          confirmed: { threadId, updatedAt: later },
        },
      },
    ]);
  await screen.getByRole("button", { name: "Withdraw" }).click();
  await expect
    .poll(() => server.sent.at(-1))
    .toEqual({ command: "withdraw", input: { id: "D-15" } });
});
