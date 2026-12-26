import "~/index.css";

import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { EnvironmentId, ThreadId } from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";

const asked = vi.hoisted(() => ({
  inputs: [] as Array<{ threadIds: ReadonlyArray<string>; text: string; requestId: string }>,
  answers: [] as Array<{ sentThreadIds: Array<string>; failedThreadIds: Array<string> }>,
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
  useThreadShell: (() => ({ title: "Release lead" })) as never,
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
