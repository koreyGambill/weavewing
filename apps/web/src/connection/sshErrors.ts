import {
  SSH_DESKTOP_SERVER_UNANSWERED_DIAGNOSTIC,
  SSH_RELEASE_NOT_FOUND_DIAGNOSTIC,
} from "@weave/contracts";

// The remote setup script's message when it could not download this app's version.
const MISSING_SERVER_RELEASE = /Could not download weave (\S+) from \S+/u;
const RELEASE_NOT_FOUND = new RegExp(`^${SSH_RELEASE_NOT_FOUND_DIAGNOSTIC} (\\S+)\\r?$`, "mu");

/**
 * Explains an SSH setup failure in which this build has no published server
 * and the host runs no Weavewing to attach to. Only a release or a server
 * started there fixes it, so callers retry it slowly. Returns null otherwise.
 */
export function unpublishedSshServerMessage(rawMessage: string): string | null {
  const missingRelease = RELEASE_NOT_FOUND.exec(rawMessage);
  if (missingRelease === null) return null;
  return `This build of Weavewing (${missingRelease[1]}) has no published server to install over SSH, and no running Weavewing was found on that computer. Open Weavewing there and retry, or connect with a link and code.`;
}

export function formatDesktopSshConnectionError(error: unknown): string {
  const fallback = "Failed to connect SSH host.";
  const rawMessage = error instanceof Error ? error.message : fallback;
  const unpublished = unpublishedSshServerMessage(rawMessage);
  if (unpublished !== null) return unpublished;
  if (rawMessage.includes(SSH_DESKTOP_SERVER_UNANSWERED_DIAGNOSTIC)) {
    return "Weavewing is running on that computer but did not answer in time, so the computer may be busy. Retry in a moment.";
  }
  const missingRelease = MISSING_SERVER_RELEASE.exec(rawMessage);
  if (missingRelease !== null) {
    return `That computer could not download Weavewing ${missingRelease[1]}, and no running Weavewing was found there. Open Weavewing there and retry, or connect with a link and code.`;
  }
  const withoutIpcPrefix = rawMessage.replace(
    /^Error invoking remote method 'desktop:ensure-ssh-environment':\s*/u,
    "",
  );
  const withoutTaggedErrorPrefix = withoutIpcPrefix.replace(/^Ssh[A-Za-z]+Error:\s*/u, "");
  return withoutTaggedErrorPrefix.trim() || fallback;
}
