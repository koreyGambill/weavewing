import "~/index.css";

import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { EnvironmentId, ThreadId } from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../test/render";

const asked = vi.hoisted(() => ({
  inputs: [] as Array<{ threadIds: ReadonlyArray<string>; text: string; requestId: string }>,
  answers: [] as Array<{ sentThreadIds: Array<string>; failedThreadIds: Array<string> }>,
  collector: { title: "Release lead", archivedAt: null } as object | null,
}));

vi.mock(import("../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() =>
    async ({ input }: { input: (typeof asked.inputs)[number] }) => {
      asked.inputs.push(input);
      return AsyncResult.success(asked.answers.shift());
    }) as never,
}));
vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  useThreadShells: (() => []) as never,
  useThreadShell: (() => asked.collector) as never,
}));
vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: (() => true) as never,
}));

import { AskThreadsDialogHost, openAskThreads } from "./AskThreadsDialog";

const environmentId = EnvironmentId.make("environment-1");
const thread = (id: string, title: string) =>
  ({
    id: ThreadId.make(id),
    environmentId,
    title,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    latestRun: null,
    runtime: null,
  }) as unknown as EnvironmentThreadShell;

it("a second try keeps the text and goes only to the threads that were missed", async () => {
  asked.answers.push(
    { sentThreadIds: ["login"], failedThreadIds: ["prices"] },
    { sentThreadIds: ["prices"], failedThreadIds: [] },
  );
  await using screen = await render(<AskThreadsDialogHost />);
  await act(() =>
    openAskThreads({
      collector: { environmentId, threadId: ThreadId.make("lead") },
      threads: [thread("login", "Fix the login form"), thread("prices", "Update the price list")],
      picked: true,
    }),
  );

  await screen.getByRole("textbox", { name: "Message" }).fill("Are you ready?");
  await screen.getByRole("button", { name: "Send to 2 threads" }).click();

  await expect.element(screen.getByText("Fix the login form")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("textbox", { name: "Message" }))
    .toHaveValue("Are you ready?");
  await screen.getByRole("button", { name: "Send to 1 thread" }).click();
  await expect.element(screen.getByText("Message several threads")).not.toBeInTheDocument();

  expect(asked.inputs.map(({ threadIds }) => threadIds)).toEqual([["login", "prices"], ["prices"]]);
  expect(new Set(asked.inputs.map(({ requestId }) => requestId)).size).toBe(1);
});

it("keeps the reason in view when too many threads are selected on a narrow screen", async () => {
  await page.viewport(390, 844);
  await using screen = await render(<AskThreadsDialogHost />);
  await act(() =>
    openAskThreads({
      collector: { environmentId, threadId: ThreadId.make("lead") },
      threads: Array.from({ length: 24 }, (_, index) => thread(`t${index}`, `Thread ${index}`)),
      picked: true,
    }),
  );
  await expect
    .element(screen.getByText("Choose at most 20 threads. You have 24."))
    .toBeInViewport({ ratio: 1 });
  await expect.element(screen.getByRole("button", { name: "Send to 24 threads" })).toBeDisabled();
  await screen.getByRole("button", { name: "Cancel" }).click();
});

it("names the thread the replies wait for when it is archived meanwhile", async () => {
  asked.answers.push({ sentThreadIds: ["login"], failedThreadIds: ["prices"] });
  await using screen = await render(<AskThreadsDialogHost />);
  await act(() =>
    openAskThreads({
      collector: { environmentId, threadId: ThreadId.make("lead") },
      threads: [thread("login", "Fix the login form"), thread("prices", "Update the price list")],
      picked: true,
    }),
  );
  await expect
    .element(screen.getByText('Replies are collected in "Release lead".'))
    .toBeInTheDocument();
  await screen.getByRole("textbox", { name: "Message" }).fill("Are you ready?");

  asked.collector = null;
  await screen.getByRole("button", { name: "Send to 2 threads" }).click();

  await expect.element(screen.getByText(/^"Release lead" is archived or deleted/)).toBeVisible();
  await expect.element(screen.getByText(/already sent arrive there/)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Send to 1 thread" })).toBeDisabled();
});

it("says at once that an image cannot be sent and keeps the text", async () => {
  await using screen = await render(<AskThreadsDialogHost />);
  await act(() =>
    openAskThreads({
      collector: { environmentId, threadId: ThreadId.make("lead") },
      threads: [thread("login", "Fix the login form")],
      picked: true,
    }),
  );
  const box = screen.getByRole("textbox", { name: "Message" });
  await box.fill("Does this look right?");
  const refusal = screen.getByText(/^Only text can be sent to several threads/);
  const withImage = () => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["x"], "screen.png", { type: "image/png" }));
    return transfer;
  };

  await act(() =>
    box
      .element()
      .dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData: withImage() })),
  );
  await expect.element(refusal).toBeVisible();
  await expect.element(box).toHaveValue("Does this look right?");

  await box.fill("Does the form look right?");
  await expect.element(refusal).not.toBeInTheDocument();

  const drop = new DragEvent("drop", {
    bubbles: true,
    cancelable: true,
    dataTransfer: withImage(),
  });
  await act(() => screen.getByText("Fix the login form").element().dispatchEvent(drop));
  expect(drop.defaultPrevented).toBe(true);
  await expect.element(refusal).toBeVisible();
  await expect.element(box).toHaveValue("Does the form look right?");
  await screen.getByRole("button", { name: "Cancel" }).click();
});
