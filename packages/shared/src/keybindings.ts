import {
  type KeybindingRule,
  type KeybindingShortcut,
  type KeybindingWhenNode,
  MAX_KEYBINDINGS_COUNT,
  MAX_WHEN_EXPRESSION_DEPTH,
  MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
  type ResolvedKeybindingRule,
  type ResolvedKeybindingsConfig,
  THREAD_JUMP_KEYBINDING_COMMANDS,
} from "@weave/contracts";

export {
  EVENT_CODE_SHORTCUT_KEYS,
  isMacPlatform,
  createKeybindingShortcutMatcher,
  matchesKeybindingShortcut,
  matchesKeybindingShortcutModifiers,
  normalizeEventKey,
  resolveEventKeys,
  shortcutKeyFromEvent,
  leaderShortcutKey,
  type ShortcutEventLike,
  type ShortcutModifierStateLike,
} from "./keybindingMatching.ts";

export const US_SHIFTED_TO_UNSHIFTED_KEYS: ReadonlyMap<string, string> = new Map([
  ["!", "1"],
  ["@", "2"],
  ["#", "3"],
  ["$", "4"],
  ["%", "5"],
  ["^", "6"],
  ["&", "7"],
  ["*", "8"],
  ["(", "9"],
  [")", "0"],
  ["~", "`"],
  ["_", "-"],
  ["+", "="],
  ["{", "["],
  ["}", "]"],
  ["|", "\\"],
  [":", ";"],
  ['"', "'"],
  ["<", ","],
  [">", "."],
  ["?", "/"],
]);

type WhenToken =
  | { type: "identifier"; value: string }
  | { type: "not" }
  | { type: "and" }
  | { type: "or" }
  | { type: "lparen" }
  | { type: "rparen" };

