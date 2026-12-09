import { expect, it } from "vite-plus/test";
import { fileVimCommand, resolveVimDirectory } from "./fileVimCommand";

it("keeps the interactive vim alias and quotes its file argument", () => {
  expect(fileVimCommand("/work", "/work/a file's $name.txt", false)).toBe(
    "cd -- '/work' && vim -- '/work/a file'\\''s $name.txt'\r",
  );
  expect(fileVimCommand("C:\\Work", "C:\\Work\\a file's name.txt", true)).toBe(
    'vim -- "C:\\Work\\a file\'s name.txt"\r',
  );
  expect(fileVimCommand("/work", "/work/slash\\.txt", false)).toBe(
    "cd -- '/work' && vim -- '/work/slash'\\\\'.txt'\r",
  );
  expect(fileVimCommand("C:\\Work", "C:\\Work\\%USERPROFILE%.txt", true)).toBeNull();
  expect(fileVimCommand("/work/sub", null, false)).toBe("cd -- '/work/sub' && vim -- .\r");
  expect(fileVimCommand("/work/unsafe\n", null, false)).toBeNull();
  expect(fileVimCommand("/work", "/work/file\nnext command", false)).toBeNull();
});

it("uses the Files workspace even when the thread has a different checkout", () => {
  const file = "/checkouts/other/src/file.ts";
  const directory = resolveVimDirectory(file, "/checkouts/other", false, "project-root");
  expect(directory).toBe("/checkouts/other");
  expect(resolveVimDirectory(file, "/checkouts/thread", false, "project-root")).toBe(
    "/checkouts/other/src",
  );
  expect(resolveVimDirectory(file, "/checkouts/other", false, "file-folder")).toBe(
    "/checkouts/other/src",
  );
  expect(
    resolveVimDirectory("/checkouts/other/src", "/checkouts/other", true, "project-root"),
  ).toBe("/checkouts/other/src");
});
