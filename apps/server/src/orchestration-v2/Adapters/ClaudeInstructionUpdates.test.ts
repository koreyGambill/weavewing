import { describe, expect, it } from "vite-plus/test";

import { claudeSystemPromptAppend, claudeSystemPromptSections } from "./ClaudeAdapterV2.ts";
import {
  CLAUDE_INSTRUCTION_NOTICE_MARKER,
  claudeAppendSections,
  CLAUDE_UNKNOWN_INSTRUCTIONS,
  claudeInstructionNoticeCarried,
  claudeInstructionRecord,
  claudeInstructionUpdate,
  claudeSectionDigest,
  withoutClaudeInstructionNotice,
  type ClaudeAppendSection,
} from "./ClaudeInstructionUpdates.ts";

const tools = { hasWeaveMcp: true, deviceTools: false, questionTools: true } as const;
const append = claudeSystemPromptAppend({ ...tools, launchAppend: ["Answer in French."] });
const sections = claudeSystemPromptSections({ ...tools, append });
const VISUALS = "weave:0:### Visuals and preview";
const named = (name: string) => {
  const section = sections.find((candidate) => candidate.name === name);
  if (section === undefined) throw new Error(`No section ${name}`);
  return section;
};
const without = (name: string) => sections.filter((section) => section.name !== name);
const replacing = (name: string, text: string): ReadonlyArray<ClaudeAppendSection> =>
  sections.map((section) => (section.name === name ? { name, text } : section));

describe("claudeAppendSections", () => {
  it("keeps a person's own section whole, headings included, and replaces it whole", () => {
    const own = (body: string) => `## Weavewing questions\n\n${body}`;
    const cut = (body: string) => {
      const input = { ...tools, promptSections: { questions: own(body), trackedAnswers: null } };
      return claudeSystemPromptSections({ ...input, append: claudeSystemPromptAppend(input) });
    };
    const before = cut("Intro.\n\n### Tone\n\nCalm.\n<b>\n## Weavewing orchestration\n\nMine.");
    expect(before.map((section) => section.name)).toEqual(
      cut("Plain.").map((section) => section.name),
    );
    const { notice } = claudeInstructionUpdate({
      record: claudeInstructionRecord(before),
      sections: cut("Intro.\n\n### Tone\n\nBrisk."),
      cut: false,
    });
    expect(notice?.match(/<section /g)).toHaveLength(1);
    expect(notice).toContain(own("Intro.\n\n### Tone\n\nBrisk."));
  });

  it("cuts the append into named sections that add up to it exactly", () => {
    expect(sections.map((section) => section.text).join("")).toBe(append);
    expect(sections.map((section) => section.name)).toEqual(
      expect.arrayContaining([
        "weave:0:<runtime_info>",
        "weave:0:<pull_request_linking>",
        "weave:0:## Weavewing orchestration",
        VISUALS,
        "weave:0:### Visuals and preview",
        "weave:0:## Weavewing questions",
        "custom",
      ]),
    );
    expect(named("weave:0:## Weavewing orchestration").text).toContain("`list_read`");
  });

  it("gives repeated headings identities that no heading text can collide with", () => {
    const text = "## Name\n\na\n\n## Name\n\nb\n\n## Name (2)\n\nc\n\n## Name#1\n\nd";
    const names = claudeAppendSections(text, text).map((section) => section.name);
    expect(new Set(names).size).toBe(4);
    expect(names).toEqual([
      "weave:0:## Name",
      "weave:1:## Name",
      "weave:0:## Name (2)",
      "weave:0:## Name#1",
    ]);
  });
});

describe("claudeSectionDigest", () => {
  it("ignores the blank lines between sections but not indentation", () => {
    expect(claudeSectionDigest("\n\n## X\n\nbody")).toBe(claudeSectionDigest("## X\n\nbody\n\n"));
    expect(claudeSectionDigest("\n\n  indented rule")).not.toBe(
      claudeSectionDigest("\n\nindented rule"),
    );
  });
});

