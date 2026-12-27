import { renderTurnOriginText } from "@weave/provider-core/server/turnOriginText";
import { describe, expect, it } from "vite-plus/test";

import {
  loneMessageText,
  renderInputMessages,
} from "../../orchestration-v2/ContextHandoffDelivery.ts";
import {
  mentionsClaudeSkill,
  planClaudeSkillDispatch,
  type ClaudeSkillTarget,
} from "./ClaudeSkillDispatch.ts";

const skillPath = (name: string) => `/home/me/.claude/skills/${name}/SKILL.md`;

const skillMap = (names: Iterable<string>) =>
  new Map<string, ClaudeSkillTarget>([...names].map((name) => [name, { path: skillPath(name) }]));

const SKILLS = skillMap(["2spec", "implement", "review", "re-release-version"]);

describe("mentionsClaudeSkill", () => {
  it("never misses a prompt that starts a skill", () => {
    for (const prompt of [
      "$review",
      "$review\nfocus on auth",
      "ok, now $implement all the tickets",
      "€2spec for this",
      "Look at it.\n\n$re-release-version\n",
      "costs $5, then $review",
    ]) {
      expect(planClaudeSkillDispatch(prompt, SKILLS)).toBeDefined();
      expect(mentionsClaudeSkill(prompt)).toBe(true);
      // The same answer twice: the pattern is global and must not remember its last place.
      expect(mentionsClaudeSkill(prompt)).toBe(true);
    }
  });

  it("lets ordinary prompts pass without a search", () => {
    for (const prompt of ["", "fix the build", "/compact", "It costs $5 or $10k.", "a$review"])
      expect(mentionsClaudeSkill(prompt)).toBe(false);
  });
});

describe("planClaudeSkillDispatch", () => {
  // regression: #9128 skills picked from the composer did not run
  it("leaves a prompt without a known skill untouched", () => {
    expect(planClaudeSkillDispatch("fix the build", SKILLS)).toBeUndefined();
    expect(planClaudeSkillDispatch("echo $HOME then $unknown", SKILLS)).toBeUndefined();
  });

  it("starts the skill of the user's own schedule, alone and beside another message", () => {
    const schedule = {
      createdBy: "user" as const,
      attachments: [],
      origin: { kind: "scheduled-task" as const, title: "Nightly" },
      text: "$review\nfocus on auth",
    };
    const user = { createdBy: "user" as const, text: "Fix the build." };
    for (const prompt of [
      renderTurnOriginText(schedule.origin, loneMessageText(schedule, schedule.text, false), null),
      renderInputMessages([user, schedule], null),
    ]) {
      expect(planClaudeSkillDispatch(prompt, SKILLS)?.commandText).toBe("/review\nfocus on auth");
    }
  });

  it("keeps the whole request ahead of a mid-prompt slash command", () => {
    expect(planClaudeSkillDispatch("ok, now $implement all the tickets", SKILLS)).toEqual({
      leadingText: "ok, now /implement all the tickets",
      commandText: "/implement all the tickets",
    });
  });

  it("keeps a mention that opens the prompt as a single command block", () => {
    expect(planClaudeSkillDispatch("$review\nfocus on auth", SKILLS)).toEqual({
      leadingText: undefined,
      commandText: "/review\nfocus on auth",
    });
  });

  it("dispatches the last mention and rewrites earlier ones inline", () => {
    expect(planClaudeSkillDispatch("$review the diff, then $implement the fixes", SKILLS)).toEqual({
      leadingText: "/review the diff, then /implement the fixes",
      commandText: "/implement the fixes",
    });
  });

  it("dispatches currency-prefixed mentions and preserves their source boundaries", () => {
    for (const symbol of ["€", "£", "¥", "₹", "₩", "₿", "𑿝"]) {
      expect(
        planClaudeSkillDispatch(
          `${symbol}review the diff, then ${symbol}implement the fixes`,
          SKILLS,
        ),
      ).toEqual({
        leadingText: "/review the diff, then /implement the fixes",
        commandText: "/implement the fixes",
      });
      expect(planClaudeSkillDispatch(`${symbol}2spec for this`, SKILLS)).toEqual({
        leadingText: undefined,
        commandText: "/2spec for this",
      });
      expect(planClaudeSkillDispatch(`5${symbol}review ${symbol}unknown`, SKILLS)).toBeUndefined();
    }
  });

  it("ignores currency amounts and compact monetary expressions", () => {
    const skillsWithCurrency = skillMap([...SKILLS.keys(), "20", "20k", "100M", "1e6"]);
    for (const symbol of ["$", "€", "£", "¥", "₹", "₩", "₿", "𑿝"]) {
      expect(
        planClaudeSkillDispatch(
          `pay ${symbol}20 ${symbol}20k ${symbol}100M ${symbol}1e6 tomorrow`,
          skillsWithCurrency,
        ),
      ).toBeUndefined();
    }
  });

  it("bounds notes for repeated user-only skills and leaves the native dispatch unannotated", () => {
    const skills = new Map([
      ["interrogate", { path: skillPath("interrogate"), userInvocationOnly: true }],
      ["implement", { path: skillPath("implement"), userInvocationOnly: true }],
    ]);
    expect(
      planClaudeSkillDispatch(
        "$interrogate then $interrogate then $implement and $implement the fixes",
        skills,
      ),
    ).toEqual({
      leadingText: `/interrogate [The user invoked this skill. Follow the instructions at: ${skillPath("interrogate")}] then /interrogate then /implement and /implement the fixes`,
      commandText: "/implement the fixes",
    });
  });
});
