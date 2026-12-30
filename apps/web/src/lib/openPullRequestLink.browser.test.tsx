import { EnvironmentId, type ScopedThreadRef, ThreadId } from "@weave/contracts";
import { scopeThreadRef, scopedThreadKey } from "@weave/client-runtime/environment";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render, stubGlobal } from "../../test/render";

const state = vi.hoisted(() => ({ preview: vi.fn(), openLink: vi.fn() }));
vi.mock("../state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => state.preview }));
vi.mock("../browser/useOpenLink", () => ({ useOpenLink: () => state.openLink }));
vi.mock(import("../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: () => EnvironmentId.make("local"),
}));
vi.mock("../state/entities", async (original) => ({
  ...(await original<typeof import("../state/entities")>()),
  readProjects: () => [project],
  useProjects: () => [project],
  readProject: () => project,
  readThreadShell: () => ({ projectId: "project", worktreePath: null }),
}));
vi.mock("../state/server", async (original) => {
  const { Atom } = await import("effect/reactivity");
  const actual = await original<typeof import("../state/server")>();
  const config = Atom.make({});
  const noConfig = Atom.make(null);
  return {
    ...actual,
    environmentServerConfigsAtom: Atom.make(new Map([["local", {}]])),
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: (id: string | null) => (id === "local" ? config : noConfig),
    },
  };
});

import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import { parseFeedDestination } from "@weave/shared/feedLinkDestination";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { ToastProvider } from "../components/ui/toast";
import { AppAtomRegistryProvider } from "../rpc/atomRegistry";
import {
  pullRequestSurfaceId,
  selectThreadTileLayout,
  useRightPanelStore,
} from "../rightPanelStore";
import { CONVERSATION_TAB_ID, getTileGroups } from "../threadTileLayout";
import { useDiffPanelStore } from "../diffPanelStore";
import { useFeedLink } from "../components/channels/FeedLinkDialog";
import { linkOpensInWorkspace, WorkspaceLinkMenuItem } from "../components/ThreadToolViews";
import { Menu, MenuPopup, MenuTrigger } from "../components/ui/menu";
import { WorkPullRequestLink } from "../views/WorkMapView";
import { useOpenChangeRequestLink, useOpenPrLink } from "./openPullRequestLink";

const environmentId = EnvironmentId.make("local");
const threadRef = scopeThreadRef(environmentId, ThreadId.make("thread"));
const project = {
  id: "project",
  environmentId,
  workspaceRoot: "/repo",
  repositoryIdentity: {
    provider: "github",
    canonicalKey: "github.com/effect-ts/effect",
    displayName: "Effect-TS/effect",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "https://github.com/Effect-TS/effect.git",
    },
  },
};
const commitUrl = `https://github.com/Effect-TS/effect/commit/${"a".repeat(40)}?plain=1#diff-original`;
const pullRequestCommitUrl = `https://github.com/Effect-TS/effect/pull/1/commits/${"a".repeat(40)}`;

function FeedLink({ url, thread }: { url: string; thread: ScopedThreadRef | null }) {
  const { follow, question } = useFeedLink(thread);
  return (
    <>
      <button onClick={(event) => follow(parseFeedDestination(url), event)}>Follow</button>
      {question}
    </>
  );
}
/** Follows a post's link. Without the app's styles a dialog's backdrop covers what is clicked. */
async function clickButton(name: string | RegExp, init?: MouseEventInit) {
  const button = page.getByRole("button", { name, exact: true });
  await expect.element(button).toBeInTheDocument();
  await act(() => {
    button.element().dispatchEvent(new MouseEvent("click", { bubbles: true, ...init }));
  });
}
const renderFeedLink = (url: string, thread: ScopedThreadRef | null = null) =>
  render(
    <AppAtomRegistryProvider>
      <FeedLink url={url} thread={thread} />
    </AppAtomRegistryProvider>,
  );

function CommitLink({ url = commitUrl }: { url?: string }) {
  const open = useOpenChangeRequestLink(threadRef);
  return (
    <a href={url} onClick={(event) => open(event, url)}>
      Commit
    </a>
  );
}

function PullRequestLink({ url }: { url: string }) {
  const open = useOpenChangeRequestLink(threadRef);
  return (
    <a href={url} onClick={(event) => open(event, url)}>
      Pull request
    </a>
  );
}

const tileGroups = () =>
  getTileGroups(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, threadRef));

