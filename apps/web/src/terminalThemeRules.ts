import * as Schema from "effect/Schema";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { useLocalStorage } from "./hooks/useLocalStorage";
import { resolveStorage } from "./lib/storage";

const TerminalThemeRule = Schema.Struct({
  id: Schema.String,
  pattern: Schema.String,
  themeId: Schema.String,
  accent: Schema.String,
});
const TerminalThemeRules = Schema.Array(TerminalThemeRule);
const STORAGE_KEY = "weave:terminal-theme-rules";
const MATCHES_STORAGE_KEY = "weave:terminal-theme-matches";
const EMPTY_RULES: typeof TerminalThemeRules.Type = [];
const MAX_COMMAND_LENGTH = 1024;
const MAX_COMPILED_PATTERNS = 256;
// Focus and mouse reports do not edit the shell line, so switching panes must not poison matching.
const IGNORED_TERMINAL_ESCAPE = /^\x1b(?:\[[IO]|\[<[0-9;]+[Mm]|\[M[\s\S]{3})$/u;

const compiledPatternCache = new Map<string, RegExp | null>();

export function terminalThemeMatchKey(
  environmentId: string,
  threadId: string,
  terminalId: string,
): string {
  return `${environmentId}:${threadId}:${terminalId}`;
}

export function useTerminalThemeRules() {
  return useLocalStorage(STORAGE_KEY, EMPTY_RULES, TerminalThemeRules);
}

export function terminalThemePattern(pattern: string): RegExp | null {
  if (!pattern) return null;
  const cached = compiledPatternCache.get(pattern);
  if (cached !== undefined) return cached;
  let compiled: RegExp | null;
  try {
    compiled = new RegExp(pattern, "u");
  } catch {
    compiled = null;
  }
  if (compiledPatternCache.size >= MAX_COMPILED_PATTERNS) compiledPatternCache.clear();
  compiledPatternCache.set(pattern, compiled);
  return compiled;
}

export const useTerminalThemeMatches = create<Readonly<Record<string, string>>>()(
  persist(() => ({}), {
    name: MATCHES_STORAGE_KEY,
    storage: createJSONStorage(() =>
      resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
    ),
    merge: (persisted) => {
      if (typeof persisted !== "object" || persisted === null || Array.isArray(persisted)) {
        return {};
      }
      return Object.fromEntries(
        Object.entries(persisted).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      );
    },
  }),
);

export function setTerminalThemeMatch(key: string, ruleId: string) {
  useTerminalThemeMatches.setState((current) =>
    current[key] === ruleId ? current : { ...current, [key]: ruleId },
  );
}

export function clearTerminalThemeMatch(key: string) {
  useTerminalThemeMatches.setState((current) => {
    if (!(key in current)) return current;
    const next = { ...current };
    delete next[key];
    return next;
  }, true);
}

export function clearTerminalThemeMatches(keys: Iterable<string>) {
  useTerminalThemeMatches.setState((current) => {
    let next: Record<string, string> | null = null;
    for (const key of keys) {
      if (!(key in current)) continue;
      next ??= { ...current };
      delete next[key];
    }
    return next ?? current;
  }, true);
}

export function moveTerminalThemeMatch(fromKey: string, toKey: string) {
  if (fromKey === toKey) return;
  useTerminalThemeMatches.setState((current) => {
    const matchId = current[fromKey];
    if (matchId === undefined) {
      if (!(toKey in current)) return current;
      const next = { ...current };
      delete next[toKey];
      return next;
    }
    const next = { ...current, [toKey]: matchId };
    delete next[fromKey];
    return next;
  }, true);
}

export function createTerminalThemeInput(
  key: string,
  readRules: () => typeof TerminalThemeRules.Type,
) {
  let line = "";
  let known = true;

  return (data: string, alternateScreen: boolean) => {
    const rules = readRules();
    if (!rules.length || alternateScreen) {
      line = "";
      known = true;
      return;
    }
    const paste = data.startsWith("\x1b[200~") && data.endsWith("\x1b[201~");
    const rawInput = paste ? data.slice(6, -6) : data;
    const input = paste ? rawInput.replace(/[\r\n]+$/u, "") : rawInput;
    if (paste && /[\r\n]/u.test(input)) {
      known = false;
      line = "";
      return;
    }
    if (!paste && IGNORED_TERMINAL_ESCAPE.test(input)) {
      return;
    }
    if (!paste && input.startsWith("\x1b")) {
      known = /[\r\n]$/u.test(input);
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
        if (match) setTerminalThemeMatch(key, match.id);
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
