import { CommandId, EnvironmentId, MessageId, ThreadId } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { offlineOutbox } from "../../state/offlineOutbox";
import { ToastProvider } from "../ui/toast";
import { startStrandedMessageToasts } from "./strandedMessageToasts";

const wsl = EnvironmentId.make("environment-wsl");
const reinstalled = EnvironmentId.make("environment-reinstalled");
const machines = (...ids: ReadonlyArray<EnvironmentId>) => ({
  entries: new Map(ids.map((id) => [id, { target: { label: "WSL (Ubuntu)" } }])),
});

/** A message written for a machine that then leaves the list. */
async function strand(stack: AsyncDisposableStack, name: string) {
  const catalog = Atom.make(machines(wsl)).pipe(Atom.keepAlive);
  stack.use(
    vi.spyOn(environmentCatalog, "catalogValueAtom", "get").mockReturnValue(catalog as never),
  );
  stack.use(await render(<ToastProvider>{null}</ToastProvider>));
  stack.defer(startStrandedMessageToasts());
  const commandId = CommandId.make(`command-${name}`);
  stack.defer(() => offlineOutbox.cancel(commandId));
  offlineOutbox.enqueue({
    environmentId: wsl,
    serverId: wsl,
    input: {
      commandId,
      threadId: ThreadId.make(`thread-${name}`),
      message: {
        messageId: MessageId.make(`message-${name}`),
        origin: { kind: "user" },
        role: "user",
        text: "Written early",
        attachments: [],
      },
      runtimeMode: "full-access",
      interactionMode: "default",
      dispatchMode: "queue",
    },
  });
  const setMachines = (...ids: ReadonlyArray<EnvironmentId>) =>
    appAtomRegistry.set(catalog, machines(...ids));
  setMachines();
  return setMachines;
}

const waiting = page.getByText("A message for WSL (Ubuntu) is still waiting");
const button = (name: string) => page.getByRole("button", { name });

it("keeps a waiting message in reach until its own machine is back", async () => {
  await using stack = new AsyncDisposableStack();
  const setMachines = await strand(stack, "back");
  await expect.element(waiting).toBeVisible();
  await expect.element(page.getByText("Written early")).toBeVisible();

  await expect.element(button("Dismiss notification")).not.toBeInTheDocument();
  button("Copy text").element().focus();
  await userEvent.keyboard("{Escape}");
  await expect.element(waiting).toBeVisible();

  // Another installation in its place neither takes the message nor hides that it waits.
  setMachines(reinstalled);
  await expect.element(waiting).toBeVisible();
  expect(offlineOutbox.getSnapshot()).toMatchObject([{ environmentId: wsl, status: "queued" }]);

  setMachines(reinstalled, wsl);
  await expect.element(waiting).not.toBeInTheDocument();
});

it("copies a waiting message, says when it cannot, and cancels it", async () => {
  await using stack = new AsyncDisposableStack();
  await strand(stack, "copy");
  const write = stack.use(vi.spyOn(navigator.clipboard, "writeText"));
  write.mockRejectedValueOnce(new Error("Not allowed"));
  await button("Copy text").click();
  await expect.element(page.getByText("Could not copy the message")).toBeVisible();

  write.mockResolvedValueOnce(undefined);
  await button("Copy text").click();
  await expect.element(button("Copied")).toBeVisible();
  expect(write).toHaveBeenLastCalledWith("Written early");

  await button("Cancel message").click();
  await expect.element(waiting).not.toBeInTheDocument();
  expect(offlineOutbox.getSnapshot()).toEqual([]);
});

it.each([
  [
    "unconfirmed",
    "disconnected",
    "A message for WSL (Ubuntu) may not have arrived",
    "Stop retrying",
  ],
  [
    "refused",
    { error: "The thread is archived." },
    "A message for WSL (Ubuntu) was not sent",
    "Discard message",
  ],
] as const)(
  "does not promise that an %s message still goes out",
  async (name, result, title, cancel) => {
    await using stack = new AsyncDisposableStack();
    await strand(stack, name);
    await expect.element(waiting).toBeVisible();
    await offlineOutbox.reconnect(wsl, wsl, 1, async () => result);
    await expect.element(page.getByText(title)).toBeVisible();
    await expect.element(page.getByText(/It goes out only if/)).not.toBeInTheDocument();
    await button(cancel).click();
    await expect.element(page.getByText(title)).not.toBeInTheDocument();
  },
);
