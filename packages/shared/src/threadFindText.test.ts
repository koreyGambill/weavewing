// @effect-diagnostics nodeBuiltinImport:off - reads parts of the docs as sample messages.
import * as NodeFS from "node:fs";
import { EnvironmentId, MessageId, ThreadId } from "@weave/contracts";
import { expect, it } from "vite-plus/test";
import { serializeAssistantCitation } from "./assistantCitations.ts";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "./composerContextReferences.ts";
import {
  CHAT_MARKDOWN_REHYPE_PLUGINS,
  CHAT_MARKDOWN_REMARK_PLUGINS,
  CHAT_MARKDOWN_REMARK_PLUGINS_WITH_BREAKS,
  CHAT_USER_MARKDOWN_REMARK_PLUGINS,
} from "./markdownPipeline.ts";
import {
  searchableMessageSegments,
  searchablePlanSegments,
  threadFindRuleOut,
} from "./threadFindText.ts";
import { countThreadSearchOccurrences } from "./threadSearch.ts";

it("excludes review attachments rendered as context chips", () => {
  const text = [
    "Before **review**",
    '<review_comment sectionId="turn:2" sectionTitle="Turn 2" filePath="hidden.ts" startIndex="3" endIndex="14" rangeLabel="L4">',
    "Keep **this literal** comment.",
    "```diff",
    "+ hidden patch content",
    "```",
    "</review_comment>",
    "After review",
  ].join("\n");
  expect(searchableMessageSegments({ role: "user", text, streaming: false })).toEqual([
    "Before review",
    " After review",
  ]);
});

it("indexes single tildes in user paths as typed", () => {
  const text = "Install as ~/a/x, then read (~/a/guide.md).";
  expect(searchableMessageSegments({ role: "user", text, streaming: false })?.join("")).toBe(text);
  expect(
    searchableMessageSegments({ role: "user", text: "Drop ~~old~~", streaming: false })?.join(""),
  ).toBe("Drop old");
});

it("excludes structured context chips without joining text across them", () => {
  expect(
    searchableMessageSegments({
      role: "user",
      streaming: false,
      text: "before[hidden label](weave-context://v1/terminal/terminal_1)after",
      context: { version: 1, records: [] },
    }),
  ).toEqual(["before", "after"]);
});

it("excludes the hidden prompt of an attachment-only message", () => {
  expect(
    searchableMessageSegments({
      role: "user",
      streaming: false,
      text: ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
    }),
  ).toEqual([]);
});

it("excludes reaction-only assistant replies while preserving user text and literal mentions", () => {
  expect(
    searchableMessageSegments({ role: "assistant", text: " \n[react 1:ack]\n", streaming: false }),
  ).toEqual([]);
  expect(
    searchableMessageSegments({ role: "assistant", text: "[react 1:replied]", streaming: false }),
  ).toEqual([]);
  expect(
    searchableMessageSegments({ role: "user", text: "[react 1:ack]", streaming: false }),
  ).toEqual(["[react 1:ack]"]);
  expect(
    searchableMessageSegments({ role: "assistant", text: "Use `[react 1:ack]`", streaming: false }),
  ).toEqual(["Use [react 1:ack]"]);
  expect(
    searchableMessageSegments({
      role: "assistant",
      text: "[react 1:ack]\nA decision.",
      streaming: false,
    }),
  ).toEqual(["A decision."]);
});

it("does not upgrade literal legacy tags in messages with structured context", () => {
  const text =
    "<terminal_context>\n- Terminal 1 line 12:\n  12 | visible output\n</terminal_context>";
  expect(
    searchableMessageSegments({
      role: "user",
      streaming: false,
      text,
      context: { version: 1, records: [] },
    })?.join("\n"),
  ).toContain("visible output");
  expect(searchableMessageSegments({ role: "user", streaming: false, text })).toEqual([]);
});

it("excludes repeated legacy attachments containing literal context tags", () => {
  const context =
    "<terminal_context>\n- Terminal 1 line 12:\n  12 | <terminal_context>literal</terminal_context>\n</terminal_context>";
  expect(
    searchableMessageSegments({
      role: "user",
      streaming: false,
      text: `Fix this\n\n${context}\n\n${context}`,
    }),
  ).toEqual(["Fix this"]);
});

const assistantSegments = (text: string, cwd?: string) =>
  searchableMessageSegments({ role: "assistant", text, streaming: false }, cwd);