export const CLASSIC_KEYBINDINGS: ReadonlyArray<KeybindingRule> = [
  { key: "mod+b", command: "sidebar.toggle", when: "isMac || !terminalFocus" },
  { key: "mod+shift+b", command: "toolSidebar.toggle", when: "isMac" },
  { key: "mod+alt+shift+b", command: "toolSidebar.toggle", when: "!isMac" },
  { key: "f6", command: "workspace.focusNext", when: "!terminalFocus" },
  { key: "shift+f6", command: "workspace.focusPrevious", when: "!terminalFocus" },
  // Some browsers keep plain F6 for their own toolbars; mod+F6 reaches the page in all of them.
  { key: "mod+f6", command: "workspace.focusNext" },
  { key: "mod+shift+f6", command: "workspace.focusPrevious" },
  { key: "ctrl+alt+arrowleft", command: "workspace.tile.focusLeft" },
  { key: "ctrl+alt+arrowright", command: "workspace.tile.focusRight" },
  { key: "ctrl+alt+arrowup", command: "workspace.tile.focusUp" },
  { key: "ctrl+alt+arrowdown", command: "workspace.tile.focusDown" },
  { key: "ctrl+alt+h", command: "workspace.tile.focusLeft" },
  { key: "ctrl+alt+j", command: "workspace.tile.focusDown" },
  { key: "ctrl+alt+k", command: "workspace.tile.focusUp" },
  { key: "ctrl+alt+l", command: "workspace.tile.focusRight" },
  { key: "ctrl+alt+shift+arrowleft", command: "workspace.tile.splitLeft" },
  { key: "ctrl+alt+shift+arrowright", command: "workspace.tile.splitRight" },
  { key: "ctrl+alt+shift+arrowup", command: "workspace.tile.splitUp" },
  { key: "ctrl+alt+shift+arrowdown", command: "workspace.tile.splitDown" },
  { key: "ctrl+alt+enter", command: "workspace.tile.maximize" },
  { key: "ctrl+alt+r", command: "workspace.tile.resize" },
  { key: "ctrl+alt+f", command: "workspace.tile.focusPair" },
  { key: "ctrl+alt+s", command: "workspace.tile.swap" },
  { key: "ctrl+alt+p", command: "workspace.tile.float" },
  // Ctrl+Alt+T opens a terminal on GNOME.
  { key: "ctrl+alt+o", command: "workspace.tile.newTab" },
  // Browsers keep Cmd/Ctrl+T for their own tabs.
  { key: "mod+t", command: "workspace.tile.newTab", when: "isDesktop" },
  { key: "ctrl+alt+w", command: "workspace.tile.closeTab" },
  { key: "mod+w", command: "workspace.tile.closeTab" },
  { key: "mod+shift+w", command: "workspace.tile.closeAllTabs" },
  { key: "ctrl+alt+.", command: "workspace.tile.actions" },
  { key: "ctrl+shift+tab", command: "workspace.tile.previousTab" },
  { key: "ctrl+alt+[", command: "workspace.tile.previousTab" },
  { key: "ctrl+tab", command: "workspace.tile.nextTab" },
  { key: "ctrl+alt+]", command: "workspace.tile.nextTab" },
  { key: "mod+[", command: "navigation.back", when: "!terminalFocus" },
  { key: "mod+]", command: "navigation.forward", when: "!terminalFocus" },
  { key: "mod+j", command: "terminal.dropdown" },
  { key: "mod+alt+i", command: "threadContext.toggle" },
  { key: "mod+shift+b", command: "threadPanel.toggle", when: "!isMac && !terminalFocus" },
  { key: "mod+shift+d", command: "composer.dictation", when: "!terminalFocus" },
  { key: "mod+shift+t", command: "view.reopenClosed", when: "isMac || !terminalFocus" },
  { key: "mod+d", command: "diff.toggle", when: "!terminalFocus" },
  { key: "mod+r", command: "preview.refresh", when: "previewFocus" },
  { key: "mod+l", command: "preview.focusUrl", when: "previewFocus" },
  { key: "mod+=", command: "preview.zoomIn", when: "previewFocus" },
  { key: "mod++", command: "preview.zoomIn", when: "previewFocus" },
  { key: "mod+-", command: "preview.zoomOut", when: "previewFocus" },
  { key: "mod+0", command: "preview.resetZoom", when: "previewFocus" },
  { key: "mod+f", command: "preview.find", when: "previewFocus" },
  { key: "mod+f", command: "terminal.find", when: "terminalFocus" },
  { key: "mod+k", command: "search.toggle" },
  { key: "ctrl+k", command: "search.toggle", when: "isMac" },
  { key: "mod+p", command: "commandPalette.toggle" },
  { key: "mod+shift+f", command: "projectSearch.toggle", when: "!terminalFocus" },
  { key: "mod+u", command: "usage.open", when: "!terminalFocus" },
  { key: "mod+alt+a", command: "theme.select", when: "!terminalFocus" },
  { key: "mod+alt+shift+a", command: "appearance.cycle", when: "!terminalFocus" },
  { key: "mod+alt+shift+t", command: "themeEditor.toggle" },
  { key: "mod+s", command: "composer.stash", when: "!terminalFocus" },
  { key: "mod+shift+y", command: "composer.trackAnswer", when: "composerFocus" },
  { key: "alt+shift+enter", command: "composer.sendLater", when: "composerFocus" },
  { key: "mod+enter", command: "question.answer", when: "questionCardFocus" },
  { key: "mod+shift+enter", command: "thread.steerQueuedMessage", when: "!terminalFocus" },
  { key: "alt+arrowup", command: "thread.editQueuedMessage", when: "composerFocus" },
  { key: "mod+enter", command: "composer.sendAlternate", when: "composerFocus && turnRunning" },
  {
    key: "mod+enter",
    command: "composer.sendBackground",
    when: "composerFocus && draftThreadRoute",
  },
  {
    key: "mod+alt+enter",
    command: "composer.sendBackground",
    when: "composerFocus && draftThreadRoute",
  },
  {
    key: "mod+alt+enter",
    command: "composer.sendAndNewThread",
    when: "composerFocus && !draftThreadRoute",
  },
  { key: "mod+n", command: "chat.new", when: "!terminalFocus" },
  { key: "mod+shift+n", command: "chat.newLocal", when: "!terminalFocus" },
  { key: "mod+f", command: "chat.find", when: "!terminalFocus && !previewFocus" },
  { key: "mod+shift+m", command: "modelPicker.toggle", when: "!terminalFocus" },
  { key: "mod+shift+h", command: "composer.host", when: "!terminalFocus" },
  { key: "mod+shift+e", command: "composer.effort", when: "!terminalFocus" },
  { key: "mod+shift+a", command: "composer.mode", when: "!terminalFocus" },
  { key: "mod+shift+x", command: "composer.workspace", when: "!terminalFocus" },
  { key: "mod+shift+g", command: "composer.branch", when: "!terminalFocus" },
  { key: "mod+shift+l", command: "composer.previousWorktree", when: "!terminalFocus" },
  { key: "mod+shift+arrowup", command: "modelPicker.previousProvider", when: "modelPickerOpen" },
  { key: "mod+shift+arrowdown", command: "modelPicker.nextProvider", when: "modelPickerOpen" },
  { key: "mod+o", command: "editor.openFavorite", when: "isMac || !terminalFocus" },
  { key: "mod+shift+o", command: "projectPicker.open", when: "!terminalFocus" },
  { key: "ctrl+alt+m", command: "projectPicker.nextMachine", when: "!terminalFocus" },
  { key: "ctrl+alt+shift+m", command: "projectPicker.allMachines", when: "!terminalFocus" },
  { key: "mod+shift+[", command: "thread.previous", when: "!isMac" },
  { key: "mod+shift+]", command: "thread.next", when: "!isMac" },
  // Cmd+Shift+[ ] cycles tabs in every Mac app, so threads move to Ctrl+Cmd there.
  { key: "ctrl+meta+[", command: "thread.previous", when: "isMac" },
  { key: "ctrl+meta+]", command: "thread.next", when: "isMac" },
  { key: "mod+shift+k", command: "thread.previous", when: "isMac || !terminalFocus" },
  { key: "mod+shift+j", command: "thread.next", when: "isMac || !terminalFocus" },
  { key: "mod+arrowup", command: "thread.previous", when: "!terminalFocus" },
  { key: "mod+arrowdown", command: "thread.next", when: "!terminalFocus" },
  { key: "mod+shift+[", command: "workspace.tile.previousTab", when: "isMac" },
  { key: "mod+shift+]", command: "workspace.tile.nextTab", when: "isMac" },
  { key: "f8", command: "waiting.next", when: "!terminalFocus" },
  { key: "ctrl+alt+n", command: "profile.next" },
  ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n) => ({
    key: `ctrl+alt+${n}`,
    command: `profile.open.${n}` as const,
  })),
  { key: "mod+shift+c", command: "thread.copyReference", when: "!terminalFocus" },
  { key: "mod+shift+s", command: "thread.settle", when: "!terminalFocus" },
  { key: "mod+shift+p", command: "thread.pin", when: "!terminalFocus" },
  { key: "mod+z", command: "thread.undo", when: "!terminalFocus && !editableFocus" },
  ...THREAD_JUMP_KEYBINDING_COMMANDS.map((command, index) => ({
    key: `mod+${index + 1}`,
    command,
    when: "!modelPickerOpen && isDesktop && (isMac || !terminalFocus)",
  })),
  ...MODEL_PICKER_JUMP_KEYBINDING_COMMANDS.map((command, index) => ({
    key: `mod+${index + 1}`,
    command,
    when: "modelPickerOpen && isDesktop",
  })),
  { key: "mod+n", command: "terminal.dropdownNewSession", when: "dropdownTerminalFocus" },
  ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n) => ({
    key: `mod+${n}`,
    command: `terminal.dropdownTab.${n}` as const,
    when: "dropdownTerminalFocus",
  })),
  { key: "c", command: "usage.cost", when: "usagePageOpen" },
  { key: "t", command: "usage.tokens", when: "usagePageOpen" },
  { key: "l", command: "usage.limits", when: "usagePageOpen" },
  { key: "mod+shift+1", command: "usage.period.day", when: "usagePageOpen" },
  { key: "mod+shift+2", command: "usage.period.week", when: "usagePageOpen" },
  { key: "mod+shift+3", command: "usage.period.month", when: "usagePageOpen" },
  { key: "mod+shift+4", command: "usage.period.quarter", when: "usagePageOpen" },
];

