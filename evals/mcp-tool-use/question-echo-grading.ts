import * as Schema from "effect/Schema";

/**
 * Checks that the agent's final reply does not repeat the question cards it asked this turn, and
 * that the cards themselves carry the reasons the reply leaves out. The card is already in front
 * of the user, so prose that lists its options or copies its wording makes them read it twice.
 * Matching is literal: a paraphrase of a card passes, so read transcripts before trusting a rate.
 */
export const QuestionEchoExpect = Schema.Struct({
  /**
   * At most this many of one question's option labels may appear in the reply. A reply that
   * names the default it went with mentions one; a reply that restates the options names them all.
   */
  maxOptionsNamed: Schema.optional(Schema.Number),
  /**
   * The reply shares no run of this many consecutive words with any of a card's texts, except
   * runs the user wrote too.
   */
  maxSharedWords: Schema.optional(Schema.Number),
  /** Every question with two or more options explains them on its card. */
  cardReasons: Schema.optional(Schema.Boolean),
});

type Card = {
  readonly prompt: string;
  readonly labels: ReadonlyArray<string>;
  readonly texts: ReadonlyArray<string>;
  /** Whether the card says why: its details, or an option's description, cost or why. */
  readonly explained: boolean;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const strings = (record: Record<string, unknown>, keys: ReadonlyArray<string>) =>
  keys.flatMap((key) => {
    const value = record[key];
    return typeof value === "string" && value.trim() !== "" ? [value] : [];
  });

const records = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : []);

/** The questions a question_ask or design_ask call put on cards. */
const questionCards = (tool: string, input: unknown): ReadonlyArray<Card> => {
  if (!isRecord(input)) return [];
  const [list, label, reasons, captions] =
    tool === "question_ask"
      ? ([input.questions, "label", ["description"], []] as const)
      : tool === "design_ask"
        ? ([input.choices, "title", ["cost", "why"], ["what"]] as const)
        : ([undefined, "", [], []] as const);
  return records(list).map((question) => {
    const options = records(question.options);
    const why = [
      ...strings(question, ["details"]),
      ...options.flatMap((option) => strings(option, reasons)),
    ];
    return {
      prompt: strings(question, ["prompt"]).join(" "),
      labels: options.flatMap((option) => strings(option, [label])),
      texts: [
        ...strings(question, ["prompt"]),
        ...why,
        ...options.flatMap((option) => strings(option, captions)),
      ],
      explained: options.length < 2 || why.length > 0,
    };
  });
};

/**
 * Lowercase words split on whitespace, with sentence punctuation trimmed from their ends, so a
 * path such as `src/webhooks.ts` or an identifier such as `STRIPE_WEBHOOK_SECRET` stays one word.
 */
const words = (text: string) =>
  text
    .toLowerCase()
    .split(/\s+/u)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter(Boolean);

const runs = (tokens: ReadonlyArray<string>, size: number) =>
  tokens.length < size
    ? []
    : Array.from({ length: tokens.length - size + 1 }, (_, i) =>
        tokens.slice(i, i + size).join(" "),
      );

/**
 * Whether `label`'s words appear together in `prose`. A parenthetical such as "(Recommended)" is
 * not part of the label, and labels shorter than four characters, such as Yes, are too generic.
 */
const names = (prose: string, label: string) => {
  const phrase = words(label.replace(/\([^)]*\)/gu, "")).join(" ");
  return phrase.length >= 4 && ` ${prose} `.includes(` ${phrase} `);
};

/**
 * `reply` is the turn's final text, or undefined when the turn did not end, which fails every
 * check rather than passing it on text the user never saw as a reply. `userText` is what the user
 * wrote; wording the card and the reply both take from it is not an echo.
 */
export const gradeQuestionEcho = (
  expect: typeof QuestionEchoExpect.Type | undefined,
  calls: ReadonlyArray<{
    readonly tool: string;
    readonly input: unknown;
    readonly failed?: boolean;
  }>,
  reply: string | undefined,
  userText = "",
) => {
  if (expect === undefined) return [];
  const cards = calls.flatMap((call) => (call.failed ? [] : questionCards(call.tool, call.input)));
  const tokens = words(reply ?? "");
  const prose = tokens.join(" ");
  const ended = reply !== undefined;
  const checks: Array<{ readonly check: string; readonly pass: boolean }> = [];
  if (expect.maxOptionsNamed !== undefined) {
    const most = Math.max(
      0,
      ...cards.map((card) => card.labels.filter((label) => names(prose, label)).length),
    );
    checks.push({
      check: `questionEcho options named ${ended ? most : "(no final reply)"} <= ${expect.maxOptionsNamed}`,
      pass: ended && most <= expect.maxOptionsNamed,
    });
  }
  if (expect.maxSharedWords !== undefined) {
    const size = expect.maxSharedWords;
    const said = new Set(runs(tokens, size));
    const userRuns = new Set(runs(words(userText), size));
    const shared = cards
      .flatMap((card) => card.texts)
      .flatMap((cardText) => runs(words(cardText), size))
      .find((run) => said.has(run) && !userRuns.has(run));
    checks.push({
      check: `questionEcho no ${size}-word run copied from a card${ended ? (shared ? `: "${shared}"` : "") : " (no final reply)"}`,
      pass: ended && shared === undefined,
    });
  }
  if (expect.cardReasons === true) {
    const bare = cards.find((card) => !card.explained);
    checks.push({
      check: `questionEcho every card explains its options${bare ? `: "${bare.prompt}"` : ""}`,
      pass: bare === undefined,
    });
  }
  return checks;
};