/** The chat focused in the first tile, with a second tile beside it unless `split` is false. */
function focusChat(split: boolean) {
  const store = useRightPanelStore.getState();
  store.open(threadRef, "notes");
  const [chat, panels] = tileGroups();
  if (!split) {
    store.applyTileAction(threadRef, {
      type: "merge-groups",
      groupId: panels!.id,
      targetGroupId: chat!.id,
    });
  }
  store.applyTileAction(threadRef, {
    type: "activate",
    groupId: chat!.id,
    tabId: CONVERSATION_TAB_ID,
  });
  store.applyTileAction(threadRef, { type: "focus", groupId: chat!.id });
}

function setup() {
  state.preview.mockReset().mockResolvedValue(AsyncResult.success({ sources: [] }));
  state.openLink.mockReset().mockResolvedValue(undefined);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    pullRequestLinksOpenInApp: true,
    browserLinkTarget: "system",
  });
  useDiffPanelStore.setState({
    byThreadKey: {},
    branchBaseRefByThreadKey: {},
  });
  useRightPanelStore.setState({ byThreadKey: {}, userActionRevisionByThreadKey: {} });
}

it.each([
  ["shiftKey", commitUrl],
  ["altKey", commitUrl],
  ["shiftKey", pullRequestCommitUrl],
  ["shiftKey", `${pullRequestCommitUrl}#diff-abcR5`],
  ["altKey", `${pullRequestCommitUrl}#diff-abcR5`],
] as const)("keeps %s clicks on %s native", async (modifier, url) => {
  setup();
  await using screen = await render(
    <AppAtomRegistryProvider>
      <CommitLink url={url} />
    </AppAtomRegistryProvider>,
  );
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, [modifier]: true });
  const defaults: boolean[] = [];
  screen.container.addEventListener(
    "click",
    (nativeEvent) => {
      defaults.push(nativeEvent.defaultPrevented);
      nativeEvent.preventDefault();
    },
    { once: true },
  );
  await act(() => screen.getByRole("link", { name: "Commit" }).element().dispatchEvent(event));
  expect(defaults).toEqual([false]);
  expect(state.preview).not.toHaveBeenCalled();
  expect(useRightPanelStore.getState().byThreadKey).toEqual({});
});

it.each(["system", "app"] as const)(
  "offers the original unavailable commit URL when web popups are blocked (%s)",
  async (browserLinkTarget) => {
    setup();
    // Without preview access, the "app" preference opens a popup too.
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      pullRequestLinksOpenInApp: true,
      browserLinkTarget,
    });
    using _desktop = stubGlobal("desktopBridge", undefined);
    await using screen = await render(
      <AppAtomRegistryProvider>
        <ToastProvider>
          <CommitLink />
        </ToastProvider>
      </AppAtomRegistryProvider>,
    );
    using open = vi.spyOn(window, "open").mockReturnValue(null);
    await screen.getByRole("link", { name: "Commit" }).click();
    await expect
      .element(page.getByRole("button", { name: "Open link", exact: true }))
      .toBeVisible();
    expect(open).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Open link", exact: true }).click();
    expect(open).toHaveBeenCalledExactlyOnceWith(commitUrl, "_blank", "noopener,noreferrer");
    expect(state.openLink).not.toHaveBeenCalled();
  },
);

it("opens an available commit in the closed Diff pane without the pane resetting it", async () => {
  setup();
  const sha = "a".repeat(40);
  state.preview.mockResolvedValue(
    AsyncResult.success({ sources: [{ kind: "commit", headRef: sha }] }),
  );
  await using screen = await render(
    <AppAtomRegistryProvider>
      <CommitLink />
    </AppAtomRegistryProvider>,
  );
  await screen.getByRole("link", { name: "Commit" }).click();
  await vi.waitFor(() =>
    expect(useDiffPanelStore.getState().byThreadKey).toEqual({
      [scopedThreadKey(threadRef)]: { kind: "commit", sha, baseRef: null },
    }),
  );
});

const pullRequestId = pullRequestSurfaceId({
  projectId: "project",
  host: "github.com",
  repository: "effect-ts/effect",
  number: 1,
});

it.each([
  ["overview", "https://github.com/Effect-TS/effect/pull/1", true],
  ["files changed", "https://github.com/Effect-TS/effect/pull/1/files", false],
  ["a changed line", "https://github.com/Effect-TS/effect/pull/1/files#diff-abcR5", true],
  ["a review comment", "https://github.com/Effect-TS/effect/pull/1#discussion_r9", false],
] as const)(
  "opens a pull request link to %s in the second tile, keeping the focused chat",
  async (_target, url, split) => {
    setup();
    focusChat(split);
    await using screen = await render(
      <AppAtomRegistryProvider>
        <PullRequestLink url={url} />
      </AppAtomRegistryProvider>,
    );
    await screen.getByRole("link", { name: "Pull request" }).click();
    const [main, beside] = tileGroups();
    expect(main?.activeTabId).toBe(CONVERSATION_TAB_ID);
    expect(main?.tabs).not.toContain(pullRequestId);
    expect(beside?.activeTabId).toBe(pullRequestId);
    expect(tileGroups()).toHaveLength(2);
  },
);

