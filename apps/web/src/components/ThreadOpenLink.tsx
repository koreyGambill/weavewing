import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import type { ScopedThreadRef } from "@weave/contracts";
import { type ComponentProps, type MouseEvent, use } from "react";

import { openRelatedThread } from "~/lib/openRelatedThread";
import { ThreadOpenerContext } from "~/lib/sideChatPane";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadDetails } from "~/state/threads";
import { buildThreadRouteParams, resolveThreadRouteRef } from "~/threadRoutes";

/**
 * Opens a thread in the current workspace's tiles: through the enclosing chat's opener, or in the
 * route thread's tiles from the side area, labelled by the route thread's delegated tasks. Returns
 * false where no thread workspace is showing.
 */
function useOpenThreadInWorkspace() {
  const chatOpener = use(ThreadOpenerContext);
  const router = useRouter();
  return (thread: ScopedThreadRef) => {
    if (chatOpener) {
      void chatOpener(thread.threadId, thread.environmentId);
      return true;
    }
    const host = resolveThreadRouteRef(router.state.matches.at(-1)?.params ?? {});
    if (host === null) return false;
    const location = router.latestLocation;
    void openRelatedThread(host, thread, {
      delegator: {
        environmentId: host.environmentId,
        projection: appAtomRegistry.get(environmentThreadDetails.quietThreadAtom(host))?.projection,
      },
      isCurrent: () => router.latestLocation === location,
    });
    return true;
  };
}

/**
 * Opens a thread beside the current chat in a tile, and navigates to it only where no thread
 * workspace is showing, such as on a full-page view.
 *
 * @example const openThread = useOpenThread(); openThread(delegateRef);
 */
export function useOpenThread() {
  const openInWorkspace = useOpenThreadInWorkspace();
  const navigate = useNavigate();
  return (thread: ScopedThreadRef) => {
    if (openInWorkspace(thread)) return;
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(thread) });
  };
}

function isPlainClick(event: MouseEvent) {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

/**
 * A link to a thread that a plain click opens in a tile, as `useOpenThread` does. The thread's URL
 * stays its href, so a modified click, a middle click or a copied link still reaches the route.
 */
export function ThreadOpenLink({
  thread,
  onClick,
  ...props
}: Omit<ComponentProps<typeof Link>, "to" | "params" | "search" | "hash"> & {
  readonly thread: ScopedThreadRef;
}) {
  const openInWorkspace = useOpenThreadInWorkspace();
  return (
    <Link
      {...props}
      to="/$environmentId/$threadId"
      params={buildThreadRouteParams(thread)}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented || !isPlainClick(event)) return;
        if (openInWorkspace(thread)) event.preventDefault();
      }}
    />
  );
}
