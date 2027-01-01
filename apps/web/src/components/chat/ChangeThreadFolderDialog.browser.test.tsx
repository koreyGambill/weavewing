import "~/index.css";
import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  DevelopmentEnvironmentSelectionRejectedError,
  RunId,
  type ThreadId,
  WS_METHODS,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; importing it here keeps its first transform out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  answerRpc,
  emitThreadShell,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";
import { openChangeThreadFolder } from "./changeThreadFolderDialogState";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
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

it("names what moves along and waits for a helper that works", async () => {
  const thread = threadWithHistory("pond", 1);
  const helper = {
    ...threadWithHistory("frogs", 1),
    title: "Count the frogs",
    subagentOf: thread.id,
  };
  const working = {
    ...helper,
    shell: { status: "running" as const, activeRunId: RunId.make("frogs-run-0") },
  };
  using _environment = installFakeEnvironment([thread, working]);
  using _browse = answerRpc(WS_METHODS.filesystemBrowse, () =>
    Effect.succeed({ parentPath: "/workspace", entries: [] }),
  );
  let isWorking = true;
  const shed = Deferred.makeUnsafe<void>();
  using _preview = answerRpc(
    WS_METHODS.threadsPreviewFolderChange,
    ({ folder }: { readonly threadId: ThreadId; readonly folder: string }) =>
      Effect.gen(function* () {
        if (folder === "/workspace/shed") yield* Deferred.await(shed);
        if (folder === "/workspace/older-server") return yield* Effect.die("No such request");
        return folder === "/workspace/garden"
          ? {
              sideChats: 2,
              subagents: 1,
              working: isWorking ? { threadId: helper.id, title: helper.title } : null,
            }
          : { sideChats: 0, subagents: 0, working: null };
      }),
  );
  using _change = answerRpc(WS_METHODS.threadsChangeFolder, () =>
    Effect.fail(
      new DevelopmentEnvironmentSelectionRejectedError({
        threadId: helper.id,
        reason: "work-in-progress",
        alongWith: thread.id,
      }),
    ),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText("Answer 0 for pond.")).toBeVisible();
  openChangeThreadFolder(scopeThreadRef(ENVIRONMENT_ID, thread.id));
  const dialog = page.getByRole("dialog", { name: "Change folder" });
  const confirm = dialog.getByRole("button", { name: "Change folder" });
  await expect.element(confirm).toBeEnabled();
  await expect.element(dialog.getByText(/along\./)).not.toBeInTheDocument();

  await dialog.getByRole("textbox").fill("/workspace/garden");
  await expect.element(dialog.getByText("2 side chats and 1 subagent move along.")).toBeVisible();
  await expect
    .element(dialog.getByRole("link", { name: "Count the frogs" }))
    .toHaveAttribute("href", `/${ENVIRONMENT_ID}/${helper.id}`);
  await expect.element(confirm).toBeDisabled();

  // The thread list hears that the helper is done, and the dialog asks again by itself.
  isWorking = false;
  await emitThreadShell(helper);
  await expect.element(confirm).toBeEnabled();
  await expect.element(dialog.getByRole("link")).not.toBeInTheDocument();
  await expect.element(dialog.getByText("2 side chats and 1 subagent move along.")).toBeVisible();

  // Only the server knows of a command in a terminal, and its refusal names the helper, too.
  await confirm.click();
  await expect.element(dialog.getByRole("link", { name: "Count the frogs" })).toBeVisible();
  await expect.element(confirm).toBeEnabled();

  // No answer for this folder yet, so nobody can say what would move.
  await dialog.getByRole("textbox").fill("/workspace/shed");
  await expect.element(confirm).toBeDisabled();
  await expect.element(dialog.getByText(/along\./)).not.toBeInTheDocument();
  await expect.element(dialog.getByRole("link")).not.toBeInTheDocument();
  Deferred.doneUnsafe(shed, Effect.void);
  await expect.element(confirm).toBeEnabled();

  await dialog.getByRole("textbox").fill("/workspace/older-server");
  await expect.element(confirm).toBeEnabled();
  await expect.element(dialog.getByText(/along\./)).not.toBeInTheDocument();
});