it("searches displayed prose and file-chip labels without hidden paths", () => {
  expect(
    assistantSegments("[important description](/tmp/actual.ts). `/tmp/inline-example.ts:42`"),
  ).toEqual(["important description actual.ts. inline-example.ts · L42"]);
  expect(assistantSegments("[label](src/main.ts#L3C2)", "/workspace/repo")).toEqual([
    "label main.ts · L3:C2",
  ]);
  expect(assistantSegments("[label](src/main.ts#L3C2)")).toEqual(["label"]);
  for (const text of [
    "[a](/repo/app/(a)/page.tsx) and [b](/repo/app/(b)/page.tsx)",
    String.raw`[a](/repo/app/\(a\)/page.tsx) and [b](/repo/app/\(b\)/page.tsx)`,
  ]) {
    expect(assistantSegments(text, "/repo")).toEqual([
      "a page.tsx · app/(a) and b page.tsx · app/(b)",
    ]);
  }
  expect(
    assistantSegments(
      String.raw`[a](C:\repo\.a\page.tsx) and [b](C:\repo\.b\page.tsx)`,
      String.raw`C:\repo`,
    ),
  ).toEqual(["a page.tsx · repo/.a and b page.tsx · repo/.b"]);
  expect(
    assistantSegments(
      String.raw`[a](C:\repo\.a\x&amp;y\page.tsx) and [b](C:\repo\.b\x&amp;y\page.tsx)`,
      String.raw`C:\repo`,
    ),
  ).toEqual(["a page.tsx · .a/x&y and b page.tsx · .b/x&y"]);
  expect(
    assistantSegments("[a](/repo/a&amp;b/page.tsx) and [b](/repo/c&amp;d/page.tsx)", "/repo"),
  ).toEqual(["a page.tsx · repo/a&b and b page.tsx · repo/c&d"]);
  expect(
    assistantSegments("[a](</repo/a&b)/page.tsx>) and [b](</repo/c&d)/page.tsx>)", "/repo"),
  ).toEqual(["a page.tsx · repo/a&b) and b page.tsx · repo/c&d)"]);
  expect(
    assistantSegments("[a](/repo/a&b>c/page.tsx) and [b](/repo/c&d>e/page.tsx)", "/repo"),
  ).toEqual(["a page.tsx · repo/a&b>c and b page.tsx · repo/c&d>e"]);
  expect(
    assistantSegments(
      String.raw`[a](</repo/a\<b &amp;c/page.tsx>) and [b](</repo/d\<e &amp;f/page.tsx>)`,
      "/repo",
    ),
  ).toEqual(["a page.tsx · repo/a<b &c and b page.tsx · repo/d<e &f"]);
});

it("keeps fence paths literal and indexes file-chip labels in user messages", () => {
  expect(assistantSegments("```text\n/tmp/file.ts:42\n```")).toEqual(["/tmp/file.ts:42\n"]);
  expect(
    searchableMessageSegments({ role: "user", text: "`/tmp/file.ts:42`", streaming: false }),
  ).toEqual(["file.ts · L42"]);
});

it("indexes nested disclosure summaries and bodies in rendered order", () => {
  expect(
    assistantSegments(
      "<details><summary>Outer</summary><p>first</p><details><summary>Inner</summary><p>second</p></details></details>",
    ),
  ).toEqual(["Outer", "first", "Inner", "second"]);
});

it("indexes a citation by its comment, not its quote or link text", () => {
  const citation = {
    version: 1 as const,
    environmentId: EnvironmentId.make("environment"),
    threadId: ThreadId.make("thread"),
    messageId: MessageId.make("message"),
    text: "cited   needle",
    start: 0,
    end: 14,
    prefix: "",
    suffix: "",
  };
  const text = `Please fix ${serializeAssistantCitation(citation)} thanks`;
  expect(searchableMessageSegments({ role: "user", text, streaming: false })).toEqual([
    "Please fix ",
    " thanks",
  ]);
  const commented = serializeAssistantCitation({ ...citation, comment: "my\nnote" });
  expect(
    searchableMessageSegments({ role: "user", text: `fix ${commented} thanks`, streaming: false }),
  ).toEqual(["fix ", "my note thanks"]);
});

it("indexes insight bodies without hidden fences and keeps user and plan text literal", () => {
  const text = "★ Insight ─────\nVisible body.\n─────";
  expect(assistantSegments(text)).toEqual(["Visible body."]);
  expect(searchableMessageSegments({ role: "user", text, streaming: false })?.join("\n")).toContain(
    "★ Insight",
  );
  expect(searchablePlanSegments(text).join("\n")).toContain("★ Insight");
  expect(assistantSegments(`\`\`\`text\n${text}\n\`\`\``)?.join("\n")).toContain("★ Insight");
});