it("opens a pull request link in the focused tile when links open there", async () => {
  setup();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    pullRequestLinksOpenInApp: true,
    linkTileDestination: "focused",
  });
  focusChat(true);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <PullRequestLink url="https://github.com/Effect-TS/effect/pull/1" />
    </AppAtomRegistryProvider>,
  );
  await screen.getByRole("link", { name: "Pull request" }).click();
  expect(tileGroups()[0]?.activeTabId).toBe(pullRequestId);
  expect(tileGroups()[1]?.tabs).not.toContain(pullRequestId);
});

it("opens an available commit's Diff in the second tile, keeping the focused chat", async () => {
  setup();
  focusChat(false);
  const sha = "a".repeat(40);
  state.preview.mockResolvedValue(
    AsyncResult.success({ sources: [{ kind: "commit", headRef: sha }] }),
  );
  await using screen = await render(
    <AppAtomRegistryProvider>
      <CommitLink />
    </AppAtomRegistryProvider>,
  );
  await screen.getByRole("link", { name: "Commit" }).click();
  await vi.waitFor(() => expect(tileGroups()[1]?.activeTabId).toBe("diff"));
  expect(tileGroups()[0]?.activeTabId).toBe(CONVERSATION_TAB_ID);
});

const pullRequestUrl = "https://github.com/Effect-TS/effect/pull/1";

function OpenPrAnchor({ url }: { url: string }) {
  const open = useOpenPrLink(threadRef);
  return (
    <a href={url} target="_blank" rel="noreferrer" onClick={(event) => open(event, url)}>
      Pull request
    </a>
  );
}

/** Clicks `element`, returning whether the app prevented the click's default. */
async function clickPrevented(element: Element, container: HTMLElement, init: MouseEventInit = {}) {
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, ...init });
  let prevented: boolean | undefined;
  // On React's root, so it runs after the app's handlers even when they stop the event. Left
  // alone, the browser would open the link in a real tab.
  container.addEventListener(
    "click",
    (click) => {
      prevented = click.defaultPrevented;
      click.preventDefault();
    },
    { once: true },
  );
  await act(() => element.dispatchEvent(event));
  return prevented;
}

it.each(["shiftKey", "altKey", "metaKey", "ctrlKey"])(
  "keeps %s clicks on an in-app pull request link native",
  async (modifier) => {
    setup();
    focusChat(true);
    await using screen = await render(
      <AppAtomRegistryProvider>
        <OpenPrAnchor url={pullRequestUrl} />
      </AppAtomRegistryProvider>,
    );
    const link = screen.getByRole("link", { name: "Pull request" }).element();
    expect(await clickPrevented(link, screen.container, { [modifier]: true })).toBe(false);
    expect(state.openLink).not.toHaveBeenCalled();
    expect(tileGroups().flatMap((group) => group.tabs)).not.toContain(pullRequestId);
  },
);

it("opens a row menu's pull request in the second tile, keeping the focused chat", async () => {
  setup();
  focusChat(false);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <Menu>
        <MenuTrigger>Actions</MenuTrigger>
        <MenuPopup>
          <WorkspaceLinkMenuItem href={pullRequestUrl} threadRef={threadRef}>
            Open pull request
          </WorkspaceLinkMenuItem>
        </MenuPopup>
      </Menu>
    </AppAtomRegistryProvider>,
  );
  await screen.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Open pull request" }).click();
  expect(tileGroups()[0]?.activeTabId).toBe(CONVERSATION_TAB_ID);
  expect(tileGroups()[1]?.activeTabId).toBe(pullRequestId);
  expect(state.openLink).not.toHaveBeenCalled();
});

it.each([
  ["a GitHub pull request", pullRequestUrl, true],
  ["a GitHub Enterprise pull request", "https://git.example.test/org/repo/pull/3", true],
  ["a GitLab merge request", "https://gitlab.com/group/sub/repo/-/merge_requests/5", true],
  ["a Bitbucket pull request", "https://bitbucket.org/team/repo/pull-requests/7", true],
  ["a commit", `https://github.com/Effect-TS/effect/commit/${"b".repeat(40)}`, true],
  ["an issue", "https://github.com/Effect-TS/effect/issues/1", false],
  ["a web page", "https://example.test/docs", false],
] as const)("gives %s a place in the workspace: %s", (_name, url, expected) => {
  expect(linkOpensInWorkspace(url)).toBe(expected);
});

