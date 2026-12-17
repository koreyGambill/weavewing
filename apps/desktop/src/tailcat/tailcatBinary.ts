import type * as DesktopEnvironment from "../app/DesktopEnvironment.ts";

/**
 * The tailcat a packaged app ships outside its ASAR, which both its backend and its own forwards
 * run. A development or unpackaged run has none, so they fall back to `tailcat` on PATH.
 */
export const bundledTailcatPath = (
  environment: Pick<
    DesktopEnvironment.DesktopEnvironment["Service"],
    "isPackaged" | "resourcesPath" | "platform" | "path"
  >,
): string | undefined =>
  environment.isPackaged
    ? environment.path.join(
        environment.resourcesPath,
        "tailcat",
        environment.platform === "win32" ? "tailcat.exe" : "tailcat",
      )
    : undefined;
