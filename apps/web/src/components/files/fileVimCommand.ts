import { isAbsolutePath, workspaceRelativeFilePath } from "@weave/shared/path";
import { parentHostFolder } from "./filesRoot";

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
    const safePath = (path: string) =>
      !/[^\p{L}\p{M}\p{Nd} ._+\/\\-]/u.test(path.replace(/^[a-z]:/iu, ""));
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
  // Keep the complete line within the terminal's input buffer, including its submit character.
  return new TextEncoder().encode(command).byteLength <= 1_000 ? command : null;
}
