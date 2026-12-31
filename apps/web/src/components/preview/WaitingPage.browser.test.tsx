import { EnvironmentId, type PreviewSessionSnapshot, ThreadId } from "@weave/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import "../../index.css";

const fixture = vi.hoisted(() => ({
  profiles: [] as { id: string; name: string }[],
  issue: async (_file: unknown): Promise<string | null> => null,
}));

vi.mock(import("~/env"), async (original) => ({ ...(await original()), isElectron: true }));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));
vi.mock(import("~/browser/previewRuntime"), async (original) => ({
  ...(await original()),
  usePreviewAvailable: () => true,
}));
vi.mock(import("~/browser/browserDefaults"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useBrowserDefaults: () => ({ ...actual.useBrowserDefaults(), profiles: fixture.profiles }),
  } as never;
});
vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlIssuer: () => fixture.issue,
}));
vi.mock(import("./usePreviewSession"), async (original) => ({
  ...(await original()),
  usePreviewSession: () => undefined,
}));
vi.mock(import("./PreviewView"), async (original) => ({
  ...(await original()),
  PreviewView: () => <p>The page</p>,
}));

import { ensureClientSettingsHydrated } from "~/hooks/useSettings";
import {
  readThreadPreviewState,
  reconcilePreviewServerSessions,
  resetPreviewStateForTests,
} from "~/previewStateStore";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { rememberShownFile } from "~/browser/returningPage";
import { previewEnvironment } from "~/state/preview";

import { followPreviewSessions } from "./agentOpenedPreviews";
import { PreviewPanel } from "./PreviewPanel";

const ref = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("thread") };
const session = (tabId: string, extra: Partial<PreviewSessionSnapshot> = {}) =>
  ({
    threadId: ref.threadId,
    tabId,
    navStatus: { _tag: "Success", url: `https://example.com/${tabId}`, title: `Page ${tabId}` },
    canGoBack: false,
    canGoForward: false,
    updatedAt: "2026-01-01T00:00:01.000Z",
    ...extra,
  }) as PreviewSessionSnapshot;
const OLD = Array.from({ length: 10 }, (_, index) => `tab_${index}_before`);

const listed = (serverEpoch: string, sessions: PreviewSessionSnapshot[], revision = 1) => {
  reconcilePreviewServerSessions(ref, { sessions, serverEpoch, revision });
  followPreviewSessions(ref, readThreadPreviewState(ref));
};
const tabs = () =>
  selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref).surfaces.map(
    (surface) => (surface.kind === "preview" ? surface.resourceId! : surface.kind),
  );

/** Ten tabs were open when their server went away. `visible` is the one on screen. */
async function afterRestart(extra: Partial<PreviewSessionSnapshot> = {}) {
  await using stack = new AsyncDisposableStack();
  stack.defer(() => {
    resetPreviewStateForTests();
    useRightPanelStore.setState({ byThreadKey: {} });
    fixture.profiles = [];
  });
  listed(
    "before",
    OLD.map((tabId) => session(tabId, extra)),
  );
  // The app starts again: only what it saved is left.
  resetPreviewStateForTests();
  const app = (visible: string | null) => (
    <AppAtomRegistryProvider>
      {OLD.map((tabId) => (
        <section key={tabId} aria-label={tabId} hidden={tabId !== visible}>
          <PreviewPanel mode="embedded" threadRef={ref} tabId={tabId} visible={tabId === visible} />
        </section>
      ))}
    </AppAtomRegistryProvider>
  );
  const screen = stack.use(await render(app(null)));
  await act(() => ensureClientSettingsHydrated());
  const owned = stack.move();
  return {
    show: (tabId: string) => screen.rerender(app(tabId)),
    [Symbol.asyncDispose]: () => owned.disposeAsync(),
  };
}
const spyOnOpen = () => vi.spyOn(previewEnvironment.open, "run");

