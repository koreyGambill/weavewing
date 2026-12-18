import { writeFile } from "node:fs/promises";
import { extname, isAbsolute, join } from "node:path";
import type { SaveDialogOptions, SaveDialogReturnValue } from "electron";

export const MAX_DESIGN_DOCUMENT_BYTES = 1024 * 1024;

export async function saveDesignDocument(
  directory: string,
  body: string,
  chooseFile: (options: SaveDialogOptions) => Promise<SaveDialogReturnValue>,
): Promise<string | null> {
  if (!body.isWellFormed() || Buffer.byteLength(body, "utf8") > MAX_DESIGN_DOCUMENT_BYTES) {
    throw new Error("Design documents must be valid UTF-8 and at most 1 MiB.");
  }

  const { canceled, filePath } = await chooseFile({
    title: "Save design document",
    defaultPath: join(directory, "Design.md"),
    filters: [{ name: "Markdown", extensions: ["md"] }],
  });
  if (canceled) return null;
  if (!filePath || !isAbsolute(filePath) || extname(filePath).toLowerCase() !== ".md") {
    throw new Error("Choose a destination with a .md extension.");
  }

  try {
    await writeFile(filePath, body, { encoding: "utf8", flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      throw new Error("A file already exists at that destination. Choose a new name.");
    }
    throw new Error("Could not save the design document.", { cause: error });
  }
  return filePath;
}
