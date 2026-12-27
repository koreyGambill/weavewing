import { describe, expect, it } from "vite-plus/test";

import {
  threadQuestionAnswerRecord,
  threadQuestionDiscussRecord,
} from "@weave/client-runtime/state/thread-questions";
import type { ThreadQuestion } from "@weave/contracts";
import {
  formatComposerContextHref,
  formatComposerContextReference,
} from "@weave/shared/composerContextReferences";

import {
  contextChipAccent,
  contextChipPresentation,
  contextRecordChipLabel,
  sentQuestionLines,
} from "./composerChipPresentation";
import {
  flattenThemeColor,
  getMobileThemeVariables,
  MOBILE_THEME_IDS,
  type MobileThemeVariables,
} from "./mobileTheme";

const CHIP_ACCENTS = [
  ...new Set(
    [
      ...[
        "image",
        "video",
        "file",
        "mention",
        "terminal",
        "element",
        "review-comment",
        "artifact-answer",
        "pull-request",
        "skill",
        "thread",
        "environment",
      ].map((kind) => contextChipPresentation(kind)),
      ...[
        { state: "open", isDraft: false },
        { state: "open", isDraft: true },
        { state: "merged", isDraft: false },
        { state: "closed", isDraft: false },
      ].map((pullRequest) => contextChipPresentation("pull-request", { pullRequest })),
    ].flatMap(({ accent }) => (accent ? [accent] : [])),
  ),
];

