import { Link, useRouter } from "@tanstack/react-router";
import type { ScopedThreadRef } from "@weave/contracts";
import { type ComponentProps, type MouseEvent, use } from "react";

import { contextMenuSourceOf } from "~/contextMenuSource";
import { isElectron } from "~/env";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { openRelatedThread } from "~/lib/openRelatedThread";
import { resolveThreadOpenRoute, ThreadOpenerContext } from "~/lib/sideChatPane";
import { isMacPlatform } from "~/lib/utils";
import { readLocalApi } from "~/localApi";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readThreadShell } from "~/state/entities";
import { environmentThreadDetails } from "~/state/threads";
import { buildThreadRouteParams, resolveThreadRouteRef } from "~/threadRoutes";
import { toastManager } from "./ui/toast";

/**
 * What a link knows of its thread for a shell that may leave it out, such as the delegate it is
 * of a thread other than the route's.
 */
export interface ThreadOpenHint {
  readonly subagent?: boolean;
  readonly title?: string;
}

/** The thread of the route, as the one whose delegated tasks label and place what a link opens. */
export const routeDelegator = (route: ScopedThreadRef) => ({
  environmentId: route.environmentId,
  projection: appAtomRegistry.get(environmentThreadDetails.quietThreadAtom(route))?.projection,
});

/**
 * Opens a thread from the current workspace, through the enclosing chat's opener or for the route's
 * thread: a helper or side chat of the thread on screen in a tile, any other by going to it, and
 * with `beside` always in a tile. Where no thread workspace is showing, it goes there.
 */
function useOpenThreadInWorkspace() {
  const chatOpener = use(ThreadOpenerContext);
  const router = useRouter();
  const readHost = () => resolveThreadRouteRef(router.state.matches.at(-1)?.params ?? {});
  const open = (thread: ScopedThreadRef, hint: ThreadOpenHint = {}, beside = false) => {
    if (chatOpener) {
      void chatOpener(
        thread.threadId,
        thread.environmentId,
        hint.subagent ? "subagent" : undefined,
        hint.title,
        beside,
      );
      return;
    }
    const go = (target: ScopedThreadRef) =>
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(target),
      });
    const host = readHost();
    if (host === null) {
      go(resolveThreadOpenRoute(thread, readThreadShell(thread)));
      return;
    }
    const location = router.latestLocation;
    void openRelatedThread(host, thread, {
      delegator: routeDelegator(host),
      ...(hint.subagent ? { subagent: true } : {}),
      ...(hint.title ? { title: hint.title } : {}),
      beside,
      go,
      isCurrent: () => router.latestLocation === location,
    });
  };
  return { open, hasWorkspace: () => chatOpener !== null || readHost() !== null };
}

/**
 * Opens a thread as a click on its link does: a helper or side chat of the thread on screen beside
 * the chat, and any other thread in its place.
 *
 * @example const openThread = useOpenThread(); openThread(delegateRef);
 */
export function useOpenThread() {
  const { open } = useOpenThreadInWorkspace();
  return (thread: ScopedThreadRef, hint?: ThreadOpenHint) => open(thread, hint);
}

/** A primary click with no modifier key, which a link may handle itself instead of following. */
export function isPlainClick(event: MouseEvent) {
  return !event.altKey && isPlainOrAltClick(event);
}

const isPlainOrAltClick = (event: MouseEvent) =>
  event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey;

/** Selected text and images keep the browser's menu, which copies them. */
function hasOwnContextMenu({ currentTarget, target }: MouseEvent) {
  const selection = window.getSelection();
  return (
    (selection?.isCollapsed === false && selection.containsNode(currentTarget as Node, true)) ||
    (target as Element).closest("img, video") !== null
  );
}

/** How a thread link's tooltip says it opens beside the chat. */
export const openBesideHint = () =>
  `${isMacPlatform(navigator.platform) ? "Option" : "Alt"}+click opens it next to this chat`;

/**
 * A link to a thread that a plain click opens as `useOpenThread` does. Alt+click and its menu open
 * it beside the chat. The thread's URL stays its href, so any other modified click, a middle click
 * or a copied link still reaches the route.
 */
export function ThreadOpenLink({
  thread,
  hint,
  onClick,
  onContextMenu,
  ...props
}: Omit<ComponentProps<typeof Link>, "to" | "params" | "search" | "hash"> & {
  readonly thread: ScopedThreadRef;
  readonly hint?: ThreadOpenHint;
}) {
  const { open, hasWorkspace } = useOpenThreadInWorkspace();
  return (
    <Link
      {...props}
      to="/$environmentId/$threadId"
      params={buildThreadRouteParams(thread)}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented || !isPlainOrAltClick(event)) return;
        event.preventDefault();
        open(thread, hint, event.altKey);
      }}
      onContextMenu={(event) => {
        onContextMenu?.(event);
        const api = readLocalApi();
        if (event.defaultPrevented || api === undefined || !hasWorkspace()) return;
        if (hasOwnContextMenu(event)) return;
        event.preventDefault();
        event.stopPropagation();
        const { href } = event.currentTarget;
        void api.contextMenu
          .show(
            [
              { id: "beside", label: "Open next to this chat" },
              ...(isElectron ? [] : [{ id: "new-tab" as const, label: "Open in new tab" }]),
              { id: "copy-link", label: "Copy Link" },
            ],
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          )
          .then((action) => {
            if (action === "beside") open(thread, hint, true);
            if (action === "new-tab") window.open(href, "_blank", "noopener,noreferrer");
            if (action === "copy-link") return writeTextToClipboard(href, "link");
          })
          .catch((error: unknown) => {
            toastManager.add({
              type: "error",
              title: "Could not copy the link",
              ...(error instanceof Error ? { description: error.message } : {}),
            });
          });
      }}
    />
  );
}
