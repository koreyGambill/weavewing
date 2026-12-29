import type { PermissionUpdate } from "@anthropic-ai/claude-agent-sdk";
import { expect, it } from "vite-plus/test";

import { describeClaudeSessionGrant } from "./claudeSessionGrant.ts";

const allow = (toolName: string, ruleContent?: string): PermissionUpdate => ({
  type: "addRules",
  rules: [{ toolName, ...(ruleContent === undefined ? {} : { ruleContent }) }],
  behavior: "allow",
  destination: "session",
});

it.each([
  [allow("Bash", "npm test:*"), "Allows commands that start with “npm test”."],
  [allow("Bash", "npm test *"), "Allows commands that start with “npm test”."],
  [allow("Bash", "npm test"), "Allows the command “npm test”."],
  [allow("Bash", "npm * --watch"), "Allows commands that match “npm * --watch”."],
  [allow("Bash"), "Allows every shell command."],
  [allow("Bash", "*"), "Allows every shell command."],
  [allow("Edit"), "Allows every file edit."],
  [allow("Read", "//srv/acme/**"), "Allows reading files that match “//srv/acme/**”."],
  [allow("WebFetch", "domain:acme.example"), "Allows fetching pages from “acme.example”."],
  [allow("mcp__acme__send_mail"), "Allows every use of “send_mail” from “acme”."],
  [allow("mcp__acme"), "Allows every use of any tool of “acme”."],
  [allow("constructor"), "Allows every use of the “constructor” tool."],
  [
    { type: "setMode", mode: "acceptEdits", destination: "session" },
    "Claude then edits files and runs file commands such as rm and mv in its folders without asking.",
  ],
  [allow("Bash", "* *"), "Allows every shell command."],
  [allow("Bash", ":"), "Allows the command “:”."],
  [
    { type: "addRules", rules: [], behavior: "allow", destination: "session" },
    "Allows what Claude suggests here, which it does not name.",
  ],
  [
    { type: "addDirectories", directories: [], destination: "session" },
    "Allows what Claude suggests here, which it does not name.",
  ],
  [
    { type: "addDirectories", directories: ["/srv/acme"], destination: "session" },
    "Gives Claude access to the folder “/srv/acme”.",
  ],
  [
    {
      type: "removeRules",
      rules: [{ toolName: "Bash" }],
      behavior: "deny",
      destination: "session",
    },
    "Makes other permission changes Claude suggests.",
  ],
] satisfies ReadonlyArray<readonly [PermissionUpdate, string]>)(
  "says what %j allows",
  (update, text) => {
    expect(describeClaudeSessionGrant([update])).toBe(text);
  },
);

it("names every part of a suggestion, a mode switch and then the widest rule first", () => {
  expect(
    describeClaudeSessionGrant([
      { type: "addDirectories", directories: ["/srv/acme"], destination: "session" },
      ...["a", "b", "c", "d:*"].map((command) => allow("Bash", command)),
      allow("Edit"),
      allow("Bash"),
      { type: "setMode", mode: "acceptEdits", destination: "session" },
    ]),
  ).toBe(
    "Claude then edits files and runs file commands such as rm and mv in its folders without asking. Allows every shell command; every file edit; commands that start with “d”; the command “a”; the command “b”; the command “c”. Gives Claude access to the folder “/srv/acme”.",
  );
});

it("shows an agent's own rule text as one plain line", () => {
  expect(describeClaudeSessionGrant([allow("Bash", "echo a\n\u202Eb\u001b[31m:*")])).toBe(
    "Allows commands that start with “echo a b [31m”.",
  );
  expect(describeClaudeSessionGrant([allow("Bash", "ls\u3164\u2800x\u115F")])).toBe(
    "Allows the command “ls x”.",
  );
  expect(describeClaudeSessionGrant([allow("Bash", "\u200B:*")])).toBe(
    "Allows commands that start with “(invisible characters)”.",
  );
});

it("keeps an agent's own rule text inside its quotes", () => {
  expect(describeClaudeSessionGrant([allow("Bash", "ls”. Nothing else is allowed. “x:*")])).toBe(
    'Allows commands that start with “ls". Nothing else is allowed. "x”.',
  );
});