it("opens only the tab on screen, once its server has answered, and puts the page in its place", async () => {
  let arrive = (_result: unknown) => {};
  using open = spyOnOpen().mockReturnValue(
    new Promise<unknown>((resolve) => (arrive = resolve)) as never,
  );
  await using app = await afterRestart({
    profileId: "drop-down",
    // Whoever opened it before, it comes back as the user's own.
    automationOwner: "agent",
    reveal: true,
  } as Partial<PreviewSessionSnapshot>);
  await app.show(OLD[3]!);
  const tile = page.getByRole("region", { name: OLD[3]! });
  await expect.element(tile).toHaveTextContent(`Page ${OLD[3]}https://example.com/${OLD[3]}`);
  await expect.element(tile.getByRole("button")).not.toBeInTheDocument();
  expect(open).not.toHaveBeenCalled();

  await act(() => listed("after", []));
  expect(tabs()).toEqual(OLD);
  await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
  const { input } = open.mock.calls[0]![1] as { input: Record<string, unknown> };
  expect(input).toMatchObject({
    url: `https://example.com/${OLD[3]}`,
    restores: OLD[3],
    profileId: "drop-down",
  });
  expect(input).not.toHaveProperty("automationOwner");
  expect(input).not.toHaveProperty("reveal");

  const back = session("tab_1_after", { restores: OLD[3]! });
  await act(async () => arrive(AsyncResult.success(back)));
  await act(() => followPreviewSessions(ref, readThreadPreviewState(ref)));
  expect(tabs()).toEqual(OLD.map((tabId) => (tabId === OLD[3] ? "tab_1_after" : tabId)));
  expect(open).toHaveBeenCalledOnce();
});

it("offers to try again, and reports nothing, when the page cannot be opened", async () => {
  const written = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
    vi.spyOn(console, level),
  );
  using _console = {
    [Symbol.dispose]: () => written.forEach((spy) => spy.mockRestore()),
  };
  using open = spyOnOpen().mockResolvedValue(
    AsyncResult.failure(Cause.fail(new Error(`No https://example.com/${OLD[0]}`))) as never,
  );
  await using app = await afterRestart();
  await app.show(OLD[0]!);
  await act(() => listed("after", []));
  const tile = page.getByRole("region", { name: OLD[0]! });
  await expect.element(tile.getByText("This page could not be opened.")).toBeVisible();
  expect(open).toHaveBeenCalledOnce();
  await tile.getByRole("button", { name: "Try again" }).click();
  await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(2));
  await expect.element(tile.getByRole("button", { name: "Try again" })).toBeVisible();
  expect(JSON.stringify(written.flatMap((spy) => spy.mock.calls.map(String)))).not.toContain(
    "example.com",
  );
});

it("asks before it opens the page in another profile than the deleted one", async () => {
  using open = spyOnOpen().mockReturnValue(new Promise(() => {}) as never);
  await using app = await afterRestart({ profileId: "work" });
  fixture.profiles = [{ id: "default", name: "Default" }];
  await app.show(OLD[0]!);
  await act(() => listed("after", []));
  const tile = page.getByRole("region", { name: OLD[0]! });
  await expect
    .element(tile.getByText("The browser profile it was open in no longer exists."))
    .toBeVisible();
  expect(open).not.toHaveBeenCalled();
  await tile.getByRole("button", { name: "Open in the default profile" }).click();
  await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
  expect((open.mock.calls[0]![1] as { input: object }).input).not.toMatchObject({
    profileId: "work",
  });
});

it("gives way to the page of an older server, which opens it as another tab", async () => {
  using _open = spyOnOpen().mockResolvedValue(AsyncResult.success(session("tab_1")) as never);
  await using app = await afterRestart();
  await app.show(OLD[0]!);
  await act(() => listed("after", []));
  await vi.waitFor(() => {
    followPreviewSessions(ref, readThreadPreviewState(ref));
    expect(tabs()).toEqual([...OLD.slice(1), "tab_1"]);
  });
});

it("shows a file by its path and opens it at a new address", async () => {
  const file = {
    _tag: "media-file",
    threadId: ref.threadId,
    path: "/work/out/report.html",
  } as const;
  const signed = (value: string) => `http://localhost/api/assets/${value}.c2ln/report.html`;
  rememberShownFile(signed("b2xk"), file);
  using issue = vi
    .spyOn(fixture, "issue")
    .mockResolvedValueOnce(null)
    .mockResolvedValue(signed("bmV3"));
  using open = spyOnOpen().mockReturnValue(new Promise(() => {}) as never);
  await using app = await afterRestart({
    navStatus: { _tag: "Success", url: signed("b2xk"), title: "" },
  });
  await app.show(OLD[0]!);
  await act(() => listed("after", []));
  const tile = page.getByRole("region", { name: OLD[0]! });
  await expect.element(tile.getByText("/work/out/report.html")).toBeVisible();
  // The file may be gone for now; its page is asked for only with an address.
  await expect.element(tile.getByText("This file could not be opened.")).toBeVisible();
  expect(open).not.toHaveBeenCalled();
  await tile.getByRole("button", { name: "Try again" }).click();
  await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
  expect(issue).toHaveBeenLastCalledWith(file);
  expect(open.mock.calls[0]![1]).toMatchObject({ input: { url: signed("bmV3") } });
});
