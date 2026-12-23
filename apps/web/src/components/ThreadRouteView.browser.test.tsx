import { scopeThreadRef } from "@weave/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@weave/contracts";
import * as Option from "effect/Option";
import { expect, it, vi } from "vite-plus/test";

import { requestConfirmDialog, subscribeConfirmDialogHost } from "../confirmDialog";
import { render } from "../../test/render";
import { threadHandoffStore } from "../threadHandoff";
import { ThreadRouteView } from "./ThreadRouteView";

const environmentId = EnvironmentId.make("env-1");
const archived = scopeThreadRef(environmentId, ThreadId.make("archived"));
const next = scopeThreadRef(environmentId, ThreadId.make("next"));

vi.mock("./ChatView", () => ({ default: () => <p>Conversation</p> }));
vi.mock("./chat/OpeningThreadCover", () => ({
  OpeningThreadCover: ({ threadRef }: { threadRef: { threadId: string } }) => (
    <p>Opening {threadRef.threadId}</p>
  ),
}));
vi.mock("../state/shell", () => ({ useEnvironmentShellStatus: () => "live" }));
vi.mock("../state/entities", () => ({
  useQuietThreadShell: () => null,
  useEnvironmentThreadRefs: () => [next],
  useAnyEnvironmentHiding: () => false,
}));
vi.mock("../state/threads", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentThreadShells: { hiddenThreadKeysAtom: Atom.make(new Set<string>()) },
    threadFamilies: { mount: () => () => {} },
    useEnvironmentThread: () => ({ status: "deleted", data: Option.none() }),
  };
});

it("leaves the route alone while the next thread replaces an archived one", async () => {
  await using screen = await render(
    <ThreadRouteView target={{ kind: "server", threadRef: archived }} openingRef={next} />,
    { router: "/env-1/next" },
  );
  await expect.element(screen.getByText("Opening next")).toBeVisible();
  expect(screen.router?.state.location.pathname).toBe("/env-1/next");

  await screen.rerender(<ThreadRouteView target={{ kind: "server", threadRef: archived }} />);
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/"));
  // Nothing was drawn for it, so nothing may count it as seen.
  expect(threadHandoffStore.getState().presentedKey).toBeNull();
});

it("answers a waiting confirmation with Cancel when another thread is chosen", async () => {
  const target = { kind: "server", threadRef: archived } as const;
  await using screen = await render(<ThreadRouteView target={target} openingRef={next} />, {
    router: "/env-1/next",
  });
  await screen.rerender(<ThreadRouteView target={target} />);
  const unsubscribe = subscribeConfirmDialogHost(() => {});
  const answer = requestConfirmDialog("Rewind to this reply?");

  await screen.rerender(<ThreadRouteView target={target} openingRef={next} />);

  await expect(answer).resolves.toBe(false);
  unsubscribe();
});
