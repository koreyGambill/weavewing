import { createMemoryHistory } from "@tanstack/react-router";
import { Persistence } from "@weave/client-runtime/platform";
import type { EnvironmentId } from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import * as Effect from "effect/Effect";
import { expect, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentProjects } from "~/state/projects";
import { startConfirmedSignInNotes, startSignInGate } from "~/state/signInGate";
import {
  dispatchedCommands,
  fakeDriver,
  installFakeEnvironment,
  projectionOf,
  serverConfig,
  shellSnapshot,
  threadWithHistory,
} from "./fakeEnvironment";
import {
  desktop,
  HOST,
  NOTES_KEY,
  ownMachine,
  refuseWsl,
  WSL,
  wslMachine,
} from "./earlyStartDesktop";
import { render } from "./render";

/** Leaves on the device what an earlier run saved of a machine; the first thread with its messages. */
export const saveList = Effect.fnUntraced(function* (
  environmentId: EnvironmentId,
  names: ReadonlyArray<string>,
) {
  const cache = yield* Persistence.EnvironmentCacheStore;
  yield* Effect.addFinalizer(() => Effect.ignore(cache.clear(environmentId)));
  const threads = names.map((name) => threadWithHistory(name, 1));
  using _server = installFakeEnvironment(threads);
  const { snapshot } = shellSnapshot();
  yield* cache.saveShell(environmentId, snapshot);
  yield* cache.saveServerConfig(environmentId, serverConfig());
  yield* cache.saveThread(environmentId, {
    snapshotSequence: snapshot.snapshotSequence,
    projection: projectionOf(threads[0]!),
  });
});

/** The servers take the page's sign-in, and then refuse the connection for `reason`. */
export async function losesListsToRefusedConnections(
  reason: "session-expired" | "access-removed",
  credential: "expired_credential" | "revoked_credential",
) {
  await using stack = new AsyncDisposableStack();
  desktop.machines = [ownMachine, wslMachine];
  localStorage.setItem(NOTES_KEY, JSON.stringify([HOST, WSL]));
  const { answer, requests, connect } = await startBeforeSignIn(stack, refuseWsl(credential));
  // Loaded here, as it brings the driver that tests replace with the one of `fakeEnvironment`.
  const { ConnectionBlockedError } = await import("@weave/client-runtime/connection");
  connect.mockReturnValue(
    Effect.fail(new ConnectionBlockedError({ reason, detail: "Pair this device again." })),
  );
  const list = page.getByRole("navigation", { name: "Threads" });
  const own = list.getByRole("button", { name: /^Thread saved/ }).first();
  const far = list.getByRole("button", { name: /^Thread far/ }).first();
  await expect.element(own).toBeVisible();
  await expect.element(far).toBeVisible();

  const projects = () => appAtomRegistry.get(environmentProjects.projectsAtom);
  expect(new Set(projects().map(({ environmentId }) => environmentId))).toEqual(
    new Set([HOST, WSL]),
  );

  answer("confirmed");
  await expect.element(own).not.toBeInTheDocument();
  await expect.element(far).not.toBeInTheDocument();
  await vi.waitFor(() => expect(localStorage.getItem(NOTES_KEY)).toBeNull());
  expect(projects()).toEqual([]);
  expect(dispatchedCommands()).toEqual([]);
  // Who am I, which machine is this, and the sign-in that WSL refused. No thread was asked for.
  expect(new Set(requests.map((path) => path.replace("http://wsl.test", "wsl ")))).toEqual(
    new Set([
      "/api/auth/session",
      "/.well-known/weave/environment",
      "wsl /.well-known/weave/environment",
      "wsl /oauth/token",
    ]),
  );
}

/** Starts the desktop app's page while its server has not answered the sign-in yet. */
export async function startBeforeSignIn(
  stack: AsyncDisposableStack,
  /** Answers for another machine than the page's own. */
  elsewhere?: (url: URL) => Response,
  /** Answers for the page's own machine once the sign-in is confirmed; null leaves it to the server. */
  own?: (pathname: string) => Response | null,
) {
  const settings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(settings));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  desktop.nameHost(HOST);

  let answer = (_: "confirmed" | "refused") => {};
  const answered = new Promise<"confirmed" | "refused">((resolve) => (answer = resolve));
  const { requests } = desktop;
  const { origin } = window.location;
  const serve = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), origin);
    const { pathname } = url;
    if (elsewhere !== undefined && url.origin !== origin) {
      requests.push(url.href);
      return elsewhere(url);
    }
    if (!/^\/(api|oauth|\.well-known)\//.test(pathname)) return serve(input, init);
    requests.push(pathname);
    const instead = pathname.startsWith("/api/auth/") ? null : own?.(pathname);
    if (instead != null) return instead;
    if (!pathname.startsWith("/api/auth/") || (await answered) === "confirmed")
      return serve(input, init);
    return pathname === "/api/auth/session"
      ? Response.json({
          authenticated: false,
          auth: {
            policy: "desktop-managed-local",
            bootstrapMethods: ["desktop-bootstrap"],
            sessionMethods: ["browser-session-cookie"],
            sessionCookieName: "weave_session",
          },
        })
      : Response.json({}, { status: 401 });
  };
  stack.defer(() => void (globalThis.fetch = serve));
  const connect = stack.use(vi.spyOn(fakeDriver, "connect"));

  await page.viewport(1440, 900);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  startSignInGate(() => void router.invalidate());
  stack.defer(startConfirmedSignInNotes());
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  return { answer, requests, connect, router };
}
