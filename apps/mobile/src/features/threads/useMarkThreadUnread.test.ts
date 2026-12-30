import { EnvironmentId, ThreadId } from "@weave/contracts";
import * as Cause from "effect/Cause";
import { expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({ markUnread: vi.fn(), alert: vi.fn() }));
vi.mock("../../components/ui/Dialog", () => ({ alert: harness.alert }));
vi.mock("../../state/threads", () => ({ threadEnvironment: { markUnread: "markUnread" } }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => harness.markUnread }));

import { useMarkThreadUnread } from "./useMarkThreadUnread";

it("says when a thread could not be marked unread", async () => {
  const ref = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
  harness.markUnread.mockResolvedValueOnce({ _tag: "Success" });
  await useMarkThreadUnread()(ref);
  expect(harness.markUnread).toHaveBeenCalledWith({
    environmentId: "env",
    input: { threadId: "thread" },
  });
  expect(harness.alert).not.toHaveBeenCalled();
  harness.markUnread.mockResolvedValueOnce({
    _tag: "Failure",
    cause: Cause.fail(new Error("The connection was lost.")),
  });
  await useMarkThreadUnread()(ref);
  expect(harness.alert).toHaveBeenCalledWith(
    "Could not mark the thread unread",
    "The connection was lost.",
  );
});
