import { Link, useRouter } from "@tanstack/react-router";
import {
  AuthFilesystemReadScope,
  type LinkLineRange,
  type MessageId,
  type ScopedThreadRef,
} from "@weave/contracts";
import type { ReactNode } from "react";

import {
  showThreadFile,
  type ThreadFile,
  threadFileUnavailable,
  useOpenThreadFile,
} from "~/hooks/useOpenThreadFile";
import { readEnvironmentScope } from "~/state/session";
import { buildThreadRouteParams } from "~/threadRoutes";
import { isPlainClick, useOpenThread } from "../ThreadOpenLink";
import { useRevealFlagSource } from "../flags/threadFlags-web-state";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { LibraryLinksPosition } from "./IndexedThreadLinks";
import { leaveLibraryForFile } from "./libraryFileHistory";

export function useOpenLibraryFile(linksPosition?: () => LibraryLinksPosition) {
  const router = useRouter();
  const openFile = useOpenThreadFile();
  const openThread = useOpenThread();
  const reveal = useRevealFlagSource();
  return async (file: ThreadFile, messageId?: MessageId) => {
    const here = router.latestLocation;
    const links = linksPosition?.();
    const problem = await threadFileUnavailable(file);
    if (router.latestLocation !== here) return;
    if (problem === null) {
      openFile(file, () => leaveLibraryForFile(router, links));
      return;
    }
    leaveLibraryForFile(router, links);
    toastManager.add(stackedThreadToast({ type: "error", title: problem.reason }));
    if (messageId === undefined) openThread(file.source);
    else reveal(file.source, { messageId });
  };
}

export function LibraryFileLink({
  source,
  path,
  range,
  messageId,
  className,
  label,
  rowId,
  openFile,
  children,
}: {
  readonly source: ScopedThreadRef;
  readonly path: string;
  readonly range?: LinkLineRange | undefined;
  readonly messageId?: MessageId | undefined;
  readonly className: string;
  readonly label?: string | undefined;
  readonly rowId?: string | undefined;
  readonly openFile?: ReturnType<typeof useOpenLibraryFile> | undefined;
  readonly children: ReactNode;
}) {
  const open = useOpenLibraryFile();
  const file = { source, path, range };
  const prepareNewTab = () => {
    if (readEnvironmentScope(source.environmentId, AuthFilesystemReadScope)) showThreadFile(file);
  };
  return (
    <Link
      to="/$environmentId/$threadId"
      params={buildThreadRouteParams(source)}
      className={className}
      aria-label={label}
      data-row={rowId}
      onAuxClick={(event) => {
        if (event.button === 1) prepareNewTab();
      }}
      onClick={(event) => {
        if (!isPlainClick(event)) {
          prepareNewTab();
          return;
        }
        event.preventDefault();
        void (openFile ?? open)(file, messageId);
      }}
    >
      {children}
    </Link>
  );
}
