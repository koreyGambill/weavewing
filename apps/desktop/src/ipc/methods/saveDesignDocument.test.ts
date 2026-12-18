import { mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";
import { saveDesignDocument } from "./saveDesignDocument.ts";

describe("saveDesignDocument", () => {
  it("starts in the supplied directory and saves UTF-8 Markdown to the chosen path", async () => {
    await using fixture = await mkdtempDisposable(join(tmpdir(), "weave-design-"));
    const root = fixture.path;
    const filePath = join(root, "Chosen.md");
    const choose = vi.fn(async () => ({ canceled: false, filePath }));

    await expect(saveDesignDocument(join(root, "documents"), "# Résumé\n", choose)).resolves.toBe(
      filePath,
    );
    expect(choose).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: join(root, "documents", "Design.md") }),
    );
    expect(await readFile(filePath, "utf8")).toBe("# Résumé\n");
  });

  it("leaves files alone on cancellation and rejects invalid content or extensions", async () => {
    await using fixture = await mkdtempDisposable(join(tmpdir(), "weave-design-"));
    const root = fixture.path;
    const filePath = join(root, "ignored.md");
    await expect(
      saveDesignDocument(root, "# Design\n", async () => ({ canceled: true, filePath })),
    ).resolves.toBeNull();
    await expect(readFile(filePath)).rejects.toMatchObject({ code: "ENOENT" });
    const choose = vi.fn(async () => ({ canceled: false, filePath: join(root, "Design.txt") }));
    await expect(saveDesignDocument(root, "é".repeat(524_289), choose)).rejects.toThrow("UTF-8");
    await expect(saveDesignDocument(root, "\ud800", choose)).rejects.toThrow("UTF-8");
    expect(choose).not.toHaveBeenCalled();
    await expect(saveDesignDocument(root, "# Design\n", choose)).rejects.toThrow(".md");
  });

  it("preserves a file created while the save dialog was open", async () => {
    await using fixture = await mkdtempDisposable(join(tmpdir(), "weave-design-"));
    const root = fixture.path;
    const filePath = join(root, "Design.md");
    await expect(
      saveDesignDocument(root, "# New\n", async () => {
        await writeFile(filePath, "# Existing\n");
        return { canceled: false, filePath };
      }),
    ).rejects.toThrow("already exists");
    expect(await readFile(filePath, "utf8")).toBe("# Existing\n");
  });
});
