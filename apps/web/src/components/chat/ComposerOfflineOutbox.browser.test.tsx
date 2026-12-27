import type { OfflineOutboxEntry } from "@weave/client-runtime/state/threads";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { ComposerFooterPrimaryActions } from "./ComposerFooterControls";
import { offlineOutboxBannerItem } from "./ComposerOfflineOutbox";

it("lets the offline send button submit an existing thread and blocks resume", async () => {
  const submit = vi.fn();
  const props = {
    compact: false,
    canOperateThread: true,
    isPreparingWorktree: false,
    pendingAction: null,
    isRunning: false,
    canInterrupt: false,
    runId: null,
    followUpBehavior: "queue" as const,
    canSteer: false,
    alternateShortcutLabel: null,
    isSendBusy: false,
    sendDisabledReason: null,
    isEnvironmentUnavailable: true,
    canQueueOffline: true,
    hasSendableContent: true,
    canResume: false,
    isEditingQueuedMessage: false,
    onSubmitMessage: submit,
    onResume: vi.fn(),
    onPreviousPendingQuestion: vi.fn(),
    onInterrupt: vi.fn(),
  };
  await using screen = await render(<ComposerFooterPrimaryActions {...props} />);
  await screen.getByRole("button", { name: "Queue until reconnected" }).click();
  expect(submit).toHaveBeenCalledTimes(1);
  await screen.rerender(
    <ComposerFooterPrimaryActions {...props} hasSendableContent={false} canResume />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Environment disconnected" }))
    .toBeDisabled();
});

it("names a waiting message's picture instead of showing its address", async () => {
  const entry = {
    status: "queued",
    attempted: false,
    error: null,
    input: {
      commandId: "command",
      message: { text: "Paint ![door.png](weave-context://v1/image/image_door) blue" },
    },
  } as unknown as OfflineOutboxEntry;
  await using screen = await render(<>{offlineOutboxBannerItem(entry).children}</>);
  await expect.element(screen.getByText("Paint door.png blue")).toBeInTheDocument();
});
