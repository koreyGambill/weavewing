// The remote setup script's message when the release archive for this app's version is missing.
const MISSING_SERVER_RELEASE = /Could not download t3 (\S+) from \S+/u;

/**
 * Explains an SSH setup failure in which this build has no published server
 * and the host runs no Weavewing to attach to. Retrying cannot fix that, so
 * callers treat it as blocked. Returns null for any other failure.
 */
export function unpublishedSshServerMessage(rawMessage: string): string | null {
  const missingRelease = MISSING_SERVER_RELEASE.exec(rawMessage);
  if (missingRelease === null || !/\berror: 404\b/u.test(rawMessage)) return null;
  return `This build of Weavewing (${missingRelease[1]}) has no published server to install over SSH, and no running Weavewing was found on that computer. Open Weavewing there and retry, or connect with a link and code.`;
}

export function formatDesktopSshConnectionError(error: unknown): string {
  const fallback = "Failed to connect SSH host.";
  const rawMessage = error instanceof Error ? error.message : fallback;
  const unpublished = unpublishedSshServerMessage(rawMessage);
  if (unpublished !== null) return unpublished;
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