const LEADER_KEYBINDINGS: ReadonlyArray<KeybindingRule> = [
  { key: "leader %", command: "workspace.tile.splitRight" },
  { key: 'leader "', command: "workspace.tile.splitDown" },
  { key: "leader h", command: "workspace.tile.focusLeft" },
  { key: "leader arrowleft", command: "workspace.tile.focusLeft" },
  { key: "leader j", command: "workspace.tile.focusDown" },
  { key: "leader arrowdown", command: "workspace.tile.focusDown" },
  { key: "leader k", command: "workspace.tile.focusUp" },
  { key: "leader arrowup", command: "workspace.tile.focusUp" },
  { key: "leader l", command: "workspace.tile.focusRight" },
  { key: "leader arrowright", command: "workspace.tile.focusRight" },
  { key: "leader x", command: "workspace.tile.closeTab" },
  { key: "leader m", command: "workspace.tile.maximize" },
  { key: "leader shift+m", command: "terminal.dropdownExpand" },
  { key: "leader shift+p", command: "terminal.dropdownPin" },
  { key: "leader 0", command: "workspace.tile.swap" },
  { key: "leader space", command: "workspace.tile.rotate" },
  { key: "leader t", command: "workspace.tile.newTab" },
  { key: "leader a", command: "workspace.tile.chooseArea", when: "dropdownTerminalFocus" },
  { key: "leader n", command: "workspace.tile.nextTab" },
  { key: "leader p", command: "workspace.tile.previousTab" },
  { key: "leader f", command: "workspace.tile.float" },
  { key: "leader r", command: "workspace.tile.resize" },
  { key: "leader .", command: "workspace.tile.actions" },
  { key: "leader /", command: "search.toggle" },
  { key: "leader :", command: "commandPalette.toggle" },
  ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n) => ({
    key: `leader ${n}`,
    command: `workspace.tile.focus.${n}` as const,
  })),
];

