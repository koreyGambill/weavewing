import { expect, it } from "vite-plus/test";
import { fileVimCommand, resolveVimDirectory, vimShellSupport } from "./fileVimCommand";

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

it.each(['"', "'", ..."‘’‚‛“”„‟$%`!&^()|<>,;=@#{}[]~:"])(
  "rejects Windows shell metacharacter %s in paths",
  (character) => {
    expect(fileVimCommand("C:/work", `C:/work/name${character}.txt`, true)).toBeNull();
    expect(fileVimCommand(`C:/work${character}`, null, true)).toBeNull();
    expect(fileVimCommand("C:/work", `C:/work/folder${character}/file.txt`, true)).toBeNull();
  },
);

it("rejects a trailing Windows argument backslash and unexpanded home paths", () => {
  expect(fileVimCommand("C:/work", "C:/work/file\\", true)).toBeNull();
  expect(fileVimCommand("C:/work", "C:/work/file/", true)).toBeNull();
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

it("accepts Unicode letters, combining marks, digits, spaces and dots in Windows paths", () => {
  expect(fileVimCommand("C:/作業. folder", "C:/作業. folder/資料/e\u0301 ٢.+-_.txt", true)).toBe(
    'vim -- ".\\資料\\e\u0301 ٢.+-_.txt"\r',
  );
  expect(fileVimCommand("C:/作業. folder", null, true)).toBe("vim -- .\r");
  expect(fileVimCommand("C:/work", "D:/資料/file.txt", true)).toBe('vim -- "D:/資料/file.txt"\r');
});

it.each([
  "C:/work/nul",
  "C:/work/CON.txt",
  "C:/work/com1/file.txt",
  "C:/work/lpt9",
  "C:/work/name.",
  "C:/work/name ",
  "C:/work/folder./file.txt",
])("rejects Windows path %s that Win32 would open as another file", (path) => {
  expect(fileVimCommand("C:/work", path, true)).toBeNull();
});

it("accepts Windows names that only start like device names", () => {
  expect(fileVimCommand("C:/work", "C:/work/console.txt", true)).toBe('vim -- ".\\console.txt"\r');
  expect(fileVimCommand("C:/work", "C:/work/com10", true)).toBe('vim -- ".\\com10"\r');
});

it.each([
  { directory: "/work", windows: false, overhead: "cd -- '/work' && vim -- './'\r" },
  { directory: "C:/work", windows: true, overhead: 'vim -- ".\\"\r' },
])(
  "limits the typed command to 768 UTF-8 bytes from $directory",
  ({ directory, windows, overhead }) => {
    const bytes = 768 - overhead.length;
    const name = "界".repeat(Math.floor(bytes / 3)) + "a".repeat(bytes % 3);
    const path = `${directory}/${name}`;
    const command = fileVimCommand(directory, path, windows);
    expect(command).not.toBeNull();
    expect(new TextEncoder().encode(command ?? "").byteLength).toBe(768);
    expect(fileVimCommand(directory, `${path}a`, windows)).toBeNull();
  },
);

it.each([
  [
    { os: "linux", terminalShell: "posix" },
    { supported: true, windows: false },
  ],
  [
    { os: "darwin", terminalShell: "fish" },
    { supported: true, windows: false },
  ],
  [
    { os: "windows", terminalShell: "powershell" },
    { supported: true, windows: true },
  ],
  [
    { os: "windows", terminalShell: "cmd" },
    { supported: true, windows: true },
  ],
] as const)("offers Vim for %o", (platform, support) => {
  expect(vimShellSupport(platform)).toEqual(support);
});

it.each([
  [{ os: "linux", terminalShell: "other" }, "Bourne-compatible shell or fish"],
  [{ os: "darwin", terminalShell: "powershell" }, "Bourne-compatible shell or fish"],
  [{ os: "windows", terminalShell: "posix" }, "PowerShell or cmd"],
  [{ os: "linux", terminalShell: undefined }, "Update this environment's server"],
] as const)("refuses Vim for %o with a reason", (platform, reason) => {
  const support = vimShellSupport(platform);
  expect(support.supported).toBe(false);
  expect(support.supported ? null : support.reason).toContain(reason);
});

it("does not offer Vim on an unknown platform or before the platform loads", () => {
  expect(vimShellSupport({ os: "unknown", terminalShell: "posix" })).toEqual({
    supported: false,
    reason: null,
  });
  expect(vimShellSupport(undefined)).toEqual({ supported: false, reason: null });
});
