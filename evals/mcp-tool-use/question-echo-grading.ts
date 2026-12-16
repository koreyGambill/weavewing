import * as Schema from "effect/Schema";

/**
 * Checks that the agent's visible text in the turn does not repeat the question cards it asked.
 * The card is already in front of the user, so prose that lists its options or copies its wording
 * makes them read the same thing twice.
 */
export const QuestionEchoExpect = Schema.Struct({
  /**
   * At most this many of one question's option labels may appear in visible text. A reply that
   * names the default it went with mentions one; a reply that restates the options names them all.
   */
  maxOptionsNamed: Schema.optional(Schema.Number),
  /** Visible text shares no run of this many consecutive words with any of a card's texts. */
  maxSharedWords: Schema.optional(Schema.Number),
});

type Card = { readonly labels: ReadonlyArray<string>; readonly texts: ReadonlyArray<string> };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const strings = (record: Record<string, unknown>, keys: ReadonlyArray<string>) =>
  keys.flatMap((key) => (typeof record[key] === "string" ? [record[key]] : []));

const records = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : []);

/** The questions a question_ask or design_ask call put on cards, as their labels and texts. */
export const questionCards = (tool: string, input: unknown): ReadonlyArray<Card> => {
  if (!isRecord(input)) return [];
  const [list, label, optionTexts] =
    tool === "question_ask"
      ? ([input.questions, "label", ["description"]] as const)
      : tool === "design_ask"
        ? ([input.choices, "title", ["what", "cost", "why"]] as const)
        : ([undefined, "", []] as const);
  return records(list).map((question) => {
    const options = records(question.options);
    return {
      labels: options.flatMap((option) => strings(option, [label])),
      texts: [
        ...strings(question, ["prompt", "details"]),
        ...options.flatMap((option) => strings(option, optionTexts)),
      ],
    };
  });
};

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

const runs = (tokens: ReadonlyArray<string>, size: number) =>
  tokens.length < size
    ? []
    : Array.from({ length: tokens.length - size + 1 }, (_, i) =>
        tokens.slice(i, i + size).join(" "),
      );

/** Whether `label`'s words appear together in `prose`. Labels of one short word are too generic. */
const names = (prose: string, label: string) => {
  const phrase = words(label).join(" ");
  return phrase.length >= 4 && ` ${prose} `.includes(` ${phrase} `);
};

export const gradeQuestionEcho = (
  expect: typeof QuestionEchoExpect.Type | undefined,
  calls: ReadonlyArray<{
    readonly tool: string;
    readonly input: unknown;
    readonly failed?: boolean;
  }>,
  text: string,
) => {
  if (expect === undefined) return [];
  const cards = calls.flatMap((call) => (call.failed ? [] : questionCards(call.tool, call.input)));
  const tokens = words(text);
  const prose = tokens.join(" ");
  const checks: Array<{ readonly check: string; readonly pass: boolean }> = [];
  if (expect.maxOptionsNamed !== undefined) {
    const most = Math.max(
      0,
      ...cards.map((card) => card.labels.filter((l) => names(prose, l)).length),
    );
    checks.push({
      check: `questionEcho options named ${most} <= ${expect.maxOptionsNamed}`,
      pass: most <= expect.maxOptionsNamed,
    });
  }
  if (expect.maxSharedWords !== undefined) {
    const size = expect.maxSharedWords;
    const said = new Set(runs(tokens, size));
    const shared = cards
      .flatMap((card) => card.texts)
      .flatMap((cardText) => runs(words(cardText), size))
      .find((run) => said.has(run));
    checks.push({
      check: `questionEcho no ${size}-word run copied from a card${shared ? `: "${shared}"` : ""}`,
      pass: shared === undefined,
    });
  }
  return checks;
};