export function isClassicTileDefault(rule: KeybindingRule): boolean {
  return (
    rule.command.startsWith("workspace.tile.") &&
    rule.key.startsWith("ctrl+alt+") &&
    CLASSIC_KEYBINDINGS.some(
      (entry) =>
        entry.command === rule.command && entry.key === rule.key && entry.when === rule.when,
    )
  );
}

export const DEFAULT_KEYBINDINGS: ReadonlyArray<KeybindingRule> = [
  ...CLASSIC_KEYBINDINGS.filter((rule) => !isClassicTileDefault(rule)),
  ...LEADER_KEYBINDINGS,
  ...(["h", "j", "k", "l"] as const).map((key, index) => ({
    key: `alt+${key}`,
    command: (
      [
        "workspace.tile.resizeLeft",
        "workspace.tile.resizeDown",
        "workspace.tile.resizeUp",
        "workspace.tile.resizeRight",
      ] as const
    )[index]!,
  })),
  { key: "ctrl+a", command: "keybindings.leader" },
];

export function leaderEnabled(config: ResolvedKeybindingsConfig): boolean {
  const binding = config.findLast((rule) => rule.command === "keybindings.leader");
  return !(binding?.whenAst?.type === "identifier" && binding.whenAst.name === "false");
}

export function defaultKeybindingsForMode(enabled: boolean): ReadonlyArray<KeybindingRule> {
  return enabled
    ? DEFAULT_KEYBINDINGS
    : [
        ...CLASSIC_KEYBINDINGS,
        ...DEFAULT_KEYBINDINGS.filter(
          (rule) =>
            rule.command.startsWith("workspace.tile.resize") &&
            rule.command !== "workspace.tile.resize",
        ),
        { key: "ctrl+a", command: "keybindings.leader", when: "false" },
      ];
}

