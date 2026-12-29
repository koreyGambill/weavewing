import { ThreadId, WS_METHODS } from "@weave/contracts";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { keptPins } from "../../state/libraryPins";
import { environmentSession } from "../../state/session";
import { useToolSidebarStore } from "../../toolSidebarStore";
import {
  answerRpc,
  ENVIRONMENT_ID,
  type FakeDriver,
  holdSession,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { act } from "../../../test/render";
import { mountApp } from "../ToolSidebar.testkit";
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

// Alone in its file: the client keeps what it may do for later tests, so only the first can wait for it.
it("reads the pins and looks for their files once a computer has said what this device may do", async () => {
  const thread = threadWithHistory("pinned-reload", 1);
  const at = "2026-11-02T10:00:00.000Z";
  const pin = {
    key: "file:plan",
    kind: "file" as const,
    title: "docs/plan.md",
    at,
    threadId: ThreadId.make(thread.id),
    threadTitle: thread.title,
    target: "docs/plan.md",
    pinId: "plan",
    pinnedIn: null,
    pinnedAt: at,
  };
  // Pinned on another device, so this one does not remember it.
  const unknown = {
    ...pin,
    key: "url:https://example.com/prices",
    kind: "link" as const,
    title: "Prices",
    target: "https://example.com/prices",
    pinId: "prices",
  };
  using session = holdSession();
  using _pins = answerRpc(WS_METHODS.libraryPinsList, () => Effect.succeed([pin, unknown]));
  using _search = answerRpc(WS_METHODS.librarySearch, () =>
    Effect.succeed({ entries: [], nextCursor: null, reached: null, looking: false }),
  );
  const asked = vi.fn(() => Effect.succeed({ entries: [{ kind: "file" as const }] }));
  using _metadata = answerRpc(WS_METHODS.filesystemGetMetadata, asked);
  resetLibrarySearchForTests();
  keptPins.setState({ lists: { [`${ENVIRONMENT_ID} `]: [pin] } });
  const { stack, screen } = await mountApp([thread], 1280);
  await using _app = stack;
  stack.defer(() => {
    keptPins.setState({ lists: {} });
  });
  await act(() => useToolSidebarStore.getState().dispatch({ type: "show", view: "links" }));
  const pinned = screen.getByRole("region", { name: "Pinned", exact: true });
  await expect.element(pinned.getByText("docs/plan.md")).toBeVisible();
  await expect.element(pinned.getByText("Can't be opened")).not.toBeInTheDocument();
  expect(asked).not.toHaveBeenCalled();
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel.getByText(/may not read/)).not.toBeInTheDocument();
  // It breaks off, so what was asked meanwhile was refused.
  const rights = environmentSession.sessionStateAtom(ENVIRONMENT_ID);
  await act(() => session.fail());
  await vi.waitFor(() => expect(appAtomRegistry.get(rights)._tag).toBe("Failure"));
  await expect.element(pinned.getByText("Can't be opened")).not.toBeInTheDocument();
  await act(() => appAtomRegistry.refresh(rights));
  await expect.element(pinned.getByRole("link", { name: "Prices" })).toBeVisible();
  await vi.waitFor(() => expect(asked).toHaveBeenCalled());
  await expect.element(pinned.getByRole("link", { name: "docs/plan.md" })).toBeVisible();
  await expect.element(pinned.getByText("Can't be opened")).not.toBeInTheDocument();
});
