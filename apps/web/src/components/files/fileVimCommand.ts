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
  if (windows) {
    // PowerShell recognizes smart quotes and expansions, and cmd expands percent and bang variables.
    // A trailing backslash can escape the closing quote when Windows parses native arguments.
    if (paths.some((path) => /["'\u2018-\u201f$%`!]/u.test(path)) || file?.endsWith("\\")) {
      return null;
    }
    // The terminal starts in directory on Windows, including in shells without &&.
    return fileArgument === null ? "vim -- .\r" : `vim -- "${fileArgument}"\r`;
  }
  // Escape backslashes outside quotes so this works in fish as well as POSIX shells.
  const quote = (path: string) => `'${path.replace(/['\\]/g, (character) => `'\\${character}'`)}'`;
  return `cd -- ${quote(directory)} && vim -- ${fileArgument === null ? "." : quote(fileArgument)}\r`;
}