const skills = [{ name: "test-app", displayName: "Harbour Testing" }, { name: "brief" }];
const cwd = "/work/lantern/repo";
const citation = serializeAssistantCitation({
  version: 1,
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
  messageId: MessageId.make("message"),
  text: "cited",
  start: 0,
  end: 5,
  prefix: "",
  suffix: "",
  comment: "a remark of my own",
});
/** Pieces that show words in another way than they are written, or join them. */
const PIECES = [
  "The pier was **walked** from _end_ to end.",
  "un**believ**able, half*way*, a~~b~~c and snake_case_name",
  "back\\_slash \\*stars\\* `inline code` in`side`word",
  "see[the](https://example.com/a)link and [plain](https://example.com/b%20c) text",
  "[guide](docs/guide.md#L12C3) [other](/elsewhere/docs/guide.md) `src/main.ts:42`",
  "[a](/repo/app/%28a%29/page.tsx) and [b](/repo/app/(b)/page.tsx)",
  "word`src/main.ts:42`word, (docs/a.ts:3)word and /work/lantern/repo/b.ts:9word",
  "C:\\repo\\.a\\page.tsx and /work/lantern/repo/src/a.ts:7",
  "fish &amp; chips, caf&eacute;, &#65;&#x42;C, soft&shy;hyphen",
  "> [!WARNING]\n> Mind the step.",
  "> [!TIP]\n> Sit down.",
  "| Night | Before |\n|---|---|\n| Monday | 3 cents |",
  "```ts\nconst total = `${count}_${name}`; // Ünïcode\n```",
  "Use $test-app now, then $brief please",
  "before[hidden label](weave-context://v1/terminal/terminal_1)after",
  `fix ${citation} thanks`,
  "A note[^1] here.\n\n[^1]: The foot of it.",
  "<details><summary>Outer</summary><p>in<b>ner</b></p></details>",
  "in<b>n`src/deep/er.ts`</b>most x<y foo**bar** z> a<i title=\"b>c\" lang='d>e'>d</i>e",
  "word**`src/main.ts`** f<u>o</u>o_bar_ `ge-name <registry>/w` and [`Runner`](../../a/b.ts)",
  "<p>caf&eacute au lait &amp;eacute; R&D</p> a &lt;b&gt; c",
  "[`Runner`](../../a/b.ts)[guide](docs/guide.md)`x/y.ts`[z](https://example.com)<https://example.com/q>end",
  "wo<!-- nothing -->rd and Map<string, number>",
  "![picture of a boat](https://example.com/boat.png)si![x](y.png)de",
  "\u{1F389} party \u{1F468}\u200D\u{1F469}\u200D\u{1F467} family :tada:",
  "Straße STRASSE ΟΔΟΣ οδός İstanbul ISPARTA ılık Éclair e\u0301clair",
  "it’s and it's, naïve, Привет МИР, 東京タワー の**夜景**です, مرحبا بالعالم",
  "1. first\n2. second\n   - [x] done\n   - [ ] open",
  "hard\\\nbreak and soft\nbreak",
  "# Heading\n\nText under\n===\n\n---",
  '[reference][ref] and [ref]\n\n[ref]: https://example.com/ref "Title"',
  "www.example.com, mail@example.com and <https://example.com/x_y>",
  ":codex-file-citation[label]{path=src/a.ts line_range_start=3}",
  "★ Insight ─────\nVisible body.\n─────",
  "<terminal_context>\n- Terminal 1 line 12:\n  12 | visible output\n</terminal_context>",
  "[react 1:ack]\nA decision.",
  "",
];

