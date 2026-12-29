import {
  AuthFilesystemReadScope,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@weave/contracts";
import {
  parseFileUrlHref,
  resolvePathLinkTarget,
  splitFilePathPosition,
} from "@weave/shared/fileLinks";
import {
  isAbsolutePath,
  isNetworkPath,
  normalizeProjectPathForComparison,
} from "@weave/shared/path";
import { safeDecodeURIComponent } from "@weave/shared/markdownLinks";
import { useContext } from "react";

import { useEnvironmentScope } from "../state/session";
import { projectEnvironment } from "../state/projects";
import { useEnvironmentQueryData } from "../state/query";
import { FileMetadataThreadContext } from "./FileMetadataThreadProvider";

export function fileMetadataPath(path: string, cwd?: string) {
  const uri = /^file:\/\//iu.test(path) ? parseFileUrlHref(path) : null;
  const hostPath = splitFilePathPosition(path).path;
  const targetPath = normalizeProjectPathForComparison(
    uri
      ? safeDecodeURIComponent(uri.path)
      : hostPath.startsWith("~/") || !cwd
        ? hostPath
        : resolvePathLinkTarget(hostPath, cwd),
  );
  const absolute = isAbsolutePath(targetPath) || targetPath.startsWith("~/");
  // Servers stat what they are asked about, and a network path leaks the
  // Windows user's NTLM credentials to its host before any chip is clicked.
  return absolute && !isNetworkPath(targetPath) && targetPath.length <= 512 ? targetPath : null;
}

export function getFileMetadataQueryAtom(
  environmentId: EnvironmentId,
  path: string,
  cwd?: string,
  threadRef?: ScopedThreadRef | null,
) {
  const targetPath = fileMetadataPath(path, cwd);
  return targetPath === null
    ? null
    : projectEnvironment.fileMetadata({
        environmentId,
        input: {
          path: targetPath,
          ...(threadRef?.environmentId === environmentId ? { threadId: threadRef.threadId } : {}),
        },
      });
}

export function useFileMetadata(
  environmentId: EnvironmentId | null | undefined,
  path: string,
  cwd?: string,
) {
  const canRead = useEnvironmentScope(environmentId ?? null, AuthFilesystemReadScope);
  const threadRef = useContext(FileMetadataThreadContext);
  return useEnvironmentQueryData(
    environmentId && canRead ? getFileMetadataQueryAtom(environmentId, path, cwd, threadRef) : null,
  );
}