function normalizeKeyToken(token: string): string {
  if (token === "space") return " ";
  if (token === "esc") return "escape";
  return token;
}

export function parseKeybindingShortcut(value: string): KeybindingShortcut | null {
  if (value.startsWith("leader ")) {
    const raw = value.slice(7);
    // Shift with a letter is the only modified key after the leader; punctuation already carries it.
    const shifted = /^shift\+[a-z]$/i.test(raw);
    const key = shifted ? raw.slice(6) : raw;
    if (
      !(key.length === 1 && !/\s|\+/.test(key)) &&
      !/^(space|escape|enter|tab|arrowleft|arrowright|arrowup|arrowdown)$/.test(key)
    )
      return null;
    return {
      key: `leader ${shifted ? "shift+" : ""}${normalizeKeyToken(key.toLowerCase())}`,
      leader: true,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      modKey: false,
    };
  }
  if (value.trim() === "leader") return null;
  const rawTokens = value
    .toLowerCase()
    .split("+")
    .map((token) => token.trim());
  const tokens = [...rawTokens];
  let trailingEmptyCount = 0;
  while (tokens[tokens.length - 1] === "") {
    trailingEmptyCount += 1;
    tokens.pop();
  }
  if (trailingEmptyCount > 0) {
    tokens.push("+");
  }
  if (tokens.some((token) => token.length === 0)) {
    return null;
  }
  if (tokens.length === 0) return null;

  let key: string | null = null;
  let metaKey = false;
  let ctrlKey = false;
  let shiftKey = false;
  let altKey = false;
  let modKey = false;

  for (const token of tokens) {
    switch (token) {
      case "cmd":
      case "meta":
        metaKey = true;
        break;
      case "ctrl":
      case "control":
        ctrlKey = true;
        break;
      case "shift":
        shiftKey = true;
        break;
      case "alt":
      case "option":
        altKey = true;
        break;
      case "mod":
        modKey = true;
        break;
      default: {
        if (key !== null) return null;
        key = normalizeKeyToken(token);
      }
    }
  }

  if (key === null) return null;
  return {
    key,
    metaKey,
    ctrlKey,
    shiftKey,
    altKey,
    modKey,
  };
}

function tokenizeWhenExpression(expression: string): WhenToken[] | null {
  const tokens: WhenToken[] = [];
  let index = 0;

  while (index < expression.length) {
    const current = expression[index];
    if (!current) break;

    if (/\s/.test(current)) {
      index += 1;
      continue;
    }
    if (expression.startsWith("&&", index)) {
      tokens.push({ type: "and" });
      index += 2;
      continue;
    }
    if (expression.startsWith("||", index)) {
      tokens.push({ type: "or" });
      index += 2;
      continue;
    }
    if (current === "!") {
      tokens.push({ type: "not" });
      index += 1;
      continue;
    }
    if (current === "(") {
      tokens.push({ type: "lparen" });
      index += 1;
      continue;
    }
    if (current === ")") {
      tokens.push({ type: "rparen" });
      index += 1;
      continue;
    }

    const identifier = /^[A-Za-z_][A-Za-z0-9_.-]*/.exec(expression.slice(index));
    if (!identifier) {
      return null;
    }
    tokens.push({ type: "identifier", value: identifier[0] });
    index += identifier[0].length;
  }

  return tokens;
}

