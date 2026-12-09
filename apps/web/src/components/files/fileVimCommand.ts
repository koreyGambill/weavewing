import { workspaceRelativeFilePath } from "@weave/shared/path";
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
  if (windows) {
    // The terminal starts in directory on Windows, including in shells without &&.
    if (paths.some((path) => /["$%`!“”‘’]/u.test(path))) return null;
    return file === null ? "vim -- .\r" : `vim -- "${file}"\r`;
  }
  // Escape backslashes outside quotes so this works in fish as well as POSIX shells.
  const quote = (path: string) => `'${path.replace(/['\\]/g, (character) => `'\\${character}'`)}'`;
  return `cd -- ${quote(directory)} && vim -- ${file === null ? "." : quote(file)}\r`;
}
