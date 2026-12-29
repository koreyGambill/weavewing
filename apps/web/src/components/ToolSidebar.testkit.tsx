import { createMemoryHistory } from "@tanstack/react-router";
import {
  ThreadId,
  type AuthEnvironmentScope,
  type Channel,
  type ChannelPost,
  type ThreadWorkspace,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import { expect } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import "~/index.css";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { useDropdownTerminalStore } from "~/dropdownTerminalStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentSession } from "~/state/session";
import { useThreadContextSidebarStore } from "~/threadContextSidebarStore";
import { usePanelThreadScopes } from "~/panelThreadScope";
import { useToolSidebarStore } from "~/toolSidebarStore";
import { useWaitingToolStore } from "./questions/waitingToolState";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";
import { isMacPlatform } from "@weave/shared/keybindings";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { executeAtomQuery } from "@weave/client-runtime/state/runtime";
import { useRightPanelStore } from "~/rightPanelStore";

let sessionScopesCustomized = false;

export async function mountApp(
  threads: ReadonlyArray<FakeThread>,
  width: number,
  path?: string,
  restore?: () => Promise<void>,
  scopes?: ReadonlyArray<AuthEnvironmentScope>,
  librarySearch: true | "older" = true,
) {
  await using stack = new AsyncDisposableStack();
  const initialSize = { width: window.innerWidth, height: window.innerHeight };
  stack.defer(() => page.viewport(initialSize.width, initialSize.height));
  await page.viewport(width, 800);
  const resetTools = () => {
    useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
    useToolSidebarStore.persist.clearStorage();
    useWaitingToolStore.setState(useWaitingToolStore.getInitialState());
    usePanelThreadScopes.setState(usePanelThreadScopes.getInitialState());
  };
  resetTools();
  stack.defer(resetTools);
  useThreadContextSidebarStore.setState(useThreadContextSidebarStore.getInitialState());
  await restore?.();
  useRightPanelStore.setState({ byThreadKey: {} });
  stack.use(
    installFakeEnvironment(threads, {
      messageBookmarks: true,
      librarySearch,
      approvalHistory: true,
      ...(scopes ? { scopes } : {}),
    }),
  );
  // Earlier tests share the session cache in appAtomRegistry; refresh it when scopes change.
  if (scopes !== undefined || sessionScopesCustomized) {
    sessionScopesCustomized = scopes !== undefined;
    const sessionAtom = environmentSession.sessionStateAtom(ENVIRONMENT_ID);
    if (
      appAtomRegistry.getNodes().has(sessionAtom) &&
      appAtomRegistry.get(sessionAtom)._tag !== "Initial"
    ) {
      await executeAtomQuery(appAtomRegistry, sessionAtom, { refresh: true });
    }
  }
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [path ?? `/${ENVIRONMENT_ID}/${threads[0]!.id}`] }),
  );
  await router.load();
  // AppRoot brings its own router.
  const screen = stack.use(await render(<AppRoot router={router} />, { router: false }));
  stack.defer(() => useDropdownTerminalStore.getState().close());
  if (path === undefined) {
    await expect.element(screen.getByRole("tab", { name: "Main chat" })).toBeVisible();
  }
  return { stack: stack.move(), screen, router };
}

// The thread views shortcut, mod+alt+i, with the modifier the app reads on this platform.
export const THREAD_VIEWS_SHORTCUT = isMacPlatform(navigator.platform)
  ? "{Meta>}{Alt>}i{/Alt}{/Meta}"
  : "{Control>}{Alt>}i{/Alt}{/Control}";

export const waitingThread = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("waiting-host"));

export const emptyWorkspace: ThreadWorkspace = {
  threadId: waitingThread.threadId,
  revision: 1,
  items: [],
  artifacts: [],
  questions: [],
  summaryNotes: "",
  childPreamble: "",
  updatedAt: null,
};

export const channelTimestamp = "2026-01-01T08:00:00.000Z";

export const alertChannel: Channel = {
  id: "00000000-0000-4000-8000-000000000001" as Channel["id"],
  name: "Alerts",
  slug: "alerts",
  kind: "alerts",
  settings: {
    mustAcknowledge: true,
    unreadDot: "bell-and-list",
    notify: "never",
    historyDays: 90,
    raiseBell: true,
  },
  unreadCount: 1,
  unreadHasIssues: false,
  unacknowledgedCount: 1,
  unacknowledgedAlerts: { urgent: 1, important: 0 },
  latestPostAt: channelTimestamp,
};

export const alertPost: ChannelPost = {
  id: 42,
  channelId: alertChannel.id,
  title: "Backup failed",
  body: "A post with **Markdown**.",
  outcome: "none",
  author: { id: "Backup", kind: "system" },
  createdAt: channelTimestamp,
  flagged: false,
  acknowledgedAt: null,
  acknowledgedBy: null,
  alert: {
    importance: "urgent",
    threadId: null,
    snoozedUntil: null,
    dismissedAt: null,
    repeatCount: 1,
  },
};

export function widthOf(selector: string) {
  const element = document.querySelector(selector);
  expect(element).not.toBeNull();
  return element!.getBoundingClientRect().width;
}
