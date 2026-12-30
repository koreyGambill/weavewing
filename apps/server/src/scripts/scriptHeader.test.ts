import { describe, expect, it } from "@effect/vitest";
import { parseScriptHeader, scriptLaunch } from "./scriptHeader.ts";

describe("parseScriptHeader", () => {
  it.each([
    [
      "shell",
      "#!/bin/sh\n# Weavewing: Open pull requests\n# About: Lists them.\n# Output: a.html\n# Time limit: 30 minutes\n",
    ],
    [
      "JavaScript",
      "// weavewing: Open pull requests\r\n// about: Lists them.\r\n// output: a.html\r\n// time limit: 30\r\n",
    ],
    [
      "a block comment",
      "/* Weavewing: Open pull requests */\n * About: Lists them.\n * Output: a.html\n * Time limit: 30 */",
    ],
    [
      "batch",
      "@echo off\nREM Weavewing: Open pull requests\nREM About: Lists them.\nREM Output: a.html\nREM Time limit: 30",
    ],
  ])("reads the header of %s", (_style, text) => {
    expect(parseScriptHeader(text)).toEqual({
      name: "Open pull requests",
      about: "Lists them.",
      outputFile: "a.html",
      timeLimitMinutes: 30,
    });
  });

  it.each([
    ["no name line", "#!/bin/sh\n# About: something\n"],
    ["an empty name", "# Weavewing:\n"],
    ["a name far below the top", `${"#\n".repeat(20)}# Weavewing: Late\n`],
  ])("finds none with %s", (_case, text) => {
    expect(parseScriptHeader(text)).toBeNull();
  });

  it("limits the time to ten minutes unless the header says otherwise", () => {
    expect(parseScriptHeader("# Weavewing: A\n# Time limit: soon")?.timeLimitMinutes).toBe(10);
  });
});

it("reads a hostile file of one megabyte without a noticeable wait", () => {
  const long = " ".repeat(1_000_000);
  const before = process.cpuUsage().user;
  expect(parseScriptHeader(`# weavewing: a${long}b`)?.name).toMatch(/^a/);
  expect(parseScriptHeader(`#${long}weavewing${long}`)).toBeNull();
  expect(scriptLaunch("/s/a", `#!/bin/sh a${long}b`, "linux", undefined)).toHaveProperty("command");
  expect(process.cpuUsage().user - before).toBeLessThan(500_000);
});

describe("scriptLaunch", () => {
  it.each([
    ["linux", "/s/a.sh", "#!/bin/sh\n", { command: "/bin/sh", args: ["/s/a.sh"] }],
    [
      "darwin",
      "/s/a",
      "#! /usr/bin/env -S deno run\r\n",
      { command: "/usr/bin/env", args: ["-S deno run", "/s/a"] },
    ],
    ["linux", "/s/notes.md", "# Notes\n", null],
    [
      "win32",
      "C:\\s\\a.PS1",
      "",
      {
        command: "powershell.exe",
        args: ["-NoProfile", "-NonInteractive", "-File", "C:\\s\\a.PS1"],
      },
    ],
    ["win32", "C:\\s\\a.cmd", "", { command: "C:\\s\\a.cmd", args: [] }],
    ["win32", "C:\\s\\a.txt", "#!/bin/sh\n", null],
  ] as const)("on %s starts %s", (platform, path, text, launch) => {
    expect(scriptLaunch(path, text, platform, undefined)).toEqual(launch);
  });

  it("says that a shell script needs Git Bash on Windows", () => {
    expect(scriptLaunch("C:\\s\\a.sh", "", "win32", undefined)).toHaveProperty("unavailable");
    expect(scriptLaunch("C:\\s\\a.sh", "", "win32", "C:\\bash.exe")).toEqual({
      command: "C:\\bash.exe",
      args: ["C:\\s\\a.sh"],
    });
  });
});