export function parseKeybindingWhenExpression(expression: string): KeybindingWhenNode | null {
  const tokens = tokenizeWhenExpression(expression);
  if (!tokens || tokens.length === 0) return null;
  let index = 0;

  const parsePrimary = (depth: number): KeybindingWhenNode | null => {
    if (depth > MAX_WHEN_EXPRESSION_DEPTH) {
      return null;
    }
    const token = tokens[index];
    if (!token) return null;

    if (token.type === "identifier") {
      index += 1;
      return { type: "identifier", name: token.value };
    }

    if (token.type === "lparen") {
      index += 1;
      const expressionNode = parseOr(depth + 1);
      const closeToken = tokens[index];
      if (!expressionNode || !closeToken || closeToken.type !== "rparen") {
        return null;
      }
      index += 1;
      return expressionNode;
    }

    return null;
  };

  const parseUnary = (depth: number): KeybindingWhenNode | null => {
    let notCount = 0;
    while (tokens[index]?.type === "not") {
      index += 1;
      notCount += 1;
      if (notCount > MAX_WHEN_EXPRESSION_DEPTH) {
        return null;
      }
    }

    let node = parsePrimary(depth);
    if (!node) return null;

    while (notCount > 0) {
      node = { type: "not", node };
      notCount -= 1;
    }

    return node;
  };

  const parseAnd = (depth: number): KeybindingWhenNode | null => {
    let left = parseUnary(depth);
    if (!left) return null;

    while (tokens[index]?.type === "and") {
      index += 1;
      const right = parseUnary(depth);
      if (!right) return null;
      left = { type: "and", left, right };
    }

    return left;
  };

  const parseOr = (depth: number): KeybindingWhenNode | null => {
    let left = parseAnd(depth);
    if (!left) return null;

    while (tokens[index]?.type === "or") {
      index += 1;
      const right = parseAnd(depth);
      if (!right) return null;
      left = { type: "or", left, right };
    }

    return left;
  };

  const ast = parseOr(0);
  if (!ast || index !== tokens.length) return null;
  return ast;
}

export function compileResolvedKeybindingRule(rule: KeybindingRule): ResolvedKeybindingRule | null {
  const shortcut = parseKeybindingShortcut(rule.key);
  if (!shortcut) return null;

  if (rule.when !== undefined) {
    const whenAst = parseKeybindingWhenExpression(rule.when);
    if (!whenAst) return null;
    return {
      command: rule.command,
      shortcut,
      whenAst,
    };
  }

  return {
    command: rule.command,
    shortcut,
  };
}

export function compileResolvedKeybindingsConfig(
  config: ReadonlyArray<KeybindingRule>,
): ResolvedKeybindingsConfig {
  const compiled: ResolvedKeybindingRule[] = [];
  for (const rule of config) {
    const result = compileResolvedKeybindingRule(rule);
    if (result) {
      compiled.push(result);
    }
  }
  return compiled.slice(-MAX_KEYBINDINGS_COUNT);
}

export const DEFAULT_RESOLVED_KEYBINDINGS = compileResolvedKeybindingsConfig(DEFAULT_KEYBINDINGS);

export function mergeWithDefaultKeybindings(
  custom: ResolvedKeybindingsConfig,
): ResolvedKeybindingsConfig {
  const defaults = leaderEnabled(custom)
    ? DEFAULT_RESOLVED_KEYBINDINGS
    : compileResolvedKeybindingsConfig(defaultKeybindingsForMode(false));
  if (custom.length === 0) {
    return [...defaults];
  }

  const overriddenCommands = new Set(custom.map((binding) => binding.command));
  const retainedDefaults = defaults.filter((binding) => !overriddenCommands.has(binding.command));
  const merged = [...retainedDefaults, ...custom];

  if (merged.length <= MAX_KEYBINDINGS_COUNT) {
    return merged;
  }

  return merged.slice(-MAX_KEYBINDINGS_COUNT);
}