describe("claudeInstructionUpdate", () => {
  it("gives a section the session started without in full, and nothing else", () => {
    const update = claudeInstructionUpdate({
      record: claudeInstructionRecord(without(VISUALS)),
      sections,
      cut: false,
    });
    expect(update.notice?.split("\n")[1]).toBe(CLAUDE_INSTRUCTION_NOTICE_MARKER);
    expect(update.notice).toContain('<section name="### Visuals and preview" change="added">');
    expect(update.notice).toContain(named(VISUALS).text.trim());
    expect(update.notice).not.toContain("## Weavewing orchestration");
    expect(update.notice).not.toContain("Answer in French.");
    expect(update.next).toEqual({
      start: claudeInstructionRecord(without(VISUALS)).start,
      sections: claudeInstructionRecord(sections).sections,
    });
  });

  it("gives a changed section in its new form and names removed ones", () => {
    const old = replacing(VISUALS, "\n\n### Visuals and preview\n\nOLD-VISUALS-RULE");
    const update = claudeInstructionUpdate({
      record: claudeInstructionRecord([
        ...old,
        { name: "weave:0:## Retired", text: "\n\n## Retired" },
      ]),
      sections,
      cut: false,
    });
    expect(update.notice).toContain('<section name="### Visuals and preview" change="replaced">');
    expect(update.notice).not.toContain("OLD-VISUALS-RULE");
    expect(update.notice).toContain("These sections no longer apply: ## Retired");
  });

  it("delivers a changed indentation as it is, so the digest and the body agree", () => {
    // A launch-argument append whose first line is indented, then the same append unindented.
    const indented = claudeAppendSections("Weave text\n\n  - keep two spaces", "Weave text");
    const flat = claudeAppendSections("Weave text\n\n- keep two spaces", "Weave text");
    const update = claudeInstructionUpdate({
      record: claudeInstructionRecord(flat),
      sections: indented,
      cut: false,
    });
    expect(update.notice).toContain('change="replaced">\n  - keep two spaces\n</section>');
  });

  it("sends nothing to a session that already has the current sections", () => {
    const record = claudeInstructionRecord(sections);
    expect(claudeInstructionUpdate({ record, sections, cut: false })).toEqual({
      notice: null,
      next: record,
    });
  });

  it("gives a session with no record the complete current set and retires the rest", () => {
    const update = claudeInstructionUpdate({ record: undefined, sections, cut: false });
    expect(update.notice).toContain("here is the complete current set");
    expect(update.notice).toContain(
      "any section of Weavewing's earlier instructions that is not repeated here no longer applies",
    );
    expect(update.notice).toContain('<section name="### Visuals and preview">');
    expect(update.notice).toContain('<section name="Custom system prompt append">');
    expect(update.next.start).toBeNull();
  });

  it("treats a cut between an added and a removed section as unknown", () => {
    // Started without Extra, accepted a notice adding it, then one removing it: the head matches
    // the start, but a point between the notices still holds Extra.
    const record = claudeInstructionRecord(sections);
    expect(claudeInstructionUpdate({ record, sections, cut: false }).notice).toBeNull();
    const cut = claudeInstructionUpdate({ record, sections, cut: true });
    expect(cut.notice).toContain("here is the complete current set");
    expect(cut.notice).toContain("is not repeated here no longer applies");
    expect(cut.next).toEqual({ start: null, sections: record.sections });
  });
});

describe("claudeInstructionNoticeCarried", () => {
  const record = claudeInstructionRecord(without(VISUALS));
  const update = claudeInstructionUpdate({ record, sections, cut: false });

  it("counts the first unacknowledged prompt and assumes delivery at the second", () => {
    const once = claudeInstructionNoticeCarried(record, update);
    expect(once.owed?.carried).toBe(1);
    expect(once.sections).toEqual(record.sections);
    // The stored count leaves the notice itself unchanged.
    expect(claudeInstructionUpdate({ record: once, sections, cut: false }).notice).toBe(
      update.notice,
    );
    expect(claudeInstructionNoticeCarried(once, update)).toEqual(update.next);
  });

  it("starts the count again for a different notice", () => {
    const once = claudeInstructionNoticeCarried(record, update);
    const other = claudeInstructionUpdate({ record: undefined, sections, cut: false });
    expect(claudeInstructionNoticeCarried(once, other).owed?.carried).toBe(1);
  });

  it("keeps a session with no record unknown while it counts", () => {
    const unknown = claudeInstructionUpdate({ record: undefined, sections, cut: false });
    const once = claudeInstructionNoticeCarried(undefined, unknown);
    expect(once).toMatchObject({ ...CLAUDE_UNKNOWN_INSTRUCTIONS, owed: { carried: 1 } });
    expect(claudeInstructionUpdate({ record: once, sections, cut: false }).notice).toBe(
      unknown.notice,
    );
  });
});

describe("withoutClaudeInstructionNotice", () => {
  const notice = claudeInstructionUpdate({ record: undefined, sections, cut: false }).notice!;
  const reminder = "<system-reminder>\nRun the tests first.\n</system-reminder>";

  it("removes the notice and keeps what the user wrote after it", () => {
    expect(withoutClaudeInstructionNotice(notice)).toBe("");
    expect(withoutClaudeInstructionNotice(`${notice}\n\nFix the toast.`)).toBe("Fix the toast.");
    expect(withoutClaudeInstructionNotice(`${notice}\nFix the toast.\n${reminder}`)).toBe(
      `Fix the toast.\n${reminder}`,
    );
  });

  it("leaves text untouched unless the notice opens it and ends exactly", () => {
    const later = `Fix the toast.\n${notice}\n${reminder}`;
    const mention = `Why does ${CLAUDE_INSTRUCTION_NOTICE_MARKER} show up in my logs?`;
    const unclosed = notice.slice(0, -"</system-reminder>".length);
    const nested = notice.replace("<section", `${reminder}\n<section`);
    for (const text of [later, mention, reminder, unclosed, `${notice}Fix it.`, nested])
      expect(withoutClaudeInstructionNotice(text)).toBe(text);
  });
});
