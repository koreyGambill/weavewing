import type { ExecutionEnvironmentPlatform } from "@weave/contracts";
import { isAbsolutePath, workspaceRelativeFilePath } from "@weave/shared/path";
import { parentHostFolder } from "./filesRoot";

export type VimShellSupport =
  | { readonly supported: true; readonly windows: boolean }
  | { readonly supported: false; readonly reason: string | null };

/**
 * Whether `fileVimCommand` can quote for the shell a new terminal on this platform starts: Bourne
 * shells and fish on macOS and Linux, PowerShell and cmd on Windows. A null reason means Vim is
 * not offered at all.
 */
export function vimShellSupport(
  platform: Pick<ExecutionEnvironmentPlatform, "os" | "terminalShell"> | undefined,
): VimShellSupport {
  const os = platform?.os;
  const shell = platform?.terminalShell;
  if (os !== "darwin" && os !== "linux" && os !== "windows") {
    return { supported: false, reason: null };
  }
  if (shell === undefined) {
    return { supported: false, reason: "Update this environment's server to open files in Vim" };
  }
  const windows = os === "windows";
  const quotable = windows
    ? shell === "powershell" || shell === "cmd"
    : shell === "posix" || shell === "fish";
  return quotable
    ? { supported: true, windows }
    : {
        supported: false,
        reason: windows
          ? "Vim needs PowerShell or cmd as the terminal shell"
          : "Vim needs a Bourne-compatible shell or fish as the terminal shell",
      };
}

export function resolveVimDirectory(
  target: string,
  workspaceRoot: string,
  isFolder: boolean,
  startFolder: "project-root" | "file-folder",
): string | null {
  if (isFolder) return target;
  const relative = workspaceRelativeFilePath(target, workspaceRoot);
  if (startFolder === "project-root" && relative !== null && !relative.split("/").includes("..")) {
    return workspaceRoot;
  }
  return parentHostFolder(target);
}

/** Shell input cannot contain terminal control characters, even inside quotes. */
export function fileVimCommand(
  directory: string,
  file: string | null,
  windows: boolean,
): string | null {
  if (!isAbsolutePath(directory) || (file !== null && !isAbsolutePath(file))) return null;
  const paths = file === null ? [directory] : [directory, file];
  if (
    paths.some((path) =>
      Array.from(path).some((character) => {
        const code = character.charCodeAt(0);
        return code < 32 || (code >= 127 && code <= 159);
      }),
    )
  )
    return null;
  const relative = file === null ? null : workspaceRelativeFilePath(file, directory);
  const fileArgument =
    relative === null || relative.split("/").includes("..")
      ? file
      : windows
        ? `.\\${relative.replaceAll("/", "\\")}`
        : `./${relative}`;
  let command: string;
  if (windows) {
    // PowerShell re-quotes native arguments with whitespace, but batch shims re-parse them in cmd.
    // Restrict both the input paths and the emitted argument to characters safe in either case.
    // Win32 strips a trailing dot or space and maps device names, so Vim would open another file.
    const safePath = (path: string) => {
      const rest = path.replace(/^[a-z]:/iu, "");
      return (
        !/[^\p{L}\p{M}\p{Nd} ._+\/\\-]/u.test(rest) &&
        rest
          .split(/[\\/]/u)
          .every(
            (segment) =>
              segment === "." ||
              segment === ".." ||
              (!/[. ]$/u.test(segment) &&
                !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?$/iu.test(segment)),
          )
      );
    };
    if (
      paths.some((path) => !safePath(path)) ||
      (file !== null && /[\\/]$/u.test(file)) ||
      (fileArgument !== null && !safePath(fileArgument))
    ) {
      return null;
    }
    // The Windows working directory is passed separately to the terminal spawn.
    command = fileArgument === null ? "vim -- .\r" : `vim -- "${fileArgument}"\r`;
  } else {
    // Escape backslashes outside quotes so this works in fish as well as POSIX shells.
    const quote = (path: string) =>
      `'${path.replace(/['\\]/g, (character) => `'\\${character}'`)}'`;
    command = `cd -- ${quote(directory)} && vim -- ${fileArgument === null ? "." : quote(fileArgument)}\r`;
  }
  // Stay well inside the 1,024-byte macOS line buffer, which shell-start query replies share.
  return new TextEncoder().encode(command).byteLength <= 768 ? command : null;
}
