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
import { leaveLibraryForFile } from "./libraryFileHistory";

export function useOpenLibraryFile() {
  const router = useRouter();
  const openFile = useOpenThreadFile();
  const openThread = useOpenThread();
  const reveal = useRevealFlagSource();
  return async (file: ThreadFile, messageId?: MessageId) => {
    const here = router.latestLocation;
    const problem = await threadFileUnavailable(file);
    if (router.latestLocation !== here) return;
    if (problem === null) {
      openFile(file, () => leaveLibraryForFile(router));
      return;
    }
    leaveLibraryForFile(router);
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
  rowId,
  children,
}: {
  readonly source: ScopedThreadRef;
  readonly path: string;
  readonly range?: LinkLineRange | undefined;
  readonly messageId?: MessageId | undefined;
  readonly className: string;
  readonly rowId?: string | undefined;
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
        void open(file, messageId);
      }}
    >
      {children}
    </Link>
  );
}
