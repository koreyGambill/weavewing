import { CommandId, EnvironmentId, MessageId, ThreadId } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { offlineOutbox } from "../../state/offlineOutbox";
import { toastManager } from "../ui/toast";
import { startStrandedMessageToasts } from "./strandedMessageToasts";

const wsl = EnvironmentId.make("environment-wsl");
const reinstalled = EnvironmentId.make("environment-reinstalled");

const machines = (...ids: ReadonlyArray<EnvironmentId>) => ({
  entries: new Map(ids.map((id) => [id, { target: { label: "WSL (Ubuntu)" } }])),
});

it("tells of a waiting message for as long as its own machine is gone", () => {
  const catalog = Atom.make(machines(wsl)).pipe(Atom.keepAlive);
  using _catalog = vi
    .spyOn(environmentCatalog, "catalogValueAtom", "get")
    .mockReturnValue(catalog as never);
  using add = vi.spyOn(toastManager, "add").mockReturnValue("notice");
  using close = vi.spyOn(toastManager, "close").mockReturnValue(undefined);
  const stop = startStrandedMessageToasts();
  const commandId = CommandId.make("command-early");
  try {
    offlineOutbox.enqueue({
      environmentId: wsl,
      serverId: wsl,
      input: {
        commandId,
        threadId: ThreadId.make("thread-early"),
        message: {
          messageId: MessageId.make("message-early"),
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
    expect(add).not.toHaveBeenCalled();

    appAtomRegistry.set(catalog, machines());
    expect(add).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        title: "A message for WSL (Ubuntu) is still waiting",
        description: expect.stringContaining("“Written early”"),
        timeout: 0,
      }),
    );

    // Another installation in its place neither takes the message nor hides that it waits.
    appAtomRegistry.set(catalog, machines(reinstalled));
    expect(add).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
    expect(offlineOutbox.getSnapshot()).toMatchObject([{ environmentId: wsl, status: "queued" }]);

    appAtomRegistry.set(catalog, machines(reinstalled, wsl));
    expect(close).toHaveBeenCalledExactlyOnceWith("notice");
  } finally {
    offlineOutbox.cancel(commandId);
    stop();
  }
});
