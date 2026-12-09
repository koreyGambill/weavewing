import { expect, it } from "vite-plus/test";
import { fileVimCommand, resolveVimDirectory } from "./fileVimCommand";

it("keeps the interactive vim alias and quotes its file argument", () => {
  expect(fileVimCommand("/work", "/work/a file's $name.txt", false)).toBe(
    "cd -- '/work' && vim -- './a file'\\''s $name.txt'\r",
  );
  expect(fileVimCommand("C:\\Work", "C:\\Work\\a file name.txt", true)).toBe(
    'vim -- ".\\a file name.txt"\r',
  );
  expect(fileVimCommand("/work", "/work/slash\\.txt", false)).toBe(
    "cd -- '/work' && vim -- './slash'\\\\'.txt'\r",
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

it.each(['"', "'", ..."‘’‚‛“”„‟", "$", "%", "`", "!"])(
  "rejects Windows shell metacharacter %s in paths",
  (character) => {
    expect(fileVimCommand("C:/work", `C:/work/name${character}.txt`, true)).toBeNull();
    expect(fileVimCommand(`C:/work${character}`, null, true)).toBeNull();
  },
);

it("rejects a trailing Windows argument backslash and unexpanded home paths", () => {
  expect(fileVimCommand("C:/work", "C:/work/file\\", true)).toBeNull();
  expect(fileVimCommand("~/work", null, false)).toBeNull();
  expect(fileVimCommand("/work", "~/work/file", false)).toBeNull();
});

it.each(["nested/a.txt", "a.txt", "-a.txt", "+a.txt"])(
  "passes %s relative to the starting directory",
  (file) => {
    expect(fileVimCommand("/work", `/work/${file}`, false)).toBe(
      `cd -- '/work' && vim -- './${file}'\r`,
    );
  },
);

it("keeps Unicode dashes and nonbreaking spaces inside the Windows argument", () => {
  expect(fileVimCommand("C:/work", "C:/work/—name here", true)).toBe('vim -- ".\\—name here"\r');
});
