import { expect, it } from "vite-plus/test";

import {
  clearTerminalThemeMatch,
  createTerminalThemeInput,
  moveTerminalThemeMatch,
  terminalThemeMatchKey,
  useTerminalThemeMatches,
} from "./terminalThemeRules";

it("sticks to a matched rule across subsequent commands until another rule matches or it is cleared", () => {
  const key = terminalThemeMatchKey("machine", "thread", "terminal");
  const other = terminalThemeMatchKey("machine", "thread", "other");
  const rules = [
    { id: "invalid", pattern: "[", themeId: "", accent: "#112233" },
    {
      id: "production",
      pattern: String.raw`^ssh\s+.*\bproduction\b`,
      themeId: "",
      accent: "#e24b4b",
    },
    {
      id: "staging",
      pattern: String.raw`^ssh\s+.*\bstaging\b`,
      themeId: "dracula",
      accent: "#eab308",
    },
  ];
  const input = createTerminalThemeInput(key, () => rules);
  using cleanup = new DisposableStack();
  cleanup.defer(() => {
    clearTerminalThemeMatch(key);
    clearTerminalThemeMatch(other);
  });

  input("\x1b[I", false);
  input("ssh ", false);
  input("\x1b[200~production\n\x1b[201~", false);
  input("\x1b[<0;10;5M", false);
  expect(useTerminalThemeMatches.getState()[key]).toBeUndefined();
  input("\r", false);
  expect(useTerminalThemeMatches.getState()[key]).toBe("production");
  expect(useTerminalThemeMatches.getState()[other]).toBeUndefined();
  input("ssh staging\r", true);
  expect(useTerminalThemeMatches.getState()[key]).toBe("production");
  input("echo done\r", false);
  expect(useTerminalThemeMatches.getState()[key]).toBe("production");
  input("\x1b[A", false);
  input("\r", false);
  expect(useTerminalThemeMatches.getState()[key]).toBe("production");
  input("ssh staging\r", false);
  expect(useTerminalThemeMatches.getState()[key]).toBe("staging");
  moveTerminalThemeMatch(key, other);
  expect(useTerminalThemeMatches.getState()[key]).toBeUndefined();
  expect(useTerminalThemeMatches.getState()[other]).toBe("staging");
  clearTerminalThemeMatch(other);
  expect(useTerminalThemeMatches.getState()[other]).toBeUndefined();
});

it("does not match a line after editing input it cannot reconstruct", () => {
  const key = terminalThemeMatchKey("machine", "thread", "edited");
  const input = createTerminalThemeInput(key, () => [
    { id: "production", pattern: "^ssh production$", themeId: "", accent: "#e24b4b" },
  ]);
  using cleanup = new DisposableStack();
  cleanup.defer(() => clearTerminalThemeMatch(key));
  input("ssh production", false);
  input("\x1b[D", false);
  input("\r", false);
  expect(useTerminalThemeMatches.getState()[key]).toBeUndefined();
  input("ssh productioo\x7fn\r", false);
  expect(useTerminalThemeMatches.getState()[key]).toBe("production");
});