function relativeLuminance(hex: string): number {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((offset) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrastRatio(first: string, second: string): number {
  const [darker = 0, lighter = 0] = [relativeLuminance(first), relativeLuminance(second)].sort(
    (a, b) => a - b,
  );
  return (lighter + 0.05) / (darker + 0.05);
}

function chipSurfaces(theme: MobileThemeVariables) {
  const screen = theme["--color-screen"];
  return (
    [
      ["--color-user-bubble", "--color-user-bubble-foreground"],
      ["--color-thread-canvas", "--color-md-body"],
      ["--color-composer-surface", "--color-foreground"],
    ] as const
  ).map(([surface, text]) => ({
    surface: flattenThemeColor(theme[surface], screen).slice(0, 7),
    text: theme[text],
  }));
}

const BUILT_IN_THEMES = MOBILE_THEME_IDS.filter((id) => id !== "material-you").flatMap((id) =>
  (["light", "dark"] as const).map((appearance) => ({
    name: `${id} ${appearance}`,
    theme: getMobileThemeVariables(id, appearance, []),
  })),
);

describe("contextChipAccent", () => {
  it("draws one color per theme that reads at 5:1 in messages, replies and the composer", () => {
    for (const { name, theme } of BUILT_IN_THEMES) {
      for (const accent of CHIP_ACCENTS) {
        const shown = contextChipAccent(accent, theme, theme["--color-md-body"])!;
        for (const { surface, text } of chipSurfaces(theme)) {
          expect(contextChipAccent(accent, theme, text)).toBe(shown);
          expect(
            contrastRatio(shown, surface),
            `${name}: ${accent} → ${shown} on ${surface}`,
          ).toBeGreaterThanOrEqual(5);
        }
      }
    }
  });

  it("reads on both a saturated Material You bubble and the light canvas beside it", () => {
    const theme = {
      ...getMobileThemeVariables("weave", "light", []),
      "--color-user-bubble": "#6750a4",
      "--color-user-bubble-foreground": "#ffffff",
    };
    for (const { surface, text } of chipSurfaces(theme)) {
      for (const accent of CHIP_ACCENTS) {
        const shown = contextChipAccent(accent, theme, text)!;
        expect(
          contrastRatio(shown, surface),
          `${accent} → ${shown} on ${surface}`,
        ).toBeGreaterThanOrEqual(5);
      }
    }
  });

  it("keeps an accent that already reads everywhere", () => {
    const theme = getMobileThemeVariables("weave", "dark", []);
    expect(contextChipAccent("#009f6e", theme, theme["--color-md-body"])).toBe("#009f6e");
  });
});

describe("contextChipPresentation", () => {
  it("draws a mentioned machine as a machine, not the generic file chip", () => {
    expect(contextChipPresentation("environment")).toEqual({ accent: "#3f9a4f", icon: "server" });
  });

  it("draws a cited goal as a plain chip, not the unavailable one", () => {
    expect(contextChipPresentation("goal")).toEqual({ accent: "#7f8793", icon: null });
  });

  it("draws a page answer as a message, not the unavailable chip", () => {
    expect(contextChipPresentation("page-answer")).toEqual({
      accent: "#7f8793",
      icon: "message-circle",
    });
  });
});

describe("a question's chip", () => {
  const question = (chosenOptionIds: string[], notes = "") =>
    ({
      id: "Q14",
      prompt: "Who may reset a sign-in for somebody else?",
      options: [
        { id: "a", label: "Alex", description: "" },
        { id: "b", label: "Sam, while on call at the weekend", description: "" },
      ],
      state: "open",
      answer: { chosenOptionIds, notes, submittedAt: null },
    }) as unknown as ThreadQuestion;
  const label = (chosenOptionIds: string[], notes?: string) =>
    contextRecordChipLabel(threadQuestionAnswerRecord("t1", question(chosenOptionIds, notes))!);

  it("says what the user answered, and shortens the question before the answer", () => {
    expect(label(["a"])).toBe("Q14 · Who may… · Alex");
    expect(label(["b"], "Not on Mondays")).toBe("Q14 · Who may… · Sam, while on call at… · note");
    expect(label([], "Ask Kim")).toBe("Q14 · Who may… · note only");
    expect(contextRecordChipLabel(undefined)).toBeNull();
  });

  it("puts each sent answer in full on its own line beside its chip", () => {
    const records = [
      threadQuestionAnswerRecord("t1", question(["b"], "Not on Mondays"))!,
      { ...threadQuestionAnswerRecord("t1", question(["a"]))!, contextId: "other" as never },
    ];
    const [first, second] = records.map((record) => formatComposerContextReference(record));
    const href = (index: number) =>
      formatComposerContextHref("artifact-answer", records[index]!.contextId);
    const chip = "[Q14 · Who may…]";
    expect(sentQuestionLines(`Here you go: ${first} ${second} Thanks\n\nAlex`, records)).toBe(
      [
        "Here you go:",
        `${chip}(${href(0)}) Sam, while on call at the weekend · note`,
        `${chip}(${href(1)}) Alex`,
        "Thanks",
        "",
        "Alex",
      ].join("\n"),
    );
    expect(sentQuestionLines(`${first}`, [])).toContain("(unavailable)");
  });

  it("keeps a sent chip inside its list item or quote, and leaves code alone", () => {
    const record = threadQuestionAnswerRecord("t1", question(["a"]))!;
    const chip = formatComposerContextReference(record);
    const shown = `[Q14 · Who may…](${formatComposerContextHref("artifact-answer", record.contextId)}) Alex`;
    const lines = (text: string) => sentQuestionLines(text, [record]);
    expect(lines(`- ${chip}\n  1. First ${chip} then\n> ${chip}`)).toBe(
      `- ${shown}\n  1. First ${shown} then\n> ${shown}`,
    );
    expect(lines(`Before\n${chip}\nAfter`)).toBe(`Before\n${shown}\nAfter`);
    const code = lines(`\`\`\`\n${chip}\n\`\`\`\n${chip}`).split("\n");
    expect(code).toHaveLength(4);
    expect(code[1]).not.toContain("Alex");
    expect(code[3]).toBe(shown);
  });

  it("tells an answer from a discussion by its glyph", () => {
    const answer = threadQuestionAnswerRecord("t1", question(["a"]))!;
    const discussion = threadQuestionDiscussRecord("t1", question([], "Why?"))!;
    expect(contextChipPresentation(answer.kind, answer).icon).toBe("circle-question-mark");
    expect(contextChipPresentation(discussion.kind, discussion).icon).toBe("message-circle");
  });
});
