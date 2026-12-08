import { expect, it } from "vite-plus/test";

import {
  clearTerminalThemeMatch,
  createTerminalThemeInput,
  useTerminalThemeMatches,
} from "./terminalThemeRules";

it("matches a submitted SSH command only in its terminal and clears on the next command", () => {
  const key = "machine:thread:terminal";
  const other = "machine:thread:other";
  const rules = [
    { id: "invalid", pattern: "[", themeId: "", accent: "#112233" },
    {
      id: "production",
      pattern: String.raw`^ssh\s+.*\bproduction\b`,
      themeId: "",
      accent: "#e24b4b",
    },
  ];
  const input = createTerminalThemeInput(key, () => rules);
  using cleanup = new DisposableStack();
  cleanup.defer(() => clearTerminalThemeMatch(key));

  input("ssh ", false);
  input("\x1b[200~production\x1b[201~", false);
  expect(useTerminalThemeMatches.getState()[key]).toBeUndefined();
  input("\r", false);
  expect(useTerminalThemeMatches.getState()[key]).toBe("production");
  expect(useTerminalThemeMatches.getState()[other]).toBeUndefined();
  input("exit\r", true);
  expect(useTerminalThemeMatches.getState()[key]).toBe("production");
  input("echo done\r", false);
  expect(useTerminalThemeMatches.getState()[key]).toBeUndefined();
});

it("does not match a line after editing input it cannot reconstruct", () => {
  const key = "machine:thread:edited";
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
