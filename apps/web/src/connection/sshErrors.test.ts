import { describe, expect, it } from "vite-plus/test";

import { formatDesktopSshConnectionError } from "./sshErrors.ts";

describe("formatDesktopSshConnectionError", () => {
  const download = (curl: string, diagnostic = "") =>
    new Error(
      `Could not prepare the SSH environment: Error invoking remote method 'desktop:ensure-ssh-environment': SshCommandError: ${curl}\nCould not download weave 0.1.9 from https://github.com/koreyGambill/weavewing/releases/download/weavewing-v0.1.9/SHA256SUMS. If this host cannot reach it, install weave 0.1.9 from https://github.com/koreyGambill/weavewing/releases.\nNo running Weavewing desktop app was found in /Users/me/.weave to connect to instead. Open the app on this host and retry.${diagnostic}`,
    );
  it.each([
    [
      "a version with no published server",
      download(
        "curl: (22) The requested URL returned error: 404",
        "\nweave-ssh: release-not-found 0.1.9",
      ),
      "This build of Weavewing (0.1.9) has no published server to install over SSH, and no running Weavewing was found on that computer. Open Weavewing there and retry, or connect with a link and code.",
    ],
    [
      "a host that cannot reach the download",
      download("curl: (6) Could not resolve host: github.com"),
      "That computer could not download Weavewing 0.1.9, and no running Weavewing was found there. Open Weavewing there and retry, or connect with a link and code.",
    ],
    [
      "a running app that did not answer in time",
      new Error(
        "Could not prepare the SSH environment: SshCommandError: curl: (22) The requested URL returned error: 404\nCould not download weave 0.1.9 from https://example.invalid/SHA256SUMS.\nThe Weavewing desktop app in /Users/me/.weave is running but did not answer within 15 seconds.\nweave-ssh: desktop-server-unanswered",
      ),
      "Weavewing is running on that computer but did not answer in time, so the computer may be busy. Retry in a moment.",
    ],
    [
      "any other failure, without the bridge's prefixes",
      new Error(
        "Error invoking remote method 'desktop:ensure-ssh-environment': SshCommandError: Permission denied",
      ),
      "Permission denied",
    ],
  ] as const)("explains %s", (_name, error, expected) => {
    expect(formatDesktopSshConnectionError(error)).toBe(expected);
  });
});