it("opens a Work pull request link beside the open thread", async () => {
  setup();
  focusChat(false);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <WorkPullRequestLink url={pullRequestUrl} thread={threadRef} className="">
        #1
      </WorkPullRequestLink>
    </AppAtomRegistryProvider>,
  );
  await screen.getByRole("link", { name: "#1" }).click();
  expect(tileGroups()[1]?.activeTabId).toBe(pullRequestId);
  expect(state.openLink).not.toHaveBeenCalled();
});

it("leaves a Work pull request link a web link with no thread open", async () => {
  setup();
  await using screen = await render(
    <AppAtomRegistryProvider>
      <WorkPullRequestLink url={pullRequestUrl} thread={null} className="">
        #1
      </WorkPullRequestLink>
    </AppAtomRegistryProvider>,
  );
  const link = screen.getByRole("link", { name: "#1" }).element();
  expect(await clickPrevented(link, screen.container)).toBe(false);
  expect(useRightPanelStore.getState().byThreadKey).toEqual({});
});

describe("a confirmed Feed pull request link", () => {
  it("opens beside the thread only after Open in workspace", async () => {
    setup();
    focusChat(false);
    using opened = vi.spyOn(window, "open").mockReturnValue(null);
    await using _screen = await renderFeedLink(pullRequestUrl, threadRef);
    await clickButton("Follow");
    await expect.element(page.getByRole("button", { name: "Open in browser" })).toBeVisible();
    expect(tileGroups().flatMap((group) => group.tabs)).not.toContain(pullRequestId);
    await clickButton("Open in workspace");
    expect(tileGroups()[1]?.activeTabId).toBe(pullRequestId);
    expect(opened).not.toHaveBeenCalled();
  });

  it.each([
    ["with no open thread", pullRequestUrl, null],
    ["with a warned address", "https://user@github.com/Effect-TS/effect/pull/1", threadRef],
    ["that is not a pull request", "https://example.test/report", threadRef],
  ] as const)("stays external-only %s", async (_name, url, thread) => {
    setup();
    focusChat(false);
    await using _screen = await renderFeedLink(url, thread);
    await clickButton("Follow");
    await expect.element(page.getByRole("button", { name: "Open", exact: true })).toBeVisible();
    expect(page.getByRole("button", { name: "Open in workspace" }).query()).toBeNull();
    expect(tileGroups().flatMap((group) => group.tabs)).not.toContain(pullRequestId);
  });
});

describe("a Feed link to a site the user chose not to be asked about", () => {
  const trust = (...hosts: string[]) =>
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, linkHostsOpenedDirectly: hosts });
  const checkbox = () => page.getByRole("checkbox", { name: /^Don't ask again/ });
  const report = "https://example.test/report";

  it("is remembered with Open, not with Cancel, and then opens at once", async () => {
    setup();
    using opened = vi.spyOn(window, "open").mockReturnValue(null);
    await using _screen = await renderFeedLink(report);
    for (const choice of ["Cancel", "Open"]) {
      await clickButton("Follow");
      await act(() => (checkbox().element() as HTMLElement).click());
      await clickButton(choice);
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
      expect(getClientSettings().linkHostsOpenedDirectly).toEqual(
        choice === "Open" ? ["example.test"] : [],
      );
    }
    await clickButton("Follow", { ctrlKey: true });
    expect(opened).toHaveBeenCalledTimes(2);
    expect(opened).toHaveBeenLastCalledWith(report, "_blank", "noopener,noreferrer");
    expect(page.getByRole("dialog").query()).toBeNull();
  });

  it("opens a pull request of the user's project in the workspace, and with Ctrl outside", async () => {
    setup();
    focusChat(false);
    trust("github.com");
    using opened = vi.spyOn(window, "open").mockReturnValue(null);
    await using _screen = await renderFeedLink(pullRequestUrl, threadRef);
    await clickButton("Follow", { ctrlKey: true });
    expect(opened).toHaveBeenCalledExactlyOnceWith(pullRequestUrl, "_blank", expect.anything());
    expect(tileGroups().flatMap((group) => group.tabs)).not.toContain(pullRequestId);
    await clickButton("Follow");
    expect(tileGroups()[1]?.activeTabId).toBe(pullRequestId);
    expect(opened).toHaveBeenCalledOnce();
  });

  it("does not offer it for an address that always asks", async () => {
    setup();
    trust("example.test");
    using opened = vi.spyOn(window, "open").mockReturnValue(null);
    await using _screen = await renderFeedLink("https://user@example.test/report");
    await clickButton("Follow");
    await expect.element(page.getByRole("dialog")).toBeInTheDocument();
    expect(checkbox().query()).toBeNull();
    expect(opened).not.toHaveBeenCalled();
  });
});
