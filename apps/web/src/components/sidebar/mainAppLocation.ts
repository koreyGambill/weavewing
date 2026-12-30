import { useNavigate, useRouter, type AnyRouter, type RouterHistory } from "@tanstack/react-router";

import { scopedThreadKey } from "@weave/client-runtime/environment";
import { withoutAssistantCitationHash } from "../../lib/assistantCitationNavigation";
import { openTimelineAtEnd } from "../chat/timelineScrollAnchoring";
import { resolveThreadRouteTarget, type ThreadRouteTarget } from "../../threadRoutes";

/** Settings and Usage open as modals over the last main-app view. */
export function isAppModalPage(pathname: string) {
  return pathname === "/settings" || pathname.startsWith("/settings/") || pathname === "/usage";
}

export function isSidebarUtilityPage(pathname: string) {
  return pathname.startsWith("/projects/");
}

// Pages the root route always renders without the app shell, so they are never
// a page to return to. Other paths seen before auth or on a prompt-link landing
// are still recorded; they are real app URLs, so returning to one is harmless.
const SHELL_LESS_PATHS = new Set(["/pair", "/connect-agent"]);

let mainAppHref: string | null = null;
let appModalReturnHref: string | null = null;
let appModalReturnHistoryIndex: number | null = null;
let appModalReturnThreadTarget: ThreadRouteTarget | null = null;
let initialHistoryIndex = 0;

/** Remembers where Settings, Usage, and the utility pages lead back to. */
export function startMainAppLocationTracking(router: AnyRouter): () => void {
  initialHistoryIndex = router.state.location.state.__TSR_index;
  const record = () => {
    const { pathname } = router.state.location;
    if (isAppModalPage(pathname) || SHELL_LESS_PATHS.has(pathname)) return;
    const href = withoutAssistantCitationHash(router.state.location.href);
    appModalReturnHref = href;
    // Only an entry that is exactly the return location can be stepped back to.
    appModalReturnHistoryIndex =
      href === router.state.location.href ? router.state.location.state.__TSR_index : null;
    appModalReturnThreadTarget = resolveThreadRouteTarget(
      router.state.matches.at(-1)?.params ?? {},
    );
    if (!isSidebarUtilityPage(pathname)) mainAppHref = href;
  };
  record();
  let stopOpening: (() => void) | undefined;
  const stopRecording = router.subscribe("onResolved", () => {
    record();
    // Not before a page has shown: until then the router loads by itself only without listeners.
    stopOpening ??= openThreadsAtEnd(router);
  });
  return () => {
    stopRecording();
    stopOpening?.();
  };
}

/**
 * Makes a thread open at its end. Back, Forward and a reload return to where the reader left it,
 * and so does closing Settings to the thread that still stands behind it.
 */
function openThreadsAtEnd(router: AnyRouter): () => void {
  const history: RouterHistory = router.history;
  let pathname = history.location.pathname;
  return history.subscribe(({ location, action }) => {
    // A jump within the thread, or the app tidying its address.
    const samePage = location.pathname === pathname;
    pathname = location.pathname;
    if (samePage || (action.type !== "PUSH" && action.type !== "REPLACE")) return;
    const target = resolveThreadRouteTarget(
      router.matchRoutes(location.pathname, {}).at(-1)?.params ?? {},
    );
    if (target?.kind !== "server") return;
    const threadKey = scopedThreadKey(target.threadRef);
    const shown = appModalReturnThreadTarget;
    if (shown?.kind === "server" && scopedThreadKey(shown.threadRef) === threadKey) return;
    openTimelineAtEnd(threadKey);
  });
}

/** The thread Settings or Usage opened over, for views mounted while the modal is open. */
export function getAppModalReturnThreadTarget() {
  return appModalReturnThreadTarget;
}

export function useNavigateToMainApp() {
  const navigate = useNavigate();
  return () => navigate({ href: mainAppHref ?? "/" });
}

/** Leaves Settings or Usage for the page that opened it. */
export function closeAppModal(router: AnyRouter) {
  const href = appModalReturnHref ?? mainAppHref ?? "/";
  const returnIndex = appModalReturnHistoryIndex ?? 0;
  const steps = router.state.location.state.__TSR_index - returnIndex;
  // Stepping back past this document's first entry reloads the page. Written as a negated
  // comparison so a missing (NaN) history index also falls back to client navigation.
  if (!(returnIndex > initialHistoryIndex && steps > 0))
    return router.navigate({ href, replace: true });
  // Go back to the entry before the return page and push it again: only a push drops the
  // modal's entries from forward history, and reusing the old entry avoids a duplicate stop.
  const unsubscribe = router.history.subscribe(() => {
    unsubscribe();
    void router.navigate({ href });
  });
  router.history.go(-(steps + 1));
}

export function useCloseAppModal() {
  const router = useRouter();
  return () => closeAppModal(router);
}
