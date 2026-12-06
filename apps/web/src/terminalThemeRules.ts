import * as Schema from "effect/Schema";
import { create } from "zustand";

import { useLocalStorage } from "./hooks/useLocalStorage";

const TerminalThemeRule = Schema.Struct({
  id: Schema.String,
  pattern: Schema.String,
  themeId: Schema.String,
  accent: Schema.String,
});
const TerminalThemeRules = Schema.Array(TerminalThemeRule);
const STORAGE_KEY = "t3code:terminal-theme-rules";
const EMPTY_RULES: typeof TerminalThemeRules.Type = [];
const MAX_COMMAND_LENGTH = 1024;

export function useTerminalThemeRules() {
  return useLocalStorage(STORAGE_KEY, EMPTY_RULES, TerminalThemeRules);
}

export function terminalThemePattern(pattern: string): RegExp | null {
  try {
    return pattern ? new RegExp(pattern, "u") : null;
  } catch {
    return null;
  }
}

export const useTerminalThemeMatches = create<Readonly<Record<string, string>>>(() => ({}));

export function clearTerminalThemeMatch(key: string) {
  useTerminalThemeMatches.setState((current) => {
    if (!(key in current)) return current;
    const next = { ...current };
    delete next[key];
    return next;
  }, true);
}

export function createTerminalThemeInput(
  key: string,
  readRules: () => typeof TerminalThemeRules.Type,
) {
  let line = "";
  let known = true;

  return (data: string, shellBusy: boolean) => {
    const rules = readRules();
    if (!rules.length || shellBusy) {
      line = "";
      known = true;
      return;
    }
    const paste = data.startsWith("\x1b[200~") && data.endsWith("\x1b[201~");
    const input = paste ? data.slice(6, -6) : data;
    if (paste && /[\r\n]/u.test(input)) {
      known = false;
      line = "";
      return;
    }
    if (input.startsWith("\x1b")) {
      known = false;
      line = "";
      return;
    }

    for (const character of input) {
      if (character === "\r" || character === "\n") {
        const command = line.trim();
        const match =
          known && command
            ? rules.find(({ pattern }) => terminalThemePattern(pattern)?.test(command))
            : undefined;
        if (match) useTerminalThemeMatches.setState({ [key]: match.id });
        else if (!known || command) clearTerminalThemeMatch(key);
        line = "";
        known = true;
      } else if (character === "\x15" || character === "\x03") {
        line = "";
        known = true;
      } else if (character === "\x7f" || character === "\b") {
        line = Array.from(line).slice(0, -1).join("");
      } else if (character < " " || line.length >= MAX_COMMAND_LENGTH) {
        known = false;
        line = "";
      } else if (known) {
        line += character;
      }
    }
  };
}