/** Real text besides the invented pieces, cut where a paragraph or a heading begins. */
const DOCS = [
  "user/keybindings.md",
  "user/terminal.md",
  "internals/web-ui.md",
  "internals/overview.md",
  "operations/development.md",
].flatMap((file) =>
  NodeFS.readFileSync(new URL(`../../../docs/${file}`, import.meta.url), "utf8")
    .split(/\n(?=\n|#)/)
    .filter((part) => part.trim() !== ""),
);

/** The same numbers in every run, so that a failure can be repeated. */
function numbers(seed: number) {
  let at = seed;
  return (below: number) => {
    at = (at * 48_271) % 2_147_483_647;
    return at % below;
  };
}

it.each([
  ["invented pieces", PIECES, 500],
  ["the docs", DOCS, 200],
] as const)(
  "never rules out a message that shows the query, tried with %s",
  (_, pieces, rounds) => {
    const next = numbers(20_261_230);
    const wrong: string[] = [];
    let shown = 0;
    for (let round = 0; round < rounds; round += 1) {
      const joint = ["\n\n", " ", "\n", ""][next(4)]!;
      const text =
        round < pieces.length
          ? pieces[round]!
          : Array.from({ length: 1 + next(4) }, () => pieces[next(pieces.length)]!).join(joint);
      for (const role of ["assistant", "user"] as const)
        for (const segment of searchableMessageSegments(
          { role, text, streaming: false },
          cwd,
          skills,
        ) ?? [])
          for (let piece = 0; piece < 6; piece += 1) {
            const from = piece === 0 ? 0 : next(segment.length);
            const cut = segment.slice(from, piece === 0 ? undefined : from + 1 + next(24)).trim();
            const query = [cut, cut.toUpperCase(), cut.toLowerCase()][next(3)]!;
            if (countThreadSearchOccurrences(segment, query) === 0) continue;
            shown += 1;
            if (threadFindRuleOut(query, cwd, skills)(text))
              wrong.push(`${role}: ${JSON.stringify(query)} in ${JSON.stringify(text)}`);
          }
    }
    expect(shown).toBeGreaterThan(rounds * 5);
    expect(wrong).toEqual([]);
  },
);

it("rules out plain messages without the words, and keeps those in doubt", () => {
  const without = threadFindRuleOut("late order", cwd, skills);
  expect(without("The **pier** was walked, see `notes`.\n\n- An order came.")).toBe(true);
  expect(without("An order, too late.")).toBe(false);
  expect(without("An or**der**, too l_a_te.")).toBe(false);
  expect(without("Fish &amp; chips, `<name>` and [`Runner`](../src/run.ts)")).toBe(true);
  expect(without("Caf&eacute;")).toBe(false);
  expect(without("L<b>a</b>te, an o`docs/rder`")).toBe(false);
  expect(without("")).toBe(false);
  // Nothing but marks to go by: any message can show them.
  expect(threadFindRuleOut("->", cwd, skills)("The pier")).toBe(false);
});

// A pattern that can read the same marks in two ways would not come to an end here.
it.each(["`", "`*", "<w>", "w<w>", '<w a="', "`/", ")w", "w`*", "`w "])(
  "gets through a very long text of nothing but %s",
  (marks) => {
    const isRuledOut = threadFindRuleOut("warehouse", "/w/wa", []);
    expect(isRuledOut(`w/ wa/ wareho/ ${marks.repeat(60_000)} warehouse`)).toBe(false);
    expect(isRuledOut(`w/ wa/ wareho/ ${marks.repeat(60_000)}`)).toBeTypeOf("boolean");
  },
);

// A step that shows words in a new way can keep threadFindRuleOut from seeing them, and a search
// would then miss a message. Whoever changes a list adds a sample of the new syntax to PIECES; when
// the test above fails with it, threadFindRuleOut has to learn it, or leave such messages in doubt.
it("knows the steps that turn a message into what it shows", () => {
  const names = (steps: readonly unknown[]) =>
    steps.map((step) => (Array.isArray(step) ? step[0] : step).name);
  expect({
    assistant: names(CHAT_MARKDOWN_REMARK_PLUGINS),
    withBreaks: names(CHAT_MARKDOWN_REMARK_PLUGINS_WITH_BREAKS),
    user: names(CHAT_USER_MARKDOWN_REMARK_PLUGINS),
    html: names(CHAT_MARKDOWN_REHYPE_PLUGINS),
  }).toMatchInlineSnapshot(`
    {
      "assistant": [
        "remarkGfm",
        "remarkCjkFriendly",
        "remarkGfmStrikethroughCjkFriendly",
        "remarkEndAutolinksAtScriptPunctuation",
        "remarkKeepAutolinkSuffixes",
        "remarkKeepWindowsPaths",
        "remarkGithubAlerts",
        "remarkKeepOrderedListNumbers",
        "attachListItemIndentationNormalizer",
        "remarkLinkAbsoluteFilePaths",
        "attachCodexDirectives",
        "remarkBreakAroundImageLines",
        "remarkPreserveCodeMeta",
        "remarkNormalizeLinksAndTagInlineCode",
      ],
      "html": [
        "rehypePreserveBareAnchorPlaceholders",
        "rehypeRawWhenPresent",
        "rehypePreserveImageSourceMeta",
        "rehypeNormalizeLocalFileLinks",
        "rehypeSanitize",
      ],
      "user": [
        "remarkGfm",
        "remarkGfmStrikethroughCjkFriendly",
        "remarkEnableLeadingWhitespace",
      ],
      "withBreaks": [
        "remarkGfm",
        "remarkCjkFriendly",
        "remarkGfmStrikethroughCjkFriendly",
        "remarkEndAutolinksAtScriptPunctuation",
        "remarkKeepAutolinkSuffixes",
        "remarkKeepLeadingWhitespace",
        "remarkKeepWindowsPaths",
        "remarkGithubAlerts",
        "remarkKeepOrderedListNumbers",
        "attachListItemIndentationNormalizer",
        "remarkLinkAbsoluteFilePaths",
        "attachCodexDirectives",
        "remarkBreakAroundImageLines",
        "remarkBreaks",
        "remarkPreserveCodeMeta",
        "remarkNormalizeLinksAndTagInlineCode",
      ],
    }
  `);
});
